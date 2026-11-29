// Periods and auction windows (spec 3.4, 4.1; CONTRACT "Conventions").
// Window comparisons are evaluated exactly on integers: a window start that would be negative
// (T(p) smaller than the look-back) simply admits every non-negative `now`.
import { addU64, minBig, mulU64 } from "./math.js";
import type { Params } from "./types.js";

/** T(p) = genesis + p × periodLen. MathOverflow if it does not fit u64. */
export function periodStart(params: Params, p: bigint): bigint {
  return addU64(params.genesis, mulU64(p, params.periodLen));
}

/** T(p) + periodLen, the end of period p (exclusive). */
export function periodEnd(params: Params, p: bigint): bigint {
  return addU64(periodStart(params, p), params.periodLen);
}

/** period(t) = floor((t − genesis) / periodLen), or null for t < genesis (undefined in the contract). */
export function periodOf(params: Params, t: bigint): bigint | null {
  if (t < params.genesis) return null;
  return (t - params.genesis) / params.periodLen;
}

/** T(p) − openAheadPeriods × periodLen: the earliest time to open, or bid on, period p. May be negative. */
export function openWindowStart(params: Params, p: bigint): bigint {
  return periodStart(params, p) - mulU64(params.openAheadPeriods, params.periodLen);
}

/** T(p) − lockWindowSecs: the start of the lock window. May be negative. */
export function lockWindowStart(params: Params, p: bigint): bigint {
  return periodStart(params, p) - params.lockWindowSecs;
}

/** OpenPeriod's window: T(p) − openAhead × periodLen ≤ now < T(p) + periodLen. */
export function inOpenWindow(params: Params, p: bigint, now: bigint): boolean {
  return openWindowStart(params, p) <= now && now < periodEnd(params, p);
}

/** Whether bids on period p are still accepted at `now` (now < T(p)). Ignores the open window. */
export function auctionOpen(params: Params, p: bigint, now: bigint): boolean {
  return now < periodStart(params, p);
}

/** Lock window: T(p) − lockWindowSecs ≤ now < T(p). */
export function inLockWindow(params: Params, p: bigint, now: bigint): boolean {
  return lockWindowStart(params, p) <= now && now < periodStart(params, p);
}

/** One piece of a credited interval. `p` is null for time before genesis (no period exists). */
export interface CreditPiece {
  p: bigint | null;
  start: bigint;
  secs: bigint;
}

/**
 * The credited part of the interval [from, to): its first maxGapSecs seconds, split at period
 * boundaries (CONTRACT "Checkpoint"). Time before genesis forms its own piece with p = null.
 * Returns the pieces in time order; their secs add up to min(to − from, maxGapSecs).
 */
export function creditPieces(params: Params, from: bigint, to: bigint): CreditPiece[] {
  if (to <= from) return [];
  const credited = minBig(to - from, params.maxGapSecs);
  const end = from + credited;
  const pieces: CreditPiece[] = [];
  let t = from;
  while (t < end) {
    if (t < params.genesis) {
      const next = minBig(end, params.genesis);
      pieces.push({ p: null, start: t, secs: next - t });
      t = next;
      continue;
    }
    const q = (t - params.genesis) / params.periodLen;
    const boundary = params.genesis + (q + 1n) * params.periodLen;
    const next = minBig(end, boundary);
    pieces.push({ p: q, start: t, secs: next - t });
    t = next;
  }
  return pieces;
}
