import { describe, expect, it } from "vitest";
import { defaultParamsPath, loadDeploymentParams, parseDeploymentParams } from "../src/rules/params.js";
import { FEED, repoPath, STORE_PROGRAM } from "./helpers.js";

describe("params loader", () => {
  it("finds rulebook/params/solana-devnet.json from the module location", () => {
    expect(defaultParamsPath()).toBe(repoPath("rulebook/params/solana-devnet.json"));
  });

  it("loads the devnet deployment as bigints", async () => {
    const d = await loadDeploymentParams();
    expect(d.rulebook).toBe("1.0.0");
    expect(d.deployment).toBe("solana-devnet");
    expect(d.params.genesis).toBe(1_795_824_000n);
    expect(d.params.periodLen).toBe(3600n);
    expect(d.params.openAheadPeriods).toBe(24n);
    expect(d.params.maxGapSecs).toBe(60n);
    expect(d.params.maxStalenessSecs).toBe(30n);
    expect(d.params.raise.bidderDiscountBps).toEqual([
      { count: 2n, bps: 125n },
      { count: 3n, bps: 250n },
    ]);
    expect(d.oracle).toEqual({ kind: "chainlink-solana", feed: FEED, program: STORE_PROGRAM, decimals: 8 });
  });

  it("rejects malformed params", () => {
    expect(() => parseDeploymentParams({})).toThrow(/params/);
    expect(() => parseDeploymentParams(null)).toThrow(/params/);
  });
});
