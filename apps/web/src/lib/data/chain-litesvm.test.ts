// Executes web-built transactions against the real program in LiteSVM (in-process, no cluster).
// Needs target/deploy/priceland.so (`anchor build`); skipped cleanly when it is absent. Set
// PRICELAND_SO to point at a build elsewhere. Keypairs here are generated in memory per run.

import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  findConfigPda,
  findEscrowPda,
  findPlayerPda,
  findSlotPda,
  getConfigEncoder,
  getPublicOpenPeriodInstructionAsync,
  PRICELAND_PROGRAM_ADDRESS,
} from "@priceland/client-solana";
import { errorCode, lockAmounts } from "@priceland/engine";
import { findAssociatedTokenPda, getMintEncoder, getTokenEncoder, TOKEN_PROGRAM_ADDRESS, AccountState } from "@solana-program/token";
import { createClient, generateKeyPairSigner, lamports, none, type Address, type KeyPairSigner } from "@solana/kit";
import { litesvm } from "@solana/kit-plugin-litesvm";
import { generatedSigner } from "@solana/kit-plugin-signer";
import { describe, expect, it } from "vitest";
import { DEVNET_PARAMS as P } from "../params";
import { periodStart } from "../rules";
import { decodeEventPayload, decodeProgramAccount, EVENT_IX_TAG, toEnginePlayer, toEngineSlot } from "./chain-codec";
import { buildActionInstructions, type BuildContext } from "./chain-instructions";
import type { UserAction } from "./types";

function findProgramSo(): string | null {
  const fromEnv = process.env.PRICELAND_SO;
  if (fromEnv) return existsSync(fromEnv) ? fromEnv : null;
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");
  const roots = [repo];
  // In a git worktree, the build usually lives in the main checkout.
  const dotGit = path.join(repo, ".git");
  if (existsSync(dotGit) && statSync(dotGit).isFile()) {
    const m = /gitdir:\s*(.+)/.exec(readFileSync(dotGit, "utf8"));
    const gitdir = m?.[1]?.trim();
    if (gitdir) roots.push(path.resolve(gitdir, "../../.."));
  }
  for (const r of roots) {
    const so = path.join(r, "target/deploy/priceland.so");
    if (existsSync(so)) return so;
  }
  return null;
}

const SO = findProgramSo();

/** The program's custom error code inside a Kit send error (cause.context.code). */
function customCode(e: unknown): number | null {
  const cause = (e as { cause?: { context?: { code?: number } } } | null)?.cause;
  return cause?.context?.code ?? null;
}
const program = PRICELAND_PROGRAM_ADDRESS;
const SOL = 1_000_000_000n;
const USDC = 1_000_000n;
const p = 100n;
const i = 4082n;
const T = periodStart(P, p);
const SYSTEM_PROGRAM = "11111111111111111111111111111111" as Address;
const CONFIG_SPACE = 388; // 8 + Config::INIT_SPACE (rulebook_version max_len 16)

async function setup() {
  const client = await createClient().use(generatedSigner()).use(litesvm());
  const svm = client.svm;
  svm.addProgramFromFile(program, SO!);
  svm.airdrop(client.payer.address, lamports(100n * SOL));
  const setClock = (now: bigint) => {
    const c = svm.getClock();
    c.unixTimestamp = now;
    svm.setClock(c);
    svm.expireBlockhash();
  };

  const put = (address: Address, owner: Address, data: Uint8Array) =>
    svm.setAccount({
      address,
      programAddress: owner,
      data,
      executable: false,
      lamports: lamports(svm.minimumBalanceForRentExemption(BigInt(data.length))),
      space: BigInt(data.length),
    });

  const mint = (await generateKeyPairSigner()).address;
  put(mint, TOKEN_PROGRAM_ADDRESS, getMintEncoder().encode({ mintAuthority: none(), supply: 0n, decimals: 6, isInitialized: true, freezeAuthority: none() }) as Uint8Array);
  const [configPda, configBump] = await findConfigPda();
  const [escrow, escrowBump] = await findEscrowPda();
  const tokenAccount = (owner: Address, amount: bigint) =>
    getTokenEncoder().encode({
      mint,
      owner,
      amount,
      delegate: none(),
      state: AccountState.Initialized,
      isNative: none(),
      delegatedAmount: 0n,
      closeAuthority: none(),
    }) as Uint8Array;
  put(escrow, TOKEN_PROGRAM_ADDRESS, tokenAccount(configPda, 0n));

  const config = new Uint8Array(CONFIG_SPACE);
  config.set(
    getConfigEncoder().encode({
      admin: client.payer.address,
      usdcMint: mint,
      oracleFeed: (await generateKeyPairSigner()).address,
      escrow,
      params: P,
      rulebookVersion: "1.0.0",
      athBand: Number(i) + 20,
      lastObs: none(),
      ledger: { treasury: 0n, eventPool: 0n },
      paused: false,
      bump: configBump,
      escrowBump,
    }) as Uint8Array,
  );
  put(configPda, program, config);

  setClock(T - 3000n);
  await client.sendTransaction([await getPublicOpenPeriodInstructionAsync({ payer: client.payer, p: Number(p) })]);

  const user = async (usdc: bigint) => {
    const signer = await generateKeyPairSigner();
    svm.airdrop(signer.address, lamports(10n * SOL));
    const [ata] = await findAssociatedTokenPda({ owner: signer.address, mint, tokenProgram: TOKEN_PROGRAM_ADDRESS });
    put(ata, TOKEN_PROGRAM_ADDRESS, tokenAccount(signer.address, usdc));
    return { signer, ata };
  };
  /** Removes an account (the player closed their USDC token account). */
  const remove = (a: Address) =>
    svm.setAccount({ address: a, programAddress: SYSTEM_PROGRAM, data: new Uint8Array(), executable: false, lamports: lamports(0n), space: 0n });

  const read = async (a: Address) => {
    const acc = svm.getAccount(a);
    return acc.exists ? decodeProgramAccount(program, { owner: acc.programAddress, data: acc.data }) : null;
  };
  const slotOf = async () => {
    const d = await read((await findSlotPda({ p: Number(p), i: Number(i) }))[0]);
    return d?.kind === "slot" ? toEngineSlot(d.data) : null;
  };
  const playerOf = async (who: Address) => {
    const d = await read((await findPlayerPda({ bidder: who }))[0]);
    return d?.kind === "player" ? toEnginePlayer(d.data) : null;
  };
  const balance = (a: Address) => {
    const acc = svm.getAccount(a);
    return acc.exists ? new DataView(acc.data.buffer, acc.data.byteOffset).getBigUint64(64, true) : 0n;
  };

  /** What ChainData does: read the chain state the builder needs, build, send. */
  const act = async (who: KeyPairSigner, action: UserAction) => {
    const slot = await slotOf();
    const ctx: BuildContext = {
      programAddress: program,
      signer: who,
      usdcMint: mint,
      escrow,
      registered: (await playerOf(who.address)) !== null,
      topBidder: slot?.topBidder ? (slot.topBidder as Address) : null,
      tokenAccountExists: svm.getAccount((await findAssociatedTokenPda({ owner: who.address, mint, tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0]).exists,
    };
    const built = await buildActionInstructions(ctx, action);
    svm.expireBlockhash();
    const result = await client.sendTransaction(built.instructions);
    return { names: built.names, signature: result.context.signature };
  };

  return { client, svm, setClock, user, remove, slotOf, playerOf, balance, act, escrow, mint };
}

describe.skipIf(!SO)("web-built transactions on the real program (LiteSVM)", () => {
  it("first bid with register, outbid with refund, self-raise, lock, withdraw", async () => {
    const env = await setup();
    const alice = await env.user(100n * USDC);
    const bob = await env.user(100n * USDC);

    // First-time player: user_register is prepended, and the slot is created.
    const first = await env.act(alice.signer, { type: "Bid", p, i, amount: 10n * USDC });
    expect(first.names).toEqual(["user_register", "user_bid"]);
    expect(await env.slotOf()).toMatchObject({ topBidder: alice.signer.address, topBid: 10n * USDC, bidderCount: 1n });
    expect(env.balance(alice.ata)).toBe(90n * USDC);

    // Outbid by a new player: alice's Player PDA is passed as prev_player and credited.
    const out = await env.act(bob.signer, { type: "Bid", p, i, amount: 11n * USDC });
    expect(out.names).toEqual(["user_register", "user_bid"]);
    expect(await env.playerOf(alice.signer.address)).toEqual({ refundAmount: 10n * USDC });
    expect(await env.slotOf()).toMatchObject({ topBidder: bob.signer.address, topBid: 11n * USDC, bidderCount: 2n });

    // The BidPlaced event the app reads for bid history, from the program's own emit_cpi.
    const meta = env.svm.getTransaction(out.signature as never);
    const inner = meta && "innerInstructions" in meta ? meta.innerInstructions().flat() : [];
    const events = inner
      .map((ix) => ix.instruction().data())
      .filter((d) => d.length > 8 && EVENT_IX_TAG.every((b, k) => d[k] === b))
      .map((d) => decodeEventPayload(d.slice(8)));
    expect(events).toContainEqual({
      type: "BidPlaced",
      user: bob.signer.address,
      p,
      i,
      amount: 11n * USDC,
      refunded: alice.signer.address,
      refundAmount: 10n * USDC,
    });

    // Self-raise: no prev_player; bob's own Player is credited with his old top bid.
    const raise = await env.act(bob.signer, { type: "Bid", p, i, amount: 13n * USDC });
    expect(raise.names).toEqual(["user_bid"]);
    expect(await env.playerOf(bob.signer.address)).toEqual({ refundAmount: 11n * USDC });

    // Lock in the lock window with maxCost = the previewed L + F.
    env.setClock(T - 300n);
    const { lockBid, total } = lockAmounts(P, 13n * USDC);
    const lock = await env.act(alice.signer, { type: "Lock", p, i, maxCost: total });
    expect(lock.names).toEqual(["user_lock"]);
    expect(await env.slotOf()).toMatchObject({ topBidder: alice.signer.address, topBid: lockBid, locked: true });
    expect(await env.playerOf(bob.signer.address)).toEqual({ refundAmount: 24n * USDC });

    // Withdraw: escrow pays bob's refunds back to his token account.
    const before = env.balance(bob.ata);
    await env.act(bob.signer, { type: "WithdrawRefund" });
    expect(env.balance(bob.ata)).toBe(before + 24n * USDC);
    expect(await env.playerOf(bob.signer.address)).toEqual({ refundAmount: 0n });
  });

  it("creates a missing USDC token account (payer = player) in the same transaction as the withdraw", async () => {
    const env = await setup();
    const alice = await env.user(100n * USDC);
    const bob = await env.user(100n * USDC);
    await env.act(alice.signer, { type: "Bid", p, i, amount: 10n * USDC });
    await env.act(bob.signer, { type: "Bid", p, i, amount: 11n * USDC }); // alice's 10 USDC becomes a refund
    env.remove(alice.ata);
    expect(env.svm.getAccount(alice.ata).exists).toBe(false);

    const solBefore = env.svm.getBalance(alice.signer.address) ?? 0n;
    const w = await env.act(alice.signer, { type: "WithdrawRefund" });
    expect(w.names).toEqual(["create_associated_token_account_idempotent", "user_withdraw_refund"]);
    expect(env.balance(alice.ata)).toBe(10n * USDC);
    expect(await env.playerOf(alice.signer.address)).toEqual({ refundAmount: 0n });
    // The player paid the token account's rent.
    expect((env.svm.getBalance(alice.signer.address) ?? 0n) < solBefore).toBe(true);
  });

  it("the program rejects an outbid that leaves out prev_player, and a lock over maxCost", async () => {
    const env = await setup();
    const alice = await env.user(100n * USDC);
    const bob = await env.user(100n * USDC);
    await env.act(alice.signer, { type: "Bid", p, i, amount: 10n * USDC });
    await env.act(bob.signer, { type: "Bid", p, i, amount: 11n * USDC }); // registers bob

    // Stale view: alice believes she is still on top, so the builder omits prev_player.
    const stale = await buildActionInstructions(
      {
        programAddress: program,
        signer: alice.signer,
        usdcMint: env.mint,
        escrow: env.escrow,
        registered: true,
        topBidder: alice.signer.address,
      },
      { type: "Bid", p, i, amount: 20n * USDC },
    );
    env.svm.expireBlockhash();
    const err = await env.client.sendTransaction(stale.instructions).then(() => null, (e: unknown) => e);
    expect(customCode(err)).toBe(3005); // Anchor AccountNotEnoughKeys: the refund target is missing
    expect(await env.slotOf()).toMatchObject({ topBidder: bob.signer.address });

    env.setClock(T - 300n);
    const { total } = lockAmounts(P, 11n * USDC);
    const over = await env.act(alice.signer, { type: "Lock", p, i, maxCost: total - 1n }).then(() => null, (e: unknown) => e);
    expect(customCode(over)).toBe(errorCode("LockCostExceedsMax"));
    expect(await env.slotOf()).toMatchObject({ locked: false });
  });
});

