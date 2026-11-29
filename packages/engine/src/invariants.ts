// Invariants (CONTRACT "Invariants", spec 5.4). Run after every action in tests.
// checkInvariants covers the state invariants 1-3 plus structural consistency;
// checkTransition covers 4 (no bid accepted at or after T(p)) and 5 (athBand never decreases).
import { isU64 } from "./math.js";
import { periodKey } from "./state.js";
import { periodStart } from "./time.js";
import type { Action, State } from "./types.js";

export class InvariantError extends Error {
  override readonly name = "InvariantError";
  readonly violations: string[];
  constructor(violations: string[]) {
    super(`invariants violated:\n  ${violations.join("\n  ")}`);
    this.violations = violations;
  }
}

/** The right-hand side of invariant 3: everything escrow owes. */
export function liabilities(state: State): bigint {
  let total = 0n;
  for (const pl of state.players.values()) total += pl.refundAmount;
  for (const per of state.periods.values()) {
    if (!per.settled) total += per.sumTop;
    else if (!per.swept) total += per.entitlement - per.claimedTotal;
  }
  if (state.config) total += state.config.ledger.treasury + state.config.ledger.eventPool;
  return total;
}

/** Violations of invariants 1-3 and of structural consistency. Empty when the state is sound. */
export function invariantViolations(state: State): string[] {
  const v: string[] = [];
  const cfg = state.config;
  const u = (name: string, x: bigint) => {
    if (!isU64(x)) v.push(`${name} = ${x} does not fit u64`);
  };

  u("escrow", state.escrow);
  for (const [user, w] of state.wallets) u(`wallet[${user}]`, w);
  for (const [user, pl] of state.players) u(`player[${user}].refundAmount`, pl.refundAmount);
  if (cfg) {
    u("config.ledger.treasury", cfg.ledger.treasury);
    u("config.ledger.eventPool", cfg.ledger.eventPool);
    u("config.athBand", cfg.athBand);
  }

  // Per-period aggregates recomputed from slots.
  const agg = new Map<string, { sumTop: bigint; secs: bigint; bidSlots: bigint; claimed: bigint }>();
  for (const [key, s] of state.slots) {
    if (key !== `${s.p},${s.i}`) v.push(`slot key ${key} does not match (${s.p}, ${s.i})`);
    const pk = periodKey(s.p);
    if (!state.periods.has(pk)) v.push(`slot[${key}] exists but period ${s.p} is not open`);
    if (s.topBidder === null) v.push(`slot[${key}] exists without a top bid`);
    if (s.bidderCount !== BigInt(s.bidders.length)) v.push(`slot[${key}].bidderCount ${s.bidderCount} != bidders.length`);
    if (s.bidderCount > 3n) v.push(`slot[${key}].bidderCount > 3`);
    if (new Set(s.bidders).size !== s.bidders.length) v.push(`slot[${key}].bidders has duplicates`);
    if (s.topBidder !== null && !state.players.has(s.topBidder)) v.push(`slot[${key}] top bidder has no Player`);
    if (cfg && s.i >= cfg.params.bands.bandCount) v.push(`slot[${key}] band out of range`);
    u(`slot[${key}].topBid`, s.topBid);
    const a = agg.get(pk) ?? { sumTop: 0n, secs: 0n, bidSlots: 0n, claimed: 0n };
    a.sumTop += s.topBid;
    a.secs += s.secs;
    if (s.topBidder !== null) a.bidSlots += 1n;
    if (s.claimed) a.claimed += 1n;
    agg.set(pk, a);
  }

  for (const [key, per] of state.periods) {
    const name = `period[${key}]`;
    if (key !== periodKey(per.p)) v.push(`${name} key does not match p = ${per.p}`);
    u(`${name}.sumTop`, per.sumTop);
    const a = agg.get(key) ?? { sumTop: 0n, secs: 0n, bidSlots: 0n, claimed: 0n };
    if (a.sumTop !== per.sumTop) v.push(`${name}.sumTop ${per.sumTop} != Σ slot.topBid ${a.sumTop}`);
    if (a.secs !== per.ownedSecs) v.push(`${name}.ownedSecs ${per.ownedSecs} != Σ slot.secs ${a.secs}`);
    if (a.bidSlots !== per.bidSlotCount) v.push(`${name}.bidSlotCount ${per.bidSlotCount} != slots with a bid ${a.bidSlots}`);
    if (a.claimed !== per.claimedCount) v.push(`${name}.claimedCount ${per.claimedCount} != claimed slots ${a.claimed}`);
    if (per.claimedCount > per.bidSlotCount) v.push(`${name}.claimedCount > bidSlotCount`);
    if (!per.settled && (per.claimedCount !== 0n || per.claimedTotal !== 0n || per.swept || per.pool !== 0n || per.entitlement !== 0n)) {
      v.push(`${name} has claims, a sweep or a pool before settlement`);
    }
    // Invariant 2
    if (cfg && per.ownedSecs + per.unownedSecs > cfg.params.periodLen) {
      v.push(`invariant 2: ${name} ownedSecs + unownedSecs = ${per.ownedSecs + per.unownedSecs} > periodLen`);
    }
    // Invariant 1
    if (per.settled) {
      const sweepPart = per.swept ? per.entitlement - per.claimedTotal : 0n;
      if (per.claimedTotal + (per.pool - per.entitlement) + sweepPart > per.pool) {
        v.push(`invariant 1: ${name} payouts exceed pool`);
      }
      if (per.claimedTotal > per.entitlement) v.push(`invariant 1: ${name} claimedTotal > entitlement`);
      if (per.entitlement > per.pool) v.push(`${name} entitlement > pool`);
      if (per.pool > per.sumTop) v.push(`${name} pool > sumTop`);
    }
  }

  // Invariant 3 (== in the engine)
  const owed = liabilities(state);
  if (state.escrow !== owed) v.push(`invariant 3: escrow ${state.escrow} != liabilities ${owed}`);

  if (cfg?.lastObs) {
    u("config.lastObs.time", cfg.lastObs.time);
    if (cfg.lastObs.band > cfg.athBand) v.push(`config.lastObs.band ${cfg.lastObs.band} > athBand ${cfg.athBand}`);
  }
  return v;
}

/** Throws InvariantError listing every violated invariant. */
export function checkInvariants(state: State): void {
  const v = invariantViolations(state);
  if (v.length > 0) throw new InvariantError(v);
}

/** Violations of invariants 4 and 5 for an accepted action. */
export function transitionViolations(prev: State, action: Action, now: bigint, next: State): string[] {
  const v: string[] = [];
  // Invariant 4: no bid or lock accepted for (p, i) at or after T(p).
  if ((action.type === "Bid" || action.type === "Lock") && next.config) {
    if (now >= periodStart(next.config.params, action.p)) v.push(`invariant 4: ${action.type} accepted at ${now} ≥ T(${action.p})`);
  }
  // Invariant 5: athBand never decreases.
  if (prev.config && next.config && next.config.athBand < prev.config.athBand) {
    v.push(`invariant 5: athBand decreased from ${prev.config.athBand} to ${next.config.athBand}`);
  }
  if (prev.config && !next.config) v.push("config disappeared");
  return v;
}

export function checkTransition(prev: State, action: Action, now: bigint, next: State): void {
  const v = transitionViolations(prev, action, now, next);
  if (v.length > 0) throw new InvariantError(v);
}
