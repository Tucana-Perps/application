// Read-only rule helpers the UI needs for previews: time windows, minimum raise, lock cost and
// projected rent. Every formula comes from @priceland/engine (the executable rulebook); this file
// only shapes the results for display (phases, breakdowns, millisecond rent ticking).

import {
  bidderDiscountBps,
  distanceDiscountBps,
  lockAmounts,
  lockWindowStart,
  minNextBidFor,
  openWindowStart,
  periodEnd,
  periodOf,
  periodStart,
  raiseBpsFor,
  rentFor,
  settlementOf,
  type LastObs,
  type LockAmounts,
  type Params,
  type Period,
  type Slot,
} from "@priceland/engine";

export { lockWindowStart, periodEnd, periodOf, periodStart };

// ---------- time (spec 3.4, 4.1) ----------

/** First second a bid on period p is accepted: T(p) − openAheadPeriods × periodLen (engine `openWindowStart`). */
export const auctionOpensAt = (params: Params, p: bigint): bigint => openWindowStart(params, p);

export type SlotPhase =
  | "not-open" // auction has not opened yet
  | "open" // bids accepted
  | "lock-window" // bids and locks accepted
  | "locked" // auction ended early by a lock (before T(p))
  | "live" // the period is running: rent accrues
  | "ended"; // the period is over: claims

export function slotPhase(params: Params, p: bigint, slot: Pick<Slot, "locked"> | null, now: bigint): SlotPhase {
  const start = periodStart(params, p);
  if (now >= periodEnd(params, p)) return "ended";
  if (now >= start) return "live";
  if (slot?.locked) return "locked";
  if (now < openWindowStart(params, p)) return "not-open";
  if (now >= lockWindowStart(params, p)) return "lock-window";
  return "open";
}

export const isBiddable = (phase: SlotPhase) => phase === "open" || phase === "lock-window";

// ---------- auction (spec 4.2, 4.3) ----------

export interface RaiseBreakdown {
  maxRaiseBps: bigint;
  bidderCount: bigint;
  bidderDiscountBps: bigint;
  /** abs(i − lastObs.band), or null when there is no checkpoint yet. */
  distance: bigint | null;
  distanceDiscountBps: bigint;
  raiseBps: bigint;
}

const obsAt = (band: bigint | null): LastObs | null => (band === null ? null : { time: 0n, price: 0n, band });

/** raiseBps = maxRaiseBps − bidderDiscount(bidderCount before this bid) − distanceDiscount(d). */
export function raiseBreakdown(params: Params, bidderCount: bigint, i: bigint, lastBand: bigint | null): RaiseBreakdown {
  const distance = lastBand === null ? null : i > lastBand ? i - lastBand : lastBand - i;
  return {
    maxRaiseBps: params.raise.maxRaiseBps,
    bidderCount,
    bidderDiscountBps: bidderDiscountBps(params.raise, bidderCount),
    distance,
    distanceDiscountBps: distanceDiscountBps(params.raise, distance),
    raiseBps: raiseBpsFor(params, bidderCount, i, obsAt(lastBand)),
  };
}

export interface MinBid {
  /** The smallest amount the program accepts now. */
  min: bigint;
  /** null for a first bid (the minimum is params.minBid). */
  breakdown: RaiseBreakdown | null;
}

/** No top bid: minBid. Otherwise ceil(top × (10000 + raiseBps) / 10000) (engine `minNextBidFor`). */
export function minNextBid(
  params: Params,
  slot: Pick<Slot, "i" | "topBid" | "topBidder" | "bidderCount"> | null,
  i: bigint,
  lastBand: bigint | null,
): MinBid {
  if (!slot || slot.topBidder === null) return { min: params.minBid, breakdown: null };
  const full: Slot = { p: 0n, bidders: [], locked: false, secs: 0n, claimed: false, ...slot };
  return {
    min: minNextBidFor(params, full, i, obsAt(lastBand)),
    breakdown: raiseBreakdown(params, slot.bidderCount, i, lastBand),
  };
}

/** L (becomes the winning bid), F (to the treasury, never to the pool) and L + F. */
export type LockCost = LockAmounts;

export function lockCost(params: Params, top: bigint): LockCost {
  return lockAmounts(params, top);
}

// ---------- rent (spec 5) ----------

export interface PoolSplit {
  take: bigint;
  pool: bigint;
}

/** take = floor(sumTop × takeBps / 10000); pool = sumTop − take (engine `settlementOf`). */
export function poolOf(params: Params, sumTop: bigint): PoolSplit {
  const { take, pool } = settlementOf(params, { ...EMPTY_PERIOD, sumTop });
  return { take, pool };
}

const EMPTY_PERIOD: Period = {
  p: 0n,
  sumTop: 0n,
  ownedSecs: 0n,
  unownedSecs: 0n,
  bidSlotCount: 0n,
  claimedCount: 0n,
  claimedTotal: 0n,
  settled: false,
  pool: 0n,
  entitlement: 0n,
  swept: false,
};

/** A checkpoint at or after the end of period p exists, so p can settle (engine `isCovered`). */
export function isCovered(params: Params, p: bigint, lastObs: LastObs | null): boolean {
  return lastObs !== null && lastObs.time >= periodEnd(params, p);
}

/**
 * Seconds the next checkpoint will credit to band i in period p, assuming it lands at `now`:
 * the interval [lastObs.time, now) goes to lastObs.band, capped at maxGapSecs and clipped to p.
 * Fractional seconds are allowed (nowMs) so the UI can tick smoothly. Display only: the engine's
 * `projectedRent` is the whole-second version.
 */
export function pendingMillis(params: Params, p: bigint, i: bigint, lastObs: LastObs | null, nowMs: bigint): bigint {
  if (!lastObs || lastObs.band !== i) return 0n;
  const fromMs = lastObs.time * 1000n;
  const capMs = fromMs + params.maxGapSecs * 1000n;
  const lo = fromMs > periodStart(params, p) * 1000n ? fromMs : periodStart(params, p) * 1000n;
  let hi = nowMs < capMs ? nowMs : capMs;
  const endMs = periodEnd(params, p) * 1000n;
  if (hi > endMs) hi = endMs;
  return hi > lo ? hi - lo : 0n;
}

export interface RentView {
  /** Rent already credited by checkpoints: floor(pool × secs / periodLen). */
  credited: bigint;
  /** credited plus the pending interval since the last checkpoint (display only). */
  projected: bigint;
  /** Whether price currently sits in this band (per the last checkpoint). */
  earningNow: boolean;
  /** pool per period: what a full period in this band would earn. */
  pool: bigint;
}

export function rentView(
  params: Params,
  period: Pick<Period, "sumTop" | "settled" | "pool">,
  slot: Pick<Slot, "p" | "i" | "secs">,
  lastObs: LastObs | null,
  nowMs: bigint,
): RentView {
  const pool = period.settled ? period.pool : poolOf(params, period.sumTop).pool;
  const credited = rentFor(params, pool, slot.secs);
  const pending = pendingMillis(params, slot.p, slot.i, lastObs, nowMs);
  const projected = (pool * (slot.secs * 1000n + pending)) / (params.periodLen * 1000n);
  const inPeriod = nowMs >= periodStart(params, slot.p) * 1000n && nowMs < periodEnd(params, slot.p) * 1000n;
  return { credited, projected, earningNow: inPeriod && lastObs?.band === slot.i, pool };
}
