// MOCK data source: an in-memory game that behaves like the program, so every screen works
// before the program and its client exist.
//
// - Rules: the reference engine's reducer (@priceland/engine `apply`), the same rules the program
//   passes its vectors against, so mock mode accepts and rejects exactly what the program would.
// - Prices: REAL. History is replayed from Hyperliquid 1m candles; live checkpoints come from the
//   browser's Chainlink devnet reader via `ingestObservation`, so rent moves with the real price.
// - Players: a dozen bots bid around the live price on a timer. A pre-seeded demo player
//   (VIEWER) owns a few slots and is handed to the first wallet that connects (`adoptViewer`).
// Nothing here is sent to any chain.

import {
  apply as engineApply,
  createState,
  isRuleError,
  periodKey,
  slotKey,
  type Action,
  type EngineEvent,
  type Observation,
  type Slot,
  type State,
  type UserId,
} from "@priceland/engine";
import { getAddressDecoder } from "@solana/kit";
import { band as bandOf } from "../bands";
import { explainError } from "../errors";
import { fetchCandles, usdTo1e8, type Candle } from "../hyperliquid";
import { DEVNET_PARAMS } from "../params";
import { lockCost, minNextBid, periodEnd, periodOf, periodStart } from "../rules";
import { FAUCET_AMOUNT } from "../constants";
import { INSTRUCTION_NAMES, needsRegistration } from "./chain-instructions";
import type {
  BandRange,
  BidRecord,
  DataEvent,
  FaucetResult,
  PeriodRange,
  PriceLandData,
  TxPreview,
  TxResult,
  UnlockRecord,
  UserAction,
} from "./types";

export const VIEWER: UserId = "__viewer__";
/** Fixed pseudo-address for "demo account" in mock mode. Not a key: nothing can sign for it. */
export const DEMO_ACCOUNT: UserId = "Demo1111111111111111111111111111111111111111";

/** Display name for a player: short address, or "demo player" for the mock's unclaimed seed player. */
export function who(user: UserId): string {
  return user === VIEWER ? "demo player" : user.length > 9 ? `${user.slice(0, 4)}…${user.slice(-4)}` : user;
}

const USDC = 1_000_000n;
const BOT_COUNT = 14;

// ---------- deterministic randomness ----------

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Rng = () => number;
const pick = <T,>(rng: Rng, xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)]!;
const gauss = (rng: Rng) => {
  const u = Math.max(rng(), 1e-9);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
};
/** Rounds micro-USDC up to a whole cent. */
const ceilCents = (micro: bigint) => ((micro + 9_999n) / 10_000n) * 10_000n;
const usdcFrom = (x: number) => ceilCents(BigInt(Math.max(1, Math.round(x * 1e6))));

// ---------- price path from candles ----------

/** Piecewise-linear intra-candle path (open → low/high → high/low → close). Display/mock only. */
function makePriceAt(candles: Candle[]) {
  return (t: number): number => {
    if (candles.length === 0) return 60_000;
    if (t < candles[0]!.time) return candles[0]!.open;
    let lo = 0;
    let hi = candles.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (candles[mid]!.time <= t) lo = mid;
      else hi = mid - 1;
    }
    const c = candles[lo]!;
    const f = Math.min(1, (t - c.time) / 60);
    if (t - c.time >= 60) return c.close;
    const pts: [number, number][] =
      c.close >= c.open
        ? [[0, c.open], [0.25, c.low], [0.75, c.high], [1, c.close]]
        : [[0, c.open], [0.25, c.high], [0.75, c.low], [1, c.close]];
    for (let k = 1; k < pts.length; k++) {
      const [x1, y1] = pts[k]!;
      const [x0, y0] = pts[k - 1]!;
      if (f <= x1) return y0 + ((y1 - y0) * (f - x0)) / (x1 - x0);
    }
    return c.close;
  };
}

function syntheticCandles(from: number, to: number, base: number, rng: Rng): Candle[] {
  const out: Candle[] = [];
  let price = base;
  for (let t = Math.floor(from / 60) * 60; t <= to; t += 60) {
    const open = price;
    const close = open * (1 + gauss(rng) * 0.0006);
    const high = Math.max(open, close) * (1 + rng() * 0.0004);
    const low = Math.min(open, close) * (1 - rng() * 0.0004);
    out.push({ time: t, open, high, low, close });
    price = close;
  }
  return out;
}

// ---------- the mock ----------

interface Scheduled {
  time: bigint;
  make: () => Action | null;
}

export interface MockDataOptions {
  /** Wall clock in ms (tests can pin it). */
  now?: () => number;
  seed?: number;
  /** Start bot activity timers after seeding (default true; tests pass false). */
  live?: boolean;
  /** Candle source (tests inject fixtures). */
  candles?: (from: number, to: number) => Promise<Candle[]>;
}

export class MockData implements PriceLandData {
  readonly kind = "mock" as const;
  private state: State = createState();
  private readonly params = DEVNET_PARAMS;
  private readonly history = new Map<string, BidRecord[]>();
  private readonly unlocks: UnlockRecord[] = [];
  private readonly listeners = new Set<(e: DataEvent) => void>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly rng: Rng;
  private readonly nowMs: () => number;
  private readonly bots: UserId[];
  private readyPromise: Promise<void> | null = null;
  private queuedObs: Observation[] = [];
  private seeded = false;
  private disposed = false;
  private adopted: UserId | null = null;
  private pendingAdopt: UserId | null = null;
  private seq = 0;

  constructor(private readonly opts: MockDataOptions = {}) {
    this.nowMs = opts.now ?? (() => Date.now());
    this.rng = mulberry32(opts.seed ?? Math.floor(Math.random() * 2 ** 31));
    const decoder = getAddressDecoder();
    const addrRng = mulberry32(0x5eed);
    this.bots = Array.from({ length: BOT_COUNT }, () =>
      decoder.decode(Uint8Array.from({ length: 32 }, () => Math.floor(addrRng() * 256))),
    );
  }

  private nowS(): bigint {
    return BigInt(Math.floor(this.nowMs() / 1000));
  }

  /** Seeding (and the bot timers) start on first use, never in the constructor: SSR stays inert. */
  ready(): Promise<void> {
    this.readyPromise ??= this.seed();
    return this.readyPromise;
  }

  // ---------- reads (copies, so callers can never reach into the engine state) ----------

  async getConfig() {
    await this.ready();
    return structuredClone(this.state.config!);
  }

  async getPeriods(range: PeriodRange) {
    await this.ready();
    const out = [];
    for (let p = range.from; p <= range.to; p++) {
      const per = this.state.periods.get(periodKey(p));
      if (per) out.push(structuredClone(per));
    }
    return out;
  }

  async getSlots(range: PeriodRange, bands?: BandRange) {
    await this.ready();
    const out: Slot[] = [];
    for (const s of this.state.slots.values()) {
      if (s.p < range.from || s.p > range.to) continue;
      if (bands && (s.i < bands.from || s.i > bands.to)) continue;
      out.push(structuredClone(s));
    }
    return out;
  }

  async getSlot(p: bigint, i: bigint) {
    await this.ready();
    const s = this.state.slots.get(slotKey(p, i));
    return s ? structuredClone(s) : null;
  }

  async getBidHistory(p: bigint, i: bigint) {
    await this.ready();
    return [...(this.history.get(slotKey(p, i)) ?? [])].reverse();
  }

  async getPlayer(user: UserId) {
    await this.ready();
    const pl = this.state.players.get(user);
    return pl ? { ...pl } : null;
  }

  async getOwnedSlots(user: UserId) {
    await this.ready();
    const out: Slot[] = [];
    for (const s of this.state.slots.values()) if (s.topBidder === user) out.push(structuredClone(s));
    return out.sort((a, b) => (a.p === b.p ? Number(a.i - b.i) : a.p > b.p ? -1 : 1));
  }

  async getWalletBalance(user: UserId) {
    await this.ready();
    return this.state.wallets.get(user) ?? 0n;
  }

  async getFrontierUnlocks() {
    await this.ready();
    return [...this.unlocks].reverse();
  }

  subscribe(listener: (e: DataEvent) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(events: DataEvent[]) {
    for (const e of events) for (const l of this.listeners) l(e);
  }

  // ---------- applying actions ----------

  /** Applies one action with the engine reducer (pure: a rejected action leaves the state as it was). */
  private apply(action: Action, now: bigint): EngineEvent[] {
    const lastBand = this.state.config?.lastObs?.band ?? null;
    const { state, events } = engineApply(this.state, action, now);
    this.state = state;
    this.record(events, now, lastBand);
    return events;
  }

  private tryApply(action: Action, now: bigint): EngineEvent[] | null {
    try {
      return this.apply(action, now);
    } catch (e) {
      if (isRuleError(e)) return null;
      throw e;
    }
  }

  /** Off-the-record top-up for bots (no history, no UI events). */
  private fund(user: UserId, amount: bigint) {
    this.state = engineApply(this.state, { type: "Fund", user, amount }, 0n).state;
  }

  /** Records history and translates engine events into UI invalidations. */
  private record(events: EngineEvent[], now: bigint, prevBand: bigint | null) {
    const out: DataEvent[] = [];
    const sig = () => `mock-${(++this.seq).toString(36)}`;
    for (const e of events) {
      switch (e.type) {
        case "BidPlaced": {
          const key = slotKey(e.p, e.i);
          const list = this.history.get(key) ?? [];
          list.push({ p: e.p, i: e.i, user: e.user, amount: e.amount, kind: "bid", fee: 0n, time: now, signature: sig() });
          this.history.set(key, list);
          out.push({ scope: "slots", p: e.p, i: e.i }, { scope: "periods", p: e.p }, { scope: "wallet", user: e.user });
          if (e.refunded) out.push({ scope: "player", user: e.refunded });
          if (e.refunded && e.refunded !== e.user) out.push({ scope: "outbid", user: e.refunded, p: e.p, i: e.i, amount: e.refundAmount });
          break;
        }
        case "Locked": {
          const key = slotKey(e.p, e.i);
          const list = this.history.get(key) ?? [];
          const prev = list.at(-1);
          list.push({ p: e.p, i: e.i, user: e.user, amount: e.lockBid, kind: "lock", fee: e.fee, time: now, signature: sig() });
          this.history.set(key, list);
          out.push({ scope: "slots", p: e.p, i: e.i }, { scope: "periods", p: e.p }, { scope: "wallet", user: e.user }, { scope: "config" });
          if (prev) {
            out.push({ scope: "player", user: prev.user });
            if (prev.user !== e.user) out.push({ scope: "outbid", user: prev.user, p: e.p, i: e.i, amount: prev.amount });
          }
          break;
        }
        case "Checkpointed": {
          out.push({ scope: "config" });
          const p = periodOf(this.params, e.time);
          if (p !== null) {
            out.push({ scope: "periods", p });
            if (prevBand !== null) out.push({ scope: "slots", p, i: prevBand });
          }
          break;
        }
        case "BandsUnlocked":
          this.unlocks.push({ fromBand: e.fromBand, toBand: e.toBand, time: now, signature: sig() });
          out.push({ scope: "unlocks" }, { scope: "config" });
          break;
        case "PeriodSettled":
          out.push({ scope: "periods", p: e.p }, { scope: "config" });
          break;
        case "RentClaimed":
          out.push({ scope: "slots", p: e.p, i: e.i }, { scope: "periods", p: e.p }, { scope: "wallet", user: e.user });
          break;
        case "RefundWithdrawn":
          out.push({ scope: "player", user: e.user }, { scope: "wallet", user: e.user });
          break;
        default:
          break;
      }
    }
    if (this.seeded) this.emit(out);
  }

  // ---------- seeding ----------

  private async loadCandles(from: number, to: number): Promise<Candle[]> {
    const source =
      this.opts.candles ??
      ((f: number, t: number) => fetchCandles({ startTime: f * 1000, endTime: t * 1000, signal: AbortSignal.timeout(8000) }));
    try {
      const candles = await source(from, to);
      if (candles.length > 10) return candles;
    } catch {
      // fall through to a synthetic path around the first live price, if any
    }
    const base = this.queuedObs[0] ? Number(this.queuedObs[0].price) / 1e8 : 60_000;
    return syntheticCandles(from, to, base, this.rng);
  }

  private async seed() {
    const P = this.params;
    const now = this.nowS();
    const pNow = periodOf(P, now) ?? 0n;
    const firstPast = pNow - 3n;
    const historyFrom = periodStart(P, firstPast) - 600n;
    const candles = await this.loadCandles(Number(historyFrom), Number(now));
    const priceAt = makePriceAt(candles);
    const p1e8 = (t: bigint) => usdTo1e8(priceAt(Number(t)));
    const bandAt = (t: bigint) => bandOf(p1e8(t), P.bands) ?? 0n;
    const rng = this.rng;

    // Mock-only ATH seed: the high before the last full period, so frontier land sits just above
    // the price and can unlock live. On-chain, athBand is the published all-time-high seed.
    const athCutoff = Number(periodStart(P, pNow - 1n));
    const preHigh = candles.filter((c) => c.time < athCutoff).reduce((m, c) => Math.max(m, c.high), 0);
    const athBandSeed = bandOf(usdTo1e8(preHigh || priceAt(Number(now))), P.bands) ?? 0n;

    const t0 = historyFrom - 3n * 3600n;
    this.apply({ type: "Initialize", admin: "admin", params: P, athBandSeed, rulebookVersion: "1.0.0" }, t0);
    for (const u of [...this.bots, VIEWER]) {
      this.apply({ type: "Register", user: u }, t0);
      this.apply({ type: "Fund", user: u, amount: u === VIEWER ? 250n * USDC : BigInt(800 + Math.floor(rng() * 4000)) * USDC }, t0);
    }

    const plan: Scheduled[] = [];

    // Past and current periods (auctions already closed): open, bid, then let checkpoints credit.
    for (let q = firstPast; q <= pNow; q++) {
      const T = periodStart(P, q);
      plan.push({ time: T - 7200n, make: () => ({ type: "OpenPeriod", p: q }) });
      this.planPeriodBids(plan, q, bandAt(T), T - 7000n, T - 5n, 1);
    }

    // Upcoming periods: auctions open now (up to openAheadPeriods ahead).
    const centerNow = bandAt(now);
    for (let q = pNow + 1n; q <= pNow + P.openAheadPeriods; q++) {
      const T = periodStart(P, q);
      const opensAt = T - P.openAheadPeriods * P.periodLen;
      const from = opensAt > now - 7200n ? opensAt : now - 7200n;
      plan.push({ time: from, make: () => ({ type: "OpenPeriod", p: q }) });
      const heat = Math.exp(-Number(q - pNow - 1n) / 9);
      this.planPeriodBids(plan, q, centerNow, from + 1n, now - 1n, heat);
    }

    // The demo player (VIEWER): rent to claim, rent ticking now, a winning slot and an outbid one.
    const visited = (q: bigint) => {
      const counts = new Map<bigint, number>();
      const end = periodEnd(P, q) < now ? periodEnd(P, q) : now;
      for (let t = periodStart(P, q); t < end; t += 30n) counts.set(bandAt(t), (counts.get(bandAt(t)) ?? 0) + 1);
      return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([b]) => b);
    };
    const viewerBid = (q: bigint, i: bigint, at: bigint, floor: bigint) =>
      plan.push({
        time: at,
        make: () => {
          const slot = this.state.slots.get(slotKey(q, i)) ?? null;
          const { min } = minNextBid(P, slot, i, this.state.config?.lastObs?.band ?? null);
          const amount = ceilCents(min > floor ? (min * 11n) / 10n : floor);
          return { type: "Bid", user: VIEWER, p: q, i, amount };
        },
      });
    const prev2 = visited(pNow - 2n);
    const prev1 = visited(pNow - 1n);
    viewerBid(pNow - 2n, prev2[1] ?? prev2[0] ?? centerNow, periodStart(P, pNow - 2n) - 90n, 3n * USDC);
    viewerBid(pNow - 1n, prev1[0] ?? centerNow, periodStart(P, pNow - 1n) - 90n, 4n * USDC);
    viewerBid(pNow, bandAt(now - 20n), periodStart(P, pNow) - 90n, 5n * USDC);
    viewerBid(pNow + 2n, centerNow + 2n, now - 600n, 3n * USDC);
    viewerBid(pNow + 3n, centerNow - 1n, now - 900n, 2n * USDC);
    plan.push({ time: now - 300n, make: () => this.botBidAction(pNow + 3n, centerNow - 1n, 1, true) });

    // Checkpoints every 30 s (under maxGap, so fully credited) along the replayed price path.
    for (let t = historyFrom; t < now - 4n; t += 30n) {
      plan.push({ time: t, make: () => ({ type: "Checkpoint", obs: { price: p1e8(t), time: t } }) });
    }

    plan.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
    for (const step of plan) {
      const action = step.make();
      if (!action) continue;
      this.tryApply(action, action.type === "Checkpoint" ? step.time + 1n : step.time);
    }

    // Bots have claimed most of the older periods.
    for (const s of [...this.state.slots.values()]) {
      if (s.p <= pNow - 2n && s.topBidder && s.topBidder !== VIEWER && rng() < 0.8) {
        this.tryApply({ type: "ClaimRent", user: s.topBidder, p: s.p, i: s.i }, now);
      }
    }

    this.seeded = true;
    if (this.pendingAdopt) this.adoptViewer(this.pendingAdopt);
    for (const obs of this.queuedObs) this.ingestObservation(obs);
    this.queuedObs = [];
    if (this.opts.live !== false && !this.disposed) this.startBots();
    this.emit([{ scope: "all" }]);
  }

  /** Bids for one period: likelier and higher near the center band, with the odd lock. */
  private planPeriodBids(plan: Scheduled[], q: bigint, center: bigint, from: bigint, to: bigint, heat: number) {
    if (to <= from) return;
    const rng = this.rng;
    const span = Number(to - from);
    const lockFrom = periodStart(this.params, q) - this.params.lockWindowSecs;
    for (let d = -22; d <= 22; d++) {
      const near = Math.exp(-((d / 8) ** 2));
      if (rng() > (0.72 * near + 0.07) * (0.35 + 0.65 * heat)) continue;
      const i = center + BigInt(d);
      const n = 1 + Math.floor(rng() * (1 + 5 * near * heat));
      for (let k = 0; k < n; k++) {
        plan.push({ time: from + BigInt(Math.floor(rng() * span)), make: () => this.botBidAction(q, i, near) });
      }
      if (rng() < 0.06 * near && to > lockFrom) {
        const at = lockFrom + BigInt(Math.floor(rng() * Number(to - lockFrom)));
        plan.push({ time: at, make: () => this.botLockAction(q, i) });
      }
    }
  }

  private botLockAction(q: bigint, i: bigint): Action | null {
    const slot = this.state.slots.get(slotKey(q, i));
    if (!slot || !slot.topBidder || slot.locked) return null;
    const locker = pick(this.rng, this.bots.filter((b) => b !== slot.topBidder));
    const { total } = lockCost(this.params, slot.topBid);
    if ((this.state.wallets.get(locker) ?? 0n) < total) {
      this.fund(locker, total * 2n);
    }
    return { type: "Lock", user: locker, p: q, i, maxCost: total };
  }

  /** A bot's next action on slot (q, i): a first bid, a raise, or (lock) a lock. */
  private botBidAction(q: bigint, i: bigint, heat: number, forceOutbid = false): Action | null {
    const P = this.params;
    const slot = this.state.slots.get(slotKey(q, i)) ?? null;
    const rng = this.rng;
    const others = this.bots.filter((b) => b !== slot?.topBidder);
    const user = pick(rng, others);
    let amount: bigint;
    if (!slot || slot.topBidder === null) {
      amount = usdcFrom(1 + rng() * 3 + heat * (2 + rng() * 14));
    } else {
      const cap = BigInt(Math.round(40 + heat * 260)) * USDC;
      if (slot.topBid > cap && !forceOutbid) return null;
      const { min } = minNextBid(P, slot, i, this.state.config?.lastObs?.band ?? null);
      amount = ceilCents((min * BigInt(1000 + Math.floor(rng() * 140))) / 1000n);
    }
    if ((this.state.wallets.get(user) ?? 0n) < amount + 50n * USDC) {
      this.fund(user, 2000n * USDC);
    }
    return { type: "Bid", user, p: q, i, amount };
  }

  // ---------- live activity ----------

  private schedule(fn: () => void, ms: number) {
    const id = setTimeout(() => {
      this.timers.delete(id);
      if (!this.disposed) fn();
    }, ms);
    this.timers.add(id);
  }

  private startBots() {
    const loop = () => {
      this.botStep();
      this.schedule(loop, 2500 + this.rng() * 4500);
    };
    const maintain = () => {
      this.maintain();
      this.schedule(maintain, 10_000);
    };
    this.schedule(loop, 2000);
    this.schedule(maintain, 1000);
  }

  /** Opens newly reachable periods and lets bots claim settled rent. */
  private maintain() {
    const P = this.params;
    const now = this.nowS();
    const pNow = periodOf(P, now) ?? 0n;
    for (let q = pNow; q <= pNow + P.openAheadPeriods; q++) {
      if (!this.state.periods.has(periodKey(q))) {
        this.tryApply({ type: "OpenPeriod", p: q }, now);
        this.emit([{ scope: "periods", p: q }]);
      }
    }
    for (const s of this.state.slots.values()) {
      if (s.p < pNow && !s.claimed && s.topBidder && this.bots.includes(s.topBidder) && this.rng() < 0.15) {
        this.tryApply({ type: "ClaimRent", user: s.topBidder, p: s.p, i: s.i }, now);
      }
    }
  }

  private botStep() {
    const P = this.params;
    const now = this.nowS();
    const pNow = periodOf(P, now) ?? 0n;
    const lastBand = this.state.config?.lastObs?.band;
    if (lastBand === undefined) return;
    const rng = this.rng;

    // Sometimes lock a contested slot that is in its lock window.
    const next = pNow + 1n;
    if (now >= periodStart(P, next) - P.lockWindowSecs && rng() < 0.12) {
      const candidates = [...this.state.slots.values()].filter((s) => s.p === next && !s.locked && s.topBidder);
      if (candidates.length) {
        const s = pick(rng, candidates);
        const action = this.botLockAction(s.p, s.i);
        if (action) this.tryApply(action, now);
        return;
      }
    }

    // Occasionally outbid a human player, so refunds and "outbid" notices happen.
    const human = [...this.state.slots.values()].filter(
      (s) => s.topBidder && !this.bots.includes(s.topBidder) && s.p > pNow && !s.locked && periodStart(P, s.p) > now,
    );
    if (human.length && rng() < 0.08) {
      const s = pick(rng, human);
      const action = this.botBidAction(s.p, s.i, 1, true);
      if (action) this.tryApply(action, now);
      return;
    }

    const q = next + BigInt(Math.min(Number(P.openAheadPeriods) - 1, Math.floor(-Math.log(Math.max(rng(), 1e-6)) * 4)));
    const i = lastBand + BigInt(Math.round(gauss(rng) * 9));
    const near = Math.exp(-(((Number(i - lastBand)) / 8) ** 2));
    const action = this.botBidAction(q, i, near);
    if (action) this.tryApply(action, now);
  }

  // ---------- live oracle ----------

  ingestObservation(obs: Observation) {
    if (!this.seeded) {
      this.queuedObs.push(obs);
      return;
    }
    const last = this.state.config?.lastObs;
    if (last && obs.time <= last.time) return;
    // Use the later of wall clock and oracle time, so a slow local clock never rejects a fresh round.
    const wall = this.nowS();
    this.tryApply({ type: "Checkpoint", obs }, wall > obs.time ? wall : obs.time);
  }

  // ---------- player actions ----------

  private toActions(user: UserId, action: UserAction): Action[] {
    const out: Action[] = [];
    // Same rule as the chain builder: a new player registers in the same transaction as a bid or lock.
    if (!this.state.players.has(user) && needsRegistration(action)) out.push({ type: "Register", user });
    switch (action.type) {
      case "Bid":
        out.push({ type: "Bid", user, p: action.p, i: action.i, amount: action.amount });
        break;
      case "Lock":
        out.push({ type: "Lock", user, p: action.p, i: action.i, maxCost: action.maxCost });
        break;
      case "ClaimRent":
        out.push({ type: "ClaimRent", user, p: action.p, i: action.i });
        break;
      case "WithdrawRefund":
        out.push({ type: "WithdrawRefund", user });
        break;
    }
    return out;
  }

  async preview(user: UserId, action: UserAction): Promise<TxPreview> {
    await this.ready();
    const now = this.nowS();
    const actions = this.toActions(user, action);
    const names = actions.map((a) => ixName(a.type));
    let sim = this.state;
    const before = sim.wallets.get(user) ?? 0n;
    let amount = 0n;
    let maxCost: bigint | null = null;
    if (action.type === "Bid") amount = action.amount;
    if (action.type === "Lock") {
      const slot = sim.slots.get(slotKey(action.p, action.i));
      amount = slot ? lockCost(this.params, slot.topBid).total : 0n;
      maxCost = action.maxCost;
    }
    const base = { action, user, instructions: names, amount, maxCost, feePayer: user, mode: "mock" as const };
    const cluster = "devnet (mock: simulated locally, nothing is sent)";
    try {
      for (const a of actions) sim = engineApply(sim, a, now).state;
      const after = sim.wallets.get(user) ?? 0n;
      return {
        ...base,
        receive: after > before ? after - before : null,
        cluster,
        programId: null,
        simulation: { ok: true, logs: actions.map((a) => `mock: ${ixName(a.type)} ok`), unitsConsumed: null },
      };
    } catch (e) {
      if (!isRuleError(e)) throw e;
      return {
        ...base,
        receive: null,
        cluster,
        programId: null,
        simulation: { ok: false, error: e.name, message: explainError(e.name), logs: [] },
      };
    }
  }

  async execute(preview: TxPreview): Promise<TxResult> {
    await this.ready();
    const now = this.nowS();
    const actions = this.toActions(preview.user, preview.action);
    // Run the whole "transaction" against the latest state first, so it is atomic: a rejected
    // step throws the engine's RuleError before anything is committed.
    let sim = this.state;
    for (const a of actions) sim = engineApply(sim, a, now).state;
    for (const a of actions) this.apply(a, now);
    this.emit([{ scope: "player", user: preview.user }, { scope: "wallet", user: preview.user }]);
    return { signature: null, mode: "mock" };
  }

  async requestFaucet(user: UserId): Promise<FaucetResult> {
    await this.ready();
    this.apply({ type: "Fund", user, amount: FAUCET_AMOUNT }, this.nowS());
    this.emit([{ scope: "wallet", user }]);
    return { amount: FAUCET_AMOUNT, signature: null };
  }

  /** Gives the seeded demo player's land, refunds and balance to the first connected address. */
  adoptViewer(user: UserId) {
    if (!this.seeded) {
      this.pendingAdopt = user;
      return;
    }
    if (this.adopted || user === VIEWER || this.state.players.has(user)) return;
    this.adopted = user;
    const s = this.state;
    const rekey = <V,>(m: Map<UserId, V>) => {
      const v = m.get(VIEWER);
      if (v !== undefined) {
        m.set(user, v);
        m.delete(VIEWER);
      }
    };
    rekey(s.players);
    rekey(s.wallets);
    // Engine states share entries between versions, so replace slots rather than editing them.
    for (const [k, slot] of s.slots) {
      if (slot.topBidder !== VIEWER && !slot.bidders.includes(VIEWER)) continue;
      s.slots.set(k, {
        ...slot,
        topBidder: slot.topBidder === VIEWER ? user : slot.topBidder,
        bidders: slot.bidders.map((b) => (b === VIEWER ? user : b)),
      });
    }
    for (const list of this.history.values()) for (const r of list) if (r.user === VIEWER) r.user = user;
    this.emit([{ scope: "all" }]);
  }

  dispose() {
    this.disposed = true;
    for (const id of this.timers) clearTimeout(id);
    this.timers.clear();
    this.listeners.clear();
  }
}

const ixName = (type: Action["type"]): string =>
  type in INSTRUCTION_NAMES ? INSTRUCTION_NAMES[type as keyof typeof INSTRUCTION_NAMES] : type;
