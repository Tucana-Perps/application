// Pure planning for the two permissionless instructions the keeper sends.
//
// Semantics follow rulebook/CONTRACT.md ("Checkpoint", "OpenPeriod", "Bands"). Band and period math
// come from @priceland/engine, the executable rulebook; the account layout follows
// programs/priceland/src/instructions/public_checkpoint.rs.

import { band as bandOf, creditPieces, maxBig, minBig, periodOf, type Params } from "@priceland/engine";
import type { Address } from "@solana/kit";
import type { PdaCache } from "./pdas.js";

/** Largest p in the u32 seed space ("period", p: u32). */
export const MAX_PERIOD = 0xffff_ffffn;

/** floor(a / b) for b > 0 (bigint `/` truncates toward zero). */
export function floorDiv(a: bigint, b: bigint): bigint {
  const q = a / b;
  return a % b !== 0n && a < 0n ? q - 1n : q;
}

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
  /**
   * Remaining-account pairs [Period(q), Slot(q, prev.band)] for q0 = period(max(prev.time, genesis))
   * and q0 + 1, as public_checkpoint expects. Empty without a previous checkpoint. Both pairs are
   * always passed: the program ignores an unused second pair, and passing it means the keeper never
   * has to predict whether the credited interval crosses a boundary.
   */
  pairs: CheckpointPair[];
  expectedRejection: ExpectedRejection | null;
}

export interface CheckpointPair {
  /** Period q. */
  p: bigint;
  /** Band b = prev.band. */
  i: bigint;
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
  const pieces: CreditedPiece[] = [];
  for (const { p, start, secs } of creditPieces(params, from, to)) {
    if (p !== null) pieces.push({ p, start, end: start + secs, secs });
  }
  return pieces;
}

/** The [Period(q), Slot(q, b)] pairs public_checkpoint takes after a checkpoint at `prev`. */
export function checkpointPairs(params: Params, prev: PrevCheckpoint | null): CheckpointPair[] {
  if (!prev) return [];
  const q0 = periodOf(params, maxBig(prev.time, params.genesis));
  if (q0 === null || q0 > MAX_PERIOD) return [];
  const pairs: CheckpointPair[] = [{ p: q0, i: prev.band }];
  if (q0 < MAX_PERIOD) pairs.push({ p: q0 + 1n, i: prev.band });
  return pairs;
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
  return {
    obs,
    band,
    prev,
    pieces,
    intervalSecs: prev && obs.time > prev.time ? obs.time - prev.time : 0n,
    creditedSecs: pieces.reduce((sum, piece) => sum + piece.secs, 0n),
    pairs: checkpointPairs(params, prev),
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
  /** Anchor #[event_cpi] authority PDA. */
  eventAuthority: Address;
  /** Remaining accounts, in order: pairs[0].period, pairs[0].slot, pairs[1].period, pairs[1].slot. */
  pairs: { p: bigint; i: bigint; period: Address; slot: Address }[];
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
  const [config, eventAuthority, pairs] = await Promise.all([
    pdas.config(),
    pdas.eventAuthority(),
    Promise.all(
      plan.pairs.map(async ({ p, i }) => {
        const [period, slot] = await Promise.all([pdas.period(p), pdas.slot(p, i)]);
        return { p, i, period, slot };
      }),
    ),
  ]);
  return { config, oracle, eventAuthority, pairs };
}

export async function deriveOpenPeriodAccounts(pdas: PdaCache, p: bigint): Promise<OpenPeriodAccounts> {
  const [config, period] = await Promise.all([pdas.config(), pdas.period(p)]);
  return { config, period };
}
