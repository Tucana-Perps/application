// Loads rulebook/params/<deployment>.json. The rule parameters are parsed by @priceland/engine
// (`parseParams`), so the keeper, the web app and the vectors read them the same way; this file
// only adds the deployment header and the oracle block the keeper needs.

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseParams, type Params } from "@priceland/engine";

export type { BandParams, Params } from "@priceland/engine";

export interface OracleParams {
  kind: string;
  feed: string;
  program: string;
  decimals: number;
}

export interface DeploymentParams {
  rulebook: string;
  deployment: string;
  params: Params;
  oracle: OracleParams;
}

const DEFAULT_PARAMS_FILE = join("rulebook", "params", "solana-devnet.json");

/**
 * rulebook/params/solana-devnet.json, found by walking up from this module. The module runs from
 * src/rules (tests), dist/ (the bundle) or /app/services/keeper/dist (the Docker image), so the
 * depth differs.
 */
export function defaultParamsPath(from: string = fileURLToPath(import.meta.url)): string {
  let dir = dirname(from);
  for (;;) {
    const candidate = join(dir, DEFAULT_PARAMS_FILE);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) throw new Error(`params: ${DEFAULT_PARAMS_FILE} not found above ${dirname(from)}; set PARAMS_FILE`);
    dir = parent;
  }
}

export async function loadDeploymentParams(path: string = defaultParamsPath()): Promise<DeploymentParams> {
  const text = await readFile(path, "utf8");
  return parseDeploymentParams(JSON.parse(text) as unknown);
}

export function parseDeploymentParams(json: unknown): DeploymentParams {
  const root = obj(json, "params");
  const oracle = obj(root.oracle, "oracle");
  const params = parseParams(root);
  if (params.maxGapSecs >= params.periodLen) throw new Error("params: maxGapSecs must be < periodLen");
  return {
    rulebook: str(root.rulebook, "rulebook"),
    deployment: str(root.deployment, "deployment"),
    params,
    oracle: {
      kind: str(oracle.kind, "oracle.kind"),
      feed: str(oracle.feed, "oracle.feed"),
      program: str(oracle.program, "oracle.program"),
      decimals: Number(oracle.decimals),
    },
  };
}

function obj(v: unknown, name: string): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error(`params: ${name} must be an object`);
  return v as Record<string, unknown>;
}

function str(v: unknown, name: string): string {
  if (typeof v !== "string") throw new Error(`params: ${name} must be a string`);
  return v;
}
