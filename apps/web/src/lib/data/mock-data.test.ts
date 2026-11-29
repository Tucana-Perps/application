import { checkInvariants, liabilities } from "@priceland/engine";
import { describe, expect, it } from "vitest";
import { band, lower } from "../bands";
import type { Candle } from "../hyperliquid";
import { DEVNET_PARAMS as P } from "../params";
import { lockWindowStart, minNextBid, periodOf, periodStart } from "../rules";
import { MockData, VIEWER } from "./mock-data";

// A fixed clock 50 minutes into period 40, with flat-ish candles around $59,170.
const NOW = Number(periodStart(P, 40n) + 3000n) * 1000;
const candles = async (from: number, to: number): Promise<Candle[]> => {
  const out: Candle[] = [];
  for (let t = Math.floor(from / 60) * 60, k = 0; t <= to; t += 60, k++) {
    const mid = 59_170 + 40 * Math.sin(k / 9);
    out.push({ time: t, open: mid, high: mid + 8, low: mid - 8, close: mid + 3 });
  }
  return out;
};

function make() {
  return new MockData({ now: () => NOW, seed: 7, live: false, candles });
}

describe("MockData", () => {
  it("seeds periods, slots, a covered past and a live demo player", async () => {
    const m = make();
    await m.ready();
    const cfg = await m.getConfig();
    expect(cfg.lastObs).not.toBeNull();
    expect(cfg.lastObs!.band).toBe(band(cfg.lastObs!.price));
    const pNow = periodOf(P, BigInt(NOW / 1000))!;
    const periods = await m.getPeriods({ from: pNow - 3n, to: pNow + 24n });
    expect(periods).toHaveLength(28);
    const slots = await m.getSlots({ from: pNow - 3n, to: pNow + 24n });
    expect(slots.length).toBeGreaterThan(100);
    expect(slots.some((s) => s.secs > 0n)).toBe(true);

    const mine = await m.getOwnedSlots(VIEWER);
    expect(mine.length).toBeGreaterThanOrEqual(3);
    expect((await m.getPlayer(VIEWER))!.refundAmount).toBeGreaterThan(0n);
    m.dispose();
  });

  it("hands the demo player to the first connected address", async () => {
    const m = make();
    await m.ready();
    const before = await m.getOwnedSlots(VIEWER);
    m.adoptViewer("Alice111111111111111111111111111111111111111");
    expect(await m.getOwnedSlots(VIEWER)).toHaveLength(0);
    expect(await m.getOwnedSlots("Alice111111111111111111111111111111111111111")).toHaveLength(before.length);
    m.dispose();
  });

  it("previews without changing state, then executes with auto-register", async () => {
    const m = make();
    await m.ready();
    const user = "Bob11111111111111111111111111111111111111111";
    await m.requestFaucet(user);
    const pNow = periodOf(P, BigInt(NOW / 1000))!;
    const cfg = await m.getConfig();
    const i = cfg.lastObs!.band + 30n;
    const p = pNow + 5n;
    const slot = await m.getSlot(p, i);
    const { min } = minNextBid(P, slot, i, cfg.lastObs!.band);

    const tooLow = await m.preview(user, { type: "Bid", p, i, amount: min - 1n });
    expect(tooLow.simulation.ok).toBe(false);

    const pv = await m.preview(user, { type: "Bid", p, i, amount: min });
    expect(pv.simulation.ok).toBe(true);
    expect(pv.instructions).toEqual(["user_register", "user_bid"]);
    expect(await m.getPlayer(user)).toBeNull();

    await m.execute(pv);
    expect((await m.getSlot(p, i))!.topBidder).toBe(user);
    expect(await m.getWalletBalance(user)).toBe(100_000_000n - min);
    m.dispose();
  });

  it("applies live observations as checkpoints and keeps escrow balanced", async () => {
    const m = make();
    await m.ready();
    const before = (await m.getConfig()).lastObs!;
    m.ingestObservation({ price: lower(before.band + 50n) + 5n, time: before.time + 3n });
    const after = await m.getConfig();
    expect(after.lastObs!.band).toBe(before.band + 50n);
    expect(after.athBand).toBeGreaterThanOrEqual(before.band + 50n);
    expect((await m.getFrontierUnlocks()).length).toBeGreaterThan(0);
    // @ts-expect-error reaching into private state for the invariant check
    const s = m.state;
    expect(liabilities(s)).toBe(s.escrow);
    checkInvariants(s);
    m.dispose();
  });

  it("rejects a lock outside the lock window in preview", async () => {
    const m = make();
    await m.ready();
    const pNow = periodOf(P, BigInt(NOW / 1000))!;
    const slots = await m.getSlots({ from: pNow + 3n, to: pNow + 3n });
    const s = slots.find((x) => x.topBidder)!;
    expect(BigInt(NOW / 1000) < lockWindowStart(P, s.p)).toBe(true);
    const pv = await m.preview(VIEWER, { type: "Lock", p: s.p, i: s.i, maxCost: 10n ** 12n });
    expect(pv.simulation).toMatchObject({ ok: false, error: "NotInLockWindow" });
    m.dispose();
  });
});
