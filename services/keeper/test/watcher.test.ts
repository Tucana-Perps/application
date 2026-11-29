import { describe, expect, it } from "vitest";
import { FeedWatcher, sleep, type FeedRound, type FeedSnapshot, type FeedTransport } from "../src/feed/watcher.js";
import { createLogger, silentLogger } from "../src/log.js";
import { buildTransmissions, loadFixture, STORE_PROGRAM } from "./helpers.js";

const snap = (timestamp: bigint, opts: { owner?: string; source?: "ws" | "poll"; decimals?: number } = {}): FeedSnapshot => ({
  owner: opts.owner ?? STORE_PROGRAM,
  data: buildTransmissions({
    rounds: [{ slot: timestamp, timestamp, answer: 6_000_000_000_000n + timestamp }],
    roundId: Number(timestamp),
    decimals: opts.decimals ?? 8,
  }),
  contextSlot: timestamp,
  source: opts.source ?? "ws",
});

function watcher(transport: FeedTransport, rounds: FeedRound[], extra: Partial<ConstructorParameters<typeof FeedWatcher>[0]> = {}) {
  return new FeedWatcher({
    transport,
    expectedOwner: STORE_PROGRAM,
    expectedDecimals: 8,
    onRound: (r) => rounds.push(r),
    log: silentLogger,
    ...extra,
  });
}

const idleTransport: FeedTransport = {
  subscribe: () => new Promise(() => {}),
  fetch: async () => null,
};

async function waitFor(cond: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error("timed out");
    await sleep(5);
  }
}

describe("FeedWatcher.handleSnapshot", () => {
  it("emits the fixture round", () => {
    const fixture = loadFixture();
    const w = watcher(idleTransport, []);
    const round = w.handleSnapshot({
      owner: fixture.value.owner,
      data: Buffer.from(fixture.value.data[0], "base64"),
      contextSlot: BigInt(fixture.context.slot),
      source: "poll",
    });
    expect(round?.answer).toBe(5922565000000n);
    expect(round?.source).toBe("poll");
  });

  it("rejects an account with the wrong owner, and says so once", () => {
    const lines: string[] = [];
    const w = watcher(idleTransport, [], { log: createLogger({ sink: (l) => lines.push(l) }) });
    const evil = "11111111111111111111111111111111";
    expect(w.handleSnapshot(snap(100n, { owner: evil }))).toBeNull();
    expect(w.handleSnapshot(snap(101n, { owner: evil }))).toBeNull();
    expect(lines.filter((l) => l.includes("wrong owner"))).toHaveLength(1);
    expect(w.latestTimestamp).toBeNull();
  });

  it("rejects decimals other than 8", () => {
    const w = watcher(idleTransport, []);
    expect(w.handleSnapshot(snap(100n, { decimals: 6 }))).toBeNull();
  });

  it("dedupes by timestamp and never goes backwards", () => {
    const w = watcher(idleTransport, []);
    expect(w.handleSnapshot(snap(100n))?.timestamp).toBe(100n);
    expect(w.handleSnapshot(snap(100n, { source: "poll" }))).toBeNull();
    expect(w.handleSnapshot(snap(99n))).toBeNull();
    expect(w.handleSnapshot(snap(103n))?.timestamp).toBe(103n);
    expect(w.latestTimestamp).toBe(103n);
  });

  it("ignores undecodable data", () => {
    const w = watcher(idleTransport, []);
    expect(w.handleSnapshot({ ...snap(100n), data: new Uint8Array(10) })).toBeNull();
  });
});

describe("FeedWatcher transport handling", () => {
  it("falls back to polling when the websocket cannot subscribe", async () => {
    let t = 1000n;
    let fetches = 0;
    const transport: FeedTransport = {
      subscribe: async () => {
        throw new Error("ws refused");
      },
      fetch: async () => {
        fetches++;
        t += 3n;
        return snap(t, { source: "poll" });
      },
    };
    const rounds: FeedRound[] = [];
    const w = watcher(transport, rounds, { pollIntervalMs: 5, reconnectMinMs: 5, reconnectMaxMs: 20 });
    w.start();
    await waitFor(() => rounds.length >= 4);
    await w.stop();
    expect(rounds.every((r) => r.source === "poll")).toBe(true);
    expect(rounds.map((r) => r.timestamp)).toEqual([...rounds.map((r) => r.timestamp)].sort((a, b) => (a < b ? -1 : 1)));
    expect(fetches).toBeGreaterThanOrEqual(4);
  });

  it("does not poll while the websocket delivers, and dedupes ws against the initial poll", async () => {
    let fetches = 0;
    const transport: FeedTransport = {
      subscribe: async (signal) =>
        (async function* () {
          for (let k = 0n; k < 20n && !signal.aborted; k++) {
            yield snap(2000n + k * 3n);
            await sleep(5, signal);
          }
          await new Promise((resolve) => signal.addEventListener("abort", resolve));
        })(),
      fetch: async () => {
        fetches++;
        return snap(2000n, { source: "poll" });
      },
    };
    const rounds: FeedRound[] = [];
    const w = watcher(transport, rounds, { pollIntervalMs: 5, wsSilenceMs: 5_000 });
    w.start();
    await waitFor(() => rounds.length >= 20);
    await sleep(30);
    await w.stop();
    expect(fetches).toBe(1); // only the start-up fetch
    expect(new Set(rounds.map((r) => r.timestamp)).size).toBe(rounds.length);
    expect(rounds).toHaveLength(20);
  });

  it("polls when the websocket is connected but silent", async () => {
    let t = 5000n;
    const transport: FeedTransport = {
      subscribe: async (signal) =>
        (async function* () {
          await new Promise((resolve) => signal.addEventListener("abort", resolve));
          yield* [];
        })(),
      fetch: async () => {
        t += 3n;
        return snap(t, { source: "poll" });
      },
    };
    const rounds: FeedRound[] = [];
    const w = watcher(transport, rounds, { pollIntervalMs: 5, wsSilenceMs: 20 });
    w.start();
    await waitFor(() => rounds.length >= 3);
    await w.stop();
    expect(rounds.every((r) => r.source === "poll")).toBe(true);
  });
});
