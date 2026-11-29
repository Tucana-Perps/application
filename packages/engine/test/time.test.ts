import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  creditPieces,
  inLockWindow,
  inOpenWindow,
  lockWindowStart,
  openWindowStart,
  periodEnd,
  periodOf,
  periodStart,
  RuleError,
  U64_MAX,
} from "../src/index.js";
import { DEVNET, G, L, devnetParams } from "./helpers.js";

describe("periods", () => {
  it("T(p) = genesis + p × periodLen and period(t) inverts it", () => {
    expect(periodStart(DEVNET, 0n)).toBe(1_795_824_000n);
    expect(periodStart(DEVNET, 100n)).toBe(1_796_184_000n);
    expect(periodEnd(DEVNET, 100n)).toBe(1_796_187_600n);
    expect(periodOf(DEVNET, G)).toBe(0n);
    expect(periodOf(DEVNET, G + L - 1n)).toBe(0n);
    expect(periodOf(DEVNET, G + L)).toBe(1n);
    expect(periodOf(DEVNET, G - 1n)).toBeNull();
  });

  it("T(p) beyond u64 is MathOverflow", () => {
    expect(() => periodStart(DEVNET, U64_MAX)).toThrow(RuleError);
  });

  it("windows", () => {
    const t = periodStart(DEVNET, 100n);
    expect(openWindowStart(DEVNET, 100n)).toBe(t - 24n * 3600n);
    expect(lockWindowStart(DEVNET, 100n)).toBe(t - 600n);
    expect(inOpenWindow(DEVNET, 100n, t - 86_400n)).toBe(true);
    expect(inOpenWindow(DEVNET, 100n, t - 86_401n)).toBe(false);
    expect(inOpenWindow(DEVNET, 100n, t + 3_599n)).toBe(true);
    expect(inOpenWindow(DEVNET, 100n, t + 3_600n)).toBe(false);
    expect(inLockWindow(DEVNET, 100n, t - 600n)).toBe(true);
    expect(inLockWindow(DEVNET, 100n, t - 601n)).toBe(false);
    expect(inLockWindow(DEVNET, 100n, t - 1n)).toBe(true);
    expect(inLockWindow(DEVNET, 100n, t)).toBe(false);
  });

  it("a window start before time 0 admits every non-negative now", () => {
    const p = devnetParams({ genesis: "0" });
    expect(openWindowStart(p, 0n) < 0n).toBe(true);
    expect(inOpenWindow(p, 0n, 0n)).toBe(true);
  });
});

describe("creditPieces", () => {
  it("credits at most maxGapSecs from the start of the interval", () => {
    expect(creditPieces(DEVNET, G + 10n, G + 13n)).toEqual([{ p: 0n, start: G + 10n, secs: 3n }]);
    expect(creditPieces(DEVNET, G + 10n, G + 1_000n)).toEqual([{ p: 0n, start: G + 10n, secs: 60n }]);
    expect(creditPieces(DEVNET, G + 10n, G + 10n)).toEqual([]);
  });

  it("splits at a period boundary", () => {
    expect(creditPieces(DEVNET, G + L - 20n, G + L + 5n)).toEqual([
      { p: 0n, start: G + L - 20n, secs: 20n },
      { p: 1n, start: G + L, secs: 5n },
    ]);
    // the gap cap applies before the split
    expect(creditPieces(DEVNET, G + L - 20n, G + L + 500n)).toEqual([
      { p: 0n, start: G + L - 20n, secs: 20n },
      { p: 1n, start: G + L, secs: 40n },
    ]);
  });

  it("time before genesis is its own piece with no period", () => {
    expect(creditPieces(DEVNET, G - 10n, G + 5n)).toEqual([
      { p: null, start: G - 10n, secs: 10n },
      { p: 0n, start: G, secs: 5n },
    ]);
  });

  it("pieces are contiguous, within one period each, and sum to min(Δ, maxGap) (property)", () => {
    const p = devnetParams({ periodLen: "50", maxGapSecs: "120" });
    fc.assert(
      fc.property(fc.bigInt({ min: G - 300n, max: G + 10_000n }), fc.bigInt({ min: 0n, max: 1_000n }), (from, dt) => {
        const pieces = creditPieces(p, from, from + dt);
        let t = from;
        let sum = 0n;
        for (const piece of pieces) {
          expect(piece.start).toBe(t);
          expect(piece.secs > 0n).toBe(true);
          if (piece.p === null) expect(piece.start + piece.secs <= p.genesis).toBe(true);
          else {
            expect(piece.start >= periodStart(p, piece.p)).toBe(true);
            expect(piece.start + piece.secs <= periodEnd(p, piece.p)).toBe(true);
          }
          t += piece.secs;
          sum += piece.secs;
        }
        expect(sum).toBe(dt < 120n ? dt : 120n);
      }),
    );
  });
});
