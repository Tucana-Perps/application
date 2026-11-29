// ChainData against an in-memory fake RPC: the reads, the getProgramAccounts filters, the live
// store fed by program notifications (including "outbid"), event-based bid history, and the
// build → simulate preview. No network.

import {
  findConfigPda,
  findPeriodPda,
  findPlayerPda,
  findSlotPda,
  getBidPlacedEventEncoder,
  getConfigEncoder,
  getPeriodEncoder,
  getPlayerEncoder,
  getSlotEncoder,
  PRICELAND_PROGRAM_ADDRESS,
} from "@priceland/client-solana";
import {
  appendTransactionMessageInstructions,
  createNoopSigner,
  createTransactionMessage,
  getAddressDecoder,
  getBase58Decoder,
  getBase58Encoder,
  getBase64Decoder,
  none,
  pipe,
  setTransactionMessageFeePayerSigner,
  some,
  type Address,
  type Instruction,
} from "@solana/kit";
import { ASSOCIATED_TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { describe, expect, it } from "vitest";
import { DEVNET_PARAMS as P } from "../params";
import type { AppClient } from "../solana-client";
import { ChainData } from "./chain-data";
import { EVENT_IX_TAG, findEventAuthorityPda } from "./chain-codec";
import { userTokenAccount } from "./chain-instructions";
import type { DataEvent } from "./types";

const program = PRICELAND_PROGRAM_ADDRESS;
const addr = (seed: number) => getAddressDecoder().decode(Uint8Array.from({ length: 32 }, (_, k) => (seed * 17 + k * 3) & 0xff));
const ALICE = addr(1);
const BOB = addr(2);
const CAROL = addr(3);
const MINT = addr(4);
const ESCROW = addr(5);
const ZERO = getAddressDecoder().decode(new Uint8Array(32));
const b64 = getBase64Decoder();
const b58enc = getBase58Encoder();
const b58dec = getBase58Decoder();

type Raw = { owner: Address; data: Uint8Array };

const slotData = (p: number, i: number, top: Address, topBid: bigint, bidders: Address[]) =>
  getSlotEncoder().encode({
    p,
    i,
    topBidder: top,
    topBid,
    bidders: [...bidders, ZERO, ZERO, ZERO].slice(0, 3),
    bidderCount: bidders.length,
    locked: false,
    secs: 0n,
    claimed: false,
    rentPayer: bidders[0]!,
    bump: 255,
  }) as Uint8Array;

class FakeChain {
  slot = 100n;
  accounts = new Map<Address, Raw>();
  calls: string[] = [];
  simulateErr: unknown = null;
  /** Token accounts that exist (getAccountInfo answers non-null). */
  tokenAccounts = new Set<Address>();
  sent: unknown[] = [];
  txs = new Map<string, unknown>();
  sigs = new Map<Address, { signature: string; err: null }[]>();
  private queue: unknown[] = [];
  private wake: (() => void) | null = null;

  wire(raw: Raw | undefined) {
    return raw ? { owner: raw.owner, data: [b64.decode(raw.data), "base64"], lamports: 1n, executable: false, space: BigInt(raw.data.length) } : null;
  }

  notify(pubkey: Address, raw: Raw) {
    this.slot += 1n;
    this.accounts.set(pubkey, raw);
    this.queue.push({ context: { slot: this.slot }, value: { pubkey, account: this.wire(raw) } });
    this.wake?.();
  }

  client(signer: ReturnType<typeof createNoopSigner>): AppClient {
    const req = <T,>(name: string, f: () => T) => ({
      send: async () => {
        this.calls.push(name);
        return f();
      },
    });
    const rpc = {
      getMultipleAccounts: (addrs: Address[]) =>
        req("getMultipleAccounts", () => ({ context: { slot: this.slot }, value: addrs.map((a) => this.wire(this.accounts.get(a))) })),
      getAccountInfo: (a: Address) =>
        req("getAccountInfo", () => ({
          context: { slot: this.slot },
          value: this.tokenAccounts.has(a) ? { owner: addr(7), data: ["", "base64"], lamports: 1n, executable: false, space: 165n } : null,
        })),
      getProgramAccounts: (_p: Address, cfg: { filters: ({ dataSize: bigint } | { memcmp: { offset: bigint; bytes: string } })[] }) =>
        req("getProgramAccounts", () => ({
          context: { slot: this.slot },
          value: [...this.accounts.entries()]
            .filter(([, raw]) =>
              cfg.filters.every((f) => {
                if ("dataSize" in f) return BigInt(raw.data.length) === f.dataSize;
                const want = b58enc.encode(f.memcmp.bytes);
                const off = Number(f.memcmp.offset);
                return want.every((b, k) => raw.data[off + k] === b);
              }),
            )
            .map(([pubkey, raw]) => ({ pubkey, account: this.wire(raw) })),
        })),
      getSignaturesForAddress: (a: Address) => req("getSignaturesForAddress", () => this.sigs.get(a) ?? []),
      getTransaction: (sig: string) => req("getTransaction", () => this.txs.get(sig) ?? null),
      getLatestBlockhash: () => req("getLatestBlockhash", () => ({ value: { blockhash: addr(9), lastValidBlockHeight: 1000n } })),
      simulateTransaction: () =>
        req("simulateTransaction", () => ({ value: { err: this.simulateErr, logs: ["Program log: ok"], unitsConsumed: 1234n } })),
      getTokenAccountBalance: () => req("getTokenAccountBalance", () => ({ value: { amount: "5000000" } })),
    };
    const rpcSubscriptions = {
      programNotifications: () => ({
        subscribe: async ({ abortSignal }: { abortSignal: AbortSignal }) => {
          const next = () => this.queue.shift();
          const idle = () => new Promise<void>((r) => (this.wake = r));
          return {
            async *[Symbol.asyncIterator]() {
              while (!abortSignal.aborted) {
                const n = next();
                if (n) yield n;
                else await idle();
              }
            },
          };
        },
      }),
    };
    return {
      rpc,
      rpcSubscriptions,
      get identity() {
        return signer;
      },
      planTransaction: async (ixs: Instruction[]) =>
        pipe(
          createTransactionMessage({ version: 0 }),
          (m) => setTransactionMessageFeePayerSigner(signer, m),
          (m) => appendTransactionMessageInstructions(ixs, m),
        ),
      sendTransaction: async (m: unknown) => {
        this.sent.push(m);
        return { context: { signature: "sig-sent" } };
      },
    } as unknown as AppClient;
  }
}

const pdaOf = async (x: Promise<readonly [Address, number]>) => (await x)[0];
const tick = () => new Promise((r) => setTimeout(r, 0));

async function world() {
  const chain = new FakeChain();
  chain.accounts.set(await pdaOf(findConfigPda()), {
    owner: program,
    data: getConfigEncoder().encode({
      admin: CAROL,
      usdcMint: MINT,
      oracleFeed: addr(6),
      escrow: ESCROW,
      params: P,
      rulebookVersion: "1.0.0",
      athBand: 4100,
      lastObs: some({ time: P.genesis + 42n * 3600n - 5000n, price: 5_917_390_000_000n, band: 4082 }),
      ledger: { treasury: 0n, eventPool: 0n },
      paused: false,
      bump: 255,
      escrowBump: 255,
    }) as Uint8Array,
  });
  const period = (p: number, sumTop: bigint) => ({
    owner: program,
    data: getPeriodEncoder().encode({
      p,
      sumTop,
      ownedSecs: 0n,
      unownedSecs: 0n,
      bidSlotCount: 1n,
      claimedCount: 0n,
      claimedTotal: 0n,
      settled: false,
      pool: 0n,
      entitlement: 0n,
      swept: false,
      bump: 255,
    }) as Uint8Array,
  });
  chain.accounts.set(await pdaOf(findPeriodPda({ p: 42 })), period(42, 10_000_000n));
  chain.accounts.set(await pdaOf(findPeriodPda({ p: 43 })), period(43, 3_000_000n));
  chain.accounts.set(await pdaOf(findSlotPda({ p: 42, i: 4082 })), { owner: program, data: slotData(42, 4082, BOB, 10_000_000n, [BOB]) });
  chain.accounts.set(await pdaOf(findSlotPda({ p: 43, i: 4090 })), { owner: program, data: slotData(43, 4090, ALICE, 3_000_000n, [ALICE]) });
  chain.accounts.set(await pdaOf(findPlayerPda({ bidder: BOB })), { owner: program, data: getPlayerEncoder().encode({ refundAmount: 0n, bump: 255 }) as Uint8Array });
  // A look-alike account owned by someone else must never be decoded.
  chain.accounts.set(addr(50), { owner: addr(51), data: slotData(42, 4083, CAROL, 1n, [CAROL]) });
  const data = new ChainData(chain.client(createNoopSigner(ALICE)), program);
  const events: DataEvent[] = [];
  data.subscribe((e) => events.push(e));
  await data.ready();
  return { chain, data, events };
}

describe("ChainData reads", () => {
  it("decodes Config, periods and the grid's slots with per-period filters", async () => {
    const { data } = await world();
    const cfg = await data.getConfig();
    expect(cfg.params).toEqual(P);
    expect(cfg.lastObs?.band).toBe(4082n);
    expect(cfg.athBand).toBe(4100n);

    const periods = await data.getPeriods({ from: 41n, to: 43n });
    expect(periods.map((x) => [x.p, x.sumTop])).toEqual([
      [42n, 10_000_000n],
      [43n, 3_000_000n],
    ]);

    const slots42 = await data.getSlots({ from: 42n, to: 42n });
    expect(slots42).toEqual([expect.objectContaining({ p: 42n, i: 4082n, topBidder: BOB, topBid: 10_000_000n })]);
    expect(await data.getSlots({ from: 42n, to: 43n }, { from: 4085n, to: 4095n })).toEqual([expect.objectContaining({ p: 43n, i: 4090n })]);
    expect((await data.getOwnedSlots(ALICE)).map((s) => [s.p, s.i])).toEqual([[43n, 4090n]]);
    expect(await data.getPlayer(BOB)).toEqual({ refundAmount: 0n });
    expect(await data.getPlayer(ALICE)).toBeNull();
    expect(await data.getWalletBalance(ALICE)).toBe(5_000_000n);
    data.dispose();
  });

  it("serves loaded data from the live store and turns notifications into events", async () => {
    const { chain, data, events } = await world();
    await data.getSlots({ from: 42n, to: 42n });
    await data.getSlot(42n, 4082n);
    const before = chain.calls.length;
    expect(await data.getSlots({ from: 42n, to: 42n })).toHaveLength(1);
    expect(chain.calls.length).toBe(before); // no RPC: the subscription keeps the store current

    // Alice outbids Bob on chain.
    chain.notify(await pdaOf(findSlotPda({ p: 42, i: 4082 })), { owner: program, data: slotData(42, 4082, ALICE, 11_000_000n, [BOB, ALICE]) });
    await tick();
    expect(events).toContainEqual({ scope: "slots", p: 42n, i: 4082n });
    expect(events).toContainEqual({ scope: "outbid", user: BOB, p: 42n, i: 4082n, amount: 10_000_000n });
    expect(await data.getSlot(42n, 4082n)).toMatchObject({ topBidder: ALICE, topBid: 11_000_000n, bidderCount: 2n });
    expect(chain.calls.length).toBe(before);

    // A brand-new slot in a loaded period appears without a refetch.
    chain.notify(await pdaOf(findSlotPda({ p: 42, i: 4070 })), { owner: program, data: slotData(42, 4070, CAROL, 1_000_000n, [CAROL]) });
    await tick();
    expect((await data.getSlots({ from: 42n, to: 42n })).map((s) => s.i).sort()).toEqual([4070n, 4082n]);
    data.dispose();
  });

  it("reads bid history from emit_cpi events", async () => {
    const { chain, data } = await world();
    const slot = await pdaOf(findSlotPda({ p: 42, i: 4082 }));
    const ea = await findEventAuthorityPda(program);
    const payload = getBidPlacedEventEncoder().encode({ user: BOB, p: 42, i: 4082, amount: 10_000_000n, refunded: none(), refundAmount: 0n });
    chain.sigs.set(slot, [{ signature: "s1", err: null }]);
    chain.txs.set("s1", {
      blockTime: 1_795_900_000n,
      meta: {
        err: null,
        innerInstructions: [{ index: 0, instructions: [{ programIdIndex: 1, accounts: [2], data: b58dec.decode(Uint8Array.from([...EVENT_IX_TAG, ...payload])) }] }],
        loadedAddresses: { writable: [], readonly: [] },
      },
      transaction: { message: { accountKeys: [BOB, program, ea] }, signatures: ["s1"] },
    });
    expect(await data.getBidHistory(42n, 4082n)).toEqual([
      { p: 42n, i: 4082n, user: BOB, amount: 10_000_000n, kind: "bid", fee: 0n, time: 1_795_900_000n, signature: "s1" },
    ]);
    data.dispose();
  });
});

describe("ChainData preview (build, simulate, show; sign only after review)", () => {
  it("registers a new player and passes the previous top bidder's Player", async () => {
    const { chain, data } = await world();
    chain.tokenAccounts.add(await userTokenAccount(ALICE, MINT));
    const pv = await data.preview(ALICE, { type: "Bid", p: 42n, i: 4082n, amount: 11_000_000n });
    expect(pv.simulation).toMatchObject({ ok: true, unitsConsumed: 1234n });
    expect(pv.instructions).toEqual(["user_register", "user_bid"]);
    expect(pv.programId).toBe(program);
    expect(pv.amount).toBe(11_000_000n);
    expect(pv.handle).toBeDefined();
    expect(chain.calls).toContain("simulateTransaction");
    expect(chain.sent).toHaveLength(0); // nothing is signed or sent by a preview

    const msg = pv.handle as { instructions: Instruction[] };
    const bobPlayer = await pdaOf(findPlayerPda({ bidder: BOB }));
    expect(msg.instructions[1]!.accounts![5]!.address).toBe(bobPlayer);

    await data.execute(pv);
    expect(chain.sent).toEqual([pv.handle]);
    data.dispose();
  });

  it("prepends an idempotent USDC token account create (payer = player) when the player has none", async () => {
    const { data } = await world();
    const pv = await data.preview(ALICE, { type: "Bid", p: 42n, i: 4082n, amount: 11_000_000n });
    expect(pv.simulation).toMatchObject({ ok: true });
    expect(pv.instructions).toEqual(["create_associated_token_account_idempotent", "user_register", "user_bid"]);
    const msg = pv.handle as { instructions: Instruction[] };
    const create = msg.instructions[0]!;
    expect(create.programAddress).toBe(ASSOCIATED_TOKEN_PROGRAM_ADDRESS);
    expect(create.accounts![0]!.address).toBe(ALICE); // payer
    expect(create.accounts![1]!.address).toBe(await userTokenAccount(ALICE, MINT));
    expect(create.accounts![2]!.address).toBe(ALICE); // owner
    expect(create.accounts![3]!.address).toBe(MINT); // Config.usdc_mint
    expect(create.data).toEqual(new Uint8Array([1])); // CreateIdempotent
    data.dispose();
  });

  it("reports the USDC mint from Config, and an uninitialized program honestly", async () => {
    const { data } = await world();
    expect(await data.getStatus()).toEqual({ rpc: "ok", initialized: true, usdcMint: MINT, paused: false });
    data.dispose();
    const empty = new FakeChain();
    const bare = new ChainData(empty.client(createNoopSigner(ALICE)));
    expect(await bare.getStatus()).toEqual({
      rpc: "ok",
      initialized: false,
      usdcMint: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
      paused: false,
    });
    bare.dispose();
  });

  it("maps a program error from simulation to the rulebook name", async () => {
    const { chain, data } = await world();
    chain.tokenAccounts.add(await userTokenAccount(ALICE, MINT));
    chain.simulateErr = { InstructionError: [1, { Custom: 6012 }] };
    const pv = await data.preview(ALICE, { type: "Bid", p: 42n, i: 4082n, amount: 10_000_001n });
    expect(pv.simulation).toMatchObject({ ok: false, error: "BidTooLow" });
    await expect(data.execute(pv)).rejects.toThrow(/simulation/);
    data.dispose();
  });

  it("refuses to build for an address that is not the connected wallet", async () => {
    const { data } = await world();
    const pv = await data.preview(BOB, { type: "WithdrawRefund" });
    expect(pv.simulation).toMatchObject({ ok: false, error: "ClientUnavailable" });
    data.dispose();
  });
});
