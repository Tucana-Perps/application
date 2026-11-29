import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { band, DEFAULT_BANDS, lower } from "@priceland/engine";
import {
  computeAthSeed,
  decimalToUnits,
  formatUsd,
  maxHighCandle,
  unitsToDecimal,
  verifyAthSeedFile,
  type AthSeedFile,
  type Candle,
} from "../src/ath.js";
import { loadParams, REPO_ROOT } from "../src/rulebook.js";

function candle(t: string, h: string): Candle {
  const ms = Date.parse(t);
  return { t: ms, T: ms + 86_399_999, s: "BTC", i: "1d", o: h, c: h, h, l: h, v: "0", n: 0 };
}

describe("decimalToUnits", () => {
  it("converts exactly to 1e-8 units", () => {
    expect(decimalToUnits("126297.0")).toBe(12_629_700_000_000n);
    expect(decimalToUnits("126297")).toBe(12_629_700_000_000n);
    expect(decimalToUnits("0.00000001")).toBe(1n);
    expect(decimalToUnits("69000.12345678")).toBe(6_900_012_345_678n);
    expect(decimalToUnits("0")).toBe(0n);
  });

  it("rounds extra fractional digits down", () => {
    expect(decimalToUnits("1.123456789")).toBe(112_345_678n);
    expect(decimalToUnits("1.999999999")).toBe(199_999_999n);
  });

  it("does not go through floating point", () => {
    // 0.1 + 0.2 style errors would show up here as ...99999 or ...00001
    expect(decimalToUnits("108786.3")).toBe(10_878_630_000_000n);
    expect(decimalToUnits("9007199254740993.5")).toBe(900_719_925_474_099_350_000_000n);
  });

  it("supports other decimals", () => {
    expect(decimalToUnits("1.5", 6)).toBe(1_500_000n);
    expect(decimalToUnits("7", 0)).toBe(7n);
  });

  it("rejects malformed values", () => {
    for (const bad of ["", "-1", "1e5", "abc", "1.", ".5", "01.5", "1,000", "NaN"]) {
      expect(() => decimalToUnits(bad), bad).toThrow();
    }
  });

  it("round-trips through unitsToDecimal", () => {
    expect(unitsToDecimal(12_629_700_000_000n)).toBe("126297.00000000");
    expect(unitsToDecimal(1n)).toBe("0.00000001");
    expect(decimalToUnits(unitsToDecimal(6_900_012_345_678n))).toBe(6_900_012_345_678n);
  });

  it("formats dollars", () => {
    expect(formatUsd(12_629_003_318_892n)).toBe("$126,290.03");
    expect(formatUsd(100_000_000_000n)).toBe("$1,000.00");
  });
});

describe("band of the seed price", () => {
  it("uses the rulebook band params", () => {
    const { params } = loadParams();
    expect(params.bands).toEqual(DEFAULT_BANDS);
  });

  it("matches rulebook/bands.json lower bounds", () => {
    const table = JSON.parse(readFileSync(join(REPO_ROOT, "rulebook/bands.json"), "utf8")) as { lower: string[] };
    const price = decimalToUnits("126297.0");
    const b = band(DEFAULT_BANDS, price);
    expect(b).toBe(4841n);
    expect(table.lower[4841]).toBe(lower(DEFAULT_BANDS, 4841n).toString());
    expect(BigInt(table.lower[4841] as string) <= price).toBe(true);
    expect(price < BigInt(table.lower[4842] as string)).toBe(true);
  });

  it("is exact at band boundaries", () => {
    const l = lower(DEFAULT_BANDS, 5000n);
    expect(band(DEFAULT_BANDS, l)).toBe(5000n);
    expect(band(DEFAULT_BANDS, l - 1n)).toBe(4999n);
  });
});

describe("computeAthSeed", () => {
  const candles = [
    candle("2024-03-14", "73650.0"),
    candle("2025-10-06", "126297.0"),
    candle("2025-10-07", "126297.0"),
    candle("2026-11-28", "59620.0"),
  ];

  it("takes the max high (earliest on a tie) and its band", () => {
    expect(maxHighCandle(candles).t).toBe(Date.parse("2025-10-06"));
    const seed = computeAthSeed(candles, DEFAULT_BANDS);
    expect(seed).toMatchObject({
      maxHigh: "126297.0",
      price: 12_629_700_000_000n,
      date: "2025-10-06",
      band: 4841,
      bandLower: 12_629_003_318_892n,
      bandUpper: 12_641_632_322_211n,
      candleCount: 4,
      firstCandleDate: "2024-03-14",
      lastCandleDate: "2026-11-28",
    });
    expect(seed.bandLower <= seed.price && seed.price < seed.bandUpper).toBe(true);
  });

  it("does not depend on candle order", () => {
    expect(computeAthSeed([...candles].reverse(), DEFAULT_BANDS).band).toBe(4841);
  });

  it("rejects prices outside the band range", () => {
    expect(() => computeAthSeed([candle("2020-01-01", "999.99")], DEFAULT_BANDS)).toThrow(/outside the band range/);
    expect(() => computeAthSeed([], DEFAULT_BANDS)).toThrow(/no candles/);
  });
});

describe("verifyAthSeedFile", () => {
  const good: AthSeedFile = {
    deployment: "solana-devnet",
    note: "",
    source: { api: "x", request: {}, fetchedAt: "2026-11-29T00:00:00Z", candleCount: 1, firstCandle: "2025-10-06", lastCandle: "2025-10-06" },
    maxHigh: "126297.0",
    maxHighDate: "2025-10-06",
    maxHighCandleOpenTime: Date.parse("2025-10-06"),
    price: "12629700000000",
    priceDecimals: 8,
    athBandSeed: 4841,
    bandLower: "12629003318892",
    bandUpper: "12641632322211",
    bands: { p0: "100000000000", r: "1001000000000000000", scale: "1000000000000000000", bandCount: "9216" },
    signedOff: { by: "owner", at: "2026-11-29T00:00:00Z" },
  };

  it("accepts a consistent, signed-off file", () => {
    expect(verifyAthSeedFile(good, DEFAULT_BANDS)).toBe(4841);
  });

  it("rejects tampering and missing sign-off", () => {
    expect(() => verifyAthSeedFile({ ...good, athBandSeed: 4842 }, DEFAULT_BANDS)).toThrow(/not band\(price\)/);
    expect(() => verifyAthSeedFile({ ...good, price: "12629700000001" }, DEFAULT_BANDS)).toThrow(/maxHigh/);
    expect(() => verifyAthSeedFile({ ...good, bandLower: "1" }, DEFAULT_BANDS)).toThrow(/bandLower/);
    expect(() => verifyAthSeedFile({ ...good, signedOff: { by: "", at: "" } }, DEFAULT_BANDS)).toThrow(/signedOff/);
    expect(() => verifyAthSeedFile({ ...good, bands: { ...good.bands, bandCount: "9000" } }, DEFAULT_BANDS)).toThrow(/band params/);
    expect(() => verifyAthSeedFile({ ...good, priceDecimals: 6 }, DEFAULT_BANDS)).toThrow(/priceDecimals/);
  });
});
