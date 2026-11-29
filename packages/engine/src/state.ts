// State construction, keys and the copy-on-write draft used by the reducer.
// The reducer never mutates its input: it works on a draft whose maps are fresh copies, and it
// replaces (never edits) any Period, Slot or Player object it changes.
import { EngineError } from "./errors.js";
import { addU64, subU64 } from "./math.js";
import type { Config, Period, Player, Slot, State, UserId } from "./types.js";

export function periodKey(p: bigint): string {
  return `${p}`;
}

export function slotKey(p: bigint, i: bigint): string {
  return `${p},${i}`;
}

/** The state before Initialize: no config, no accounts, empty escrow. */
export function createState(): State {
  return {
    config: null,
    periods: new Map(),
    slots: new Map(),
    players: new Map(),
    wallets: new Map(),
    escrow: 0n,
  };
}

export function emptyPeriod(p: bigint): Period {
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

export function emptySlot(p: bigint, i: bigint): Slot {
  return {
    p,
    i,
    topBidder: null,
    topBid: 0n,
    bidders: [],
    bidderCount: 0n,
    locked: false,
    secs: 0n,
    claimed: false,
  };
}

export function emptyPlayer(): Player {
  return { refundAmount: 0n };
}

/**
 * A working copy of `s`. Config (with its ledger and lastObs) is copied; the maps are new maps
 * sharing their entries with `s`, so writers must replace entries rather than edit them.
 * Params are shared and treated as immutable.
 */
export function draftOf(s: State): State {
  const c = s.config;
  return {
    config: c
      ? {
          ...c,
          ledger: { ...c.ledger },
          lastObs: c.lastObs ? { ...c.lastObs } : null,
        }
      : null,
    periods: new Map(s.periods),
    slots: new Map(s.slots),
    players: new Map(s.players),
    wallets: new Map(s.wallets),
    escrow: s.escrow,
  };
}

/** A deep copy that shares nothing mutable with `s` (params excepted, which are never mutated). */
export function cloneState(s: State): State {
  const d = draftOf(s);
  for (const [k, v] of d.periods) d.periods.set(k, { ...v });
  for (const [k, v] of d.slots) d.slots.set(k, { ...v, bidders: [...v.bidders] });
  for (const [k, v] of d.players) d.players.set(k, { ...v });
  return d;
}

export function requireConfig(s: State): Config {
  if (!s.config) throw new EngineError("NotInitialized", "action requires Initialize first");
  return s.config;
}

export function hasTopBid(slot: Slot | undefined): slot is Slot & { topBidder: UserId } {
  return slot !== undefined && slot.topBidder !== null;
}

export function walletOf(s: State, user: UserId): bigint {
  return s.wallets.get(user) ?? 0n;
}

/** Moves `amount` from a user's wallet into escrow (caller has checked the balance). */
export function payIn(d: State, user: UserId, amount: bigint): void {
  d.wallets.set(user, subU64(walletOf(d, user), amount));
  d.escrow = addU64(d.escrow, amount);
}

/** Moves `amount` from escrow to a user's wallet. */
export function payOut(d: State, user: UserId, amount: bigint): void {
  d.escrow = subU64(d.escrow, amount);
  d.wallets.set(user, addU64(walletOf(d, user), amount));
}

/** Adds to a registered player's refund balance. */
export function creditRefund(d: State, user: UserId, amount: bigint): void {
  const pl = d.players.get(user);
  if (!pl) throw new EngineError("CorruptState", `top bidder ${user} has no Player`);
  d.players.set(user, { ...pl, refundAmount: addU64(pl.refundAmount, amount) });
}
