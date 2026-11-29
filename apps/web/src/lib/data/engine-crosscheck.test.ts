// Cross-check of the reducer MockData runs on (@priceland/engine `apply`) against the expected
// numbers the app's interim reducer was written to. These were the web app's own rule tests before
// the engine existed; they keep the mock's behaviour pinned to what the UI shows.
import { apply, checkInvariants, createState, liabilities, RuleError, slotKey, type Action, type State } from "@priceland/engine";
import { describe, expect, it } from "vitest";
import { lower } from "../bands";
import { DEVNET_PARAMS as P } from "../params";
import { lockCost, minNextBid, periodStart } from "../rules";

const p = 30n;
const T = periodStart(P, p);
const BAND = 4082n;
const priceIn = (i: bigint) => lower(i) + 1n;

function run(state: State, steps: [Action, bigint][]): State {
  let s = state;
  for (const [a, now] of steps) {
    s = apply(s, a, now).state;
    expect(liabilities(s)).toBe(s.escrow);
    checkInvariants(s);
  }
  return s;
}

function rejects(state: State, action: Action, now: bigint, code: string) {
  try {
    apply(state, action, now);
  } catch (e) {
    expect(e).toBeInstanceOf(RuleError);
    expect((e as RuleError).name).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
}

function setup(): State {
  return run(createState(), [
    [{ type: "Initialize", admin: "admin", params: P, athBandSeed: BAND + 5n, rulebookVersion: "1.0.0" }, T - 7200n],
    [{ type: "Fund", user: "alice", amount: 100_000_000n }, T - 7200n],
    [{ type: "Fund", user: "bob", amount: 100_000_000n }, T - 7200n],
    [{ type: "Register", user: "alice" }, T - 7200n],
    [{ type: "Register", user: "bob" }, T - 7200n],
    [{ type: "OpenPeriod", p }, T - 7200n],
  ]);
}

describe("engine apply, as MockData runs it (contract check order)", () => {
  it("does not mutate the input state", () => {
    const s = setup();
    apply(s, { type: "Bid", user: "alice", p, i: BAND, amount: 2_000_000n }, T - 3000n);
    expect(s.slots.size).toBe(0);
  });

  it("bids, outbids with the minimum raise, refunds, and locks", () => {
    let s = setup();
    rejects(s, { type: "Bid", user: "alice", p, i: BAND, amount: 999_999n }, T - 3000n, "BelowMinBid");
    s = run(s, [[{ type: "Bid", user: "alice", p, i: BAND, amount: 10_000_000n }, T - 3000n]]);
    // 1 bidder, no checkpoint yet → 10% raise
    rejects(s, { type: "Bid", user: "bob", p, i: BAND, amount: 10_999_999n }, T - 2900n, "BidTooLow");
    s = run(s, [[{ type: "Bid", user: "bob", p, i: BAND, amount: 11_000_000n }, T - 2900n]]);
    expect(s.players.get("alice")!.refundAmount).toBe(10_000_000n);
    expect(s.periods.get(`${p}`)!.sumTop).toBe(11_000_000n);

    rejects(s, { type: "Lock", user: "alice", p, i: BAND, maxCost: 100_000_000n }, T - 601n, "NotInLockWindow");
    rejects(s, { type: "Lock", user: "alice", p, i: BAND, maxCost: 13_859_999n }, T - 600n, "LockCostExceedsMax");
    s = run(s, [[{ type: "Lock", user: "alice", p, i: BAND, maxCost: 13_860_000n }, T - 600n]]);
    const slot = s.slots.get(slotKey(p, BAND))!;
    expect(slot).toMatchObject({ topBidder: "alice", topBid: 13_200_000n, locked: true, bidderCount: 2n });
    expect(s.config!.ledger.treasury).toBe(660_000n);
    expect(s.players.get("bob")!.refundAmount).toBe(11_000_000n);
    rejects(s, { type: "Bid", user: "bob", p, i: BAND, amount: 50_000_000n }, T - 300n, "SlotLocked");
    rejects(s, { type: "Bid", user: "bob", p, i: BAND + 1n, amount: 5_000_000n }, T, "AuctionClosed");
  });

  it("credits checkpoints to the previous band, settles, and pays a claim", () => {
    let s = setup();
    s = run(s, [[{ type: "Bid", user: "alice", p, i: BAND, amount: 20_000_000n }, T - 3000n]]);
    // Price sits in BAND for the whole period, checkpoints every 30 s; one 120 s gap is capped at 60 s.
    const steps: [Action, bigint][] = [];
    let t = T;
    while (t <= T + 3600n) {
      steps.push([{ type: "Checkpoint", obs: { price: priceIn(BAND), time: t } }, t + 1n]);
      t += t === T + 1200n ? 120n : 30n;
    }
    s = run(s, steps);
    const period = s.periods.get(`${p}`)!;
    const slot = s.slots.get(slotKey(p, BAND))!;
    expect(slot.secs).toBe(3600n - 60n);
    expect(period.ownedSecs).toBe(3540n);
    rejects(s, { type: "ClaimRent", user: "bob", p, i: BAND }, T + 3700n, "NotWinner");
    s = run(s, [[{ type: "ClaimRent", user: "alice", p, i: BAND }, T + 3700n]]);
    // pool = 18 USDC; alice gets floor(18e6 × 3540 / 3600) = 17.7 USDC
    expect(s.wallets.get("alice")).toBe(100_000_000n - 20_000_000n + 17_700_000n);
    expect(s.config!.ledger.treasury).toBe(2_000_000n);
    expect(s.config!.ledger.eventPool).toBe(300_000n);
    rejects(s, { type: "ClaimRent", user: "alice", p, i: BAND }, T + 3800n, "AlreadyClaimed");
  });

  it("rejects stale or old observations and unlocks frontier bands", () => {
    let s = setup();
    s = run(s, [[{ type: "Checkpoint", obs: { price: priceIn(BAND), time: T } }, T]]);
    rejects(s, { type: "Checkpoint", obs: { price: priceIn(BAND), time: T } }, T + 1n, "OracleNotNewer");
    rejects(s, { type: "Checkpoint", obs: { price: priceIn(BAND), time: T + 1n } }, T + 40n, "OracleStale");
    rejects(s, { type: "Checkpoint", obs: { price: 0n, time: T + 2n } }, T + 2n, "OracleBadAnswer");
    const { state, events } = apply(s, { type: "Checkpoint", obs: { price: priceIn(BAND + 9n), time: T + 3n } }, T + 3n);
    expect(state.config!.athBand).toBe(BAND + 9n);
    expect(events).toContainEqual({ type: "BandsUnlocked", fromBand: BAND + 6n, toBand: BAND + 9n });
  });

  it("withdraws refunds", () => {
    let s = setup();
    s = run(s, [
      [{ type: "Bid", user: "alice", p, i: BAND, amount: 10_000_000n }, T - 3000n],
      [{ type: "Bid", user: "bob", p, i: BAND, amount: 11_000_000n }, T - 2900n],
      [{ type: "WithdrawRefund", user: "alice" }, T - 2800n],
    ]);
    expect(s.wallets.get("alice")).toBe(100_000_000n);
    rejects(s, { type: "WithdrawRefund", user: "alice" }, T - 2700n, "NothingToRefund");
  });

  it("agrees with the UI's minimum-raise and lock-cost previews", () => {
    let s = setup();
    s = run(s, [
      [{ type: "Checkpoint", obs: { price: priceIn(BAND), time: T - 3100n } }, T - 3100n],
      [{ type: "Bid", user: "alice", p, i: BAND + 3n, amount: 7_000_001n }, T - 3000n],
    ]);
    const slot = s.slots.get(slotKey(p, BAND + 3n))!;
    const { min } = minNextBid(P, slot, BAND + 3n, BAND);
    rejects(s, { type: "Bid", user: "bob", p, i: BAND + 3n, amount: min - 1n }, T - 2900n, "BidTooLow");
    s = run(s, [[{ type: "Bid", user: "bob", p, i: BAND + 3n, amount: min }, T - 2900n]]);
    const { total } = lockCost(P, min);
    rejects(s, { type: "Lock", user: "alice", p, i: BAND + 3n, maxCost: total - 1n }, T - 300n, "LockCostExceedsMax");
    run(s, [[{ type: "Lock", user: "alice", p, i: BAND + 3n, maxCost: total }, T - 300n]]);
  });
});
