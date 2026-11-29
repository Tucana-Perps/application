// Read-only helpers for the web app and keeper. They never change state and follow the same
// formulas as the reducer, so the UI never shows a number the program would reject.
import { lockAmounts, minNextBidFor, raiseBpsFor, type LockAmounts } from "./auction.js";
import { band } from "./bands.js";
import { minBig } from "./math.js";
import { rentFor, settlementOf } from "./rent.js";
import { hasTopBid, periodKey, requireConfig, slotKey } from "./state.js";
import { creditPieces, periodOf } from "./time.js";
import type { Observation, State } from "./types.js";

/** The raise in bps the next bid on (p, i) needs over the top bid, from the current state. */
export function raiseBps(state: State, p: bigint, i: bigint): bigint {
  const cfg = requireConfig(state);
  const slot = state.slots.get(slotKey(p, i));
  return raiseBpsFor(cfg.params, slot?.bidderCount ?? 0n, i, cfg.lastObs);
}

/** The smallest amount a Bid on (p, i) may offer now: minBid with no top bid, else the raised top. Null if locked. */
export function minNextBid(state: State, p: bigint, i: bigint): bigint | null {
  const cfg = requireConfig(state);
  const slot = state.slots.get(slotKey(p, i));
  if (slot?.locked) return null;
  return minNextBidFor(cfg.params, slot, i, cfg.lastObs);
}

/** What a Lock on (p, i) would cost now (L, F and L + F). Null when there is no top bid or it is locked. */
export function lockCost(state: State, p: bigint, i: bigint): LockAmounts | null {
  const cfg = requireConfig(state);
  const slot = state.slots.get(slotKey(p, i));
  if (!hasTopBid(slot) || slot.locked) return null;
  return lockAmounts(cfg.params, slot.topBid);
}

export interface RentProjection {
  /** The period's rent pool: the settled pool, or sumTop minus the take if not settled yet. */
  pool: bigint;
  /** Seconds already credited to the slot. */
  secs: bigint;
  /** Seconds a checkpoint at `now` would add, if price stays in the band of the last checkpoint. */
  pendingSecs: bigint;
  /** floor(pool × secs / periodLen): what the owner could claim for the credited seconds. */
  rent: bigint;
  /** floor(pool × (secs + pendingSecs) / periodLen) */
  projected: bigint;
}

/**
 * Rent for slot (p, i): what is credited so far, and what a checkpoint at `now` would add if the
 * price is still in the last checkpoint's band (`obs` overrides that assumption with a fresh
 * observation; only the credit for the interval up to obs.time is counted). Null when the period is
 * not open or the slot has no top bid.
 */
export function projectedRent(state: State, p: bigint, i: bigint, now: bigint, obs?: Observation): RentProjection | null {
  const cfg = requireConfig(state);
  const params = cfg.params;
  const period = state.periods.get(periodKey(p));
  const slot = state.slots.get(slotKey(p, i));
  if (!period || !hasTopBid(slot)) return null;
  const pool = period.settled ? period.pool : settlementOf(params, period).pool;
  let pendingSecs = 0n;
  const last = cfg.lastObs;
  const until = obs ? minBig(obs.time, now) : now;
  if (last && last.band === i && until > last.time) {
    for (const piece of creditPieces(params, last.time, until)) {
      if (piece.p === p) pendingSecs += piece.secs;
    }
  }
  return {
    pool,
    secs: slot.secs,
    pendingSecs,
    rent: rentFor(params, pool, slot.secs),
    projected: rentFor(params, pool, slot.secs + pendingSecs),
  };
}

/** The band of a price under the state's params, or null if out of range. */
export function bandOfPrice(state: State, price: bigint): bigint | null {
  return band(requireConfig(state).params.bands, price);
}

/**
 * The slot accounts a checkpoint with `obs` would write: (q, lastObs.band) for each open period q
 * the credited part touches. Lets the keeper derive the Slot PDAs to pass (at most two).
 */
export function checkpointSlots(state: State, obs: Observation): { p: bigint; i: bigint }[] {
  const cfg = requireConfig(state);
  const last = cfg.lastObs;
  if (!last || obs.time <= last.time) return [];
  const out: { p: bigint; i: bigint }[] = [];
  for (const piece of creditPieces(cfg.params, last.time, obs.time)) {
    if (piece.p !== null && state.periods.has(periodKey(piece.p))) out.push({ p: piece.p, i: last.band });
  }
  return out;
}

/** The current period at time t, or null before genesis. */
export function currentPeriod(state: State, t: bigint): bigint | null {
  return periodOf(requireConfig(state).params, t);
}
