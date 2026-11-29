import { describe, expect, it } from "vitest";
import type { Candle } from "../src/ath.js";
import { fetchDailyCandles, type FetchLike } from "../src/hyperliquid.js";

const DAY = 86_400_000;

function day(i: number, h = "100.0"): Candle {
  return { t: i * DAY, T: i * DAY + DAY - 1, s: "BTC", i: "1d", o: h, c: h, h, l: h, v: "0", n: 0 };
}

/** A fake info endpoint holding `total` daily candles that returns at most `limit` per request. */
function fakeApi(total: number, limit: number) {
  const bodies: Array<{ req: { startTime: number; endTime: number; coin: string; interval: string } }> = [];
  const fetchImpl: FetchLike = async (_url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    const out: Candle[] = [];
    for (let i = 0; i < total && out.length < limit; i++) {
      const c = day(i, String(1000 + i));
      if (c.t >= body.req.startTime && c.t <= body.req.endTime) out.push(c);
    }
    return { ok: true, status: 200, json: async () => out };
  };
  return { fetchImpl, bodies };
}

describe("fetchDailyCandles", () => {
  it("sends a candleSnapshot request for BTC 1d", async () => {
    const api = fakeApi(3, 5000);
    await fetchDailyCandles({ endTime: 10 * DAY, fetchImpl: api.fetchImpl });
    expect(api.bodies[0]).toEqual({ type: "candleSnapshot", req: { coin: "BTC", interval: "1d", startTime: 0, endTime: 10 * DAY } });
  });

  it("pages through the whole range", async () => {
    const api = fakeApi(12, 5);
    const candles = await fetchDailyCandles({ endTime: 100 * DAY, fetchImpl: api.fetchImpl });
    expect(candles.map((c) => c.t)).toEqual(Array.from({ length: 12 }, (_v, i) => i * DAY));
    expect(api.bodies.length).toBeGreaterThanOrEqual(3);
  });

  it("stops at endTime", async () => {
    const api = fakeApi(12, 5000);
    const candles = await fetchDailyCandles({ endTime: 4 * DAY, fetchImpl: api.fetchImpl });
    expect(candles.length).toBe(5);
  });

  it("rejects HTTP errors and malformed or unexpected candles", async () => {
    const err: FetchLike = async () => ({ ok: false, status: 429, json: async () => [] });
    await expect(fetchDailyCandles({ endTime: DAY, fetchImpl: err })).rejects.toThrow(/HTTP 429/);
    const bad: FetchLike = async () => ({ ok: true, status: 200, json: async () => [{ t: 0 }] });
    await expect(fetchDailyCandles({ endTime: DAY, fetchImpl: bad })).rejects.toThrow(/malformed/);
    const eth: FetchLike = async () => ({ ok: true, status: 200, json: async () => [{ ...day(0), s: "ETH" }] });
    await expect(fetchDailyCandles({ endTime: DAY, fetchImpl: eth })).rejects.toThrow(/unexpected candle/);
    const obj: FetchLike = async () => ({ ok: true, status: 200, json: async () => ({ error: "x" }) });
    await expect(fetchDailyCandles({ endTime: DAY, fetchImpl: obj })).rejects.toThrow(/array/);
  });
});
