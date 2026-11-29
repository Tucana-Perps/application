import { inOpenWindow, lower as bandLower, periodOf, periodStart } from "@priceland/engine";
import { address, getProgramDerivedAddress } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { PdaCache } from "../src/pdas.js";
import {
  checkpointPairs,
  creditedPieces,
  deriveCheckpointAccounts,
  deriveOpenPeriodAccounts,
  floorDiv,
  MAX_PERIOD,
  openablePeriods,
  planCheckpoint,
  planOpenPeriods,
} from "../src/planner.js";
import { devnetParams, FEED } from "./helpers.js";

const { params } = devnetParams();
const G = params.genesis; // 1795824000 = 2026-11-28T00:00:00Z
const L = params.periodLen; // 3600
const T = (p: bigint) => periodStart(params, p);
const PRICE_4083 = 5_922_565_000_000n;
const PROGRAM = address("AZuv7MoUQ3PvcNSbcK131F1giGyyKQCcCGoiXNgCYnCW");

describe("period clock", () => {
  it("T(p) and period(t)", () => {
    expect(G).toBe(1_795_824_000n);
    expect(T(0n)).toBe(G);
    expect(T(13n)).toBe(G + 13n * 3600n);
    expect(periodOf(params, T(13n))).toBe(13n);
    expect(periodOf(params, T(14n) - 1n)).toBe(13n);
    expect(periodOf(params, G - 1n)).toBeNull();
  });

  it("floorDiv floors negative values", () => {
    expect(floorDiv(7n, 2n)).toBe(3n);
    expect(floorDiv(-7n, 2n)).toBe(-4n);
    expect(floorDiv(-6n, 2n)).toBe(-3n);
    expect(floorDiv(0n, 5n)).toBe(0n);
  });
});

describe("creditedPieces", () => {
  it("credits a short interval inside one period", () => {
    expect(creditedPieces(params, T(12n) + 100n, T(12n) + 103n)).toEqual([
      { p: 12n, start: T(12n) + 100n, end: T(12n) + 103n, secs: 3n },
    ]);
  });

  it("splits at a period boundary", () => {
    expect(creditedPieces(params, T(13n) - 2n, T(13n) + 1n)).toEqual([
      { p: 12n, start: T(13n) - 2n, end: T(13n), secs: 2n },
      { p: 13n, start: T(13n), end: T(13n) + 1n, secs: 1n },
    ]);
  });

  it("an interval starting exactly on a boundary belongs to the new period only", () => {
    expect(creditedPieces(params, T(13n), T(13n) + 3n).map((x) => x.p)).toEqual([13n]);
  });

  it("an interval ending exactly on a boundary stays in the old period", () => {
    expect(creditedPieces(params, T(13n) - 3n, T(13n)).map((x) => [x.p, x.secs])).toEqual([[12n, 3n]]);
  });

  it("credits only the first maxGapSecs of a long gap", () => {
    expect(params.maxGapSecs).toBe(60n);
    const from = T(5n) + 3590n;
    expect(creditedPieces(params, from, from + 500n)).toEqual([
      { p: 5n, start: from, end: T(6n), secs: 10n },
      { p: 6n, start: T(6n), end: from + 60n, secs: 50n },
    ]);
    // Hours of downtime still credit 60 s and touch at most two periods.
    const pieces = creditedPieces(params, T(7n) + 3599n, T(7n) + 3599n + 5n * L);
    expect(pieces.map((x) => [x.p, x.secs])).toEqual([
      [7n, 1n],
      [8n, 59n],
    ]);
  });

  it("returns nothing for empty or reversed intervals", () => {
    expect(creditedPieces(params, T(3n), T(3n))).toEqual([]);
    expect(creditedPieces(params, T(3n) + 10n, T(3n))).toEqual([]);
  });

  it("drops time before genesis", () => {
    expect(creditedPieces(params, G - 30n, G + 10n)).toEqual([{ p: 0n, start: G, end: G + 10n, secs: 10n }]);
    expect(creditedPieces(params, G - 100n, G - 10n)).toEqual([]);
  });
});

describe("planCheckpoint", () => {
  const prev = { time: T(13n) + 600n, band: 4082n };

  it("first checkpoint: nothing to credit, no period or slot accounts", () => {
    const plan = planCheckpoint({ params, prev: null, obs: { price: PRICE_4083, time: T(13n) + 5n } });
    expect(plan.band).toBe(4083n);
    expect(plan.pieces).toEqual([]);
    expect(plan.pairs).toEqual([]);
    expect(plan.expectedRejection).toBeNull();
  });

  it("credits the previous band (not the new one) and passes pairs for q0 and q0 + 1", () => {
    const plan = planCheckpoint({ params, prev, obs: { price: PRICE_4083, time: prev.time + 3n } });
    expect(plan.band).toBe(4083n);
    expect(plan.pieces.map((x) => x.p)).toEqual([13n]);
    expect(plan.pairs).toEqual([
      { p: 13n, i: 4082n },
      { p: 14n, i: 4082n },
    ]);
    expect(plan.creditedSecs).toBe(3n);
    expect(plan.intervalSecs).toBe(3n);
  });

  it("passes the same two pairs across a boundary, and credits both pieces", () => {
    const p2 = { time: T(14n) - 1n, band: 4082n };
    const plan = planCheckpoint({ params, prev: p2, obs: { price: PRICE_4083, time: T(14n) + 2n } });
    expect(plan.pairs).toEqual([
      { p: 13n, i: 4082n },
      { p: 14n, i: 4082n },
    ]);
    expect(plan.pieces.map((x) => [x.p, x.secs])).toEqual([
      [13n, 1n],
      [14n, 2n],
    ]);
  });

  it("q0 is period(max(lastObs.time, genesis)), as public_checkpoint derives it", () => {
    expect(checkpointPairs(params, null)).toEqual([]);
    // A previous checkpoint exactly on a boundary belongs to the new period.
    expect(checkpointPairs(params, { time: T(14n), band: 7n }).map((x) => x.p)).toEqual([14n, 15n]);
    expect(checkpointPairs(params, { time: T(14n) - 1n, band: 7n }).map((x) => x.p)).toEqual([13n, 14n]);
    // Before genesis: q0 = 0, even when the credited interval ends before genesis.
    expect(checkpointPairs(params, { time: G - 1000n, band: 7n })).toEqual([
      { p: 0n, i: 7n },
      { p: 1n, i: 7n },
    ]);
    // At the top of the u32 seed space only the first pair exists.
    const top = { time: T(MAX_PERIOD), band: 1n };
    expect(checkpointPairs(params, top)).toEqual([{ p: MAX_PERIOD, i: 1n }]);
    expect(checkpointPairs(params, { time: T(MAX_PERIOD + 1n), band: 1n })).toEqual([]);
  });

  it("caps a long gap at maxGapSecs", () => {
    const plan = planCheckpoint({ params, prev, obs: { price: PRICE_4083, time: prev.time + 1000n } });
    expect(plan.intervalSecs).toBe(1000n);
    expect(plan.creditedSecs).toBe(60n);
  });

  it("predicts rejections in CONTRACT check order", () => {
    const obs = { price: PRICE_4083, time: prev.time + 3n };
    expect(planCheckpoint({ params, prev, obs: { ...obs, price: 0n } }).expectedRejection).toBe("OracleBadAnswer");
    expect(planCheckpoint({ params, prev, obs, now: obs.time + 31n }).expectedRejection).toBe("OracleStale");
    expect(planCheckpoint({ params, prev, obs, now: obs.time + 30n }).expectedRejection).toBeNull();
    expect(planCheckpoint({ params, prev, obs, now: obs.time - 1n }).expectedRejection).toBe("OracleStale");
    // Stale is checked before NotNewer and PriceOutOfRange.
    expect(
      planCheckpoint({ params, prev, obs: { price: 1n, time: prev.time }, now: prev.time + 100n }).expectedRejection,
    ).toBe("OracleStale");
    expect(planCheckpoint({ params, prev, obs: { ...obs, time: prev.time } }).expectedRejection).toBe("OracleNotNewer");
    expect(planCheckpoint({ params, prev, obs: { ...obs, time: prev.time - 1n } }).expectedRejection).toBe("OracleNotNewer");
    expect(planCheckpoint({ params, prev, obs: { ...obs, price: bandLower(params.bands, 0n) - 1n } }).expectedRejection).toBe(
      "PriceOutOfRange",
    );
  });

  it("applies clock tolerance only to the staleness prediction", () => {
    const obs = { price: PRICE_4083, time: prev.time + 3n };
    expect(planCheckpoint({ params, prev, obs, now: obs.time - 1n, clockToleranceSecs: 5n }).expectedRejection).toBeNull();
    expect(planCheckpoint({ params, prev, obs, now: obs.time - 6n, clockToleranceSecs: 5n }).expectedRejection).toBe(
      "OracleStale",
    );
    expect(planCheckpoint({ params, prev, obs, now: obs.time + 35n, clockToleranceSecs: 5n }).expectedRejection).toBeNull();
    expect(planCheckpoint({ params, prev, obs, now: obs.time + 36n, clockToleranceSecs: 5n }).expectedRejection).toBe(
      "OracleStale",
    );
  });
});

describe("open periods", () => {
  it("opens the current period and the next openAheadPeriods", () => {
    expect(params.openAheadPeriods).toBe(24n);
    const now = T(13n) + 400n;
    expect(openablePeriods(params, now)).toEqual({ first: 13n, last: 37n });
    expect(planOpenPeriods(params, now, () => false)).toHaveLength(25);
  });

  it("agrees with the engine's OpenPeriod window", () => {
    for (const now of [G - 30n * L, G - 24n * L, G - 1n, G, T(13n) + 400n, T(14n) - 1n, T(40n)]) {
      const range = openablePeriods(params, now);
      for (let p = 0n; p < 80n; p++) {
        const inRange = range !== null && range.first <= p && p <= range.last;
        expect(inRange, `now=${now} p=${p}`).toBe(inOpenWindow(params, p, now));
      }
    }
  });

  it("matches the CONTRACT window exactly at its edges", () => {
    // p becomes openable at T(p) − 24 × L and stays openable until T(p) + L.
    const p = 40n;
    const opensAt = T(p) - 24n * L;
    expect(openablePeriods(params, opensAt - 1n)?.last).toBe(p - 1n);
    expect(openablePeriods(params, opensAt)?.last).toBe(p);
    expect(openablePeriods(params, T(p) + L - 1n)?.first).toBe(p);
    expect(openablePeriods(params, T(p) + L)?.first).toBe(p + 1n);
  });

  it("skips periods that are already open", () => {
    const now = T(13n);
    const open = new Set([13n, 14n, 20n]);
    const out = planOpenPeriods(params, now, (p) => open.has(p));
    expect(out[0]).toBe(15n);
    expect(out).not.toContain(20n);
    expect(out).toHaveLength(22);
  });

  it("handles times before genesis", () => {
    expect(openablePeriods(params, G - 5n * L)).toEqual({ first: 0n, last: 19n });
    expect(openablePeriods(params, G - 5n * L - 1n)).toEqual({ first: 0n, last: 18n });
    expect(openablePeriods(params, G - 24n * L)).toEqual({ first: 0n, last: 0n });
    expect(openablePeriods(params, G - 24n * L - 1n)).toBeNull();
    expect(planOpenPeriods(params, G - 100n * L, () => false)).toEqual([]);
  });
});

describe("PDAs (generated helpers, cross-checked against literal seed bytes)", () => {
  const literal = async (seeds: Uint8Array[]) => (await getProgramDerivedAddress({ programAddress: PROGRAM, seeds }))[0];

  it("derives the same addresses as getProgramDerivedAddress with literal seeds (u32 LE period, u16 LE band)", async () => {
    const pdas = new PdaCache(PROGRAM);
    expect(await pdas.config()).toBe(await literal([Buffer.from("config")]));
    expect(await pdas.eventAuthority()).toBe(await literal([Buffer.from("__event_authority")]));
    expect(await pdas.period(13n)).toBe(await literal([Buffer.from("period"), Uint8Array.of(13, 0, 0, 0)]));
    expect(await pdas.period(0x01020304n)).toBe(await literal([Buffer.from("period"), Uint8Array.of(4, 3, 2, 1)]));
    expect(await pdas.slot(13n, 4083n)).toBe(
      await literal([Buffer.from("slot"), Uint8Array.of(13, 0, 0, 0), Uint8Array.of(0xf3, 0x0f)]),
    );
    expect(await pdas.period(13n)).not.toBe(await pdas.period(14n));
  });

  it("rejects values outside the seed integer widths", async () => {
    const pdas = new PdaCache(PROGRAM);
    await expect(pdas.period(2n ** 32n)).rejects.toThrow(RangeError);
    await expect(pdas.period(-1n)).rejects.toThrow(RangeError);
    await expect(pdas.slot(1n, 65536n)).rejects.toThrow(RangeError);
  });

  it("derives checkpoint and open-period account sets from a plan", async () => {
    const pdas = new PdaCache(PROGRAM);
    const plan = planCheckpoint({
      params,
      prev: { time: T(14n) - 1n, band: 4082n },
      obs: { price: PRICE_4083, time: T(14n) + 2n },
    });
    const accounts = await deriveCheckpointAccounts(pdas, address(FEED), plan);
    expect(accounts.oracle).toBe(FEED);
    expect(accounts.config).toBe(await pdas.config());
    expect(accounts.eventAuthority).toBe(await pdas.eventAuthority());
    expect(accounts.pairs).toEqual([
      { p: 13n, i: 4082n, period: await pdas.period(13n), slot: await pdas.slot(13n, 4082n) },
      { p: 14n, i: 4082n, period: await pdas.period(14n), slot: await pdas.slot(14n, 4082n) },
    ]);
    expect(await deriveOpenPeriodAccounts(pdas, 20n)).toEqual({ config: await pdas.config(), period: await pdas.period(20n) });
  });
});
