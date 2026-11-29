// Repo paths and rulebook files used by the deploy tools.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseParams, type Params } from "@priceland/engine";
import type { AthSeedFile } from "./ath.js";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

export const DEPLOYMENT = "solana-devnet";
export const PARAMS_FILE = join(REPO_ROOT, "rulebook/params/solana-devnet.json");
export const ATH_SEED_FILE = join(REPO_ROOT, "rulebook/params/ath-seed.devnet.json");
export const RULEBOOK_VERSION_FILE = join(REPO_ROOT, "rulebook/VERSION");

export function loadParams(path = PARAMS_FILE): { params: Params; raw: Record<string, unknown> } {
  const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  return { params: parseParams(raw), raw };
}

export function loadRulebookVersion(): string {
  return readFileSync(RULEBOOK_VERSION_FILE, "utf8").trim();
}

export function loadAthSeedFile(path = ATH_SEED_FILE): AthSeedFile {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new Error(`${path} not found: run scripts/deploy/ath-seed.sh, review it, then re-run with --write --signed-off-by "<name>"`);
  }
  return JSON.parse(text) as AthSeedFile;
}
