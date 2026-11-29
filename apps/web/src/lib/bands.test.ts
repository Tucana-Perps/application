import { describe, expect, it } from "vitest";
import { band, DEFAULT_BANDS, isValidBand, lower, pow, upper } from "./bands";

// Reference values computed independently (Python, same integer algorithm as rulebook/CONTRACT.md).
const REFERENCE: [bigint, bigint][] = [
  [0n, 100_000_000_000n],
  [1n, 100_100_000_000n],
  [2n, 100_200_100_000n],
  [3n, 100_300_300_100n],
  [7n, 100_702_103_503n],
  [10n, 101_004_512_021n],
  [100n, 110_511_569_772n],
  [1000n, 271_692_393_223n],
  [4096n, 5_997_653_271_575n],
  [5000n, 14_804_283_616_264n],
  [9215n, 1_000_055_198_911_978n],
  [9216n, 1_001_055_254_110_890n],
];

describe("bands", () => {
  it("pow(0) is exactly the scale", () => {
    expect(pow(0n)).toBe(DEFAULT_BANDS.scale);
    expect(pow(1n)).toBe(DEFAULT_BANDS.r);
  });

  it.each(REFERENCE)("lower(%s) matches the reference", (i, expected) => {
    expect(lower(i)).toBe(expected);
  });

  it("lower is strictly increasing over every band", () => {
    let prev = lower(0n);
    for (let i = 1n; i <= DEFAULT_BANDS.bandCount; i++) {
      const cur = lower(i);
      expect(cur > prev).toBe(true);
      prev = cur;
    }
  });

  it("band() inverts lower() at both edges of every 97th band", () => {
    for (let i = 0n; i < DEFAULT_BANDS.bandCount; i += 97n) {
      expect(band(lower(i))).toBe(i);
      expect(band(upper(i) - 1n)).toBe(i);
    }
    expect(band(lower(9215n))).toBe(9215n);
    expect(band(upper(9215n) - 1n)).toBe(9215n);
  });

  it("band() of the fixture price ($59,173.90) is 4082", () => {
    expect(band(5_917_390_000_000n)).toBe(4082n);
    expect(lower(4082n)).toBe(5_914_312_534_904n);
    expect(lower(4083n)).toBe(5_920_226_847_439n);
  });

  it("band() is undefined outside [lower(0), lower(bandCount))", () => {
    expect(band(lower(0n) - 1n)).toBeNull();
    expect(band(0n)).toBeNull();
    expect(band(lower(DEFAULT_BANDS.bandCount))).toBeNull();
    expect(band(lower(0n))).toBe(0n);
  });

  it("rejects out-of-range indices", () => {
    expect(() => lower(-1n)).toThrow(RangeError);
    expect(() => lower(DEFAULT_BANDS.bandCount + 1n)).toThrow(RangeError);
    expect(isValidBand(9215n)).toBe(true);
    expect(isValidBand(9216n)).toBe(false);
    expect(isValidBand(-1n)).toBe(false);
  });
});
