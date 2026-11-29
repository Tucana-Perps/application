import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { HEADER_END, TRANSMISSION_SIZE, TRANSMISSIONS_DISCRIMINATOR } from "../src/feed/decoder.js";
import { parseDeploymentParams, type DeploymentParams } from "../src/rules/params.js";

export const FEED = "6PxBx93S8x3tno1TsFZwT5VqP8drrRCbCXygEXYNkFJe";
export const STORE_PROGRAM = "HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny";

export function repoPath(rel: string): string {
  return fileURLToPath(new URL(`../../../${rel}`, import.meta.url));
}

export function devnetParams(): DeploymentParams {
  return parseDeploymentParams(JSON.parse(readFileSync(repoPath("rulebook/params/solana-devnet.json"), "utf8")));
}

export interface FixtureAccount {
  fetchedAt: string;
  address: string;
  context: { slot: number };
  value: { owner: string; data: [string, "base64"]; space: number };
}

export function loadFixture(): FixtureAccount {
  const path = fileURLToPath(new URL("./fixtures/chainlink-btc-usd-devnet.json", import.meta.url));
  return JSON.parse(readFileSync(path, "utf8")) as FixtureAccount;
}

export interface SyntheticRound {
  slot: bigint;
  timestamp: bigint;
  answer: bigint;
}

/** Builds a Transmissions account in the store program's layout. */
export function buildTransmissions(opts: {
  rounds: SyntheticRound[];
  liveCursor?: number;
  roundId?: number;
  decimals?: number;
  description?: string;
}): Uint8Array {
  const liveLength = opts.rounds.length;
  const data = new Uint8Array(HEADER_END + liveLength * TRANSMISSION_SIZE);
  const view = new DataView(data.buffer);
  data.set(TRANSMISSIONS_DISCRIMINATOR, 0);
  view.setUint8(8, 2);
  view.setUint8(9, 1);
  data.set(new TextEncoder().encode(opts.description ?? "BTC / USD"), 106);
  view.setUint8(138, opts.decimals ?? 8);
  view.setUint32(143, opts.roundId ?? 1, true);
  view.setUint8(147, 1);
  view.setUint32(148, liveLength, true);
  view.setUint32(152, opts.liveCursor ?? 0, true);
  opts.rounds.forEach((r, k) => {
    const at = HEADER_END + k * TRANSMISSION_SIZE;
    view.setBigUint64(at, r.slot, true);
    view.setUint32(at + 8, Number(r.timestamp), true);
    view.setBigUint64(at + 16, BigInt.asUintN(64, r.answer), true);
    view.setBigInt64(at + 24, r.answer >> 64n, true);
  });
  return data;
}
