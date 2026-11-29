// Band math for display. The rule lives in @priceland/engine (`bands` module, CONTRACT "Bands");
// this file only adapts its argument order (index first, params defaulting to the rulebook bands)
// to how the UI calls it. No band logic is duplicated here.

import { band as engineBand, DEFAULT_BANDS, lowerTable, pow as enginePow, type BandParams } from "@priceland/engine";

export { DEFAULT_BANDS };

/** R^i in fixed point with scale S (engine `pow`). */
export function pow(i: bigint, params: BandParams = DEFAULT_BANDS): bigint {
  if (i < 0n) throw new RangeError("pow: negative exponent");
  return enginePow(params, i);
}

/** lower(i) = floor(P0 × pow(i) / S), for 0 ≤ i ≤ bandCount, from the engine's cached table. */
export function lower(i: bigint, params: BandParams = DEFAULT_BANDS): bigint {
  if (i < 0n || i > params.bandCount) throw new RangeError(`lower: band ${i} out of range`);
  return lowerTable(params)[Number(i)]!;
}

/** Upper edge of band i (exclusive): lower(i + 1). */
export function upper(i: bigint, params: BandParams = DEFAULT_BANDS): bigint {
  return lower(i + 1n, params);
}

/** The band of a price, or null below lower(0) or at/above lower(bandCount) (engine `band`). */
export function band(price: bigint, params: BandParams = DEFAULT_BANDS): bigint | null {
  return engineBand(params, price);
}

/** True if band i is valid ([0, bandCount)). */
export function isValidBand(i: bigint, params: BandParams = DEFAULT_BANDS): boolean {
  return i >= 0n && i < params.bandCount;
}
