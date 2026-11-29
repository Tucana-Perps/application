// The account lists the web app builds, checked position by position against the program's
// #[derive(Accounts)] structs (programs/priceland/src/instructions/*.rs) and the generated PDA
// helpers. Roles follow the structs: `Signer` (+ `mut`), `#[account(mut)]`, read-only otherwise.

import {
  findConfigPda,
  findPeriodPda,
  findPlayerPda,
  findSlotPda,
  getOwnerClaimRentInstructionDataDecoder,
  getUserBidInstructionDataDecoder,
  getUserLockInstructionDataDecoder,
  PRICELAND_PROGRAM_ADDRESS,
} from "@priceland/client-solana";
import { findAssociatedTokenPda, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import {
  AccountRole,
  createNoopSigner,
  getAddressDecoder,
  getProgramDerivedAddress,
  getUtf8Encoder,
  type Address,
  type Instruction,
} from "@solana/kit";
import { describe, expect, it } from "vitest";
import { buildActionInstructions, type BuildContext } from "./chain-instructions";

const SYSTEM_PROGRAM = "11111111111111111111111111111111" as Address;
const program = PRICELAND_PROGRAM_ADDRESS;

// Fixed, made-up addresses (no keys exist for them; the no-op signer never signs).
const addr = (seed: number) => getAddressDecoder().decode(Uint8Array.from({ length: 32 }, (_, k) => (seed * 31 + k * 7) & 0xff));
const ALICE = addr(1);
const BOB = addr(2);
const MINT = addr(3);
const ESCROW = addr(4);

const R = AccountRole.READONLY;
const W = AccountRole.WRITABLE;
const RS = AccountRole.READONLY_SIGNER;
const WS = AccountRole.WRITABLE_SIGNER;

const pda = async (p: Promise<readonly [Address, number]>) => (await p)[0];

async function expected() {
  const [eventAuthority] = await getProgramDerivedAddress({ programAddress: program, seeds: [getUtf8Encoder().encode("__event_authority")] });
  return {
    config: await pda(findConfigPda()),
    period: await pda(findPeriodPda({ p: 42 })),
    slot: await pda(findSlotPda({ p: 42, i: 4082 })),
    alicePlayer: await pda(findPlayerPda({ bidder: ALICE })),
    bobPlayer: await pda(findPlayerPda({ bidder: BOB })),
    aliceToken: await pda(findAssociatedTokenPda({ owner: ALICE, mint: MINT, tokenProgram: TOKEN_PROGRAM_ADDRESS })),
    eventAuthority,
  };
}

function ctx(over: Partial<BuildContext> = {}): BuildContext {
  return {
    programAddress: program,
    signer: createNoopSigner(ALICE),
    usdcMint: MINT,
    escrow: ESCROW,
    registered: true,
    topBidder: null,
    ...over,
  };
}

const metas = (ix: Instruction) => (ix.accounts ?? []).map((a) => [a.address, a.role] as const);

describe("buildActionInstructions: user_bid", () => {
  it("outbid: the previous top bidder's Player PDA receives the refund", async () => {
    const e = await expected();
    const { names, instructions } = await buildActionInstructions(ctx({ topBidder: BOB }), { type: "Bid", p: 42n, i: 4082n, amount: 12_000_000n });
    expect(names).toEqual(["user_bid"]);
    expect(instructions).toHaveLength(1);
    const ix = instructions[0]!;
    expect(ix.programAddress).toBe(program);
    expect(metas(ix)).toEqual([
      [ALICE, WS], // bidder (pays a new slot's rent)
      [e.config, R],
      [e.alicePlayer, W], // player
      [e.period, W],
      [e.slot, W],
      [e.bobPlayer, W], // prev_player
      [e.aliceToken, W], // bidder_token
      [ESCROW, W],
      [MINT, R],
      [TOKEN_PROGRAM_ADDRESS, R],
      [SYSTEM_PROGRAM, R],
      [e.eventAuthority, R],
      [program, R],
    ]);
    expect(getUserBidInstructionDataDecoder().decode(ix.data!)).toMatchObject({ p: 42, i: 4082, amount: 12_000_000n });
  });

  it("self-raise and first bid: prev_player is omitted (Anchor's None is the program id)", async () => {
    const e = await expected();
    for (const topBidder of [ALICE, null]) {
      const { instructions } = await buildActionInstructions(ctx({ topBidder }), { type: "Bid", p: 42n, i: 4082n, amount: 2_000_000n });
      const m = metas(instructions[0]!);
      expect(m[5]).toEqual([program, R]);
      expect(m[2]).toEqual([e.alicePlayer, W]);
    }
  });

  it("first-time player: user_register is prepended with the player's PDA", async () => {
    const e = await expected();
    const { names, instructions } = await buildActionInstructions(ctx({ registered: false, topBidder: BOB }), {
      type: "Bid",
      p: 42n,
      i: 4082n,
      amount: 12_000_000n,
    });
    expect(names).toEqual(["user_register", "user_bid"]);
    expect(instructions).toHaveLength(2);
    expect(instructions[0]!.programAddress).toBe(program);
    expect(metas(instructions[0]!)).toEqual([
      [ALICE, WS], // user (pays the Player rent)
      [e.alicePlayer, W],
      [SYSTEM_PROGRAM, R],
    ]);
    expect(metas(instructions[1]!)[5]).toEqual([e.bobPlayer, W]);
  });

  it("rejects indices the program's u32 / u16 arguments cannot carry", async () => {
    await expect(buildActionInstructions(ctx(), { type: "Bid", p: 1n << 32n, i: 0n, amount: 1n })).rejects.toThrow(RangeError);
    await expect(buildActionInstructions(ctx(), { type: "Bid", p: 0n, i: 1n << 16n, amount: 1n })).rejects.toThrow(RangeError);
  });
});

describe("buildActionInstructions: user_lock", () => {
  it("locks with maxCost and the previous top bidder's Player", async () => {
    const e = await expected();
    const { names, instructions } = await buildActionInstructions(ctx({ topBidder: BOB }), { type: "Lock", p: 42n, i: 4082n, maxCost: 13_860_000n });
    expect(names).toEqual(["user_lock"]);
    const ix = instructions[0]!;
    expect(metas(ix)).toEqual([
      [ALICE, RS], // locker
      [e.config, W], // the lock fee goes to the treasury ledger
      [e.alicePlayer, W],
      [e.period, W],
      [e.slot, W],
      [e.bobPlayer, W],
      [e.aliceToken, W],
      [ESCROW, W],
      [MINT, R],
      [TOKEN_PROGRAM_ADDRESS, R],
      [e.eventAuthority, R],
      [program, R],
    ]);
    expect(getUserLockInstructionDataDecoder().decode(ix.data!)).toMatchObject({ p: 42, i: 4082, maxCost: 13_860_000n });
  });

  it("locking your own top bid omits prev_player; a new player registers first", async () => {
    const own = await buildActionInstructions(ctx({ topBidder: ALICE }), { type: "Lock", p: 42n, i: 4082n, maxCost: 1n });
    expect(metas(own.instructions[0]!)[5]).toEqual([program, R]);
    const fresh = await buildActionInstructions(ctx({ registered: false, topBidder: BOB }), { type: "Lock", p: 42n, i: 4082n, maxCost: 1n });
    expect(fresh.names).toEqual(["user_register", "user_lock"]);
  });
});

describe("buildActionInstructions: claims and refunds", () => {
  it("owner_claim_rent pays into the owner's token account", async () => {
    const e = await expected();
    const { names, instructions } = await buildActionInstructions(ctx({ registered: false }), { type: "ClaimRent", p: 42n, i: 4082n });
    expect(names).toEqual(["owner_claim_rent"]); // never registers: only a registered winner can claim
    const ix = instructions[0]!;
    expect(metas(ix)).toEqual([
      [ALICE, RS], // owner
      [e.config, W],
      [e.period, W],
      [e.slot, W],
      [e.aliceToken, W],
      [ESCROW, W],
      [MINT, R],
      [TOKEN_PROGRAM_ADDRESS, R],
      [e.eventAuthority, R],
      [program, R],
    ]);
    expect(getOwnerClaimRentInstructionDataDecoder().decode(ix.data!)).toMatchObject({ p: 42, i: 4082 });
  });

  it("user_withdraw_refund", async () => {
    const e = await expected();
    const { names, instructions } = await buildActionInstructions(ctx(), { type: "WithdrawRefund" });
    expect(names).toEqual(["user_withdraw_refund"]);
    expect(metas(instructions[0]!)).toEqual([
      [ALICE, RS], // user
      [e.config, R],
      [e.alicePlayer, W],
      [e.aliceToken, W],
      [ESCROW, W],
      [MINT, R],
      [TOKEN_PROGRAM_ADDRESS, R],
      [e.eventAuthority, R],
      [program, R],
    ]);
  });

  it("honours a non-default program id everywhere", async () => {
    const other = addr(9);
    const { instructions } = await buildActionInstructions(ctx({ programAddress: other, topBidder: BOB }), { type: "Bid", p: 1n, i: 2n, amount: 1n });
    const ix = instructions[0]!;
    expect(ix.programAddress).toBe(other);
    expect(metas(ix)[1]![0]).toBe(await pda(findConfigPda({ programAddress: other })));
    expect(metas(ix)[5]![0]).toBe(await pda(findPlayerPda({ bidder: BOB }, { programAddress: other })));
    expect(metas(ix).at(-1)).toEqual([other, R]);
  });
});
