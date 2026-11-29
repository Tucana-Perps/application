// Band math for display, exactly as rulebook/CONTRACT.md "Bands" (spec 3.3).
//
// TEMPORARY: @priceland/engine owns this rule (`bands` module: pow1001, lower, band). Once the
// engine exports it, replace this file with a re-export from "@priceland/engine" and keep the
// tests as a cross-check. Integer math only: no floats anywhere in here.

import type { BandParams } from "@priceland/engine";

/** Defaults from rulebook/params/solana-devnet.json; every function also takes explicit params. */
export const DEFAULT_BANDS: BandParams = {
  p0: 100_000_000_000n, // $1,000 in 1e-8 USD
  r: 1_001_000_000_000_000_000n, // 1.001 × S
  scale: 1_000_000_000_000_000_000n, // S = 1e18
  bandCount: 9216n,
};

/**
 * R^i in fixed point with scale S, by exponentiation by squaring:
 * result = S, base = R; for each bit of i from the least significant, if set
 * result = floor(result × base / S); then base = floor(base × base / S).
 * The final squaring is skipped (it does not affect the result).
 */
export function pow(i: bigint, params: BandParams = DEFAULT_BANDS): bigint {
  if (i < 0n) throw new RangeError("pow: negative exponent");
  const { scale, r } = params;
  let result = scale;
  let base = r;
  let e = i;
  while (e > 0n) {
    if (e & 1n) result = (result * base) / scale;
    e >>= 1n;
    if (e > 0n) base = (base * base) / scale;
  }
  return result;
}

// lower(i) is pure and called for every visible row on every render, so cache it per params object.
const lowerCache = new WeakMap<BandParams, Map<bigint, bigint>>();

/** lower(i) = floor(P0 × pow(i) / S). Valid for 0 ≤ i ≤ bandCount (lower(bandCount) is the top edge). */
export function lower(i: bigint, params: BandParams = DEFAULT_BANDS): bigint {
  if (i < 0n || i > params.bandCount) throw new RangeError(`lower: band ${i} out of range`);
  let cache = lowerCache.get(params);
  if (!cache) {
    cache = new Map();
    lowerCache.set(params, cache);
  }
  const hit = cache.get(i);
  if (hit !== undefined) return hit;
  const value = (params.p0 * pow(i, params)) / params.scale;
  cache.set(i, value);
  return value;
}

/** Upper edge of band i (exclusive): lower(i + 1). */
export function upper(i: bigint, params: BandParams = DEFAULT_BANDS): bigint {
  return lower(i + 1n, params);
}

/**
 * band(price) is the largest i in [0, bandCount) with lower(i) ≤ price, by binary search.
 * Returns null (undefined in the contract) if price < lower(0) or price ≥ lower(bandCount).
 */
export function band(price: bigint, params: BandParams = DEFAULT_BANDS): bigint | null {
  if (price < lower(0n, params) || price >= lower(params.bandCount, params)) return null;
  let lo = 0n;
  let hi = params.bandCount - 1n;
  while (lo < hi) {
    const mid = (lo + hi + 1n) / 2n;
    if (lower(mid, params) <= price) lo = mid;
    else hi = mid - 1n;
  }
  return lo;
}

/** True if band i is valid ([0, bandCount)). */
export function isValidBand(i: bigint, params: BandParams = DEFAULT_BANDS): boolean {
  return i >= 0n && i < params.bandCount;
}
