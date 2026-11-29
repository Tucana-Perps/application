// Watches the Chainlink feed account: websocket accountNotifications first, getAccountInfo polling
// whenever the websocket is down or silent. Every update is owner-checked and decoded; rounds are
// emitted once each, in strictly increasing timestamp order.

import type { Address, Rpc, RpcSubscriptions, SolanaRpcApi, SolanaRpcSubscriptionsApi } from "@solana/kit";
import { errorMessage, type Logger } from "../log.js";
import { decodeTransmissions, type ChainlinkRound } from "./decoder.js";

export type FeedSource = "ws" | "poll";

export interface FeedSnapshot {
  owner: string;
  data: Uint8Array;
  /** Context slot of the notification or the getAccountInfo response. */
  contextSlot: bigint;
  source: FeedSource;
}

export interface FeedRound extends ChainlinkRound {
  source: FeedSource;
  receivedAtMs: number;
}

export interface FeedTransport {
  subscribe(signal: AbortSignal): Promise<AsyncIterable<FeedSnapshot>>;
  fetch(signal: AbortSignal): Promise<FeedSnapshot | null>;
}

export function createKitFeedTransport(
  rpc: Rpc<SolanaRpcApi>,
  rpcSubscriptions: RpcSubscriptions<SolanaRpcSubscriptionsApi>,
  feed: Address,
): FeedTransport {
  return {
    async subscribe(signal) {
      const notifications = await rpcSubscriptions
        .accountNotifications(feed, { encoding: "base64", commitment: "confirmed" })
        .subscribe({ abortSignal: signal });
      return (async function* () {
        for await (const n of notifications) {
          yield {
            owner: n.value.owner,
            data: Buffer.from(n.value.data[0], "base64"),
            contextSlot: n.context.slot,
            source: "ws" as const,
          };
        }
      })();
    },
    async fetch(signal) {
      const { context, value } = await rpc
        .getAccountInfo(feed, { encoding: "base64", commitment: "confirmed" })
        .send({ abortSignal: signal });
      if (!value) return null;
      return { owner: value.owner, data: Buffer.from(value.data[0], "base64"), contextSlot: context.slot, source: "poll" };
    },
  };
}

export interface FeedWatcherOptions {
  transport: FeedTransport;
  expectedOwner: string;
  expectedDecimals: number;
  onRound: (round: FeedRound) => void;
  log: Logger;
  /** How often the poller wakes up; it only fetches while the websocket is unhealthy. */
  pollIntervalMs?: number;
  /** The websocket counts as unhealthy after this long without a notification. */
  wsSilenceMs?: number;
  reconnectMinMs?: number;
  reconnectMaxMs?: number;
  now?: () => number;
}

export class FeedWatcher {
  private readonly o: Required<Omit<FeedWatcherOptions, "onRound" | "transport" | "log">>;
  private readonly abort = new AbortController();
  private loops: Promise<void>[] = [];
  private wsConnected = false;
  private lastWsMessageAt = 0;
  private polling = false;
  private lastTimestamp: bigint | null = null;
  private reportedOwners = new Set<string>();

  constructor(private readonly opts: FeedWatcherOptions) {
    this.o = {
      expectedOwner: opts.expectedOwner,
      expectedDecimals: opts.expectedDecimals,
      pollIntervalMs: opts.pollIntervalMs ?? 2_000,
      wsSilenceMs: opts.wsSilenceMs ?? 10_000,
      reconnectMinMs: opts.reconnectMinMs ?? 1_000,
      reconnectMaxMs: opts.reconnectMaxMs ?? 30_000,
      now: opts.now ?? Date.now,
    };
  }

  start(): void {
    this.loops = [this.wsLoop(), this.pollLoop()];
  }

  async stop(): Promise<void> {
    this.abort.abort();
    await Promise.allSettled(this.loops);
  }

  get latestTimestamp(): bigint | null {
    return this.lastTimestamp;
  }

  /** Validates and dedupes one account snapshot. Returns the round if it is new. */
  handleSnapshot(snap: FeedSnapshot): FeedRound | null {
    if (snap.owner !== this.o.expectedOwner) {
      if (!this.reportedOwners.has(snap.owner)) {
        this.reportedOwners.add(snap.owner);
        this.opts.log.error("feed account has the wrong owner; ignoring update", {
          owner: snap.owner,
          expected: this.o.expectedOwner,
          source: snap.source,
        });
      }
      return null;
    }
    let round: ChainlinkRound;
    try {
      round = decodeTransmissions(snap.data);
    } catch (e) {
      this.opts.log.warn("feed update could not be decoded", { error: errorMessage(e), source: snap.source });
      return null;
    }
    if (round.decimals !== this.o.expectedDecimals) {
      this.opts.log.error("feed decimals mismatch; ignoring update", {
        decimals: round.decimals,
        expected: this.o.expectedDecimals,
      });
      return null;
    }
    if (this.lastTimestamp !== null && round.timestamp <= this.lastTimestamp) return null;
    this.lastTimestamp = round.timestamp;
    return { ...round, source: snap.source, receivedAtMs: this.o.now() };
  }

  private ingest(snap: FeedSnapshot): void {
    const round = this.handleSnapshot(snap);
    if (!round) return;
    try {
      this.opts.onRound(round);
    } catch (e) {
      this.opts.log.error("round handler threw", { error: errorMessage(e) });
    }
  }

  private wsHealthy(): boolean {
    return this.wsConnected && this.o.now() - this.lastWsMessageAt < this.o.wsSilenceMs;
  }

  private async wsLoop(): Promise<void> {
    const signal = this.abort.signal;
    let backoff = this.o.reconnectMinMs;
    while (!signal.aborted) {
      try {
        const updates = await this.opts.transport.subscribe(signal);
        this.wsConnected = true;
        this.lastWsMessageAt = this.o.now();
        this.opts.log.info("feed websocket subscribed");
        for await (const snap of updates) {
          this.lastWsMessageAt = this.o.now();
          backoff = this.o.reconnectMinMs;
          this.ingest(snap);
        }
        if (signal.aborted) break;
        throw new Error("subscription ended");
      } catch (e) {
        this.wsConnected = false;
        if (signal.aborted) break;
        this.opts.log.warn("feed websocket down; polling fallback is active", {
          error: errorMessage(e),
          retryInMs: backoff,
        });
        await sleep(backoff, signal);
        backoff = Math.min(backoff * 2, this.o.reconnectMaxMs);
      }
    }
    this.wsConnected = false;
  }

  private async pollLoop(): Promise<void> {
    const signal = this.abort.signal;
    // One fetch up front so the first round does not wait for the first notification.
    await this.pollOnce(signal);
    while (!signal.aborted) {
      await sleep(this.o.pollIntervalMs, signal);
      if (signal.aborted) break;
      const healthy = this.wsHealthy();
      if (healthy) {
        if (this.polling) this.opts.log.info("feed websocket is delivering again; polling paused");
        this.polling = false;
        continue;
      }
      if (!this.polling) this.opts.log.warn("feed websocket silent or down; polling getAccountInfo");
      this.polling = true;
      await this.pollOnce(signal);
    }
  }

  private async pollOnce(signal: AbortSignal): Promise<void> {
    try {
      const snap = await this.opts.transport.fetch(signal);
      if (snap) this.ingest(snap);
      else this.opts.log.error("feed account not found");
    } catch (e) {
      if (!signal.aborted) this.opts.log.warn("feed poll failed", { error: errorMessage(e) });
    }
  }
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}
