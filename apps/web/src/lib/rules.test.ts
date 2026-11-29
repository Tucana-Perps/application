import { describe, expect, it } from "vitest";
import { DEVNET_PARAMS as P } from "./params";
import {
  auctionOpensAt,
  isCovered,
  lockCost,
  lockWindowStart,
  minNextBid,
  pendingMillis,
  periodOf,
  periodStart,
  poolOf,
  raiseBreakdown,
  rentView,
  slotPhase,
} from "./rules";

const slot = (topBid: bigint, bidderCount: bigint) => ({ i: 100n, topBid, topBidder: "alice", bidderCount });

describe("params come from the rulebook", () => {
  it("matches rulebook/params/solana-devnet.json", () => {
    expect(P.genesis).toBe(1_795_824_000n);
    expect(P.periodLen).toBe(3600n);
    expect(P.minBid).toBe(1_000_000n);
    expect(P.raise.bidderDiscountBps).toEqual([
      { count: 2n, bps: 125n },
      { count: 3n, bps: 250n },
    ]);
    expect(P.bands.bandCount).toBe(9216n);
  });
});

describe("time", () => {
  it("computes T(p), period(t) and the windows", () => {
    expect(periodStart(P, 0n)).toBe(P.genesis);
    expect(periodStart(P, 12n)).toBe(P.genesis + 12n * 3600n);
    expect(periodOf(P, P.genesis - 1n)).toBeNull();
    expect(periodOf(P, P.genesis + 3599n)).toBe(0n);
    expect(periodOf(P, P.genesis + 3600n)).toBe(1n);
    expect(auctionOpensAt(P, 30n)).toBe(periodStart(P, 30n) - 24n * 3600n);
    expect(lockWindowStart(P, 30n)).toBe(periodStart(P, 30n) - 600n);
  });

  it("classifies slot phases", () => {
    const T = periodStart(P, 30n);
    expect(slotPhase(P, 30n, null, auctionOpensAt(P, 30n) - 1n)).toBe("not-open");
    expect(slotPhase(P, 30n, null, auctionOpensAt(P, 30n))).toBe("open");
    expect(slotPhase(P, 30n, null, T - 600n)).toBe("lock-window");
    expect(slotPhase(P, 30n, { locked: true }, T - 10n)).toBe("locked");
    expect(slotPhase(P, 30n, { locked: true }, T)).toBe("live");
    expect(slotPhase(P, 30n, null, T + 3600n)).toBe("ended");
  });
});

describe("minimum raise (spec 4.2)", () => {
  it("spec example: 5 bands away with 3 bidders needs 5%", () => {
    expect(raiseBreakdown(P, 3n, 105n, 100n).raiseBps).toBe(500n);
  });

  it("spec example: frontier slot 200 bands up with one bidder needs 10%", () => {
    expect(raiseBreakdown(P, 1n, 300n, 100n).raiseBps).toBe(1000n);
  });

  it("applies each discount threshold", () => {
    expect(raiseBreakdown(P, 2n, 110n, 100n)).toMatchObject({ bidderDiscountBps: 125n, distanceDiscountBps: 250n, raiseBps: 625n });
    expect(raiseBreakdown(P, 1n, 111n, 100n)).toMatchObject({ distance: 11n, distanceDiscountBps: 125n, raiseBps: 875n });
    expect(raiseBreakdown(P, 1n, 50n, 100n)).toMatchObject({ distance: 50n, distanceDiscountBps: 125n });
    expect(raiseBreakdown(P, 1n, 49n, 100n)).toMatchObject({ distance: 51n, distanceDiscountBps: 0n });
    expect(raiseBreakdown(P, 3n, 100n, null)).toMatchObject({ distance: null, distanceDiscountBps: 0n, raiseBps: 750n });
  });

  it("first bid is minBid; later bids round up", () => {
    expect(minNextBid(P, null, 100n, 100n)).toEqual({ min: 1_000_000n, breakdown: null });
    // 1.000001 × 1.05 = 1.05000105 → ceil to 1.050002 micro-precision
    expect(minNextBid(P, slot(1_000_001n, 3n), 100n, 100n).min).toBe(1_050_002n);
    expect(minNextBid(P, slot(10_000_000n, 1n), 100n, 500n).min).toBe(11_000_000n);
  });
});

describe("lock cost (spec 4.3)", () => {
  it("L = ceil(1.2 × top), F = ceil(5% × L)", () => {
    expect(lockCost(P, 10_000_000n)).toEqual({ lockBid: 12_000_000n, fee: 600_000n, total: 12_600_000n });
    expect(lockCost(P, 1_000_001n)).toEqual({ lockBid: 1_200_002n, fee: 60_001n, total: 1_260_003n });
  });
});

describe("rent", () => {
  it("splits the pool with a floor take", () => {
    expect(poolOf(P, 100_000_005n)).toEqual({ take: 10_000_000n, pool: 90_000_005n });
  });

  it("projects the pending interval only for the band at the last checkpoint, capped at maxGap", () => {
    const p = 30n;
    const T = periodStart(P, p);
    const obs = { time: T + 100n, price: 1n, band: 7n };
    expect(pendingMillis(P, p, 7n, obs, (T + 110n) * 1000n)).toBe(10_000n);
    expect(pendingMillis(P, p, 8n, obs, (T + 110n) * 1000n)).toBe(0n);
    expect(pendingMillis(P, p, 7n, obs, (T + 1000n) * 1000n)).toBe(60_000n);
    // clipped to the end of the period
    const late = { time: T + 3590n, price: 1n, band: 7n };
    expect(pendingMillis(P, p, 7n, late, (T + 3650n) * 1000n)).toBe(10_000n);
  });

  it("rentView floors credited and projected rent", () => {
    const p = 30n;
    const T = periodStart(P, p);
    const view = rentView(
      P,
      { sumTop: 100_000_000n, settled: false, pool: 0n },
      { p, i: 7n, secs: 1800n },
      { time: T + 1800n, price: 1n, band: 7n },
      (T + 1830n) * 1000n,
    );
    expect(view.pool).toBe(90_000_000n);
    expect(view.credited).toBe(45_000_000n);
    expect(view.projected).toBe(45_750_000n);
    expect(view.earningNow).toBe(true);
  });

  it("covered once a checkpoint lands at or after the period end", () => {
    const end = periodStart(P, 31n);
    expect(isCovered(P, 30n, null)).toBe(false);
    expect(isCovered(P, 30n, { time: end - 1n, price: 1n, band: 0n })).toBe(false);
    expect(isCovered(P, 30n, { time: end, price: 1n, band: 0n })).toBe(true);
  });
});
