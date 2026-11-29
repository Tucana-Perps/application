// CHAIN data source: the PriceLand program's accounts on devnet, through the generated client.
//
// Reads
//   Config, Period, Player: their PDAs, by getAccountInfo / getMultipleAccounts (chunks of 100).
//   Slots of the visible grid: one getProgramAccounts per period (discriminator + size + `p` memcmp).
//   Owned slots: getProgramAccounts with a memcmp on Slot.top_bidder.
//   Bid history and frontier unlocks: the program's emit_cpi events, decoded from the inner
//   instructions of the transactions that touched the slot (or Config).
// Live updates
//   One programNotifications subscription. While it is up, every decoded account lands in a local
//   store (newest RPC context slot wins), reads of already-loaded data are served from it, and
//   changes become DataEvents (including "outbid"). If it drops, reads go back to the RPC and the
//   React Query poll keeps the screens fresh until it reconnects.
// Writes
//   buildActionInstructions (./chain-instructions) → planAndSimulate (./simulate) → review dialog →
//   the wallet signs exactly the simulated message (security doc 5.1: simulate, show, then sign).

import {
  findConfigPda,
  findPeriodPda,
  findPlayerPda,
  findSlotPda,
  SLOT_DISCRIMINATOR,
} from "@priceland/client-solana";
import {
  lockAmounts,
  rentFor,
  settlementOf,
  type Config,
  type Observation,
  type Period,
  type Player,
  type Slot,
  type UserId,
} from "@priceland/engine";
import {
  address,
  getAddressEncoder,
  getBase58Decoder,
  getBase64Encoder,
  getU32Encoder,
  isAddress,
  type Address,
  type Base58EncodedBytes,
  type ReadonlyUint8Array,
  type Signature,
  type TransactionSigner,
} from "@solana/kit";
import { band as bandOf } from "../bands";
import { CLUSTER } from "../constants";
import { publicEnv } from "../env";
import { DEVNET_PARAMS } from "../params";
import type { AppClient } from "../solana-client";
import {
  bidRecordsFrom,
  decodeProgramAccount,
  eventsFromTransaction,
  findEventAuthorityPda,
  SLOT_P_OFFSET,
  SLOT_SIZE,
  SLOT_TOP_BIDDER_OFFSET,
  toEngineConfig,
  toEnginePeriod,
  toEnginePlayer,
  toEngineSlot,
  unlockRecordsFrom,
  type ChainConfigView,
  type DecodedAccount,
  type JsonTransaction,
  type PricelandEventRecord,
  type RawAccount,
} from "./chain-codec";
import { buildActionInstructions, INSTRUCTION_NAMES, userTokenAccount } from "./chain-instructions";
import { planAndSimulate } from "./simulate";
import type {
  BandRange,
  BidRecord,
  DataEvent,
  ChainStatus,
  PeriodRange,
  PriceLandData,
  TxPreview,
  TxResult,
  UnlockRecord,
  UserAction,
} from "./types";

const COMMITMENT = "confirmed" as const;
const GMA_CHUNK = 100;
const RPC_CONCURRENCY = 4;
const HISTORY_LIMIT = 40;
const CONFIG_REUSE_MS = 3_000;
const UNLOCK_SCAN_LIMIT = 60;
const SUBSCRIBE_WAIT_MS = 3000;

const b58 = getBase58Decoder();
const b64 = getBase64Encoder();
const u32le = getU32Encoder();
const addressBytes = getAddressEncoder();

async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const k = next++;
      out[k] = await fn(items[k]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

function chunks<T>(xs: readonly T[], n: number): T[][] {
  const out: T[][] = [];
  for (let k = 0; k < xs.length; k += n) out.push(xs.slice(k, k + n));
  return out;
}

/** An RPC account in base64 encoding, as getAccountInfo / getProgramAccounts / notifications return it. */
interface Base64RpcAccount {
  owner: Address;
  data: readonly [string, "base64"] | readonly string[];
}

function rawOf(account: Base64RpcAccount | null): RawAccount | null {
  if (!account) return null;
  return { owner: account.owner, data: b64.encode(account.data[0] as string) };
}

interface StoreEntry {
  /** RPC context slot of the data. */
  at: bigint;
  value: DecodedAccount | null;
  /** Subscription epoch the data was read in; only the current live epoch's data is served from the store. */
  epoch: number;
}

interface TxEvents {
  time: bigint;
  events: PricelandEventRecord[];
}

const sortOwned = (a: Slot, b: Slot) => (a.p === b.p ? (a.i < b.i ? -1 : a.i > b.i ? 1 : 0) : a.p > b.p ? -1 : 1);

export class ChainData implements PriceLandData {
  readonly programAddress: Address;
  private readonly listeners = new Set<(e: DataEvent) => void>();
  /** Browser Chainlink observation: shown only while the Config account is not readable. */
  private lastObs: Config["lastObs"] = null;

  private readonly store = new Map<Address, StoreEntry>();
  private readonly pdaCache = new Map<string, Promise<Address>>();
  private readonly playerOwners = new Map<Address, UserId>();
  /** Periods whose slots were fully loaded by getProgramAccounts while the subscription was up. */
  private readonly loadedPeriods = new Set<bigint>();
  private readonly txCache = new Map<string, Promise<TxEvents | null>>();
  private readonly unlocks: UnlockRecord[] = [];
  private newestConfigSig: Signature | null = null;

  private configPda: Address | null = null;
  private eventAuthority: Address | null = null;
  private live = false;
  private epoch = 0;
  private abort: AbortController | null = null;
  private disposed = false;
  private readyPromise: Promise<void> | null = null;
  private onFirstConnect: (() => void) | null = null;
  /** Whether any read hit the RPC before the subscription first came up. */
  private readsBeforeLive = false;

  constructor(
    private readonly client: AppClient,
    programId: string = publicEnv.programId,
  ) {
    this.programAddress = address(programId);
  }

  // ---------- lifecycle ----------

  ready(): Promise<void> {
    this.readyPromise ??= this.init();
    return this.readyPromise;
  }

  private async init() {
    [this.configPda] = await findConfigPda({ programAddress: this.programAddress });
    this.eventAuthority = await findEventAuthorityPda(this.programAddress);
    // Subscribe first (waiting briefly), so the first reads already count as live and are not
    // fetched a second time when the subscription comes up.
    const connected = new Promise<void>((resolve) => {
      this.onFirstConnect = resolve;
    });
    void this.subscribeLoop();
    await Promise.race([connected, new Promise((r) => setTimeout(r, SUBSCRIBE_WAIT_MS))]);
    try {
      await this.fetchAccounts([this.configPda]);
    } catch {
      // RPC down: getConfig falls back to rulebook params until it answers.
    }
  }

  private async subscribeLoop() {
    let backoff = 1000;
    while (!this.disposed) {
      const abort = new AbortController();
      this.abort = abort;
      try {
        const stream = await this.client.rpcSubscriptions
          .programNotifications(this.programAddress, { encoding: "base64", commitment: COMMITMENT })
          .subscribe({ abortSignal: abort.signal });
        this.live = true;
        this.epoch++;
        backoff = 1000;
        if (this.onFirstConnect) {
          this.onFirstConnect();
          this.onFirstConnect = null;
          // Reads made while waiting for the first connection missed nothing worth a refetch
          // unless ready() already gave up waiting.
          if (this.readsBeforeLive) this.emit({ scope: "all" });
        } else {
          // Reconnected: changes during the gap were missed, so refetch everything once.
          this.emit({ scope: "all" });
        }
        for await (const n of stream) {
          const raw = rawOf(n.value.account as unknown as Base64RpcAccount);
          this.put(n.value.pubkey, n.context.slot, decodeProgramAccount(this.programAddress, raw), this.epoch, true);
        }
      } catch {
        // dropped or refused: fall back to RPC reads and retry below
      } finally {
        this.live = false;
        this.loadedPeriods.clear();
        abort.abort();
      }
      if (this.disposed) return;
      await new Promise((r) => setTimeout(r, backoff));
      backoff = Math.min(backoff * 2, 30_000);
    }
  }

  dispose() {
    this.disposed = true;
    this.abort?.abort();
    this.listeners.clear();
  }

  subscribe(listener: (e: DataEvent) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(...events: DataEvent[]) {
    for (const e of events) for (const l of this.listeners) l(e);
  }

  // ---------- account store ----------

  private pda(key: string, derive: () => Promise<readonly [Address, number]>): Promise<Address> {
    let hit = this.pdaCache.get(key);
    if (!hit) {
      hit = derive().then(([a]) => a);
      this.pdaCache.set(key, hit);
    }
    return hit;
  }

  periodPda(p: bigint) {
    return this.pda(`period:${p}`, () => findPeriodPda({ p: Number(p) }, { programAddress: this.programAddress }));
  }

  slotPda(p: bigint, i: bigint) {
    return this.pda(`slot:${p},${i}`, () => findSlotPda({ p: Number(p), i: Number(i) }, { programAddress: this.programAddress }));
  }

  async playerPda(user: UserId) {
    const a = await this.pda(`player:${user}`, () => findPlayerPda({ bidder: address(user) }, { programAddress: this.programAddress }));
    this.playerOwners.set(a, user);
    return a;
  }

  /**
   * Records decoded account data seen at RPC context slot `at`. Older data never overwrites newer.
   * With `notify`, changes become DataEvents (used for subscription notifications).
   */
  private put(addr: Address, at: bigint, value: DecodedAccount | null, epoch: number, notify = false) {
    const prev = this.store.get(addr);
    if (prev && prev.at > at) return;
    this.store.set(addr, { at, value, epoch });
    if (value?.kind === "slot") this.pdaCache.set(`slot:${value.data.p},${value.data.i}`, Promise.resolve(addr));
    if (!notify || !value) return;
    switch (value.kind) {
      case "config": {
        const before = prev?.value?.kind === "config" ? prev.value.data.athBand : null;
        this.emit({ scope: "config" });
        if (before !== null && value.data.athBand > before) {
          this.noteUnlock({ fromBand: BigInt(before) + 1n, toBand: BigInt(value.data.athBand), time: BigInt(Math.floor(Date.now() / 1000)), signature: null });
          this.emit({ scope: "unlocks" });
        }
        break;
      }
      case "period":
        this.emit({ scope: "periods", p: BigInt(value.data.p) });
        break;
      case "slot": {
        const s = value.data;
        const p = BigInt(s.p);
        const i = BigInt(s.i);
        this.emit({ scope: "slots", p, i }, { scope: "periods", p });
        const old = prev?.value?.kind === "slot" ? prev.value.data : null;
        if (old && old.topBidder !== s.topBidder) {
          this.emit({ scope: "player", user: old.topBidder }, { scope: "outbid", user: old.topBidder, p, i, amount: old.topBid });
        }
        break;
      }
      case "player": {
        const user = this.playerOwners.get(addr);
        if (user) this.emit({ scope: "player", user }, { scope: "wallet", user });
        break;
      }
    }
  }

  /** Store data that is known current: read while the subscription has been up without a gap. */
  private cached(addr: Address): StoreEntry | undefined {
    const entry = this.live ? this.store.get(addr) : undefined;
    return entry && entry.epoch === this.epoch ? entry : undefined;
  }

  /** The epoch a read started in: the live epoch, or -1 (never served from the store) when not live. */
  private readEpoch(): number {
    if (!this.live && this.epoch === 0) this.readsBeforeLive = true;
    return this.live ? this.epoch : -1;
  }

  /** getMultipleAccounts in chunks; stores and returns the decoded accounts in input order. */
  private async fetchAccounts(addrs: Address[]): Promise<(DecodedAccount | null)[]> {
    const out: (DecodedAccount | null)[] = [];
    for (const part of chunks(addrs, GMA_CHUNK)) {
      const epoch = this.readEpoch();
      const { context, value } = await this.client.rpc
        .getMultipleAccounts(part, { encoding: "base64", commitment: COMMITMENT })
        .send();
      part.forEach((a, k) => {
        const decoded = decodeProgramAccount(this.programAddress, rawOf((value[k] ?? null) as Base64RpcAccount | null));
        this.put(a, context.slot, decoded, epoch);
        out.push(decoded);
      });
    }
    return out;
  }

  /** Program accounts matching `filters` (Slot accounts only), stored as they arrive. */
  private async fetchSlots(filters: { offset: bigint; bytes: ReadonlyUint8Array }[]): Promise<Slot[]> {
    const epoch = this.readEpoch();
    const { context, value } = await this.client.rpc
      .getProgramAccounts(this.programAddress, {
        encoding: "base64",
        commitment: COMMITMENT,
        withContext: true,
        filters: [
          { dataSize: SLOT_SIZE },
          { memcmp: { offset: 0n, bytes: b58.decode(SLOT_DISCRIMINATOR) as Base58EncodedBytes, encoding: "base58" } },
          ...filters.map((f) => ({
            memcmp: { offset: f.offset, bytes: b58.decode(f.bytes) as Base58EncodedBytes, encoding: "base58" as const },
          })),
        ],
      })
      .send();
    const out: Slot[] = [];
    for (const { pubkey, account } of value) {
      const decoded = decodeProgramAccount(this.programAddress, rawOf(account as unknown as Base64RpcAccount));
      if (decoded?.kind !== "slot") continue;
      this.put(pubkey, context.slot, decoded, epoch);
      out.push(toEngineSlot(decoded.data));
    }
    return out;
  }

  // ---------- config ----------

  private async configView(fresh = false): Promise<ChainConfigView | null> {
    await this.ready();
    const pda = this.configPda!;
    let entry = fresh ? undefined : this.cached(pda);
    if (!entry) {
      if (fresh) await this.fetchAccounts([pda]);
      else await this.sharedConfigFetch();
      entry = this.store.get(pda);
    }
    return entry?.value?.kind === "config" ? toEngineConfig(entry.value.data) : null;
  }

  /**
   * Non-fresh Config reads while the subscription is down: one in-flight request shared by every
   * screen, reused for CONFIG_REUSE_MS, so a page load does not fan out into many identical reads.
   */
  private configFetch: { at: number; promise: Promise<unknown> } | null = null;
  private sharedConfigFetch(): Promise<unknown> {
    const now = Date.now();
    if (!this.configFetch || now - this.configFetch.at > CONFIG_REUSE_MS) {
      const promise = this.fetchAccounts([this.configPda!]).catch((e: unknown) => {
        this.configFetch = null; // do not cache failures
        throw e;
      });
      this.configFetch = { at: now, promise };
    }
    return this.configFetch.promise;
  }

  /** Whether Config exists. Slot, bid and unlock scans are skipped until it does. */
  private async initialized(): Promise<boolean> {
    return (await this.configView().catch(() => null)) !== null;
  }

  async getStatus(): Promise<ChainStatus> {
    try {
      const view = await this.configView();
      return view
        ? { rpc: "ok", initialized: true, usdcMint: view.usdcMint, paused: view.config.paused }
        : { rpc: "ok", initialized: false, usdcMint: publicEnv.usdcMint, paused: false };
    } catch {
      return { rpc: "unreachable", initialized: false, usdcMint: publicEnv.usdcMint, paused: false };
    }
  }

  async getConfig(): Promise<Config> {
    const view = await this.configView().catch(() => null);
    if (view) return view.config;
    // Not initialized (or RPC unreachable): rulebook params and the browser's live observation.
    return {
      admin: "",
      params: DEVNET_PARAMS,
      rulebookVersion: "1.0.0",
      athBand: this.lastObs?.band ?? 0n,
      lastObs: this.lastObs,
      ledger: { treasury: 0n, eventPool: 0n },
      paused: false,
    };
  }

  ingestObservation(obs: Observation) {
    // The keeper checkpoints on-chain and Config.last_obs is what the app shows. The browser's own
    // observation is only a stand-in while the Config account cannot be read.
    const b = bandOf(obs.price, DEVNET_PARAMS.bands);
    if (b === null || (this.lastObs && obs.time <= this.lastObs.time)) return;
    this.lastObs = { ...obs, band: b };
    const pda = this.configPda;
    const entry = pda ? this.store.get(pda) : undefined;
    if (entry?.value?.kind !== "config") this.emit({ scope: "config" });
  }

  // ---------- periods and slots ----------

  async getPeriods(range: PeriodRange): Promise<Period[]> {
    await this.ready();
    if (!(await this.initialized())) return []; // no Config: no period can exist yet
    const ps: bigint[] = [];
    for (let p = range.from < 0n ? 0n : range.from; p <= range.to; p++) ps.push(p);
    const addrs = await Promise.all(ps.map((p) => this.periodPda(p)));
    const missing = addrs.filter((a) => !this.cached(a));
    if (missing.length) await this.fetchAccounts(missing);
    const out: Period[] = [];
    for (const a of addrs) {
      const v = this.store.get(a)?.value;
      if (v?.kind === "period") out.push(toEnginePeriod(v.data));
    }
    return out;
  }

  async getSlots(range: PeriodRange, bands?: BandRange): Promise<Slot[]> {
    await this.ready();
    if (!(await this.initialized())) return []; // no Config: nothing can exist yet
    const ps: bigint[] = [];
    for (let p = range.from < 0n ? 0n : range.from; p <= range.to; p++) ps.push(p);
    const perPeriod = await mapLimit(ps, RPC_CONCURRENCY, async (p) => {
      if (this.live && this.loadedPeriods.has(p)) return this.storedSlots(p);
      const epoch = this.readEpoch();
      const slots = await this.fetchSlots([{ offset: SLOT_P_OFFSET, bytes: u32le.encode(Number(p)) }]);
      // Complete only if the subscription was up for the whole fetch (no missed notifications);
      // then later reads come from the store, which notifications keep current.
      if (epoch >= 0 && this.readEpoch() === epoch) {
        this.loadedPeriods.add(p);
        return this.storedSlots(p);
      }
      return slots;
    });
    const all = perPeriod.flat();
    return bands ? all.filter((s) => s.i >= bands.from && s.i <= bands.to) : all;
  }

  private storedSlots(p: bigint): Slot[] {
    const out: Slot[] = [];
    for (const { value, epoch } of this.store.values()) {
      if (epoch === this.epoch && value?.kind === "slot" && BigInt(value.data.p) === p) out.push(toEngineSlot(value.data));
    }
    return out;
  }

  async getSlot(p: bigint, i: bigint): Promise<Slot | null> {
    await this.ready();
    const a = await this.slotPda(p, i);
    const entry = this.cached(a) ?? (await this.fetchAccounts([a]), this.store.get(a));
    return entry?.value?.kind === "slot" ? toEngineSlot(entry.value.data) : null;
  }

  async getOwnedSlots(user: UserId): Promise<Slot[]> {
    await this.ready();
    if (!(await this.initialized())) return []; // no Config: nothing can exist yet
    if (!isAddress(user)) return [];
    const slots = await this.fetchSlots([{ offset: SLOT_TOP_BIDDER_OFFSET, bytes: addressBytes.encode(address(user)) }]);
    return slots.sort(sortOwned);
  }

  // ---------- players and wallets ----------

  async getPlayer(user: UserId): Promise<Player | null> {
    await this.ready();
    if (!isAddress(user)) return null;
    const a = await this.playerPda(user);
    const entry = this.cached(a) ?? (await this.fetchAccounts([a]), this.store.get(a));
    return entry?.value?.kind === "player" ? toEnginePlayer(entry.value.data) : null;
  }

  async getWalletBalance(user: UserId): Promise<bigint> {
    if (!isAddress(user)) return 0n;
    const view = await this.configView().catch(() => null);
    const mint = view?.usdcMint ?? address(publicEnv.usdcMint);
    const ata = await userTokenAccount(address(user), mint);
    try {
      const { value } = await this.client.rpc.getTokenAccountBalance(ata, { commitment: COMMITMENT }).send();
      return BigInt(value.amount);
    } catch {
      return 0n; // no token account yet
    }
  }

  // ---------- events: bid history and frontier unlocks ----------

  private txEvents(signature: Signature): Promise<TxEvents | null> {
    let hit = this.txCache.get(signature);
    if (!hit) {
      hit = this.client.rpc
        .getTransaction(signature, { encoding: "json", maxSupportedTransactionVersion: 0, commitment: COMMITMENT })
        .send()
        .then((tx) => {
          if (!tx) return null;
          const events = eventsFromTransaction(tx as unknown as JsonTransaction, this.programAddress, this.eventAuthority!);
          return { time: BigInt(tx.blockTime ?? 0), events };
        })
        .catch(() => {
          this.txCache.delete(signature); // retry next time
          return null;
        });
      this.txCache.set(signature, hit);
    }
    return hit;
  }

  async getBidHistory(p: bigint, i: bigint): Promise<BidRecord[]> {
    await this.ready();
    if (!(await this.initialized())) return []; // no Config: nothing can exist yet
    const slot = await this.slotPda(p, i);
    const sigs = await this.client.rpc.getSignaturesForAddress(slot, { limit: HISTORY_LIMIT, commitment: COMMITMENT }).send();
    const ok = sigs.filter((s) => s.err === null);
    const txs = await mapLimit(ok, RPC_CONCURRENCY, (s) => this.txEvents(s.signature));
    const out: BidRecord[] = [];
    ok.forEach((s, k) => {
      const tx = txs[k];
      if (tx) out.push(...bidRecordsFrom(tx.events, p, i, tx.time, s.signature).reverse());
    });
    return out; // newest first, like getSignaturesForAddress
  }

  private noteUnlock(u: UnlockRecord) {
    const same = this.unlocks.findIndex((x) => x.fromBand === u.fromBand && x.toBand === u.toBand);
    if (same >= 0) {
      if (u.signature && !this.unlocks[same]!.signature) this.unlocks[same] = u;
      return;
    }
    this.unlocks.push(u);
  }

  /**
   * BandsUnlocked events from recent transactions on the Config account (checkpoints write it),
   * scanned incrementally, plus unlocks seen live through the subscription.
   */
  async getFrontierUnlocks(): Promise<UnlockRecord[]> {
    await this.ready();
    if (!(await this.initialized())) return []; // no Config: nothing can exist yet
    const sigs = await this.client.rpc
      .getSignaturesForAddress(this.configPda!, {
        limit: UNLOCK_SCAN_LIMIT,
        commitment: COMMITMENT,
        ...(this.newestConfigSig ? { until: this.newestConfigSig } : {}),
      })
      .send();
    if (sigs[0]) this.newestConfigSig = sigs[0].signature;
    const ok = sigs.filter((s) => s.err === null);
    const txs = await mapLimit(ok, RPC_CONCURRENCY, (s) => this.txEvents(s.signature));
    ok.forEach((s, k) => {
      const tx = txs[k];
      if (tx) for (const u of unlockRecordsFrom(tx.events, tx.time, s.signature)) this.noteUnlock(u);
    });
    return [...this.unlocks].sort((a, b) => (a.time > b.time ? -1 : a.time < b.time ? 1 : 0));
  }

  // ---------- actions: build, simulate, show, sign ----------

  private signerFor(user: UserId): TransactionSigner {
    let signer: TransactionSigner;
    try {
      signer = this.client.identity;
    } catch {
      throw new Error("Connect a wallet to sign PriceLand transactions.");
    }
    if (signer.address !== user) throw new Error("The connected wallet is not the selected account.");
    return signer;
  }

  /** Fresh reads (never the store) of what the builder and the preview figures depend on. */
  private async previewState(user: UserId, action: UserAction) {
    const view = await this.configView(true);
    if (!view) throw new Error("PriceLand is not initialized on this cluster yet (no Config account).");
    const playerAddr = await this.playerPda(user);
    const slotAddr = "p" in action ? await this.slotPda(action.p, action.i) : null;
    const periodAddr = "p" in action ? await this.periodPda(action.p) : null;
    const addrs = [playerAddr, slotAddr, periodAddr].filter((a): a is Address => a !== null);
    const [player, slot, period] = await this.fetchAccounts(addrs).then((xs) => [
      xs[0] ?? null,
      slotAddr ? (xs[1] ?? null) : null,
      periodAddr ? (xs[2] ?? null) : null,
    ]);
    return {
      view,
      player: player?.kind === "player" ? player.data : null,
      slot: slot?.kind === "slot" ? slot.data : null,
      period: period?.kind === "period" ? period.data : null,
      tokenAccountExists: await this.tokenAccountExists(user, view.usdcMint),
    };
  }

  /** Whether the player's USDC associated token account exists (fresh read). */
  private async tokenAccountExists(user: UserId, mint: Address): Promise<boolean> {
    const ata = await userTokenAccount(address(user), mint);
    const { value } = await this.client.rpc.getAccountInfo(ata, { encoding: "base64", commitment: COMMITMENT }).send();
    return value !== null;
  }

  async preview(user: UserId, action: UserAction): Promise<TxPreview> {
    const base = {
      action,
      user,
      instructions: [INSTRUCTION_NAMES[action.type]] as string[],
      amount: action.type === "Bid" ? action.amount : 0n,
      maxCost: action.type === "Lock" ? action.maxCost : null,
      receive: null as bigint | null,
      feePayer: user,
      cluster: CLUSTER,
      programId: this.programAddress as string,
    };
    try {
      await this.ready();
      const signer = this.signerFor(user);
      const { view, player, slot, period, tokenAccountExists } = await this.previewState(user, action);
      const params = view.config.params;
      if (action.type === "Lock") base.amount = slot ? lockAmounts(params, slot.topBid).total : action.maxCost;
      if (action.type === "WithdrawRefund") base.receive = player && player.refundAmount > 0n ? player.refundAmount : null;
      if (action.type === "ClaimRent" && slot && period) {
        const pool = period.settled ? period.pool : settlementOf(params, toEnginePeriod(period)).pool;
        base.receive = rentFor(params, pool, slot.secs);
      }
      const built = await buildActionInstructions(
        {
          programAddress: this.programAddress,
          signer,
          usdcMint: view.usdcMint,
          escrow: view.escrow,
          registered: player !== null,
          topBidder: slot?.topBidder ?? null,
          tokenAccountExists,
        },
        action,
      );
      base.instructions = built.names;
      const { message, simulation } = await planAndSimulate(this.client, built.instructions);
      return { ...base, simulation, handle: message };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return { ...base, simulation: { ok: false, error: "ClientUnavailable", message, logs: [] } };
    }
  }

  async execute(preview: TxPreview): Promise<TxResult> {
    if (!preview.simulation.ok || !preview.handle) throw new Error("Nothing to send: the simulation did not pass.");
    // The wallet signs exactly the message that was simulated and shown.
    const result = await this.client.sendTransaction(preview.handle as Parameters<AppClient["sendTransaction"]>[0]);
    // Refresh what the action touched right away (the subscription also delivers it).
    const a = preview.action;
    const touched: Address[] = [this.configPda!, await this.playerPda(preview.user)];
    if ("p" in a) touched.push(await this.slotPda(a.p, a.i), await this.periodPda(a.p));
    await this.fetchAccounts(touched).catch(() => undefined);
    const events: DataEvent[] = [{ scope: "wallet", user: preview.user }, { scope: "player", user: preview.user }, { scope: "config" }];
    if ("p" in a) events.push({ scope: "slots", p: a.p, i: a.i }, { scope: "periods", p: a.p });
    this.emit(...events);
    return { signature: result.context.signature };
  }
}
