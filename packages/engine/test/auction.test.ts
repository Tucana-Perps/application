import { describe, expect, it } from "vitest";
import {
  bidderDiscountBps,
  distanceDiscountBps,
  lockAmounts,
  minRaisedBid,
  raiseBpsFor,
  type LastObs,
} from "../src/index.js";
import { DEVNET, Game, T, devnetParams, priceIn } from "./helpers.js";

const P = 100n;
const I = 4210n;
const TP = T(P);

function game(): Game {
  const g = new Game();
  g.at(TP - 3_600n);
  g.player("alice").player("bob").player("carol").player("dave");
  g.open(P);
  return g;
}

describe("raiseBps", () => {
  const r = DEVNET.raise;
  it("bidder discount by bidderCount before the bid: 1 → 0, 2 → 125, 3+ → 250", () => {
    expect(bidderDiscountBps(r, 0n)).toBe(0n);
    expect(bidderDiscountBps(r, 1n)).toBe(0n);
    expect(bidderDiscountBps(r, 2n)).toBe(125n);
    expect(bidderDiscountBps(r, 3n)).toBe(250n);
    expect(bidderDiscountBps(r, 7n)).toBe(250n);
  });

  it("distance discount: d ≤ 10 → 250, d ≤ 50 → 125, else 0; none without lastObs", () => {
    expect(distanceDiscountBps(r, 0n)).toBe(250n);
    expect(distanceDiscountBps(r, 10n)).toBe(250n);
    expect(distanceDiscountBps(r, 11n)).toBe(125n);
    expect(distanceDiscountBps(r, 50n)).toBe(125n);
    expect(distanceDiscountBps(r, 51n)).toBe(0n);
    expect(distanceDiscountBps(r, null)).toBe(0n);
  });

  it("combines both: spec 4.2 examples", () => {
    const obs = (band: bigint): LastObs => ({ band, price: 0n, time: 0n });
    // 5 bands from price, 3 bidders → 5%
    expect(raiseBpsFor(DEVNET, 3n, 4205n, obs(4200n))).toBe(500n);
    // frontier slot 200 bands up, one bidder → 10%
    expect(raiseBpsFor(DEVNET, 1n, 4400n, obs(4200n))).toBe(1000n);
    // distance uses |i − band| in both directions
    expect(raiseBpsFor(DEVNET, 2n, 4150n, obs(4200n))).toBe(750n);
    expect(raiseBpsFor(DEVNET, 1n, 4200n, null)).toBe(1000n);
  });

  it("a negative raise (bad params) is MathOverflow", () => {
    const p = devnetParams({ raise: { maxRaiseBps: "100" } });
    expect(() => raiseBpsFor(p, 3n, 0n, { band: 0n, price: 0n, time: 0n })).toThrow("does not fit u64");
  });

  it("the minimum raised bid rounds up", () => {
    expect(minRaisedBid(1_000_000n, 1000n)).toBe(1_100_000n);
    expect(minRaisedBid(1_000_001n, 1000n)).toBe(1_100_002n);
    expect(minRaisedBid(1_196_250n, 750n)).toBe(1_285_969n);
  });
});

describe("lock amounts", () => {
  it("L = ceil(top × 1.2), F = ceil(L × 5%)", () => {
    expect(lockAmounts(DEVNET, 10_000_000n)).toEqual({ lockBid: 12_000_000n, fee: 600_000n, total: 12_600_000n });
    expect(lockAmounts(DEVNET, 1_000_001n)).toEqual({ lockBid: 1_200_002n, fee: 60_001n, total: 1_260_003n });
    expect(lockAmounts(DEVNET, 1n)).toEqual({ lockBid: 2n, fee: 1n, total: 3n });
  });
});

describe("Bid", () => {
  it("first bid: at least minBid; creates the slot and counts it", () => {
    const g = game();
    g.fails({ type: "Bid", user: "alice", p: P, i: I, amount: 999_999n }, "BelowMinBid");
    const ev = g.bid("alice", P, I, 1_000_000n);
    expect(ev).toEqual([{ type: "BidPlaced", user: "alice", p: P, i: I, amount: 1_000_000n, refunded: null, refundAmount: 0n }]);
    expect(g.slot(P, I)).toMatchObject({ topBidder: "alice", topBid: 1_000_000n, bidders: ["alice"], bidderCount: 1n, locked: false });
    expect(g.period(P)).toMatchObject({ sumTop: 1_000_000n, bidSlotCount: 1n });
    expect(g.state.escrow).toBe(1_000_000n);
    expect(g.wallet("alice")).toBe(999_000_000n);
  });

  it("raise steps with bidder count and refunds the beaten bid", () => {
    const g = game();
    g.bid("alice", P, I, 1_000_000n);
    // 1 bidder, no lastObs: 10%
    g.fails({ type: "Bid", user: "bob", p: P, i: I, amount: 1_099_999n }, "BidTooLow");
    const ev = g.bid("bob", P, I, 1_100_000n);
    expect(ev[0]).toMatchObject({ refunded: "alice", refundAmount: 1_000_000n });
    expect(g.refund("alice")).toBe(1_000_000n);
    expect(g.period(P)?.sumTop).toBe(1_100_000n);
    expect(g.period(P)?.bidSlotCount).toBe(1n);
    // 2 bidders: 8.75%
    g.fails({ type: "Bid", user: "carol", p: P, i: I, amount: 1_196_249n }, "BidTooLow");
    g.bid("carol", P, I, 1_196_250n);
    // 3 bidders: 7.5%, ceil(1_196_250 × 1.075) = 1_285_969
    g.fails({ type: "Bid", user: "dave", p: P, i: I, amount: 1_285_968n }, "BidTooLow");
    g.bid("dave", P, I, 1_285_969n);
    expect(g.slot(P, I)).toMatchObject({ bidders: ["alice", "bob", "carol"], bidderCount: 3n, topBidder: "dave" });
    expect(g.refund("carol")).toBe(1_196_250n);
    expect(g.state.escrow).toBe(1_000_000n + 1_100_000n + 1_196_250n + 1_285_969n);
  });

  it("a re-bid by a recorded bidder does not grow bidders; a top bidder may raise their own bid", () => {
    const g = game();
    g.bid("alice", P, I, 1_000_000n);
    g.bid("alice", P, I, 1_100_000n);
    expect(g.slot(P, I)).toMatchObject({ bidders: ["alice"], bidderCount: 1n });
    expect(g.refund("alice")).toBe(1_000_000n);
    expect(g.period(P)?.sumTop).toBe(1_100_000n);
  });

  it("distance discount uses the last checkpoint band", () => {
    const g = game();
    g.checkpoint(priceIn(4205n));
    g.bid("alice", P, I, 1_000_000n); // d = 5 → 250 off: 7.5%
    g.fails({ type: "Bid", user: "bob", p: P, i: I, amount: 1_074_999n }, "BidTooLow");
    g.bid("bob", P, I, 1_075_000n);
  });

  it("the auction closes at T(p): a bid at T − 1 wins, a bid at T is AuctionClosed", () => {
    const g = game();
    g.at(TP - 1n);
    g.bid("alice", P, I, 1_000_000n);
    g.at(TP);
    g.fails({ type: "Bid", user: "bob", p: P, i: I, amount: 5_000_000n }, "AuctionClosed");
  });

  it("rejects bids before the open window (OutsideOpenWindow)", () => {
    const g = new Game();
    g.at(TP - 86_400n).player("alice").open(P);
    g.bid("alice", P, I, 1_000_000n);
    g.at(TP - 86_401n);
    g.fails({ type: "Bid", user: "alice", p: P, i: I + 1n, amount: 1_000_000n }, "OutsideOpenWindow");
  });

  it("InvalidBand for i ≥ bandCount", () => {
    const g = game();
    g.fails({ type: "Bid", user: "alice", p: P, i: 9216n, amount: 1_000_000n }, "InvalidBand");
    g.bid("alice", P, 9215n, 1_000_000n);
  });

  it("each check in order", () => {
    const g = game();
    g.fails({ type: "Bid", user: "zed", p: P, i: 9999n, amount: 1n }, "NotRegistered");
    g.fails({ type: "Bid", user: "alice", p: P + 99n, i: 9999n, amount: 1n }, "InvalidBand");
    g.fails({ type: "Bid", user: "alice", p: P + 1n, i: I, amount: 1n }, "PeriodNotOpen");
    g.fails({ type: "Bid", user: "alice", p: P, i: I, amount: 2_000_000_000n }, "InsufficientFunds");
    g.bid("alice", P, I, 1_000_000n);
    g.fails({ type: "Bid", user: "bob", p: P, i: I, amount: 1n }, "BidTooLow");
    g.fails({ type: "Bid", user: "bob", p: P, i: I, amount: 2_000_000_000n }, "InsufficientFunds");
    g.at(TP - 300n);
    g.do({ type: "Lock", user: "bob", p: P, i: I, maxCost: 10_000_000n });
    g.fails({ type: "Bid", user: "carol", p: P, i: I, amount: 1n }, "SlotLocked");
    // OutsideOpenWindow comes before SlotLocked
    g.at(TP - 86_401n);
    g.fails({ type: "Bid", user: "carol", p: P, i: I, amount: 1n }, "OutsideOpenWindow");
    // AuctionClosed comes before SlotLocked and OutsideOpenWindow
    g.at(TP);
    g.fails({ type: "Bid", user: "carol", p: P, i: I, amount: 1n }, "AuctionClosed");
    // PeriodNotOpen before AuctionClosed
    g.fails({ type: "Bid", user: "carol", p: P - 1n, i: I, amount: 1n }, "PeriodNotOpen");
    // Paused first
    g.do({ type: "SetPaused", user: "admin", paused: true });
    g.fails({ type: "Bid", user: "zed", p: P, i: 9999n, amount: 1n }, "Paused");
  });
});

describe("Lock", () => {
  it("pays L + F, fee to treasury, refunds the top bid and ends the auction", () => {
    const g = game();
    g.bid("alice", P, I, 10_000_000n);
    g.at(TP - 601n);
    g.fails({ type: "Lock", user: "bob", p: P, i: I, maxCost: 99_000_000n }, "NotInLockWindow");
    g.at(TP - 600n);
    g.fails({ type: "Lock", user: "bob", p: P, i: I, maxCost: 12_599_999n }, "LockCostExceedsMax");
    const ev = g.do({ type: "Lock", user: "bob", p: P, i: I, maxCost: 12_600_000n });
    expect(ev).toEqual([{ type: "Locked", user: "bob", p: P, i: I, lockBid: 12_000_000n, fee: 600_000n }]);
    expect(g.slot(P, I)).toMatchObject({ topBidder: "bob", topBid: 12_000_000n, locked: true, bidders: ["alice", "bob"], bidderCount: 2n });
    expect(g.state.config?.ledger.treasury).toBe(600_000n);
    expect(g.refund("alice")).toBe(10_000_000n);
    expect(g.period(P)?.sumTop).toBe(12_000_000n);
    expect(g.wallet("bob")).toBe(1_000_000_000n - 12_600_000n);
    expect(g.state.escrow).toBe(10_000_000n + 12_600_000n);
    g.fails({ type: "Bid", user: "carol", p: P, i: I, amount: 99_000_000n }, "SlotLocked");
    g.fails({ type: "Lock", user: "carol", p: P, i: I, maxCost: 99_000_000n }, "SlotLocked");
  });

  it("the top bidder may lock their own slot; their refund rises by the old top", () => {
    const g = game();
    g.bid("alice", P, I, 1_000_001n);
    g.at(TP - 1n);
    g.do({ type: "Lock", user: "alice", p: P, i: I, maxCost: 1_260_003n });
    expect(g.refund("alice")).toBe(1_000_001n);
    expect(g.slot(P, I)?.topBid).toBe(1_200_002n);
    expect(g.state.config?.ledger.treasury).toBe(60_001n);
  });

  it("each check in order", () => {
    const g = game();
    g.at(TP - 10n);
    g.fails({ type: "Lock", user: "zed", p: P, i: 9999n, maxCost: 0n }, "NotRegistered");
    g.fails({ type: "Lock", user: "alice", p: P, i: 9999n, maxCost: 0n }, "InvalidBand");
    g.fails({ type: "Lock", user: "alice", p: P + 1n, i: I, maxCost: 0n }, "PeriodNotOpen");
    g.fails({ type: "Lock", user: "alice", p: P, i: I, maxCost: 0n }, "NoTopBid");
    g.bid("alice", P, I, 900_000_000n);
    g.fails({ type: "Lock", user: "bob", p: P, i: I, maxCost: 0n }, "LockCostExceedsMax");
    g.fails({ type: "Lock", user: "bob", p: P, i: I, maxCost: 10_000_000_000n }, "InsufficientFunds");
    g.at(TP - 601n);
    g.fails({ type: "Lock", user: "bob", p: P, i: I, maxCost: 0n }, "NotInLockWindow");
    g.at(TP);
    g.fails({ type: "Lock", user: "bob", p: P, i: I, maxCost: 0n }, "AuctionClosed");
    g.do({ type: "SetPaused", user: "admin", paused: true });
    g.fails({ type: "Lock", user: "zed", p: P, i: 9999n, maxCost: 0n }, "Paused");
  });
});
