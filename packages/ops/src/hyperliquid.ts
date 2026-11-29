// Hyperliquid public info API: daily BTC candles over the full available range.
// Read-only; no key needed. The endpoint returns at most ~5000 candles per request, so the
// range is walked forward from the last candle returned until nothing new comes back.
import type { Candle } from "./ath.js";

export const HYPERLIQUID_INFO_URL = "https://api.hyperliquid.xyz/info";
const DAY_MS = 86_400_000;

export interface CandleRequest {
  type: "candleSnapshot";
  req: { coin: string; interval: string; startTime: number; endTime: number };
}

export function candleRequest(startTime: number, endTime: number, coin = "BTC"): CandleRequest {
  return { type: "candleSnapshot", req: { coin, interval: "1d", startTime, endTime } };
}

function isCandle(v: unknown): v is Candle {
  if (typeof v !== "object" || v === null) return false;
  const c = v as Record<string, unknown>;
  return typeof c.t === "number" && typeof c.h === "string" && typeof c.s === "string" && typeof c.i === "string";
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

/**
 * All daily candles with open time in [startTime, endTime], de-duplicated by open time and
 * sorted. Throws on HTTP errors, malformed candles, or a coin/interval mismatch.
 */
export async function fetchDailyCandles(opts: {
  coin?: string;
  startTime?: number;
  endTime: number;
  url?: string;
  fetchImpl?: FetchLike;
}): Promise<Candle[]> {
  const coin = opts.coin ?? "BTC";
  const url = opts.url ?? HYPERLIQUID_INFO_URL;
  const doFetch: FetchLike = opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const byTime = new Map<number, Candle>();
  let start = opts.startTime ?? 0;
  for (let page = 0; page < 100; page++) {
    const res = await doFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(candleRequest(start, opts.endTime, coin)),
    });
    if (!res.ok) throw new Error(`Hyperliquid info API returned HTTP ${res.status}`);
    const body = await res.json();
    if (!Array.isArray(body)) throw new Error("Hyperliquid info API: expected an array of candles");
    let newest = -1;
    let added = 0;
    for (const c of body) {
      if (!isCandle(c)) throw new Error("Hyperliquid info API: malformed candle");
      if (c.s !== coin || c.i !== "1d") throw new Error(`Hyperliquid info API: unexpected candle ${c.s} ${c.i}`);
      if (c.t > opts.endTime) continue;
      if (!byTime.has(c.t)) added++;
      byTime.set(c.t, c);
      newest = Math.max(newest, c.t);
    }
    if (added === 0 || newest < 0) break;
    start = newest + DAY_MS;
    if (start > opts.endTime) break;
  }
  return [...byTime.values()].sort((a, b) => a.t - b.t);
}
