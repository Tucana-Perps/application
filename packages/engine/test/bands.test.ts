import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_BANDS,
  RuleError,
  band,
  bandOrThrow,
  lower,
  lowerTable,
  pow,
  renderBandsJson,
  upperLimit,
  type BandParams,
} from "../src/index.js";
import { DEVNET, repoRoot, rulebookVersion } from "./helpers.js";

const B = DEFAULT_BANDS;
const S = 10n ** 18n;

/** An independent transcription of CONTRACT "Bands" pow(i), squaring after every bit. */
function contractPow(i: bigint, b: BandParams = B): bigint {
  let result = b.scale;
  let base = b.r;
  for (let e = i; e > 0n; e >>= 1n) {
    if (e & 1n) result = (result * base) / b.scale;
    base = (base * base) / b.scale;
  }
  return result;
}

describe("pow", () => {
  it("pow(0) = S, pow(1) = R, pow(2) = floor(R² / S)", () => {
    expect(pow(B, 0n)).toBe(S);
    expect(pow(B, 1n)).toBe(1_001_000_000_000_000_000n);
    expect(pow(B, 2n)).toBe(1_002_001_000_000_000_000n);
    expect(pow(B, 3n)).toBe(1_003_003_001_000_000_000n);
  });

  it("matches the contract text, with the final squaring done or skipped", () => {
    for (let i = 0n; i <= B.bandCount; i += 1n) expect(pow(B, i)).toBe(contractPow(i));
  });
});

describe("lower", () => {
  it("lower(0) is P0 = $1,000", () => {
    expect(lower(B, 0n)).toBe(100_000_000_000n);
    expect(lower(B, 1n)).toBe(100_100_000_000n);
  });

  it("deployment params use the spec 3.3 constants", () => {
    expect(DEVNET.bands).toEqual(B);
  });

  it("is never above the exact floor(P0 × 1.001^i) and at most 1 below it, for every i", () => {
    const t = lowerTable(B);
    let num = 1n;
    let den = 1n;
    for (let i = 0; i < t.length; i++) {
      const exact = (B.p0 * num) / den;
      const d = exact - (t[i] as bigint);
      expect(d >= 0n && d <= 1n, `i = ${i}`).toBe(true);
      num *= 1001n;
      den *= 1000n;
    }
  });

  it("is strictly increasing, with gaps of at least $1", () => {
    const t = lowerTable(B);
    expect(t.length).toBe(9217);
    for (let i = 1; i < t.length; i++) expect((t[i] as bigint) - (t[i - 1] as bigint) >= 100_000_000n).toBe(true);
  });

  it("tops out near $10M (lower(bandCount))", () => {
    expect(upperLimit(B)).toBe(lower(B, 9216n));
    expect(upperLimit(B)).toBe(1_001_055_254_110_890n);
  });
});

describe("band", () => {
  it("a BTC price of $60,000 is band 4096", () => {
    expect(band(B, 6_000_000_000_000n)).toBe(4096n);
    expect(lower(B, 4096n) <= 6_000_000_000_000n && 6_000_000_000_000n < lower(B, 4097n)).toBe(true);
  });

  it("edges: lower(i) is in band i, lower(i) − 1 in band i − 1", () => {
    const t = lowerTable(B);
    for (const i of [1n, 2n, 100n, 4096n, 9000n, 9215n]) {
      expect(band(B, lower(B, i))).toBe(i);
      expect(band(B, lower(B, i) - 1n)).toBe(i - 1n);
    }
    expect(band(B, t[0] as bigint)).toBe(0n);
    expect(band(B, (t[9216] as bigint) - 1n)).toBe(9215n);
  });

  it("is undefined below lower(0) and at or above lower(bandCount)", () => {
    expect(band(B, lower(B, 0n) - 1n)).toBeNull();
    expect(band(B, 0n)).toBeNull();
    expect(band(B, lower(B, 9216n))).toBeNull();
    expect(band(B, 1n << 63n)).toBeNull();
    try {
      bandOrThrow(B, 1n);
      throw new Error("expected PriceOutOfRange");
    } catch (e) {
      expect((e as RuleError).name).toBe("PriceOutOfRange");
    }
  });

  it("is the largest i with lower(i) ≤ price (property)", () => {
    const t = lowerTable(B);
    fc.assert(
      fc.property(fc.bigInt({ min: t[0] as bigint, max: (t[9216] as bigint) - 1n }), (price) => {
        const i = band(B, price);
        expect(i).not.toBeNull();
        const k = i as bigint;
        expect(lower(B, k) <= price).toBe(true);
        expect(price < lower(B, k + 1n)).toBe(true);
      }),
      { numRuns: 2000 },
    );
  });

  it("works for other band params (small bandCount)", () => {
    const small: BandParams = { ...B, bandCount: 10n };
    expect(lowerTable(small).length).toBe(11);
    expect(band(small, lower(B, 9n))).toBe(9n);
    expect(band(small, lower(B, 10n))).toBeNull();
  });
});

describe("rulebook/bands.json", () => {
  it("matches what the engine generates (run gen:bands after a change)", () => {
    const committed = readFileSync(resolve(repoRoot, "rulebook/bands.json"), "utf8");
    expect(committed).toBe(renderBandsJson(DEVNET.bands, rulebookVersion));
    const parsed = JSON.parse(committed) as { lower: string[]; count: number; params: Record<string, string> };
    expect(parsed.count).toBe(9217);
    expect(parsed.lower[0]).toBe("100000000000");
    expect(parsed.params.bandCount).toBe("9216");
  });
});
