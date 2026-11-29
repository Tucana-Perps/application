// Reads the program's Config account with the Codama-generated decoder. The keeper needs
// Config.last_obs to derive public_checkpoint's remaining accounts; with several keepers running,
// the chain (not the keeper's own record) says which checkpoint came last.

import { fetchMaybeConfig, type Config } from "@priceland/client-solana";
import type { Params } from "@priceland/engine";
import type { Address, GetAccountInfoApi, Rpc } from "@solana/kit";
import type { PrevCheckpoint } from "./planner.js";

export interface ChainConfig {
  params: Params;
  oracleFeed: Address;
  rulebookVersion: string;
  athBand: bigint;
  /** Config.last_obs, or null before the first checkpoint. */
  lastObs: PrevCheckpoint | null;
  paused: boolean;
}

export interface ConfigReader {
  /** The decoded Config account, or null when it does not exist (program not initialized). */
  read(): Promise<ChainConfig | null>;
}

export function chainConfigFrom(config: Config): ChainConfig {
  const lastObs = config.lastObs.__option === "Some" ? config.lastObs.value : null;
  return {
    params: config.params,
    oracleFeed: config.oracleFeed,
    rulebookVersion: config.rulebookVersion,
    athBand: BigInt(config.athBand),
    lastObs: lastObs ? { time: lastObs.time, band: BigInt(lastObs.band), price: lastObs.price } : null,
    paused: config.paused,
  };
}

export function createConfigReader(rpc: Rpc<GetAccountInfoApi>, configAddress: Address): ConfigReader {
  return {
    async read() {
      const account = await fetchMaybeConfig(rpc, configAddress, { commitment: "confirmed" });
      return account.exists ? chainConfigFrom(account.data) : null;
    },
  };
}

/** Dotted names of the fields where two Params differ (empty when they are equal). */
export function paramsDiff(a: Params, b: Params): string[] {
  const out: string[] = [];
  const walk = (x: unknown, y: unknown, path: string): void => {
    if (typeof x === "object" && x !== null && typeof y === "object" && y !== null) {
      const keys = new Set([...Object.keys(x), ...Object.keys(y)]);
      for (const k of keys) walk((x as Record<string, unknown>)[k], (y as Record<string, unknown>)[k], path ? `${path}.${k}` : k);
    } else if (x !== y) {
      out.push(path);
    }
  };
  walk(a, b, "");
  return out;
}
