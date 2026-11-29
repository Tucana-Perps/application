// Rent: checkpoint crediting, period settlement, claims and sweeps (spec 5; CONTRACT "Checkpoint",
// "Period settlement", "ClaimRent", "Sweep").
import { band } from "./bands.js";
import { fail } from "./errors.js";
import { raiseAthBand } from "./frontier.js";
import { addU64, bpsFloor, mulDivFloor, subU64, u64 } from "./math.js";
import { hasTopBid, payOut, periodKey, requireConfig, slotKey } from "./state.js";
import { creditPieces, periodEnd } from "./time.js";
import type { Action, Config, EngineEvent, Observation, Params, Period, State } from "./types.js";

type ClaimAction = Extract<Action, { type: "ClaimRent" }>;
type SweepAction = Extract<Action, { type: "Sweep" }>;

/**
 * CONTRACT "Checkpoint". Mutates the draft `d`.
 * The engine's stand-in for the chain adapter's checks comes first: OracleBadAnswer when price ≤ 0
 * (and MathOverflow when it does not fit u64).
 */
export function applyCheckpoint(d: State, obs: Observation, now: bigint): EngineEvent[] {
  const cfg = requireConfig(d);
  const params = cfg.params;
  // adapter stand-in
  if (obs.price <= 0n) fail("OracleBadAnswer", `price ${obs.price}`);
  u64(obs.price);
  // 1-4
  if (cfg.paused) fail("Paused");
  if (obs.time > now || now - obs.time > params.maxStalenessSecs) fail("OracleStale");
  const last = cfg.lastObs;
  if (last && obs.time <= last.time) fail("OracleNotNewer");
  const b = band(params.bands, obs.price);
  if (b === null) fail("PriceOutOfRange", `price ${obs.price}`);

  // Effects
  let credited = 0n;
  if (last) {
    for (const piece of creditPieces(params, last.time, obs.time)) {
      credited += piece.secs;
      if (piece.p === null) continue; // before genesis: no period exists
      const pk = periodKey(piece.p);
      const period = d.periods.get(pk);
      if (!period) continue; // period not open: skipped
      const sk = slotKey(piece.p, last.band);
      const slot = d.slots.get(sk);
      if (hasTopBid(slot)) {
        d.slots.set(sk, { ...slot, secs: addU64(slot.secs, piece.secs) });
        d.periods.set(pk, { ...period, ownedSecs: addU64(period.ownedSecs, piece.secs) });
      } else {
        d.periods.set(pk, { ...period, unownedSecs: addU64(period.unownedSecs, piece.secs) });
      }
    }
  }
  cfg.lastObs = { time: obs.time, price: obs.price, band: b };
  const events: EngineEvent[] = [{ type: "Checkpointed", price: obs.price, time: obs.time, band: b, credited }];
  events.push(...raiseAthBand(cfg, b));
  return events;
}

/** A checkpoint exists at or after the end of period p: lastObs.time ≥ T(p) + periodLen. */
export function isCovered(config: Config, p: bigint): boolean {
  return config.lastObs !== null && config.lastObs.time >= periodEnd(config.params, p);
}

export interface Settlement {
  take: bigint;
  pool: bigint;
  entitlement: bigint;
  eventShare: bigint;
}

/**
 * take = floor(sumTop × takeBps / 10_000); pool = sumTop − take;
 * entitlement = floor(pool × ownedSecs / periodLen); event share = pool − entitlement.
 */
export function settlementOf(params: Params, period: Period): Settlement {
  const take = bpsFloor(period.sumTop, params.takeBps);
  const pool = subU64(period.sumTop, take);
  const entitlement = mulDivFloor(pool, period.ownedSecs, params.periodLen);
  return { take, pool, entitlement, eventShare: subU64(pool, entitlement) };
}

/** Settles `period` if needed (mutating cfg.ledger, a draft) and returns the settled period and events. */
function settleIfNeeded(cfg: Config, period: Period): { period: Period; events: EngineEvent[] } {
  if (period.settled) return { period, events: [] };
  const s = settlementOf(cfg.params, period);
  cfg.ledger.treasury = addU64(cfg.ledger.treasury, s.take);
  cfg.ledger.eventPool = addU64(cfg.ledger.eventPool, s.eventShare);
  return {
    period: { ...period, settled: true, pool: s.pool, entitlement: s.entitlement },
    events: [
      { type: "PeriodSettled", p: period.p, take: s.take, pool: s.pool, entitlement: s.entitlement, eventShare: s.eventShare },
    ],
  };
}

/** floor(pool × secs / periodLen) */
export function rentFor(params: Params, pool: bigint, secs: bigint): bigint {
  return mulDivFloor(pool, secs, params.periodLen);
}

/** CONTRACT "ClaimRent". Works while paused. Mutates the draft `d`. */
export function applyClaimRent(d: State, a: ClaimAction, _now: bigint): EngineEvent[] {
  const cfg = requireConfig(d);
  const pk = periodKey(a.p);
  const period = d.periods.get(pk);
  if (!period) fail("PeriodNotOpen", `period ${a.p}`);
  const sk = slotKey(a.p, a.i);
  const slot = d.slots.get(sk);
  if (!hasTopBid(slot)) fail("NoTopBid");
  if (slot.topBidder !== a.user) fail("NotWinner");
  if (!isCovered(cfg, a.p)) fail("PeriodNotCovered");
  if (slot.claimed) fail("AlreadyClaimed");

  const settled = settleIfNeeded(cfg, period);
  const amount = rentFor(cfg.params, settled.period.pool, slot.secs);
  payOut(d, a.user, amount);
  d.slots.set(sk, { ...slot, claimed: true });
  d.periods.set(pk, {
    ...settled.period,
    claimedCount: addU64(settled.period.claimedCount, 1n),
    claimedTotal: addU64(settled.period.claimedTotal, amount),
  });
  return [...settled.events, { type: "RentClaimed", user: a.user, p: a.p, i: a.i, amount }];
}

/** CONTRACT "Sweep". Mutates the draft `d`. */
export function applySweep(d: State, a: SweepAction, _now: bigint): EngineEvent[] {
  const cfg = requireConfig(d);
  const pk = periodKey(a.p);
  const period = d.periods.get(pk);
  if (!period) fail("PeriodNotOpen", `period ${a.p}`);
  if (!isCovered(cfg, a.p)) fail("PeriodNotCovered");
  if (period.swept) fail("AlreadySwept");
  if (period.claimedCount !== period.bidSlotCount) {
    fail("SweepNotAllowed", `${period.claimedCount} of ${period.bidSlotCount} slots claimed`);
  }

  const settled = settleIfNeeded(cfg, period);
  const amount = subU64(settled.period.entitlement, settled.period.claimedTotal);
  cfg.ledger.eventPool = addU64(cfg.ledger.eventPool, amount);
  d.periods.set(pk, { ...settled.period, swept: true });
  return [...settled.events, { type: "PeriodSwept", p: a.p, amount }];
}
