// Property tests: random games. After every step, every invariant holds, apply never mutates its
// input, a rejected action leaves the state unchanged and throws only RuleError, and money is conserved.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  RuleError,
  apply,
  createState,
  inOpenWindow,
  invariantViolations,
  lockCost,
  lowerTable,
  minNextBid,
  periodOf,
  transitionViolations,
  type Action,
  type Params,
  type State,
} from "../src/index.js";
import { devnetParams, rulebookVersion, snapshot } from "./helpers.js";

const SMALL = devnetParams({
  genesis: "10000",
  periodLen: "100",
  openAheadPeriods: "3",
  lockWindowSecs: "20",
  minBid: "100",
  maxGapSecs: "10",
  maxStalenessSecs: "5",
  bands: { bandCount: "64" },
});

const USERS = ["alice", "bob", "carol", "dave", "admin"] as const;

interface Cmd {
  dt: number;
  kind: number;
  u: number;
  a: number;
  b: number;
  c: number;
}

const cmdArb: fc.Arbitrary<Cmd> = fc.record({
  dt: fc.oneof({ weight: 6, arbitrary: fc.integer({ min: 0, max: 4 }) }, { weight: 2, arbitrary: fc.integer({ min: 5, max: 40 }) }, { weight: 1, arbitrary: fc.integer({ min: 41, max: 250 }) }),
  kind: fc.integer({ min: 0, max: 99 }),
  u: fc.integer({ min: 0, max: USERS.length - 1 }),
  a: fc.integer({ min: 0, max: 1_000 }),
  b: fc.integer({ min: 0, max: 1_000 }),
  c: fc.integer({ min: 0, max: 1_000 }),
});

const big = (n: number) => BigInt(n);

/** Turns a random command into an action aimed at the current state, so most are plausible. */
function toAction(s: State, params: Params, now: bigint, cmd: Cmd): Action {
  const user = USERS[cmd.u] as string;
  const cur = periodOf(params, now) ?? -1n;
  // mostly the periods whose auctions are open (cur + 1 … cur + 3), sometimes closed or far ones
  let p = cmd.a % 7 === 0 ? cur + big(cmd.a % 6) - 1n : cur + 1n + big(cmd.a % 3);
  if (p < 0n) p = big(cmd.a % 3);
  const n = params.bands.bandCount;
  const center = s.config?.lastObs?.band ?? n / 2n;
  let i = center + big(cmd.b % 9) - 4n;
  if (cmd.b % 37 === 0) i = n + big(cmd.b % 3);
  if (i < 0n) i = 0n;
  const table = lowerTable(params.bands);
  const k = cmd.kind;
  if (k < 35) {
    const need = s.config ? (minNextBid(s, p, i) ?? params.minBid) : params.minBid;
    const amount = [need - 1n, need, need + big(cmd.c % 50), need * big(1 + (cmd.c % 4))][cmd.c % 4] as bigint;
    return { type: "Bid", user, p, i, amount: amount < 0n ? 0n : amount };
  }
  if (k < 43) {
    // usually target a live auction with a top bid
    const live = [...s.slots.values()].filter((sl) => sl.topBidder !== null && !sl.locked && sl.p > cur);
    const target = live[cmd.a % Math.max(live.length, 1)];
    if (target && cmd.b % 4 !== 0) {
      p = target.p;
      i = target.i;
    }
    const cost = s.config ? lockCost(s, p, i) : null;
    const maxCost = cost ? cost.total - (cmd.c % 5 === 0 ? 1n : 0n) : big(cmd.c);
    return { type: "Lock", user, p, i, maxCost };
  }
  if (k < 63) {
    let price: bigint;
    if (cmd.c % 41 === 0) price = 0n;
    else if (cmd.c % 43 === 0) price = table[table.length - 1] as bigint;
    else {
      const bi = i >= n ? n - 1n : i;
      const lo = table[Number(bi)] as bigint;
      const hi = table[Number(bi) + 1] as bigint;
      price = lo + ((hi - lo) * big(cmd.c)) / 1_000n;
    }
    const time = now - big(cmd.c % 11 === 0 ? 6 : cmd.c % 3);
    return { type: "Checkpoint", obs: { price, time } };
  }
  if (k < 73) return { type: "OpenPeriod", p: cur + big(cmd.a % 5) };
  if (k < 83) {
    const owned = [...s.slots.values()].filter((sl) => sl.topBidder !== null && (!sl.claimed || cmd.c % 7 === 0));
    const pick = owned[cmd.a % Math.max(owned.length, 1)];
    if (pick && cmd.c % 5 !== 0) return { type: "ClaimRent", user: pick.topBidder as string, p: pick.p, i: pick.i };
    return { type: "ClaimRent", user, p, i };
  }
  if (k < 88) return { type: "Sweep", p: cmd.c % 4 === 0 ? p : big(cmd.a % 8) };
  if (k < 92) return { type: "WithdrawRefund", user };
  if (k < 94) return { type: "WithdrawTreasury", user: cmd.c % 3 === 0 ? user : "admin", amount: big(cmd.c) };
  if (k < 96) return { type: "SetPaused", user: cmd.c % 4 === 0 ? user : "admin", paused: cmd.c % 6 === 0 };
  if (k < 98) return { type: "Register", user };
  return { type: "Fund", user, amount: big(cmd.c) * 1_000n };
}

interface Stats {
  ok: Record<string, number>;
  rejected: Record<string, number>;
}

function play(params: Params, cmds: Cmd[], start: bigint, stats: Stats): void {
  let s = createState();
  let now = start;
  let funded = 0n;
  const step = (a: Action) => {
    const before = snapshot(s);
    let r: { state: State } | null = null;
    try {
      r = apply(s, a, now);
    } catch (e) {
      if (!(e instanceof RuleError)) throw e;
      stats.rejected[e.name] = (stats.rejected[e.name] ?? 0) + 1;
    }
    // input untouched whether accepted or rejected
    expect(snapshot(s)).toBe(before);
    if (!r) return;
    stats.ok[a.type] = (stats.ok[a.type] ?? 0) + 1;
    expect(invariantViolations(r.state)).toEqual([]);
    expect(transitionViolations(s, a, now, r.state)).toEqual([]);
    if (a.type === "Fund") funded += a.amount;
    s = r.state;
    let total = s.escrow;
    for (const w of s.wallets.values()) total += w;
    expect(total).toBe(funded);
  };
  step({ type: "Initialize", admin: "admin", params, athBandSeed: params.bands.bandCount / 2n, rulebookVersion });
  for (const u of USERS) {
    step({ type: "Fund", user: u, amount: 1_000_000n * params.minBid });
    if (u !== "dave") step({ type: "Register", user: u });
  }
  for (const cmd of cmds) {
    now += big(cmd.dt);
    // a keeper opens upcoming periods most of the time (sometimes it lags, leaving periods unopened)
    if (cmd.u !== 0) {
      const cur = periodOf(params, now) ?? 0n;
      for (let q = cur; q <= cur + params.openAheadPeriods; q++) {
        if (!s.periods.has(`${q}`) && inOpenWindow(params, q, now)) step({ type: "OpenPeriod", p: q });
      }
    }
    step(toAction(s, params, now, cmd));
  }
}

describe("random games", () => {
  it("small params, fixed seed: invariants, purity and conservation after every step; full coverage", () => {
    const stats: Stats = { ok: {}, rejected: {} };
    fc.assert(
      fc.property(fc.array(cmdArb, { minLength: 50, maxLength: 300 }), (cmds) => {
        play(SMALL, cmds, SMALL.genesis - 250n, stats);
      }),
      { numRuns: 300, seed: 20261128 },
    );
    if (process.env.PROP_STATS) console.log(JSON.stringify(stats));
    // the generator reaches every action and the interesting rejections (deterministic with the seed)
    for (const t of ["Bid", "Lock", "Checkpoint", "OpenPeriod", "ClaimRent", "Sweep", "WithdrawRefund", "WithdrawTreasury", "SetPaused"]) {
      expect(stats.ok[t] ?? 0, `successful ${t}`).toBeGreaterThan(0);
    }
    for (const e of ["BidTooLow", "BelowMinBid", "SlotLocked", "AuctionClosed", "OracleStale", "OracleNotNewer", "PeriodNotCovered", "SweepNotAllowed", "AlreadyClaimed", "NotWinner", "LockCostExceedsMax", "InvalidBand", "Paused"]) {
      expect(stats.rejected[e] ?? 0, `rejected with ${e}`).toBeGreaterThan(0);
    }
  }, 120_000);

  it("small params, random seed: invariants, purity and conservation after every step", () => {
    const stats: Stats = { ok: {}, rejected: {} };
    fc.assert(
      fc.property(fc.array(cmdArb, { minLength: 50, maxLength: 300 }), (cmds) => {
        play(SMALL, cmds, SMALL.genesis - 250n, stats);
      }),
      { numRuns: Number(process.env.PROP_RUNS ?? 200) },
    );
  }, 120_000);

  it("devnet params: invariants, purity and conservation after every step", () => {
    const stats: Stats = { ok: {}, rejected: {} };
    const params = devnetParams({ periodLen: "300", lockWindowSecs: "60" });
    fc.assert(
      fc.property(fc.array(cmdArb, { minLength: 50, maxLength: 200 }), (cmds) => {
        play(params, cmds, params.genesis - 600n, stats);
      }),
      { numRuns: 100, seed: 20261129 },
    );
    expect(stats.ok.ClaimRent ?? 0).toBeGreaterThan(0);
  }, 120_000);
});
