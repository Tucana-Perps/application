import { describe, expect, it } from "vitest";
// Cross-check of the @priceland/engine band math the keeper uses (it replaced the keeper's local copy).
import { band as bandOf, lower as bandLower, lowerTable, pow as bandPow } from "@priceland/engine";
import { devnetParams } from "./helpers.js";

const { bands } = devnetParams().params;
const S = bands.scale;

describe("band math (CONTRACT 'Bands')", () => {
  it("uses the rulebook constants", () => {
    expect(bands).toEqual({
      p0: 100_000_000_000n,
      r: 1_001_000_000_000_000_000n,
      scale: 1_000_000_000_000_000_000n,
      bandCount: 9216n,
    });
  });

  it("computes pow by squaring with a floor after every product", () => {
    expect(bandPow(bands, 0n)).toBe(S);
    expect(bandPow(bands, 1n)).toBe(1_001_000_000_000_000_000n);
    // bit0 clear; base = R² = 1.002001; bit1 set: result = 1.002001
    expect(bandPow(bands, 2n)).toBe(1_002_001_000_000_000_000n);
    // result = R; base = 1.002001; result = 1.001 × 1.002001 = 1.003003001
    expect(bandPow(bands, 3n)).toBe(1_003_003_001_000_000_000n);
    // i = 4: base squared twice = 1.002001² = 1.004006004001
    expect(bandPow(bands, 4n)).toBe(1_004_006_004_001_000_000n);
  });

  it("matches a hand-rolled floor for a large exponent", () => {
    // Re-implement the CONTRACT loop literally, without skipping the final squaring.
    const literal = (i: bigint) => {
      let result = S;
      let base = bands.r;
      for (let e = i; e > 0n; e >>= 1n) {
        if (e & 1n) result = (result * base) / S;
        base = (base * base) / S;
      }
      return result;
    };
    for (const i of [5n, 77n, 1000n, 4082n, 8191n, 9215n, 9216n]) expect(bandPow(bands, i)).toBe(literal(i));
  });

  it("lower(i) = floor(P0 × pow(i) / S)", () => {
    expect(bandLower(bands, 0n)).toBe(100_000_000_000n); // $1,000
    expect(bandLower(bands, 1n)).toBe(100_100_000_000n);
    expect(bandLower(bands, 2n)).toBe(100_200_100_000n);
    // lower(bandCount) ≈ $1000 × 1.001^9216 ≈ $10.0M
    const cap = Number(bandLower(bands, 9216n)) / 1e8;
    expect(cap / (1000 * 1.001 ** 9216)).toBeCloseTo(1, 9);
  });

  it("lower is strictly increasing over the whole range", () => {
    const t = lowerTable(bands);
    expect(t.length).toBe(9217);
    for (let i = 1; i < t.length; i++) expect((t[i] as bigint) > (t[i - 1] as bigint)).toBe(true);
  });

  it("band(price) is the largest i with lower(i) ≤ price", () => {
    for (const i of [0n, 1n, 2n, 100n, 4082n, 9000n, 9215n]) {
      const lo = bandLower(bands, i);
      expect(bandOf(bands, lo)).toBe(i);
      expect(bandOf(bands, bandLower(bands, i + 1n) - 1n)).toBe(i);
      if (i > 0n) expect(bandOf(bands, lo - 1n)).toBe(i - 1n);
    }
  });

  it("is undefined outside [lower(0), lower(bandCount))", () => {
    expect(bandOf(bands, bandLower(bands, 0n) - 1n)).toBeNull();
    expect(bandOf(bands, 0n)).toBeNull();
    expect(bandOf(bands, bandLower(bands, 9216n))).toBeNull();
    expect(bandOf(bands, bandLower(bands, 9216n) - 1n)).toBe(9215n);
  });

  it("agrees with a floating-point estimate away from band edges", () => {
    let seed = 12345;
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    let checked = 0;
    for (let k = 0; k < 3000; k++) {
      const usd = 1000 * Math.exp(rand() * Math.log(10_000)); // $1k .. $10M
      const price = BigInt(Math.floor(usd * 1e8));
      const estimate = Math.log(Number(price) / 1e11) / Math.log(1.001);
      if (Math.abs(estimate - Math.round(estimate)) < 1e-6) continue;
      expect(bandOf(bands, price)).toBe(BigInt(Math.floor(estimate)));
      checked++;
    }
    expect(checked).toBeGreaterThan(2900);
  });

  it("puts the fixture price ($59,225.65) in band 4083", () => {
    const price = 5_922_565_000_000n;
    const b = bandOf(bands, price);
    expect(b).toBe(4083n);
    expect(bandLower(bands, 4083n) <= price && price < bandLower(bands, 4084n)).toBe(true);
  });
});
