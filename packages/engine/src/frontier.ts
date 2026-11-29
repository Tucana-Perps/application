// Frontier land (spec 6): bands above the all-time high unlock permanently when price reaches them.
import type { Config, EngineEvent } from "./types.js";

/** A band is frontier while i > athBand. */
export function isFrontier(config: Config, i: bigint): boolean {
  return i > config.athBand;
}

/**
 * Raises athBand to `band` if it is higher and returns the BandsUnlocked event
 * { fromBand: old + 1, toBand: new }. Mutates `config`, which must be a draft copy.
 * athBand never decreases.
 */
export function raiseAthBand(config: Config, band: bigint): EngineEvent[] {
  if (band <= config.athBand) return [];
  const fromBand = config.athBand + 1n;
  config.athBand = band;
  return [{ type: "BandsUnlocked", fromBand, toBand: band }];
}
