import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  RuleError,
  U64_MAX,
  addU64,
  bpsCeil,
  bpsFloor,
  mulDivCeil,
  mulDivFloor,
  mulDivFloor256,
  mulU64,
  subU64,
  u64,
} from "../src/index.js";

const overflow = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    expect(e).toBeInstanceOf(RuleError);
    expect((e as RuleError).name).toBe("MathOverflow");
    expect((e as RuleError).code).toBe(6031);
    return;
  }
  throw new Error("expected MathOverflow");
};

const u64Arb = fc.bigInt({ min: 0n, max: U64_MAX });

describe("u64 bounds", () => {
  it("accepts 0 and U64_MAX, rejects -1 and U64_MAX + 1", () => {
    expect(u64(0n)).toBe(0n);
    expect(u64(U64_MAX)).toBe(U64_MAX);
    overflow(() => u64(-1n));
    overflow(() => u64(U64_MAX + 1n));
  });

  it("checked add, sub and mul", () => {
    expect(addU64(U64_MAX - 1n, 1n)).toBe(U64_MAX);
    overflow(() => addU64(U64_MAX, 1n));
    expect(subU64(5n, 5n)).toBe(0n);
    overflow(() => subU64(4n, 5n));
    expect(mulU64(1n << 32n, (1n << 32n) - 1n)).toBe((1n << 64n) - (1n << 32n));
    overflow(() => mulU64(1n << 32n, 1n << 32n));
  });
});

describe("mulDivFloor / mulDivCeil", () => {
  it("rounds in the stated direction", () => {
    expect(mulDivFloor(7n, 3n, 2n)).toBe(10n);
    expect(mulDivCeil(7n, 3n, 2n)).toBe(11n);
    expect(mulDivFloor(6n, 3n, 2n)).toBe(9n);
    expect(mulDivCeil(6n, 3n, 2n)).toBe(9n);
    expect(mulDivCeil(0n, 3n, 2n)).toBe(0n);
    expect(mulDivCeil(1n, 1n, 10_000n)).toBe(1n);
    expect(mulDivFloor(1n, 1n, 10_000n)).toBe(0n);
  });

  it("uses a 128-bit intermediate: u64 × u64 / u64 never overflows when the result fits", () => {
    expect(mulDivFloor(U64_MAX, U64_MAX, U64_MAX)).toBe(U64_MAX);
    expect(mulDivCeil(U64_MAX, U64_MAX, U64_MAX)).toBe(U64_MAX);
  });

  it("fails with MathOverflow when the result does not fit u64", () => {
    overflow(() => mulDivFloor(U64_MAX, 2n, 1n));
    overflow(() => mulDivCeil(U64_MAX, U64_MAX, U64_MAX - 1n));
  });

  it("rejects a zero divisor and negative operands", () => {
    overflow(() => mulDivFloor(1n, 1n, 0n));
    overflow(() => mulDivCeil(-1n, 1n, 1n));
  });

  it("rejects an intermediate wider than 128 bits", () => {
    overflow(() => mulDivFloor(1n << 100n, 1n << 30n, 1n << 70n));
  });

  it("matches the defining inequalities (property)", () => {
    fc.assert(
      fc.property(u64Arb, u64Arb, fc.bigInt({ min: 1n, max: U64_MAX }), (a, b, d) => {
        const exact = a * b;
        if (exact / d > U64_MAX) return;
        const f = mulDivFloor(a, b, d);
        const c = mulDivCeil(a, b, d);
        expect(f * d <= exact && exact < (f + 1n) * d).toBe(true);
        expect(c * d >= exact && (c === 0n || exact > (c - 1n) * d)).toBe(true);
        expect(c - f).toBe(exact % d === 0n ? 0n : 1n);
      }),
    );
  });
});

describe("bps helpers", () => {
  it("floor and ceil at 10_000", () => {
    expect(bpsFloor(999n, 1000n)).toBe(99n);
    expect(bpsCeil(999n, 1000n)).toBe(100n);
    expect(bpsCeil(10_000_000n, 12_000n)).toBe(12_000_000n);
    expect(bpsCeil(12_000_000n, 500n)).toBe(600_000n);
  });
});

describe("mulDivFloor256", () => {
  it("allows results wider than u64 and checks 256 bits", () => {
    expect(mulDivFloor256(1n << 100n, 1n << 100n, 1n)).toBe(1n << 200n);
    overflow(() => mulDivFloor256(1n << 200n, 1n << 100n, 1n));
  });
});
