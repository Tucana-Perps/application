// Deployment parameters, read straight from the rulebook so the UI can never drift from it.
// The program's Config account is the authority; these are used until it is loaded
// (for example while the program is not initialized).

import type { Params } from "@priceland/engine";
import raw from "@rulebook/params/solana-devnet.json";

export interface DeploymentInfo {
  rulebook: string;
  deployment: string;
  oracle: { kind: string; feed: string; program: string; decimals: number };
  usdcDecimals: number;
}

export function paramsFromJson(json: typeof raw): Params {
  return {
    genesis: BigInt(json.genesis),
    periodLen: BigInt(json.periodLen),
    openAheadPeriods: BigInt(json.openAheadPeriods),
    lockWindowSecs: BigInt(json.lockWindowSecs),
    minBid: BigInt(json.minBid),
    raise: {
      maxRaiseBps: BigInt(json.raise.maxRaiseBps),
      bidderDiscountBps: Object.entries(json.raise.bidderDiscountBps)
        .map(([count, bps]) => ({ count: BigInt(count), bps: BigInt(bps) }))
        .sort((a, b) => (a.count < b.count ? -1 : 1)),
      distanceDiscountBps: json.raise.distanceDiscountBps.map((d) => ({
        maxDistance: BigInt(d.maxDistance),
        bps: BigInt(d.bps),
      })),
    },
    lockMultiplierBps: BigInt(json.lockMultiplierBps),
    lockFeeBps: BigInt(json.lockFeeBps),
    takeBps: BigInt(json.takeBps),
    maxGapSecs: BigInt(json.maxGapSecs),
    maxStalenessSecs: BigInt(json.maxStalenessSecs),
    sweepDelaySecs: BigInt(json.sweepDelaySecs),
    bands: {
      p0: BigInt(json.bands.p0),
      r: BigInt(json.bands.r),
      scale: BigInt(json.bands.scale),
      bandCount: BigInt(json.bands.bandCount),
    },
  };
}

export const DEVNET_PARAMS: Params = paramsFromJson(raw);

export const DEPLOYMENT: DeploymentInfo = {
  rulebook: raw.rulebook,
  deployment: raw.deployment,
  oracle: raw.oracle,
  usdcDecimals: raw.usdc.decimals,
};
