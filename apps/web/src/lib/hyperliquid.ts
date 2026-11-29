// Hyperliquid's free info API, used for chart history (display only) and to seed the mock.
// Settlement never uses this: the program reads Chainlink alone.

export const HYPERLIQUID_INFO_URL = "https://api.hyperliquid.xyz/info";

export interface Candle {
  /** Candle open time, Unix seconds. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export type CandleInterval = "1m" | "5m" | "15m" | "1h" | "1d";

interface RawCandle {
  t: unknown;
  o: unknown;
  h: unknown;
  l: unknown;
  c: unknown;
}

function num(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Validates the untrusted response and drops malformed rows. */
export function parseCandles(json: unknown): Candle[] {
  if (!Array.isArray(json)) return [];
  const out: Candle[] = [];
  for (const row of json as RawCandle[]) {
    if (!row || typeof row !== "object") continue;
    const t = num(row.t);
    const o = num(row.o);
    const h = num(row.h);
    const l = num(row.l);
    const c = num(row.c);
    if (t === null || o === null || h === null || l === null || c === null) continue;
    out.push({ time: Math.floor(t / 1000), open: o, high: Math.max(h, o, c), low: Math.min(l, o, c), close: c });
  }
  out.sort((a, b) => a.time - b.time);
  return out.filter((c, k) => k === 0 || c.time !== out[k - 1]!.time);
}

export async function fetchCandles(opts: {
  coin?: string;
  interval?: CandleInterval;
  startTime: number; // ms
  endTime: number; // ms
  signal?: AbortSignal;
}): Promise<Candle[]> {
  const res = await fetch(HYPERLIQUID_INFO_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      type: "candleSnapshot",
      req: { coin: opts.coin ?? "BTC", interval: opts.interval ?? "1m", startTime: opts.startTime, endTime: opts.endTime },
    }),
    signal: opts.signal,
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Hyperliquid candleSnapshot failed: ${res.status}`);
  return parseCandles(await res.json());
}

/** Display price (USD, float) → 1e-8 USD integer. Only for seeding mock data, never for money. */
export function usdTo1e8(usd: number): bigint {
  return BigInt(Math.round(usd * 1e4)) * 10_000n;
}
