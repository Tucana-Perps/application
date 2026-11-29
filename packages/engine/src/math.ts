// Integer math with the chain's limits (spec 3.1, CONTRACT "Conventions").
// Every stored or transferred value must fit u64; intermediate products may use 128 bits
// (256 bits for band fixed point). A value outside u64 fails with MathOverflow, as on-chain.
import { fail } from "./errors.js";

export const U64_MAX = (1n << 64n) - 1n;
export const U128_MAX = (1n << 128n) - 1n;
export const U256_MAX = (1n << 256n) - 1n;
export const BPS = 10_000n;

export function isU64(x: bigint): boolean {
  return x >= 0n && x <= U64_MAX;
}

/** Returns x if it fits u64, else throws MathOverflow. */
export function u64(x: bigint): bigint {
  if (x < 0n || x > U64_MAX) fail("MathOverflow", `${x} does not fit u64`);
  return x;
}

export function addU64(a: bigint, b: bigint): bigint {
  return u64(u64(a) + u64(b));
}

/** a − b, MathOverflow if negative (checked_sub). */
export function subU64(a: bigint, b: bigint): bigint {
  return u64(u64(a) - u64(b));
}

export function mulU64(a: bigint, b: bigint): bigint {
  return u64(u64(a) * u64(b));
}

function checkMulDivArgs(a: bigint, b: bigint, d: bigint, limit: bigint): void {
  if (a < 0n || b < 0n) fail("MathOverflow", "negative operand");
  if (d <= 0n) fail("MathOverflow", "division by zero");
  if (a * b > limit) fail("MathOverflow", "intermediate product overflow");
}

/** floor(a × b / d) with a 128-bit intermediate; the result must fit u64. */
export function mulDivFloor(a: bigint, b: bigint, d: bigint): bigint {
  checkMulDivArgs(a, b, d, U128_MAX);
  return u64((a * b) / d);
}

/** ceil(a × b / d) with a 128-bit intermediate; the result must fit u64. */
export function mulDivCeil(a: bigint, b: bigint, d: bigint): bigint {
  checkMulDivArgs(a, b, d, U128_MAX);
  const n = a * b;
  const q = n / d;
  return u64(n % d === 0n ? q : q + 1n);
}

/** floor(a × b / d) with a 256-bit intermediate and no u64 bound on the result (band fixed point). */
export function mulDivFloor256(a: bigint, b: bigint, d: bigint): bigint {
  checkMulDivArgs(a, b, d, U256_MAX);
  return (a * b) / d;
}

/** floor(x × bps / 10_000) */
export function bpsFloor(x: bigint, bps: bigint): bigint {
  return mulDivFloor(x, bps, BPS);
}

/** ceil(x × bps / 10_000) */
export function bpsCeil(x: bigint, bps: bigint): bigint {
  return mulDivCeil(x, bps, BPS);
}

export function minBig(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

export function maxBig(a: bigint, b: bigint): bigint {
  return a > b ? a : b;
}

export function absDiff(a: bigint, b: bigint): bigint {
  return a > b ? a - b : b - a;
}
