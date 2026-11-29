// Live BTC/USD from the Chainlink devnet feed account, read straight from the RPC: the same
// account the program settles on. Websocket accountSubscribe first; a 3 s poll takes over
// whenever the socket has been quiet for longer than one oracle round.

import { address, getBase64Encoder } from "@solana/kit";
import { BTC_USD_DEVNET_FEED, ChainlinkDecodeError, decodeChainlinkFeed, type ChainlinkRound } from "./chainlink";
import type { AppClient } from "./solana-client";

export type FeedStatus = "connecting" | "live" | "error";

export interface PriceSnapshot {
  status: FeedStatus;
  round: ChainlinkRound | null;
  /** Wall-clock ms when the latest round arrived. */
  receivedAt: number;
  via: "websocket" | "poll" | null;
  error: string | null;
}

const POLL_MS = 3000;

type RpcPart = Pick<AppClient, "rpc" | "rpcSubscriptions">;

export class PriceFeed {
  private snapshot: PriceSnapshot = { status: "connecting", round: null, receivedAt: 0, via: null, error: null };
  private readonly listeners = new Set<() => void>();
  private readonly roundListeners = new Set<(round: ChainlinkRound) => void>();
  private abort: AbortController | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastWsAt = 0;
  private readonly b64 = getBase64Encoder();

  constructor(
    private readonly client: RpcPart,
    private readonly feed: string = BTC_USD_DEVNET_FEED,
  ) {}

  getSnapshot = (): PriceSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Called once per new round (strictly increasing timestamps). */
  onRound(listener: (round: ChainlinkRound) => void): () => void {
    this.roundListeners.add(listener);
    return () => this.roundListeners.delete(listener);
  }

  start() {
    if (this.abort) return;
    this.abort = new AbortController();
    void this.poll();
    void this.listen(this.abort.signal);
    this.timer = setInterval(() => {
      if (Date.now() - this.lastWsAt > POLL_MS * 1.5) void this.poll();
    }, POLL_MS);
  }

  stop() {
    this.abort?.abort();
    this.abort = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private set(next: Partial<PriceSnapshot>) {
    this.snapshot = { ...this.snapshot, ...next };
    for (const l of this.listeners) l();
  }

  private accept(owner: string, base64: string, via: "websocket" | "poll") {
    try {
      const round = decodeChainlinkFeed({ address: this.feed, owner, data: Uint8Array.from(this.b64.encode(base64)) });
      const prev = this.snapshot.round;
      if (prev && round.timestamp <= prev.timestamp) {
        if (this.snapshot.status !== "live") this.set({ status: "live", error: null });
        return;
      }
      this.set({ status: "live", round, receivedAt: Date.now(), via, error: null });
      for (const l of this.roundListeners) l(round);
    } catch (e) {
      // A wrong owner or malformed account is never shown as a price.
      const message = e instanceof ChainlinkDecodeError ? `${e.code}: ${e.message}` : String(e);
      this.set({ status: "error", error: message });
    }
  }

  private async poll() {
    try {
      const { value } = await this.client.rpc
        .getAccountInfo(address(this.feed), { encoding: "base64", commitment: "confirmed" })
        .send();
      if (!value) {
        this.set({ status: "error", error: "Feed account not found" });
        return;
      }
      this.accept(value.owner, value.data[0], "poll");
    } catch (e) {
      if (!this.snapshot.round) this.set({ status: "error", error: e instanceof Error ? e.message : String(e) });
    }
  }

  private async listen(signal: AbortSignal) {
    while (!signal.aborted) {
      try {
        const stream = await this.client.rpcSubscriptions
          .accountNotifications(address(this.feed), { encoding: "base64", commitment: "confirmed" })
          .subscribe({ abortSignal: signal });
        for await (const note of stream) {
          this.lastWsAt = Date.now();
          this.accept(note.value.owner, note.value.data[0], "websocket");
        }
      } catch {
        // fall back to polling, then retry the socket
      }
      if (signal.aborted) return;
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}
