// Parameters: parsing rulebook/params/*.json (decimal strings) into Params, and back.
import { EngineError } from "./errors.js";
import { BPS, isU64 } from "./math.js";
import type { Params } from "./types.js";

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type JsonObject = { [k: string]: Json };

const DECIMAL = /^-?[0-9]+$/;

/** Parses a decimal string (or a safe JSON integer, or a bigint) into a bigint. */
export function parseBig(v: unknown, path = "value"): bigint {
  if (typeof v === "bigint") return v;
  if (typeof v === "string" && DECIMAL.test(v)) return BigInt(v);
  if (typeof v === "number" && Number.isSafeInteger(v)) return BigInt(v);
  throw new EngineError("BadInput", `${path}: expected an integer as a decimal string, got ${JSON.stringify(v)}`);
}

function isObject(v: unknown): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function field(o: JsonObject, key: string, path: string): Json {
  const v = o[key];
  if (v === undefined) throw new EngineError("BadParams", `${path}.${key} is missing`);
  return v;
}

function big(o: JsonObject, key: string, path: string): bigint {
  return parseBig(field(o, key, path), `${path}.${key}`);
}

function obj(o: JsonObject, key: string, path: string): JsonObject {
  const v = field(o, key, path);
  if (!isObject(v)) throw new EngineError("BadParams", `${path}.${key} must be an object`);
  return v;
}

/**
 * Deep-merges `overrides` into `base` (JSON values): objects merge key by key, anything else
 * (arrays included) replaces. Neither input is modified.
 */
export function mergeJson(base: Json, overrides: Json | undefined): Json {
  if (overrides === undefined) return base;
  if (isObject(base) && isObject(overrides)) {
    const out: JsonObject = { ...base };
    for (const [k, v] of Object.entries(overrides)) out[k] = mergeJson(base[k] ?? null, v);
    return out;
  }
  return overrides;
}

/**
 * Parses a params object in the rulebook/params JSON shape. `raise.bidderDiscountBps` may be the
 * file's `{ "2": "125", "3": "250" }` map or an array of `{ count, bps }`. Extra keys (oracle, usdc,
 * deployment, athBandSeed …) are ignored.
 */
export function parseParams(json: unknown): Params {
  if (!isObject(json)) throw new EngineError("BadParams", "params must be an object");
  const p = "params";
  const raise = obj(json, "raise", p);
  const bdRaw = field(raise, "bidderDiscountBps", `${p}.raise`);
  let bidderDiscountBps: { count: bigint; bps: bigint }[];
  if (Array.isArray(bdRaw)) {
    bidderDiscountBps = bdRaw.map((e, k) => {
      if (!isObject(e)) throw new EngineError("BadParams", `${p}.raise.bidderDiscountBps[${k}] must be an object`);
      return { count: big(e, "count", `${p}.raise.bidderDiscountBps[${k}]`), bps: big(e, "bps", `${p}.raise.bidderDiscountBps[${k}]`) };
    });
  } else if (isObject(bdRaw)) {
    bidderDiscountBps = Object.entries(bdRaw).map(([count, bps]) => ({
      count: parseBig(count, `${p}.raise.bidderDiscountBps key`),
      bps: parseBig(bps, `${p}.raise.bidderDiscountBps.${count}`),
    }));
  } else {
    throw new EngineError("BadParams", `${p}.raise.bidderDiscountBps must be an object or array`);
  }
  bidderDiscountBps.sort((a, b) => (a.count < b.count ? -1 : a.count > b.count ? 1 : 0));
  const ddRaw = field(raise, "distanceDiscountBps", `${p}.raise`);
  if (!Array.isArray(ddRaw)) throw new EngineError("BadParams", `${p}.raise.distanceDiscountBps must be an array`);
  const distanceDiscountBps = ddRaw.map((e, k) => {
    if (!isObject(e)) throw new EngineError("BadParams", `${p}.raise.distanceDiscountBps[${k}] must be an object`);
    const at = `${p}.raise.distanceDiscountBps[${k}]`;
    return { maxDistance: big(e, "maxDistance", at), bps: big(e, "bps", at) };
  });
  const bands = obj(json, "bands", p);
  const params: Params = {
    genesis: big(json, "genesis", p),
    periodLen: big(json, "periodLen", p),
    openAheadPeriods: big(json, "openAheadPeriods", p),
    lockWindowSecs: big(json, "lockWindowSecs", p),
    minBid: big(json, "minBid", p),
    raise: { maxRaiseBps: big(raise, "maxRaiseBps", `${p}.raise`), bidderDiscountBps, distanceDiscountBps },
    lockMultiplierBps: big(json, "lockMultiplierBps", p),
    lockFeeBps: big(json, "lockFeeBps", p),
    takeBps: big(json, "takeBps", p),
    maxGapSecs: big(json, "maxGapSecs", p),
    maxStalenessSecs: big(json, "maxStalenessSecs", p),
    sweepDelaySecs: big(json, "sweepDelaySecs", p),
    bands: {
      p0: big(bands, "p0", `${p}.bands`),
      r: big(bands, "r", `${p}.bands`),
      scale: big(bands, "scale", `${p}.bands`),
      bandCount: big(bands, "bandCount", `${p}.bands`),
    },
  };
  validateParams(params);
  return params;
}

/** The inverse of parseParams, in the rulebook/params JSON shape (decimal strings). */
export function paramsToJson(params: Params): JsonObject {
  const bd: JsonObject = {};
  for (const e of params.raise.bidderDiscountBps) bd[`${e.count}`] = `${e.bps}`;
  return {
    genesis: `${params.genesis}`,
    periodLen: `${params.periodLen}`,
    openAheadPeriods: `${params.openAheadPeriods}`,
    lockWindowSecs: `${params.lockWindowSecs}`,
    minBid: `${params.minBid}`,
    raise: {
      maxRaiseBps: `${params.raise.maxRaiseBps}`,
      bidderDiscountBps: bd,
      distanceDiscountBps: params.raise.distanceDiscountBps.map((e) => ({ maxDistance: `${e.maxDistance}`, bps: `${e.bps}` })),
    },
    lockMultiplierBps: `${params.lockMultiplierBps}`,
    lockFeeBps: `${params.lockFeeBps}`,
    takeBps: `${params.takeBps}`,
    maxGapSecs: `${params.maxGapSecs}`,
    maxStalenessSecs: `${params.maxStalenessSecs}`,
    sweepDelaySecs: `${params.sweepDelaySecs}`,
    bands: {
      p0: `${params.bands.p0}`,
      r: `${params.bands.r}`,
      scale: `${params.bands.scale}`,
      bandCount: `${params.bands.bandCount}`,
    },
  };
}

/**
 * Structural checks only (the contract sets no rules on params): every value fits u64,
 * periodLen, scale and bandCount are positive, and takeBps ≤ 10_000. Throws EngineError("BadParams").
 */
export function validateParams(params: Params): void {
  const values: [string, bigint][] = [
    ["genesis", params.genesis],
    ["periodLen", params.periodLen],
    ["openAheadPeriods", params.openAheadPeriods],
    ["lockWindowSecs", params.lockWindowSecs],
    ["minBid", params.minBid],
    ["raise.maxRaiseBps", params.raise.maxRaiseBps],
    ["lockMultiplierBps", params.lockMultiplierBps],
    ["lockFeeBps", params.lockFeeBps],
    ["takeBps", params.takeBps],
    ["maxGapSecs", params.maxGapSecs],
    ["maxStalenessSecs", params.maxStalenessSecs],
    ["sweepDelaySecs", params.sweepDelaySecs],
    ["bands.p0", params.bands.p0],
    ["bands.r", params.bands.r],
    ["bands.scale", params.bands.scale],
    ["bands.bandCount", params.bands.bandCount],
    ...params.raise.bidderDiscountBps.flatMap((e, k): [string, bigint][] => [
      [`raise.bidderDiscountBps[${k}].count`, e.count],
      [`raise.bidderDiscountBps[${k}].bps`, e.bps],
    ]),
    ...params.raise.distanceDiscountBps.flatMap((e, k): [string, bigint][] => [
      [`raise.distanceDiscountBps[${k}].maxDistance`, e.maxDistance],
      [`raise.distanceDiscountBps[${k}].bps`, e.bps],
    ]),
  ];
  for (const [name, v] of values) {
    if (!isU64(v)) throw new EngineError("BadParams", `params.${name} = ${v} does not fit u64`);
  }
  if (params.periodLen === 0n) throw new EngineError("BadParams", "params.periodLen must be positive");
  if (params.bands.scale === 0n) throw new EngineError("BadParams", "params.bands.scale must be positive");
  if (params.bands.bandCount === 0n) throw new EngineError("BadParams", "params.bands.bandCount must be positive");
  if (params.takeBps > BPS) throw new EngineError("BadParams", "params.takeBps must be at most 10000");
}

/** A deep copy of params, so state never aliases caller-owned objects. */
export function copyParams(params: Params): Params {
  return {
    ...params,
    raise: {
      maxRaiseBps: params.raise.maxRaiseBps,
      bidderDiscountBps: params.raise.bidderDiscountBps.map((e) => ({ ...e })),
      distanceDiscountBps: params.raise.distanceDiscountBps.map((e) => ({ ...e })),
    },
    bands: { ...params.bands },
  };
}
