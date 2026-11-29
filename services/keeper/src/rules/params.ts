// Loads rulebook/params/<deployment>.json into bigint values.
//
// The shape mirrors `Params` in packages/engine/src/types.ts, plus the oracle block the keeper
// needs. This is a local copy: once @priceland/engine ships a built package with a params loader,
// import `Params` and the loader from there and delete this file.

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export interface BandParams {
  p0: bigint;
  r: bigint;
  scale: bigint;
  bandCount: bigint;
}

export interface RaiseParams {
  maxRaiseBps: bigint;
  bidderDiscountBps: { count: bigint; bps: bigint }[];
  distanceDiscountBps: { maxDistance: bigint; bps: bigint }[];
}

/** Same fields and meaning as engine `Params` (rulebook/CONTRACT.md). */
export interface Params {
  genesis: bigint;
  periodLen: bigint;
  openAheadPeriods: bigint;
  lockWindowSecs: bigint;
  minBid: bigint;
  raise: RaiseParams;
  lockMultiplierBps: bigint;
  lockFeeBps: bigint;
  takeBps: bigint;
  maxGapSecs: bigint;
  maxStalenessSecs: bigint;
  sweepDelaySecs: bigint;
  bands: BandParams;
}

export interface OracleParams {
  kind: string;
  feed: string;
  program: string;
  decimals: number;
}

export interface DeploymentParams {
  rulebook: string;
  deployment: string;
  params: Params;
  oracle: OracleParams;
}

/** rulebook/params/solana-devnet.json, resolved from this module (src/rules or dist/rules). */
export function defaultParamsPath(): string {
  return fileURLToPath(new URL("../../../../rulebook/params/solana-devnet.json", import.meta.url));
}

export async function loadDeploymentParams(path: string = defaultParamsPath()): Promise<DeploymentParams> {
  const text = await readFile(path, "utf8");
  return parseDeploymentParams(JSON.parse(text) as unknown);
}

export function parseDeploymentParams(json: unknown): DeploymentParams {
  const root = obj(json, "params");
  const raise = obj(root.raise, "raise");
  const bands = obj(root.bands, "bands");
  const oracle = obj(root.oracle, "oracle");
  const bidder = obj(raise.bidderDiscountBps, "raise.bidderDiscountBps");
  const distance = raise.distanceDiscountBps;
  if (!Array.isArray(distance)) throw new Error("params: raise.distanceDiscountBps must be an array");

  const params: Params = {
    genesis: big(root.genesis, "genesis"),
    periodLen: big(root.periodLen, "periodLen"),
    openAheadPeriods: big(root.openAheadPeriods, "openAheadPeriods"),
    lockWindowSecs: big(root.lockWindowSecs, "lockWindowSecs"),
    minBid: big(root.minBid, "minBid"),
    raise: {
      maxRaiseBps: big(raise.maxRaiseBps, "raise.maxRaiseBps"),
      bidderDiscountBps: Object.entries(bidder)
        .map(([count, bps]) => ({ count: big(count, "bidder count"), bps: big(bps, "bidder bps") }))
        .sort((a, b) => (a.count < b.count ? -1 : a.count > b.count ? 1 : 0)),
      distanceDiscountBps: distance.map((d, k) => {
        const e = obj(d, `raise.distanceDiscountBps[${k}]`);
        return { maxDistance: big(e.maxDistance, "maxDistance"), bps: big(e.bps, "bps") };
      }),
    },
    lockMultiplierBps: big(root.lockMultiplierBps, "lockMultiplierBps"),
    lockFeeBps: big(root.lockFeeBps, "lockFeeBps"),
    takeBps: big(root.takeBps, "takeBps"),
    maxGapSecs: big(root.maxGapSecs, "maxGapSecs"),
    maxStalenessSecs: big(root.maxStalenessSecs, "maxStalenessSecs"),
    sweepDelaySecs: big(root.sweepDelaySecs, "sweepDelaySecs"),
    bands: {
      p0: big(bands.p0, "bands.p0"),
      r: big(bands.r, "bands.r"),
      scale: big(bands.scale, "bands.scale"),
      bandCount: big(bands.bandCount, "bands.bandCount"),
    },
  };
  if (params.periodLen <= 0n) throw new Error("params: periodLen must be positive");
  if (params.maxGapSecs >= params.periodLen) throw new Error("params: maxGapSecs must be < periodLen");

  return {
    rulebook: str(root.rulebook, "rulebook"),
    deployment: str(root.deployment, "deployment"),
    params,
    oracle: {
      kind: str(oracle.kind, "oracle.kind"),
      feed: str(oracle.feed, "oracle.feed"),
      program: str(oracle.program, "oracle.program"),
      decimals: Number(oracle.decimals),
    },
  };
}

function obj(v: unknown, name: string): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error(`params: ${name} must be an object`);
  return v as Record<string, unknown>;
}

function str(v: unknown, name: string): string {
  if (typeof v !== "string") throw new Error(`params: ${name} must be a string`);
  return v;
}

function big(v: unknown, name: string): bigint {
  if (typeof v !== "string" || !/^\d+$/.test(v)) throw new Error(`params: ${name} must be a decimal integer string`);
  return BigInt(v);
}
