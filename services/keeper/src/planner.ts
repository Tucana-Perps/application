// Pure planning for the two permissionless instructions the keeper sends.
//
// Semantics follow rulebook/CONTRACT.md ("Checkpoint", "OpenPeriod", "Bands"). The band and period
// helpers are local copies (src/rules); @priceland/engine will replace them once it ships, and the
// planner should then call the engine directly.

import type { Address } from "@solana/kit";
import type { PdaCache } from "./pdas.js";
import { bandOf } from "./rules/bands.js";
import type { Params } from "./rules/params.js";
import { floorDiv, MAX_PERIOD, maxBig, minBig, periodStart } from "./rules/time.js";

export interface Observation {
  /** 1e-8 USD */
  price: bigint;
  /** oracle time, Unix seconds */
  time: bigint;
}

/** The previous checkpoint as stored in Config.last_obs. */
export interface PrevCheckpoint {
  time: bigint;
  band: bigint;
  price?: bigint;
}

export interface CreditedPiece {
  /** Period the piece falls in. */
  p: bigint;
  /** [start, end) in Unix seconds. */
  start: bigint;
  end: bigint;
  secs: bigint;
}

/** The rejections the keeper can predict from the observation alone, in CONTRACT check order. */
export type ExpectedRejection = "OracleBadAnswer" | "OracleStale" | "OracleNotNewer" | "PriceOutOfRange";

export interface CheckpointPlan {
  obs: Observation;
  /** band(obs.price), or null when the price is outside the band range. */
  band: bigint | null;
  prev: PrevCheckpoint | null;
  /** Credited part of [prev.time, obs.time), split at period boundaries. At most two pieces. */
  pieces: CreditedPiece[];
  /** Length of [prev.time, obs.time); 0 when there is no previous checkpoint. */
  intervalSecs: bigint;
  creditedSecs: bigint;
  /** Periods the credited interval touches, in order. Their Period PDAs are passed. */
  periods: bigint[];
  /** Slot (q, prev.band) for every touched period q. Their Slot PDAs are passed. */
  slots: { p: bigint; i: bigint }[];
  expectedRejection: ExpectedRejection | null;
}

export interface PlanCheckpointInput {
  params: Params;
  prev: PrevCheckpoint | null;
  obs: Observation;
  /** Chain-clock estimate (Unix seconds). Omit to skip the staleness prediction. */
  now?: bigint;
  /**
   * Slack for the difference between the local clock and the chain clock. Staleness is only
   * predicted when the observation is outside the CONTRACT window by more than this. Default 0.
   */
  clockToleranceSecs?: bigint;
}

/**
 * Credited pieces of the interval [from, to): only the first maxGapSecs seconds count, split at
 * period boundaries. Time before genesis belongs to no period and is dropped.
 */
export function creditedPieces(params: Params, from: bigint, to: bigint): CreditedPiece[] {
  if (to <= from) return [];
  const end = minBig(to, from + params.maxGapSecs);
  let start = maxBig(from, params.genesis);
  const pieces: CreditedPiece[] = [];
  while (start < end) {
    const q = (start - params.genesis) / params.periodLen;
    const pieceEnd = minBig(end, periodStart(params, q + 1n));
    pieces.push({ p: q, start, end: pieceEnd, secs: pieceEnd - start });
    start = pieceEnd;
  }
  return pieces;
}

export function planCheckpoint({ params, prev, obs, now, clockToleranceSecs = 0n }: PlanCheckpointInput): CheckpointPlan {
  const band = obs.price > 0n ? bandOf(params.bands, obs.price) : null;
  const tol = clockToleranceSecs;

  let expectedRejection: ExpectedRejection | null = null;
  if (obs.price <= 0n) expectedRejection = "OracleBadAnswer";
  else if (now !== undefined && (now - obs.time > params.maxStalenessSecs + tol || obs.time > now + tol)) {
    expectedRejection = "OracleStale";
  } else if (prev && obs.time <= prev.time) expectedRejection = "OracleNotNewer";
  else if (band === null) expectedRejection = "PriceOutOfRange";

  const pieces = prev ? creditedPieces(params, prev.time, obs.time) : [];
  const periods = pieces.map((piece) => piece.p);
  return {
    obs,
    band,
    prev,
    pieces,
    intervalSecs: prev && obs.time > prev.time ? obs.time - prev.time : 0n,
    creditedSecs: pieces.reduce((sum, piece) => sum + piece.secs, 0n),
    periods,
    slots: prev ? periods.map((p) => ({ p, i: prev.band })) : [],
    expectedRejection,
  };
}

/**
 * Periods that `public_open_period` accepts right now:
 * T(p) − openAheadPeriods × periodLen ≤ now < T(p) + periodLen, with p in the u32 range.
 */
export function openablePeriods(params: Params, now: bigint): { first: bigint; last: bigint } | null {
  const L = params.periodLen;
  const last = minBig(floorDiv(now - params.genesis + params.openAheadPeriods * L, L), MAX_PERIOD);
  const first = maxBig(0n, floorDiv(now - params.genesis, L));
  return last < first ? null : { first, last };
}

/** Every openable period that is not open yet, in ascending order. */
export function planOpenPeriods(params: Params, now: bigint, isOpen: (p: bigint) => boolean): bigint[] {
  const range = openablePeriods(params, now);
  if (!range) return [];
  const out: bigint[] = [];
  for (let p = range.first; p <= range.last; p++) if (!isOpen(p)) out.push(p);
  return out;
}

export interface CheckpointAccounts {
  config: Address;
  oracle: Address;
  periods: { p: bigint; address: Address }[];
  slots: { p: bigint; i: bigint; address: Address }[];
}

export interface OpenPeriodAccounts {
  config: Address;
  period: Address;
}

export async function deriveCheckpointAccounts(
  pdas: PdaCache,
  oracle: Address,
  plan: CheckpointPlan,
): Promise<CheckpointAccounts> {
  const [config, periods, slots] = await Promise.all([
    pdas.config(),
    Promise.all(plan.periods.map(async (p) => ({ p, address: await pdas.period(p) }))),
    Promise.all(plan.slots.map(async ({ p, i }) => ({ p, i, address: await pdas.slot(p, i) }))),
  ]);
  return { config, oracle, periods, slots };
}

export async function deriveOpenPeriodAccounts(pdas: PdaCache, p: bigint): Promise<OpenPeriodAccounts> {
  const [config, period] = await Promise.all([pdas.config(), pdas.period(p)]);
  return { config, period };
}
