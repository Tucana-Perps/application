// Read-only rule helpers the UI needs for previews: time windows, minimum raise, lock cost and
// projected rent. They follow rulebook/CONTRACT.md exactly.
//
// TEMPORARY: these mirror the engine's `time`, `auction` and `views` modules (`minNextBid`,
// `lockCost`, `projectedRent`). When @priceland/engine exports them, switch the imports to the
// engine and delete the duplicated logic here, keeping rules.test.ts as a cross-check.

import type { LastObs, Params, Period, Slot } from "@priceland/engine";

export const BPS = 10_000n;

export const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;

// ---------- time (spec 3.4, 4.1) ----------

/** T(p) = genesis + p × periodLen */
export const periodStart = (params: Params, p: bigint): bigint => params.genesis + p * params.periodLen;
export const periodEnd = (params: Params, p: bigint): bigint => periodStart(params, p) + params.periodLen;

/** period(t) = floor((t − genesis) / periodLen), defined only for t ≥ genesis. */
export function periodOf(params: Params, t: bigint): bigint | null {
  if (t < params.genesis) return null;
  return (t - params.genesis) / params.periodLen;
}

/** First second a bid on period p is accepted: T(p) − openAheadPeriods × periodLen. */
export const auctionOpensAt = (params: Params, p: bigint): bigint =>
  periodStart(params, p) - params.openAheadPeriods * params.periodLen;

/** First second of the lock window: T(p) − lockWindowSecs. */
export const lockWindowStart = (params: Params, p: bigint): bigint => periodStart(params, p) - params.lockWindowSecs;

export type SlotPhase =
  | "not-open" // auction has not opened yet
  | "open" // bids accepted
  | "lock-window" // bids and locks accepted
  | "locked" // auction ended early by a lock (before T(p))
  | "live" // the period is running: rent accrues
  | "ended"; // the period is over: claims

export function slotPhase(params: Params, p: bigint, slot: Pick<Slot, "locked"> | null, now: bigint): SlotPhase {
  const start = periodStart(params, p);
  if (now >= start + params.periodLen) return "ended";
  if (now >= start) return "live";
  if (slot?.locked) return "locked";
  if (now < auctionOpensAt(params, p)) return "not-open";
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

/** raiseBps = maxRaiseBps − bidderDiscount(bidderCount before this bid) − distanceDiscount(d). */
export function raiseBreakdown(params: Params, bidderCount: bigint, i: bigint, lastBand: bigint | null): RaiseBreakdown {
  const { raise } = params;
  let bidderDiscountBps = 0n;
  for (const step of raise.bidderDiscountBps) {
    if (bidderCount >= step.count) bidderDiscountBps = step.bps;
  }
  let distance: bigint | null = null;
  let distanceDiscountBps = 0n;
  if (lastBand !== null) {
    distance = i > lastBand ? i - lastBand : lastBand - i;
    for (const step of raise.distanceDiscountBps) {
      if (distance <= step.maxDistance) {
        distanceDiscountBps = step.bps;
        break;
      }
    }
  }
  return {
    maxRaiseBps: raise.maxRaiseBps,
    bidderCount,
    bidderDiscountBps,
    distance,
    distanceDiscountBps,
    raiseBps: raise.maxRaiseBps - bidderDiscountBps - distanceDiscountBps,
  };
}

export interface MinBid {
  /** The smallest amount the program accepts now. */
  min: bigint;
  /** null for a first bid (the minimum is params.minBid). */
  breakdown: RaiseBreakdown | null;
}

/** No top bid: minBid. Otherwise ceil(top × (10000 + raiseBps) / 10000). */
export function minNextBid(
  params: Params,
  slot: Pick<Slot, "i" | "topBid" | "topBidder" | "bidderCount"> | null,
  i: bigint,
  lastBand: bigint | null,
): MinBid {
  if (!slot || slot.topBidder === null) return { min: params.minBid, breakdown: null };
  const breakdown = raiseBreakdown(params, slot.bidderCount, i, lastBand);
  return { min: ceilDiv(slot.topBid * (BPS + breakdown.raiseBps), BPS), breakdown };
}

export interface LockCost {
  /** L = ceil(top × lockMultiplierBps / 10000): becomes the winning bid. */
  lockBid: bigint;
  /** F = ceil(L × lockFeeBps / 10000): to the treasury, never to the pool. */
  fee: bigint;
  /** L + F, what the locker pays. */
  total: bigint;
}

export function lockCost(params: Params, top: bigint): LockCost {
  const lockBid = ceilDiv(top * params.lockMultiplierBps, BPS);
  const fee = ceilDiv(lockBid * params.lockFeeBps, BPS);
  return { lockBid, fee, total: lockBid + fee };
}

// ---------- rent (spec 5) ----------

export interface PoolSplit {
  take: bigint;
  pool: bigint;
}

/** take = floor(sumTop × takeBps / 10000); pool = sumTop − take. */
export function poolOf(params: Params, sumTop: bigint): PoolSplit {
  const take = (sumTop * params.takeBps) / BPS;
  return { take, pool: sumTop - take };
}

/** A checkpoint at or after the end of period p exists, so p can settle. */
export function isCovered(params: Params, p: bigint, lastObs: LastObs | null): boolean {
  return lastObs !== null && lastObs.time >= periodEnd(params, p);
}

/**
 * Seconds the next checkpoint will credit to band i in period p, assuming it lands at `now`:
 * the interval [lastObs.time, now) goes to lastObs.band, capped at maxGapSecs and clipped to p.
 * Fractional seconds are allowed (nowMs) so the UI can tick smoothly.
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
  const credited = (pool * slot.secs) / params.periodLen;
  const pending = pendingMillis(params, slot.p, slot.i, lastObs, nowMs);
  const projected = (pool * (slot.secs * 1000n + pending)) / (params.periodLen * 1000n);
  const inPeriod = nowMs >= periodStart(params, slot.p) * 1000n && nowMs < periodEnd(params, slot.p) * 1000n;
  return { credited, projected, earningNow: inPeriod && lastObs?.band === slot.i, pool };
}
