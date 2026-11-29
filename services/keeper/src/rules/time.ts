// Period clock from rulebook/CONTRACT.md "Conventions".
// Local copy: @priceland/engine will own this; replace with its exports when it ships.

import type { Params } from "./params.js";

/** Largest p in the u32 seed space ("period", p: u32). */
export const MAX_PERIOD = 0xffff_ffffn;

/** floor(a / b) for b > 0 (bigint `/` truncates toward zero). */
export function floorDiv(a: bigint, b: bigint): bigint {
  const q = a / b;
  return a % b !== 0n && a < 0n ? q - 1n : q;
}

/** T(p) = genesis + p × periodLen */
export function periodStart(params: Pick<Params, "genesis" | "periodLen">, p: bigint): bigint {
  return params.genesis + p * params.periodLen;
}

/** period(t) = floor((t − genesis) / periodLen), defined only for t ≥ genesis. */
export function periodOf(params: Pick<Params, "genesis" | "periodLen">, t: bigint): bigint | null {
  if (t < params.genesis) return null;
  return (t - params.genesis) / params.periodLen;
}

export function minBig(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

export function maxBig(a: bigint, b: bigint): bigint {
  return a > b ? a : b;
}
