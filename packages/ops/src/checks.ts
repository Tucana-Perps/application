// Pure checks shared by the on-chain tools (unit tested).
import type { Address } from "@solana/kit";
import type { Config } from "@priceland/client-solana";
import type { Params } from "@priceland/engine";

export interface ExpectedConfig {
  admin: Address;
  mint: Address;
  oracleFeed: string;
  rulebookVersion: string;
  params: Params;
}

/** Differences between an on-chain Config and what this deploy expects. Empty when they agree. */
export function configMismatches(cfg: Config, want: ExpectedConfig): string[] {
  const out: string[] = [];
  if (cfg.admin !== want.admin) out.push(`admin ${cfg.admin} != ${want.admin}`);
  if (cfg.usdcMint !== want.mint) out.push(`usdcMint ${cfg.usdcMint} != ${want.mint}`);
  if (cfg.oracleFeed !== want.oracleFeed) out.push(`oracleFeed ${cfg.oracleFeed} != ${want.oracleFeed}`);
  if (cfg.rulebookVersion !== want.rulebookVersion) out.push(`rulebookVersion ${cfg.rulebookVersion} != ${want.rulebookVersion}`);
  out.push(...paramsMismatches(cfg.params, want.params));
  return out;
}

/** Compares the scalar params and band params of an on-chain Config with the rulebook's. */
export function paramsMismatches(p: Config["params"], w: Params): string[] {
  const pairs: Array<[string, bigint, bigint]> = [
    ["genesis", p.genesis, w.genesis],
    ["periodLen", p.periodLen, w.periodLen],
    ["openAheadPeriods", p.openAheadPeriods, w.openAheadPeriods],
    ["lockWindowSecs", p.lockWindowSecs, w.lockWindowSecs],
    ["minBid", p.minBid, w.minBid],
    ["lockMultiplierBps", p.lockMultiplierBps, w.lockMultiplierBps],
    ["lockFeeBps", p.lockFeeBps, w.lockFeeBps],
    ["takeBps", p.takeBps, w.takeBps],
    ["maxGapSecs", p.maxGapSecs, w.maxGapSecs],
    ["maxStalenessSecs", p.maxStalenessSecs, w.maxStalenessSecs],
    ["sweepDelaySecs", p.sweepDelaySecs, w.sweepDelaySecs],
    ["bands.p0", p.bands.p0, w.bands.p0],
    ["bands.r", p.bands.r, w.bands.r],
    ["bands.scale", p.bands.scale, w.bands.scale],
    ["bands.bandCount", p.bands.bandCount, w.bands.bandCount],
  ];
  const out: string[] = [];
  for (const [k, a, b] of pairs) if (BigInt(a) !== b) out.push(`params.${k} ${a} != ${b}`);
  return out;
}

export interface WindowParams {
  genesis: bigint;
  periodLen: bigint;
  openAheadPeriods: bigint;
}

const U32_MAX = 0xffff_ffffn;

/**
 * Every period p that public_open_period accepts at `now`:
 * T(p) − openAhead × periodLen ≤ now < T(p) + periodLen, with T(p) = genesis + p × periodLen.
 * Ascending. Empty before the first window opens.
 */
export function openablePeriods(w: WindowParams, now: bigint): bigint[] {
  if (w.periodLen <= 0n) throw new Error("periodLen must be positive");
  // now < T(p) + len  <=>  p > (now - genesis - len) / len  <=>  p >= floor((now - genesis) / len)  (for now >= genesis)
  const rel = now - w.genesis;
  const first = rel >= 0n ? rel / w.periodLen : 0n;
  // T(p) - ahead*len <= now  <=>  p * len <= rel + ahead*len  <=>  p <= floor((rel + ahead*len) / len)
  const top = rel + w.openAheadPeriods * w.periodLen;
  if (top < 0n) return [];
  let last = top / w.periodLen;
  if (last > U32_MAX) last = U32_MAX;
  const out: bigint[] = [];
  for (let p = first; p <= last; p++) out.push(p);
  return out;
}

export function chunk<T>(xs: readonly T[], n: number): T[][] {
  if (!Number.isInteger(n) || n < 1) throw new Error("chunk size must be a positive integer");
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}
