// Auctions: bids, the minimum raise and locks (spec 4.2, 4.3; CONTRACT "Bid", "Lock").
import { fail } from "./errors.js";
import { BPS, absDiff, addU64, bpsCeil, mulDivCeil, subU64, u64 } from "./math.js";
import { creditRefund, emptySlot, hasTopBid, payIn, periodKey, requireConfig, slotKey, walletOf } from "./state.js";
import { lockWindowStart, openWindowStart, periodStart } from "./time.js";
import type { Action, EngineEvent, LastObs, Params, RaiseParams, Slot, State, UserId } from "./types.js";

type BidAction = Extract<Action, { type: "Bid" }>;
type LockAction = Extract<Action, { type: "Lock" }>;

/** Discount by distinct bidders before this bid: the entry with the largest `count` ≤ bidderCount. */
export function bidderDiscountBps(raise: RaiseParams, bidderCount: bigint): bigint {
  let bestCount = -1n;
  let bps = 0n;
  for (const e of raise.bidderDiscountBps) {
    if (bidderCount >= e.count && e.count > bestCount) {
      bestCount = e.count;
      bps = e.bps;
    }
  }
  return bps;
}

/** Discount by distance d = |i − lastObs.band|, entries checked in order; 0 when there is no lastObs. */
export function distanceDiscountBps(raise: RaiseParams, distance: bigint | null): bigint {
  if (distance === null) return 0n;
  for (const e of raise.distanceDiscountBps) {
    if (distance <= e.maxDistance) return e.bps;
  }
  return 0n;
}

/** raiseBps = maxRaiseBps − bidderDiscount − distanceDiscount (MathOverflow if negative). */
export function raiseBpsFor(params: Params, bidderCount: bigint, i: bigint, lastObs: LastObs | null): bigint {
  const bd = bidderDiscountBps(params.raise, bidderCount);
  const dd = distanceDiscountBps(params.raise, lastObs ? absDiff(i, lastObs.band) : null);
  return subU64(subU64(params.raise.maxRaiseBps, bd), dd);
}

/** ceil(top × (10_000 + raiseBps) / 10_000) */
export function minRaisedBid(top: bigint, raiseBps: bigint): bigint {
  return mulDivCeil(top, addU64(BPS, raiseBps), BPS);
}

/** The smallest amount a Bid on `slot` must offer (check 8), given the current state. */
export function minNextBidFor(params: Params, slot: Slot | undefined, i: bigint, lastObs: LastObs | null): bigint {
  if (!hasTopBid(slot)) return params.minBid;
  return minRaisedBid(slot.topBid, raiseBpsFor(params, slot.bidderCount, i, lastObs));
}

export interface LockAmounts {
  /** L = ceil(top × lockMultiplierBps / 10_000) */
  lockBid: bigint;
  /** F = ceil(L × lockFeeBps / 10_000) */
  fee: bigint;
  /** L + F */
  total: bigint;
}

export function lockAmounts(params: Params, top: bigint): LockAmounts {
  const lockBid = bpsCeil(top, params.lockMultiplierBps);
  const fee = bpsCeil(lockBid, params.lockFeeBps);
  return { lockBid, fee, total: addU64(lockBid, fee) };
}

/** Bidders list after `user` bids: appended if new and fewer than 3 are recorded. */
function withBidder(slot: Slot, user: UserId): { bidders: UserId[]; bidderCount: bigint } {
  if (slot.bidders.includes(user) || slot.bidderCount >= 3n) {
    return { bidders: slot.bidders, bidderCount: slot.bidderCount };
  }
  return { bidders: [...slot.bidders, user], bidderCount: slot.bidderCount + 1n };
}

/** CONTRACT "Bid". Mutates the draft `d`; throws RuleError on the first failed check. */
export function applyBid(d: State, a: BidAction, now: bigint): EngineEvent[] {
  const cfg = requireConfig(d);
  const params = cfg.params;
  // 1-7
  if (cfg.paused) fail("Paused");
  if (!d.players.has(a.user)) fail("NotRegistered");
  if (a.i >= params.bands.bandCount) fail("InvalidBand", `band ${a.i}`);
  const pk = periodKey(a.p);
  const period = d.periods.get(pk);
  if (!period) fail("PeriodNotOpen", `period ${a.p}`);
  if (now >= periodStart(params, a.p)) fail("AuctionClosed");
  if (now < openWindowStart(params, a.p)) fail("OutsideOpenWindow");
  const sk = slotKey(a.p, a.i);
  const existing = d.slots.get(sk);
  if (existing?.locked) fail("SlotLocked");
  // 8
  const hadTop = hasTopBid(existing);
  if (!hadTop) {
    if (a.amount < params.minBid) fail("BelowMinBid", `${a.amount} < ${params.minBid}`);
  } else {
    const need = minNextBidFor(params, existing, a.i, cfg.lastObs);
    if (a.amount < need) fail("BidTooLow", `${a.amount} < ${need}`);
  }
  // 9
  if (walletOf(d, a.user) < a.amount) fail("InsufficientFunds");

  // Effects
  const slot = existing ?? emptySlot(a.p, a.i);
  const oldTop = hadTop ? slot.topBid : 0n;
  const refunded = hadTop ? slot.topBidder : null;
  payIn(d, a.user, a.amount);
  if (refunded !== null) creditRefund(d, refunded, oldTop);
  d.periods.set(pk, {
    ...period,
    sumTop: u64(period.sumTop + a.amount - oldTop),
    bidSlotCount: hadTop ? period.bidSlotCount : addU64(period.bidSlotCount, 1n),
  });
  d.slots.set(sk, { ...slot, ...withBidder(slot, a.user), topBidder: a.user, topBid: a.amount });
  return [
    { type: "BidPlaced", user: a.user, p: a.p, i: a.i, amount: a.amount, refunded, refundAmount: oldTop },
  ];
}

/** CONTRACT "Lock". Mutates the draft `d`; throws RuleError on the first failed check. */
export function applyLock(d: State, a: LockAction, now: bigint): EngineEvent[] {
  const cfg = requireConfig(d);
  const params = cfg.params;
  // 1-7
  if (cfg.paused) fail("Paused");
  if (!d.players.has(a.user)) fail("NotRegistered");
  if (a.i >= params.bands.bandCount) fail("InvalidBand", `band ${a.i}`);
  const pk = periodKey(a.p);
  const period = d.periods.get(pk);
  if (!period) fail("PeriodNotOpen", `period ${a.p}`);
  if (now >= periodStart(params, a.p)) fail("AuctionClosed");
  if (now < lockWindowStart(params, a.p)) fail("NotInLockWindow");
  const sk = slotKey(a.p, a.i);
  const slot = d.slots.get(sk);
  if (slot?.locked) fail("SlotLocked");
  // 8
  if (!hasTopBid(slot)) fail("NoTopBid");
  // 9
  const { lockBid, fee, total } = lockAmounts(params, slot.topBid);
  if (total > a.maxCost) fail("LockCostExceedsMax", `${total} > ${a.maxCost}`);
  // 10
  if (walletOf(d, a.user) < total) fail("InsufficientFunds");

  // Effects
  const oldTop = slot.topBid;
  payIn(d, a.user, total);
  cfg.ledger.treasury = addU64(cfg.ledger.treasury, fee);
  creditRefund(d, slot.topBidder, oldTop);
  d.periods.set(pk, { ...period, sumTop: u64(period.sumTop + lockBid - oldTop) });
  d.slots.set(sk, { ...slot, ...withBidder(slot, a.user), topBidder: a.user, topBid: lockBid, locked: true });
  return [{ type: "Locked", user: a.user, p: a.p, i: a.i, lockBid, fee }];
}
