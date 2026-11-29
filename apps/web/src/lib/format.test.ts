import { describe, expect, it } from "vitest";
import {
  formatBps,
  formatClock,
  formatCountdown,
  formatFixed,
  formatHour,
  formatPrice,
  formatShare,
  formatUsdc,
  formatUsdcCompact,
  parseUsdc,
  shortAddress,
} from "./format";

describe("formatFixed / formatUsdc", () => {
  it("formats micro-USDC with grouping and floor rounding by default", () => {
    expect(formatUsdc(1_234_567_891n)).toBe("1,234.56");
    expect(formatUsdc(0n)).toBe("0.00");
    expect(formatUsdc(5n)).toBe("0.00");
    expect(formatUsdc(1_000_000n, { unit: true })).toBe("1.00 USDC");
  });

  it("rounds costs up when asked, so a displayed minimum is never too low", () => {
    expect(formatUsdc(1_104_001n, { rounding: "ceil" })).toBe("1.11");
    expect(formatUsdc(1_100_000n, { rounding: "ceil" })).toBe("1.10");
    expect(formatUsdc(1_105_000n, { rounding: "half" })).toBe("1.11");
    expect(formatUsdc(1_104_999n, { rounding: "half" })).toBe("1.10");
  });

  it("shows full precision when asked", () => {
    expect(formatUsdc(1_000_001n, { decimals: 6 })).toBe("1.000001");
  });

  it("handles negatives", () => {
    expect(formatFixed(-1_500_000n, 6, 2)).toBe("-1.50");
    expect(formatFixed(-1n, 6, 2)).toBe("0.00");
  });

  it("compacts for grid cells", () => {
    expect(formatUsdcCompact(1_000_000n)).toBe("1.00");
    expect(formatUsdcCompact(9_999_999n)).toBe("9.99");
    expect(formatUsdcCompact(12_450_000n)).toBe("12.4");
    expect(formatUsdcCompact(1_234_000_000n)).toBe("1.2k");
    expect(formatUsdcCompact(3_400_000_000_000n)).toBe("3.4M");
  });
});

describe("parseUsdc", () => {
  it("parses valid amounts exactly", () => {
    expect(parseUsdc("12")).toBe(12_000_000n);
    expect(parseUsdc("12.5")).toBe(12_500_000n);
    expect(parseUsdc(" 1,000.000001 ")).toBe(1_000_000_001n);
    expect(parseUsdc(".5")).toBe(500_000n);
    expect(parseUsdc("3.")).toBe(3_000_000n);
  });

  it("rejects bad input", () => {
    for (const bad of ["", "-1", "1e3", "abc", "1.0000001", "1.2.3", "NaN"]) {
      expect(parseUsdc(bad)).toBeNull();
    }
  });

  it("round-trips with formatUsdc at full precision", () => {
    for (const v of [0n, 1n, 999_999n, 1_000_000n, 123_456_789_012n]) {
      expect(parseUsdc(formatUsdc(v, { decimals: 6 }))).toBe(v);
    }
  });
});

describe("prices, bps, addresses, time", () => {
  it("formats 1e-8 USD prices", () => {
    expect(formatPrice(5_917_390_000_000n)).toBe("$59,173.90");
    expect(formatPrice(5_914_312_534_904n, 0)).toBe("$59,143");
    expect(formatPrice(5_914_312_534_904n, 0, "ceil")).toBe("$59,144");
  });

  it("formats basis points", () => {
    expect(formatBps(625n)).toBe("6.25%");
    expect(formatBps(1000n, 1)).toBe("10.0%");
  });

  it("shortens addresses", () => {
    expect(shortAddress("HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny")).toBe("HEvS…WHny");
    expect(shortAddress("abc")).toBe("abc");
  });

  it("formats countdowns", () => {
    expect(formatCountdown(0)).toBe("0s");
    expect(formatCountdown(-5)).toBe("0s");
    expect(formatCountdown(42n)).toBe("42s");
    expect(formatCountdown(14 * 60 + 5)).toBe("14m 05s");
    expect(formatCountdown(2 * 3600 + 14 * 60 + 59)).toBe("2h 14m");
    expect(formatCountdown(26 * 3600)).toBe("1d 02h");
    expect(formatClock(522)).toBe("08:42");
    expect(formatClock(3723)).toBe("1:02:03");
  });

  it("formats hours in a given time zone", () => {
    expect(formatHour(1_795_824_000n + 14n * 3600n, "UTC")).toBe("14:00");
  });

  it("formats shares", () => {
    expect(formatShare(1800n, 3600n)).toBe("50.0%");
    expect(formatShare(1n, 3n, 2)).toBe("33.33%");
    expect(formatShare(1n, 0n)).toBe("0%");
  });
});
