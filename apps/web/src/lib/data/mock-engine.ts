// Interim rules reducer for the MOCK data source only.
//
// It implements the `ApplyFn` signature from @priceland/engine and follows rulebook/CONTRACT.md
// (check order, effects, settlement) closely enough that the mock UI behaves like the program.
// It is NOT the reference engine and has no vectors behind it.
//
// TODO(engine): replace `mockApply` with `apply` from @priceland/engine once it is implemented,
// and delete this file. MockData only depends on the ApplyFn signature, so it is a one-line swap.

import type { Action, ApplyFn, EngineEvent, Period, Slot, State, UserId } from "@priceland/engine";
import { band as bandOf } from "../bands";
import { RuleError } from "../errors";
import { lockCost, minNextBid, periodEnd, periodStart, poolOf } from "../rules";

export const periodKey = (p: bigint) => `${p}`;
export const slotKey = (p: bigint, i: bigint) => `${p},${i}`;

export function emptyState(): State {
  return { config: null, periods: new Map(), slots: new Map(), players: new Map(), wallets: new Map(), escrow: 0n };
}

function emptyPeriod(p: bigint): Period {
  return {
    p,
    sumTop: 0n,
    ownedSecs: 0n,
    unownedSecs: 0n,
    bidSlotCount: 0n,
    claimedCount: 0n,
    claimedTotal: 0n,
    settled: false,
    pool: 0n,
    entitlement: 0n,
    swept: false,
  };
}

function emptySlot(p: bigint, i: bigint): Slot {
  return { p, i, topBidder: null, topBid: 0n, bidders: [], bidderCount: 0n, locked: false, secs: 0n, claimed: false };
}

const fail = (code: ConstructorParameters<typeof RuleError>[0]): never => {
  throw new RuleError(code);
};

function addBidder(slot: Slot, user: UserId) {
  if (!slot.bidders.includes(user) && slot.bidderCount < 3n) {
    slot.bidders.push(user);
    slot.bidderCount += 1n;
  }
}

function wallet(s: State, user: UserId): bigint {
  return s.wallets.get(user) ?? 0n;
}

function settle(s: State, period: Period, events: EngineEvent[]) {
  const cfg = s.config!;
  const { take, pool } = poolOf(cfg.params, period.sumTop);
  const entitlement = (pool * period.ownedSecs) / cfg.params.periodLen;
  cfg.ledger.treasury += take;
  cfg.ledger.eventPool += pool - entitlement;
  period.settled = true;
  period.pool = pool;
  period.entitlement = entitlement;
  events.push({ type: "PeriodSettled", p: period.p, take, pool, entitlement, eventShare: pool - entitlement });
}

/** Pure reducer with the engine's ApplyFn signature: clones, then applies. */
export const mockApply: ApplyFn = (state, action, now) => applyInPlace(structuredClone(state), action, now);

/**
 * Applies `action` to `s` in place and returns it. Every check runs before the first write, so a
 * rejected action (RuleError) leaves `s` untouched, as the contract requires. MockData owns its
 * state and uses this directly to avoid cloning the whole state on every checkpoint.
 */
export function applyInPlace(s: State, action: Action, now: bigint): ReturnType<ApplyFn> {
  const events: EngineEvent[] = [];

  if (action.type === "Initialize") {
    if (s.config) fail("AlreadyInitialized");
    s.config = {
      admin: action.admin,
      params: action.params,
      rulebookVersion: action.rulebookVersion,
      athBand: action.athBandSeed,
      lastObs: null,
      ledger: { treasury: 0n, eventPool: 0n },
      paused: false,
    };
    return { state: s, events };
  }
  if (action.type === "Fund") {
    s.wallets.set(action.user, wallet(s, action.user) + action.amount);
    return { state: s, events };
  }

  const cfg = s.config ?? fail("PeriodNotOpen");
  const params = cfg.params;

  switch (action.type) {
    case "Register": {
      if (s.players.has(action.user)) fail("AlreadyRegistered");
      s.players.set(action.user, { refundAmount: 0n });
      break;
    }
    case "OpenPeriod": {
      const { p } = action;
      if (s.periods.has(periodKey(p))) fail("PeriodAlreadyOpen");
      const T = periodStart(params, p);
      if (!(T - params.openAheadPeriods * params.periodLen <= now && now < T + params.periodLen)) fail("OutsideOpenWindow");
      s.periods.set(periodKey(p), emptyPeriod(p));
      break;
    }
    case "Bid":
    case "Lock": {
      const { user, p, i } = action;
      if (cfg.paused) fail("Paused");
      if (!s.players.has(user)) fail("NotRegistered");
      if (i < 0n || i >= params.bands.bandCount) fail("InvalidBand");
      const period = s.periods.get(periodKey(p)) ?? fail("PeriodNotOpen");
      const T = periodStart(params, p);
      if (now >= T) fail("AuctionClosed");
      const existing = s.slots.get(slotKey(p, i));
      if (action.type === "Bid") {
        if (now < T - params.openAheadPeriods * params.periodLen) fail("OutsideOpenWindow");
        if (existing?.locked) fail("SlotLocked");
        const { min } = minNextBid(params, existing ?? null, i, cfg.lastObs?.band ?? null);
        if (!existing || existing.topBidder === null) {
          if (action.amount < params.minBid) fail("BelowMinBid");
        } else if (action.amount < min) fail("BidTooLow");
        if (wallet(s, user) < action.amount) fail("InsufficientFunds");

        const slot = existing ?? emptySlot(p, i);
        const firstBid = slot.topBidder === null;
        const oldTop = slot.topBid;
        const refunded = slot.topBidder;
        s.wallets.set(user, wallet(s, user) - action.amount);
        s.escrow += action.amount;
        if (refunded !== null) s.players.get(refunded)!.refundAmount += oldTop;
        period.sumTop += action.amount - oldTop;
        if (firstBid) period.bidSlotCount += 1n;
        addBidder(slot, user);
        slot.topBidder = user;
        slot.topBid = action.amount;
        s.slots.set(slotKey(p, i), slot);
        events.push({ type: "BidPlaced", user, p, i, amount: action.amount, refunded, refundAmount: refunded ? oldTop : 0n });
      } else {
        if (now < T - params.lockWindowSecs) fail("NotInLockWindow");
        if (existing?.locked) fail("SlotLocked");
        if (!existing || existing.topBidder === null) fail("NoTopBid");
        const slot = existing!;
        const { lockBid, fee, total } = lockCost(params, slot.topBid);
        if (total > action.maxCost) fail("LockCostExceedsMax");
        if (wallet(s, user) < total) fail("InsufficientFunds");
        const oldTop = slot.topBid;
        const refunded = slot.topBidder!;
        s.wallets.set(user, wallet(s, user) - total);
        s.escrow += total;
        cfg.ledger.treasury += fee;
        s.players.get(refunded)!.refundAmount += oldTop;
        period.sumTop += lockBid - oldTop;
        addBidder(slot, user);
        slot.topBidder = user;
        slot.topBid = lockBid;
        slot.locked = true;
        events.push({ type: "Locked", user, p, i, lockBid, fee });
      }
      break;
    }
    case "Checkpoint": {
      const { price, time } = action.obs;
      if (price <= 0n) fail("OracleBadAnswer");
      if (cfg.paused) fail("Paused");
      if (now - time > params.maxStalenessSecs || time > now) fail("OracleStale");
      if (cfg.lastObs && time <= cfg.lastObs.time) fail("OracleNotNewer");
      const b = bandOf(price, params.bands);
      if (b === null) return fail("PriceOutOfRange");
      let credited = 0n;
      if (cfg.lastObs) {
        const from = cfg.lastObs.time;
        const len = time - from;
        const creditEnd = from + (len < params.maxGapSecs ? len : params.maxGapSecs);
        const prevBand = cfg.lastObs.band;
        let t = from;
        while (t < creditEnd) {
          if (t < params.genesis) {
            t = creditEnd < params.genesis ? creditEnd : params.genesis;
            continue;
          }
          const q = (t - params.genesis) / params.periodLen;
          const qEnd = periodEnd(params, q);
          const pieceEnd = creditEnd < qEnd ? creditEnd : qEnd;
          const n = pieceEnd - t;
          const period = s.periods.get(periodKey(q));
          if (period) {
            const slot = s.slots.get(slotKey(q, prevBand));
            if (slot && slot.topBidder !== null) {
              slot.secs += n;
              period.ownedSecs += n;
            } else {
              period.unownedSecs += n;
            }
          }
          credited += n;
          t = pieceEnd;
        }
      }
      cfg.lastObs = { time, price, band: b };
      events.push({ type: "Checkpointed", price, time, band: b, credited });
      if (b > cfg.athBand) {
        events.push({ type: "BandsUnlocked", fromBand: cfg.athBand + 1n, toBand: b });
        cfg.athBand = b;
      }
      break;
    }
    case "ClaimRent": {
      const { user, p, i } = action;
      const period = s.periods.get(periodKey(p)) ?? fail("PeriodNotOpen");
      const slot = s.slots.get(slotKey(p, i));
      if (!slot || slot.topBidder === null) return fail("NoTopBid");
      if (slot.topBidder !== user) fail("NotWinner");
      if (!cfg.lastObs || cfg.lastObs.time < periodEnd(params, p)) fail("PeriodNotCovered");
      if (slot.claimed) fail("AlreadyClaimed");
      if (!period.settled) settle(s, period, events);
      const amount = (period.pool * slot.secs) / params.periodLen;
      s.wallets.set(user, wallet(s, user) + amount);
      s.escrow -= amount;
      slot.claimed = true;
      period.claimedCount += 1n;
      period.claimedTotal += amount;
      events.push({ type: "RentClaimed", user, p, i, amount });
      break;
    }
    case "WithdrawRefund": {
      const player = s.players.get(action.user) ?? fail("NotRegistered");
      if (player.refundAmount === 0n) fail("NothingToRefund");
      const amount = player.refundAmount;
      s.wallets.set(action.user, wallet(s, action.user) + amount);
      s.escrow -= amount;
      player.refundAmount = 0n;
      events.push({ type: "RefundWithdrawn", user: action.user, amount });
      break;
    }
    case "Sweep": {
      const period = s.periods.get(periodKey(action.p)) ?? fail("PeriodNotOpen");
      if (!cfg.lastObs || cfg.lastObs.time < periodEnd(params, action.p)) fail("PeriodNotCovered");
      if (period.swept) fail("AlreadySwept");
      if (period.claimedCount !== period.bidSlotCount) fail("SweepNotAllowed");
      if (!period.settled) settle(s, period, events);
      const amount = period.entitlement - period.claimedTotal;
      cfg.ledger.eventPool += amount;
      period.swept = true;
      events.push({ type: "PeriodSwept", p: action.p, amount });
      break;
    }
    case "WithdrawTreasury": {
      if (action.user !== cfg.admin) fail("Unauthorized");
      if (action.amount > cfg.ledger.treasury) fail("InsufficientTreasury");
      cfg.ledger.treasury -= action.amount;
      s.escrow -= action.amount;
      s.wallets.set(action.user, wallet(s, action.user) + action.amount);
      events.push({ type: "TreasuryWithdrawn", amount: action.amount });
      break;
    }
    case "SetPaused": {
      if (action.user !== cfg.admin) fail("Unauthorized");
      cfg.paused = action.paused;
      events.push({ type: "PausedSet", paused: action.paused });
      break;
    }
  }
  return { state: s, events };
}

/** Escrow invariant (contract invariant 3, engine form `==`). Used by tests and dev assertions. */
export function escrowLiabilities(s: State): bigint {
  let sum = 0n;
  for (const pl of s.players.values()) sum += pl.refundAmount;
  for (const per of s.periods.values()) {
    if (!per.settled) sum += per.sumTop;
    else if (!per.swept) sum += per.entitlement - per.claimedTotal;
  }
  if (s.config) sum += s.config.ledger.treasury + s.config.ledger.eventPool;
  return sum;
}
