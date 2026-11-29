// Band math, exactly as rulebook/CONTRACT.md "Bands" (spec 3.3).
//
// Local copy: @priceland/engine will own this. When it ships, replace these functions with the
// engine's exports so the keeper, the web app and the vectors share one implementation.

import type { BandParams } from "./params.js";

/** pow(i): exponentiation by squaring in S-scaled fixed point, flooring after every product. */
export function bandPow(bands: BandParams, i: bigint): bigint {
  if (i < 0n) throw new RangeError("band index must be non-negative");
  const S = bands.scale;
  let result = S;
  let base = bands.r;
  let e = i;
  while (e > 0n) {
    if ((e & 1n) === 1n) result = (result * base) / S;
    e >>= 1n;
    // The final squaring after the last bit is skipped; it does not affect the result.
    if (e > 0n) base = (base * base) / S;
  }
  return result;
}

/** lower(i) = floor(P0 × pow(i) / S). Defined for i in [0, bandCount] (lower(bandCount) is the cap). */
export function bandLower(bands: BandParams, i: bigint): bigint {
  return (bands.p0 * bandPow(bands, i)) / bands.scale;
}

const tables = new WeakMap<BandParams, bigint[]>();

/** lower(0) … lower(bandCount), cached per params object. */
export function lowerTable(bands: BandParams): bigint[] {
  let table = tables.get(bands);
  if (!table) {
    const n = Number(bands.bandCount);
    table = new Array<bigint>(n + 1);
    for (let i = 0; i <= n; i++) table[i] = bandLower(bands, BigInt(i));
    tables.set(bands, table);
  }
  return table;
}

/**
 * band(price): the largest i in [0, bandCount) with lower(i) ≤ price, or null when undefined
 * (price < lower(0) or price ≥ lower(bandCount)), which the program reports as PriceOutOfRange.
 */
export function bandOf(bands: BandParams, price: bigint): bigint | null {
  const table = lowerTable(bands);
  const n = Number(bands.bandCount);
  const first = table[0];
  const cap = table[n];
  if (first === undefined || cap === undefined) return null;
  if (price < first || price >= cap) return null;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((table[mid] as bigint) <= price) lo = mid;
    else hi = mid - 1;
  }
  return BigInt(lo);
}
