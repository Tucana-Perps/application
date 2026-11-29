// The instructions the keeper sends, built end to end (plan → PDAs → generated builders), checked
// against the account list programs/priceland/src/instructions/public_checkpoint.rs expects:
//   config (w), oracle_feed, event_authority, program, then remaining accounts
//   [period(q0) (w), slot(q0, b) (w), period(q0 + 1) (w), slot(q0 + 1, b) (w)]
//   with q0 = period(max(last_obs.time, genesis)) and b = last_obs.band; none without last_obs.
// The expected addresses are derived here from literal seed bytes, independently of src/pdas.ts.

import { createHash } from "node:crypto";
import {
  PRICELAND_ERROR__OUTSIDE_OPEN_WINDOW,
  PRICELAND_ERROR__ORACLE_NOT_NEWER,
  PRICELAND_ERROR__PERIOD_ALREADY_OPEN,
  PRICELAND_PROGRAM_ADDRESS,
} from "@priceland/client-solana";
import { periodStart } from "@priceland/engine";
import { AccountRole, address, createNoopSigner, getProgramDerivedAddress, type Address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { PdaCache } from "../src/pdas.js";
import { deriveCheckpointAccounts, deriveOpenPeriodAccounts, planCheckpoint, type PrevCheckpoint } from "../src/planner.js";
import { PROGRAM_ERRORS } from "../src/sender/errors.js";
import { createPricelandInstructions } from "../src/sender/program.js";
import { devnetParams, FEED } from "./helpers.js";

const { params } = devnetParams();
const PROGRAM = PRICELAND_PROGRAM_ADDRESS;
const T = (p: bigint) => periodStart(params, p);
const PRICE_4083 = 5_922_565_000_000n;
const payer = createNoopSigner(address("11111111111111111111111111111112"));
const builders = createPricelandInstructions(PROGRAM);

const u32 = (n: bigint) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, Number(n), true);
  return b;
};
const u16 = (n: bigint) => {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, Number(n), true);
  return b;
};
const pda = async (...seeds: Uint8Array[]): Promise<Address> =>
  (await getProgramDerivedAddress({ programAddress: PROGRAM, seeds }))[0];
const text = (s: string) => new TextEncoder().encode(s);
const anchorDiscriminator = (name: string) => [...createHash("sha256").update(`global:${name}`).digest().subarray(0, 8)];

async function fixedAccounts() {
  return [
    { address: await pda(text("config")), role: AccountRole.WRITABLE },
    { address: FEED, role: AccountRole.READONLY },
    { address: await pda(text("__event_authority")), role: AccountRole.READONLY },
    { address: PROGRAM, role: AccountRole.READONLY },
  ];
}

async function pairAccounts(q: bigint, b: bigint) {
  return [
    { address: await pda(text("period"), u32(q)), role: AccountRole.WRITABLE },
    { address: await pda(text("slot"), u32(q), u16(b)), role: AccountRole.WRITABLE },
  ];
}

async function buildCheckpoint(prev: PrevCheckpoint | null, obsTime: bigint) {
  const plan = planCheckpoint({ params, prev, obs: { price: PRICE_4083, time: obsTime } });
  expect(plan.expectedRejection).toBeNull();
  const accounts = await deriveCheckpointAccounts(new PdaCache(PROGRAM), address(FEED), plan);
  return { plan, ix: builders.publicCheckpoint({ payer, accounts }) };
}

describe("public_checkpoint instruction", () => {
  it("has the Anchor discriminator and no arguments", async () => {
    const { ix } = await buildCheckpoint(null, T(13n));
    expect(ix.programAddress).toBe(PROGRAM);
    expect([...(ix.data ?? [])]).toEqual(anchorDiscriminator("public_checkpoint"));
  });

  it("no lastObs: only the four fixed accounts", async () => {
    const { ix } = await buildCheckpoint(null, T(13n) + 600n);
    expect(ix.accounts).toEqual(await fixedAccounts());
  });

  it("same period: pairs for q0 and q0 + 1 with the previous band", async () => {
    const prev = { time: T(13n) + 600n, band: 4082n };
    const { plan, ix } = await buildCheckpoint(prev, prev.time + 3n);
    expect(plan.pieces.map((x) => x.p)).toEqual([13n]);
    expect(ix.accounts).toEqual([
      ...(await fixedAccounts()),
      ...(await pairAccounts(13n, 4082n)),
      ...(await pairAccounts(14n, 4082n)),
    ]);
  });

  it("crossing a period boundary: the same two pairs cover both credited pieces", async () => {
    const prev = { time: T(14n) - 2n, band: 4082n };
    const { plan, ix } = await buildCheckpoint(prev, T(14n) + 1n);
    expect(plan.pieces.map((x) => [x.p, x.secs])).toEqual([
      [13n, 2n],
      [14n, 1n],
    ]);
    expect(ix.accounts).toEqual([
      ...(await fixedAccounts()),
      ...(await pairAccounts(13n, 4082n)),
      ...(await pairAccounts(14n, 4082n)),
    ]);
  });

  it("previous checkpoint exactly on a boundary: q0 is the new period", async () => {
    const prev = { time: T(14n), band: 9n };
    const { ix } = await buildCheckpoint(prev, T(14n) + 3n);
    expect((ix.accounts ?? []).slice(4)).toEqual([...(await pairAccounts(14n, 9n)), ...(await pairAccounts(15n, 9n))]);
  });

  it("unopened next period: its Period and Slot PDAs are still passed (the program skips them)", async () => {
    // The keeper does not look up which periods are open before a checkpoint: an account that
    // does not exist means "period not open" / "band unowned" to the program.
    const prev = { time: T(20n) + 3599n, band: 4083n };
    const { plan, ix } = await buildCheckpoint(prev, T(21n) + 2n);
    expect(plan.pieces.map((x) => x.p)).toEqual([20n, 21n]);
    expect(ix.accounts).toEqual([
      ...(await fixedAccounts()),
      ...(await pairAccounts(20n, 4083n)),
      ...(await pairAccounts(21n, 4083n)),
    ]);
  });

  it("lastObs before genesis: q0 = 0", async () => {
    const prev = { time: params.genesis - 10n, band: 5n };
    const { ix } = await buildCheckpoint(prev, params.genesis + 5n);
    expect((ix.accounts ?? []).slice(4)).toEqual([...(await pairAccounts(0n, 5n)), ...(await pairAccounts(1n, 5n))]);
  });
});

describe("public_open_period instruction", () => {
  it("passes payer, config, period(p), system program and p as u32", async () => {
    const accounts = await deriveOpenPeriodAccounts(new PdaCache(PROGRAM), 0x01020304n);
    const ix = builders.publicOpenPeriod({ payer, p: 0x01020304n, accounts });
    expect(ix.programAddress).toBe(PROGRAM);
    expect(ix.accounts?.map(({ address, role }) => ({ address, role }))).toEqual([
      { address: payer.address, role: AccountRole.WRITABLE_SIGNER },
      { address: await pda(text("config")), role: AccountRole.READONLY },
      { address: await pda(text("period"), u32(0x01020304n)), role: AccountRole.WRITABLE },
      { address: "11111111111111111111111111111111", role: AccountRole.READONLY },
    ]);
    expect([...(ix.data ?? [])]).toEqual([...anchorDiscriminator("public_open_period"), 4, 3, 2, 1]);
  });

  it("refuses a period outside u32", async () => {
    const accounts = await deriveOpenPeriodAccounts(new PdaCache(PROGRAM), 1n);
    expect(() => builders.publicOpenPeriod({ payer, p: 2n ** 32n, accounts })).toThrow(RangeError);
  });
});

describe("error codes", () => {
  it("match the generated client", () => {
    expect(PROGRAM_ERRORS.OracleNotNewer).toBe(PRICELAND_ERROR__ORACLE_NOT_NEWER);
    expect(PROGRAM_ERRORS.PeriodAlreadyOpen).toBe(PRICELAND_ERROR__PERIOD_ALREADY_OPEN);
    expect(PROGRAM_ERRORS.OutsideOpenWindow).toBe(PRICELAND_ERROR__OUTSIDE_OPEN_WINDOW);
  });
});
