import { getConfigDecoder, getConfigEncoder } from "@priceland/client-solana";
import { address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { chainConfigFrom, paramsDiff } from "../src/chain-config.js";
import { devnetParams, FEED } from "./helpers.js";

const { params } = devnetParams();
const SOME = address("11111111111111111111111111111112");

function encodeConfig(lastObs: { time: bigint; price: bigint; band: number } | null) {
  const bytes = getConfigEncoder().encode({
    admin: SOME,
    usdcMint: SOME,
    oracleFeed: address(FEED),
    escrow: SOME,
    params,
    rulebookVersion: "1.0.0",
    athBand: 4100,
    lastObs,
    ledger: { treasury: 0n, eventPool: 0n },
    paused: false,
    bump: 254,
    escrowBump: 253,
  });
  return getConfigDecoder().decode(bytes);
}

describe("Config account (generated decoder)", () => {
  it("maps last_obs Some to the planner's previous checkpoint", () => {
    const c = chainConfigFrom(encodeConfig({ time: 1_795_900_000n, price: 5_922_565_000_000n, band: 4083 }));
    expect(c.lastObs).toEqual({ time: 1_795_900_000n, band: 4083n, price: 5_922_565_000_000n });
    expect(c.oracleFeed).toBe(FEED);
    expect(c.athBand).toBe(4100n);
    expect(paramsDiff(c.params, params)).toEqual([]);
  });

  it("maps last_obs None to null", () => {
    expect(chainConfigFrom(encodeConfig(null)).lastObs).toBeNull();
  });

  it("names the params fields that differ", () => {
    const other = { ...params, maxGapSecs: params.maxGapSecs + 1n, bands: { ...params.bands, bandCount: 1n } };
    expect(paramsDiff(params, other)).toEqual(["maxGapSecs", "bands.bandCount"]);
  });
});
