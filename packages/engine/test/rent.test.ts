import { describe, expect, it } from "vitest";
import { lower, settlementOf, upperLimit } from "../src/index.js";
import { DEVNET, G, Game, L, devnetParams, priceIn } from "./helpers.js";

const A = 4100n; // alice's band
const B = 4101n; // bob's band
const U = 4102n; // nobody's band

/** Period 0 open, alice owns (0, A), bob owns (0, B). Clock at G − 60. */
function owned(aliceBid = 10_000_000n, bobBid = 5_000_000n, params = DEVNET): Game {
  const g = new Game(params, 4200n);
  g.at(G - 3_600n).player("alice").player("bob").player("carol").open(0n);
  g.bid("alice", 0n, A, aliceBid);
  g.bid("bob", 0n, B, bobBid);
  g.at(G - 60n);
  return g;
}

describe("Checkpoint: checks", () => {
  it("each check in order", () => {
    const g = owned();
    g.at(G + 100n);
    g.fails({ type: "Checkpoint", obs: { price: 0n, time: G + 100n } }, "OracleBadAnswer");
    g.fails({ type: "Checkpoint", obs: { price: -5n, time: G + 100n } }, "OracleBadAnswer");
    g.fails({ type: "Checkpoint", obs: { price: priceIn(A), time: G + 69n } }, "OracleStale");
    g.fails({ type: "Checkpoint", obs: { price: priceIn(A), time: G + 101n } }, "OracleStale");
    g.fails({ type: "Checkpoint", obs: { price: 1n, time: G + 100n } }, "PriceOutOfRange");
    g.fails({ type: "Checkpoint", obs: { price: upperLimit(DEVNET.bands), time: G + 100n } }, "PriceOutOfRange");
    g.checkpoint(priceIn(A), G + 70n); // exactly maxStalenessSecs old is fine
    g.fails({ type: "Checkpoint", obs: { price: 1n, time: G + 70n } }, "OracleNotNewer");
    g.fails({ type: "Checkpoint", obs: { price: 1n, time: G + 60n } }, "OracleStale");
    g.do({ type: "SetPaused", user: "admin", paused: true });
    g.fails({ type: "Checkpoint", obs: { price: 1n, time: G + 1n } }, "Paused");
    // the adapter's OracleBadAnswer comes before Paused
    g.fails({ type: "Checkpoint", obs: { price: 0n, time: G + 1n } }, "OracleBadAnswer");
  });

  it("prices at lower(0) and just below lower(bandCount) are in range", () => {
    const g = owned();
    g.at(G);
    g.checkpoint(lower(DEVNET.bands, 0n));
    expect(g.state.config?.lastObs?.band).toBe(0n);
    g.at(G + 1n);
    g.checkpoint(upperLimit(DEVNET.bands) - 1n);
    expect(g.state.config?.lastObs?.band).toBe(9215n);
  });
});

describe("Checkpoint: crediting", () => {
  it("the first checkpoint credits nothing and sets lastObs", () => {
    const g = owned();
    g.at(G + 5n);
    const ev = g.checkpoint(priceIn(A));
    expect(ev).toEqual([{ type: "Checkpointed", price: priceIn(A), time: G + 5n, band: A, credited: 0n }]);
    expect(g.state.config?.lastObs).toEqual({ time: G + 5n, price: priceIn(A), band: A });
    expect(g.period(0n)).toMatchObject({ ownedSecs: 0n, unownedSecs: 0n });
  });

  it("credits [prev, now) to the previous band: owned or unowned", () => {
    const g = owned();
    g.at(G).checkpoint(priceIn(A));
    g.at(G + 3n).checkpoint(priceIn(U)); // [G, G+3) → A (alice)
    expect(g.slot(0n, A)?.secs).toBe(3n);
    expect(g.period(0n)).toMatchObject({ ownedSecs: 3n, unownedSecs: 0n });
    expect(g.events[0]).toMatchObject({ type: "Checkpointed", credited: 3n, band: U });
    g.at(G + 7n).checkpoint(priceIn(B)); // [G+3, G+7) → U (nobody)
    expect(g.period(0n)).toMatchObject({ ownedSecs: 3n, unownedSecs: 4n });
    g.at(G + 9n).checkpoint(priceIn(A)); // → B (bob)
    expect(g.slot(0n, B)?.secs).toBe(2n);
    expect(g.period(0n)).toMatchObject({ ownedSecs: 5n, unownedSecs: 4n });
  });

  it("caps each interval at maxGapSecs; the rest is recorded nowhere", () => {
    const g = owned();
    g.at(G).checkpoint(priceIn(A));
    g.at(G + 500n).checkpoint(priceIn(A));
    expect(g.slot(0n, A)?.secs).toBe(60n);
    expect(g.period(0n)).toMatchObject({ ownedSecs: 60n, unownedSecs: 0n });
    expect(g.events[0]).toMatchObject({ credited: 60n });
  });

  it("splits an interval at a period boundary; each piece goes to its own period's slot", () => {
    const g = owned();
    g.at(G + L - 60n).open(1n);
    g.bid("carol", 1n, A, 1_000_000n);
    g.at(G + L - 20n).checkpoint(priceIn(A));
    g.at(G + L + 5n).checkpoint(priceIn(A));
    expect(g.slot(0n, A)?.secs).toBe(20n);
    expect(g.slot(1n, A)?.secs).toBe(5n);
    expect(g.period(0n)?.ownedSecs).toBe(20n);
    expect(g.period(1n)?.ownedSecs).toBe(5n);
  });

  it("a piece in a period that is not open is skipped", () => {
    const g = owned();
    g.at(G + L - 20n).checkpoint(priceIn(A));
    g.at(G + L + 30n).checkpoint(priceIn(A)); // period 1 not open: its 30 s are skipped
    expect(g.period(0n)?.ownedSecs).toBe(20n);
    expect(g.period(1n)).toBeUndefined();
    expect(g.events[0]).toMatchObject({ credited: 50n });
  });

  it("an unowned piece in the next period goes to that period's unownedSecs", () => {
    const g = owned();
    g.at(G + L - 60n).open(1n);
    g.at(G + L - 20n).checkpoint(priceIn(A));
    g.at(G + L + 30n).checkpoint(priceIn(A));
    expect(g.period(0n)).toMatchObject({ ownedSecs: 20n });
    expect(g.period(1n)).toMatchObject({ ownedSecs: 0n, unownedSecs: 30n });
  });

  it("time before genesis belongs to no period", () => {
    const g = owned();
    g.at(G - 10n).checkpoint(priceIn(A));
    g.at(G + 5n).checkpoint(priceIn(A));
    expect(g.slot(0n, A)?.secs).toBe(5n);
    expect(g.events[0]).toMatchObject({ credited: 15n });
  });

  it("time while paused falls under the gap cap", () => {
    const g = owned();
    g.at(G).checkpoint(priceIn(A));
    g.at(G + 10n).do({ type: "SetPaused", user: "admin", paused: true });
    g.at(G + 400n).do({ type: "SetPaused", user: "admin", paused: false });
    g.at(G + 401n).checkpoint(priceIn(A));
    expect(g.slot(0n, A)?.secs).toBe(60n);
  });
});

describe("Checkpoint: frontier", () => {
  it("raises athBand and emits BandsUnlocked from old + 1 to new; never lowers it", () => {
    const g = owned();
    g.at(G).checkpoint(priceIn(4200n));
    expect(g.events).toHaveLength(1);
    g.at(G + 1n).checkpoint(priceIn(4207n));
    expect(g.events[1]).toEqual({ type: "BandsUnlocked", fromBand: 4201n, toBand: 4207n });
    expect(g.state.config?.athBand).toBe(4207n);
    g.at(G + 2n).checkpoint(priceIn(4100n));
    expect(g.state.config?.athBand).toBe(4207n);
    expect(g.events).toHaveLength(1);
    g.at(G + 3n).checkpoint(priceIn(4208n));
    expect(g.events[1]).toEqual({ type: "BandsUnlocked", fromBand: 4208n, toBand: 4208n });
  });

  it("frontier slots can be bid on before they unlock", () => {
    const g = owned();
    g.at(G - 30n);
    g.bid("carol", 0n, 5000n, 1_000_000n);
    expect(g.slot(0n, 5000n)?.topBidder).toBe("carol");
  });
});

/** Runs checkpoints every 60 s through period 0: band(k) for interval k, then one at T(1). */
function playPeriod0(g: Game, bandAt: (k: bigint) => bigint): void {
  for (let k = 0n; k <= 60n; k++) {
    g.at(G + 60n * k).checkpoint(priceIn(k < 60n ? bandAt(k) : U));
  }
}

describe("Settlement, ClaimRent, Sweep", () => {
  it("pays owners by time, unowned time to the event pool, take to treasury", () => {
    const g = owned(10_000_000n, 5_000_000n);
    // alice 20 intervals (1200 s), bob 10 (600 s), nobody 30 (1800 s)
    playPeriod0(g, (k) => (k < 20n ? A : k < 30n ? B : U));
    expect(g.period(0n)).toMatchObject({ ownedSecs: 1_800n, unownedSecs: 1_800n, sumTop: 15_000_000n });
    const ev = g.do({ type: "ClaimRent", user: "alice", p: 0n, i: A });
    expect(ev).toEqual([
      { type: "PeriodSettled", p: 0n, take: 1_500_000n, pool: 13_500_000n, entitlement: 6_750_000n, eventShare: 6_750_000n },
      { type: "RentClaimed", user: "alice", p: 0n, i: A, amount: 4_500_000n },
    ]);
    expect(g.state.config?.ledger).toEqual({ treasury: 1_500_000n, eventPool: 6_750_000n });
    expect(g.period(0n)).toMatchObject({ settled: true, pool: 13_500_000n, entitlement: 6_750_000n, claimedCount: 1n, claimedTotal: 4_500_000n });
    g.fails({ type: "Sweep", p: 0n }, "SweepNotAllowed");
    expect(g.do({ type: "ClaimRent", user: "bob", p: 0n, i: B })).toEqual([
      { type: "RentClaimed", user: "bob", p: 0n, i: B, amount: 2_250_000n },
    ]);
    expect(g.do({ type: "Sweep", p: 0n })).toEqual([{ type: "PeriodSwept", p: 0n, amount: 0n }]);
    g.fails({ type: "Sweep", p: 0n }, "AlreadySwept");
    // escrow now holds only refunds (none), treasury and event pool
    expect(g.state.escrow).toBe(1_500_000n + 6_750_000n);
  });

  it("rounding dust is swept to the event pool", () => {
    const params = devnetParams({ minBid: "1" });
    const g = owned(2_001n, 2_000n, params);
    // sumTop 4001 → take 400, pool 3601; alice and bob own 1800 s each
    playPeriod0(g, (k) => (k < 30n ? A : B));
    const s = settlementOf(params, g.period(0n)!);
    expect(s).toEqual({ take: 400n, pool: 3_601n, entitlement: 3_601n, eventShare: 0n });
    g.do({ type: "ClaimRent", user: "alice", p: 0n, i: A });
    expect(g.events[1]).toMatchObject({ amount: 1_800n });
    g.do({ type: "ClaimRent", user: "bob", p: 0n, i: B });
    expect(g.period(0n)?.claimedTotal).toBe(3_600n);
    expect(g.do({ type: "Sweep", p: 0n })).toEqual([{ type: "PeriodSwept", p: 0n, amount: 1n }]);
    expect(g.state.config?.ledger).toEqual({ treasury: 400n, eventPool: 1n });
  });

  it("a slot with no credited time claims 0 and still counts as claimed", () => {
    const g = owned();
    playPeriod0(g, () => A);
    g.do({ type: "ClaimRent", user: "alice", p: 0n, i: A });
    g.fails({ type: "Sweep", p: 0n }, "SweepNotAllowed");
    expect(g.do({ type: "ClaimRent", user: "bob", p: 0n, i: B })).toEqual([
      { type: "RentClaimed", user: "bob", p: 0n, i: B, amount: 0n },
    ]);
    expect(g.period(0n)?.claimedCount).toBe(2n);
    g.do({ type: "Sweep", p: 0n });
  });

  it("a sweep can settle a period with no bids", () => {
    const g = new Game();
    g.at(G - 100n).open(0n);
    g.at(G).checkpoint(priceIn(U));
    g.at(G + 30n).checkpoint(priceIn(U));
    expect(g.period(0n)).toMatchObject({ unownedSecs: 30n });
    g.fails({ type: "Sweep", p: 0n }, "PeriodNotCovered");
    for (let t = G + 60n; t <= G + L; t += 60n) g.at(t).checkpoint(priceIn(U));
    expect(g.period(0n)).toMatchObject({ unownedSecs: L, ownedSecs: 0n });
    expect(g.do({ type: "Sweep", p: 0n })).toEqual([
      { type: "PeriodSettled", p: 0n, take: 0n, pool: 0n, entitlement: 0n, eventShare: 0n },
      { type: "PeriodSwept", p: 0n, amount: 0n },
    ]);
  });

  it("ClaimRent checks in order", () => {
    const g = owned();
    g.at(G).checkpoint(priceIn(A));
    g.at(G + 60n).checkpoint(priceIn(A));
    g.fails({ type: "ClaimRent", user: "alice", p: 7n, i: A }, "PeriodNotOpen");
    g.fails({ type: "ClaimRent", user: "alice", p: 0n, i: U }, "NoTopBid");
    g.fails({ type: "ClaimRent", user: "bob", p: 0n, i: A }, "NotWinner");
    g.fails({ type: "ClaimRent", user: "alice", p: 0n, i: A }, "PeriodNotCovered");
    // covered only once a checkpoint is at or after T(p) + periodLen
    g.at(G + L - 1n).checkpoint(priceIn(A));
    g.fails({ type: "ClaimRent", user: "alice", p: 0n, i: A }, "PeriodNotCovered");
    g.at(G + L).checkpoint(priceIn(A));
    g.do({ type: "ClaimRent", user: "alice", p: 0n, i: A });
    g.fails({ type: "ClaimRent", user: "alice", p: 0n, i: A }, "AlreadyClaimed");
    g.fails({ type: "ClaimRent", user: "bob", p: 0n, i: A }, "NotWinner");
  });

  it("Sweep checks in order", () => {
    const g = owned();
    g.fails({ type: "Sweep", p: 3n }, "PeriodNotOpen");
    g.fails({ type: "Sweep", p: 0n }, "PeriodNotCovered"); // no checkpoint yet
    playPeriod0(g, () => A);
    g.fails({ type: "Sweep", p: 0n }, "SweepNotAllowed");
  });

  it("claims and refund withdrawals work while paused", () => {
    const g = owned();
    g.at(G - 30n).bid("carol", 0n, A, 20_000_000n); // alice refunded
    playPeriod0(g, () => A);
    g.do({ type: "SetPaused", user: "admin", paused: true });
    g.do({ type: "ClaimRent", user: "carol", p: 0n, i: A });
    expect(g.events[1]).toMatchObject({ type: "RentClaimed", amount: 22_500_000n });
    const before = g.wallet("alice");
    expect(g.do({ type: "WithdrawRefund", user: "alice" })).toEqual([{ type: "RefundWithdrawn", user: "alice", amount: 10_000_000n }]);
    expect(g.wallet("alice")).toBe(before + 10_000_000n);
    g.fails({ type: "WithdrawRefund", user: "alice" }, "NothingToRefund");
  });
});
