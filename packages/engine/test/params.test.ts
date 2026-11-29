import { describe, expect, it } from "vitest";
import { EngineError, mergeJson, paramsToJson, parseBig, parseParams } from "../src/index.js";
import { DEVNET, deploymentParamsJson } from "./helpers.js";

describe("params", () => {
  it("parses rulebook/params/solana-devnet.json (spec 8.4 demo values)", () => {
    expect(DEVNET).toEqual({
      genesis: 1_795_824_000n,
      periodLen: 3_600n,
      openAheadPeriods: 24n,
      lockWindowSecs: 600n,
      minBid: 1_000_000n,
      raise: {
        maxRaiseBps: 1_000n,
        bidderDiscountBps: [
          { count: 2n, bps: 125n },
          { count: 3n, bps: 250n },
        ],
        distanceDiscountBps: [
          { maxDistance: 10n, bps: 250n },
          { maxDistance: 50n, bps: 125n },
        ],
      },
      lockMultiplierBps: 12_000n,
      lockFeeBps: 500n,
      takeBps: 1_000n,
      maxGapSecs: 60n,
      maxStalenessSecs: 30n,
      sweepDelaySecs: 604_800n,
      bands: { p0: 100_000_000_000n, r: 1_001_000_000_000_000_000n, scale: 1_000_000_000_000_000_000n, bandCount: 9_216n },
    });
  });

  it("round-trips through paramsToJson and accepts the array form of bidderDiscountBps", () => {
    expect(parseParams(paramsToJson(DEVNET))).toEqual(DEVNET);
    const arr = mergeJson(deploymentParamsJson("solana-devnet"), {
      raise: { bidderDiscountBps: [{ count: "3", bps: "250" }, { count: "2", bps: "125" }] },
    });
    expect(parseParams(arr)).toEqual(DEVNET);
  });

  it("mergeJson merges objects and replaces everything else, without mutating", () => {
    const base = { a: "1", b: { c: "2", d: "3" }, e: ["x"] };
    expect(mergeJson(base, { b: { c: "9" }, e: ["y"] })).toEqual({ a: "1", b: { c: "9", d: "3" }, e: ["y"] });
    expect(base.b.c).toBe("2");
  });

  it("rejects malformed values", () => {
    const j = deploymentParamsJson("solana-devnet");
    expect(() => parseParams(mergeJson(j, { periodLen: "0" }))).toThrow(EngineError);
    expect(() => parseParams(mergeJson(j, { periodLen: "1.5" }))).toThrow(EngineError);
    expect(() => parseParams(mergeJson(j, { minBid: "-1" }))).toThrow(EngineError);
    expect(() => parseParams(mergeJson(j, { takeBps: "10001" }))).toThrow(EngineError);
    expect(() => parseParams(mergeJson(j, { bands: { bandCount: "" } }))).toThrow(EngineError);
    expect(() => parseParams("solana-devnet")).toThrow(EngineError);
  });

  it("parseBig accepts decimal strings and safe integers only", () => {
    expect(parseBig("18446744073709551615")).toBe(18_446_744_073_709_551_615n);
    expect(parseBig(42)).toBe(42n);
    expect(() => parseBig("")).toThrow();
    expect(() => parseBig("0x10")).toThrow();
    expect(() => parseBig(" 1")).toThrow();
    expect(() => parseBig(1.5)).toThrow();
    expect(() => parseBig(2 ** 60)).toThrow();
  });
});
