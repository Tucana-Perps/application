// Configuration comes from environment variables only (see .env.example).
// KEEPER_KEYPAIR is never logged, echoed in errors, or kept after the signer is built.

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import {
  address,
  createKeyPairSignerFromBytes,
  getAddressDecoder,
  isAddress,
  type Address,
  type KeyPairSigner,
} from "@solana/kit";
import { isLogLevel, type LogLevel } from "./log.js";
import type { KeeperMode } from "./sender/types.js";

export const PUBLIC_DEVNET_RPC = "https://api.devnet.solana.com";

export interface KeeperConfig {
  mode: KeeperMode;
  rpcUrl: string;
  wsUrl: string;
  rpcIsPublicDefault: boolean;
  /** null in dry-run when PRICELAND_PROGRAM_ID is unset; PDAs then use a placeholder program id. */
  programId: Address | null;
  /** Raw KEEPER_KEYPAIR value (a path or a JSON byte array). Secret: never log it. */
  keypair: string | null;
  healthPort: number;
  priorityFeeMicroLamports: bigint;
  logLevel: LogLevel;
  paramsFile: string | null;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

type Env = Record<string, string | undefined>;

export function loadConfig(env: Env): KeeperConfig {
  const get = (name: string) => {
    const v = env[name]?.trim();
    return v ? v : undefined;
  };

  const modeRaw = get("MODE") ?? "dry-run";
  if (modeRaw !== "dry-run" && modeRaw !== "send") throw new ConfigError(`MODE must be "dry-run" or "send"`);
  const mode: KeeperMode = modeRaw;

  const rpcUrl = get("RPC_URL") ?? PUBLIC_DEVNET_RPC;
  const rpc = parseUrl(rpcUrl, "RPC_URL", ["http:", "https:"]);
  const wsUrl = get("WS_URL") ?? deriveWsUrl(rpc);
  parseUrl(wsUrl, "WS_URL", ["ws:", "wss:"]);

  const programRaw = get("PRICELAND_PROGRAM_ID");
  if (programRaw !== undefined && !isAddress(programRaw)) {
    throw new ConfigError("PRICELAND_PROGRAM_ID is not a valid base58 address");
  }
  const programId = programRaw === undefined ? null : address(programRaw);

  const keypair = get("KEEPER_KEYPAIR") ?? null;
  if (mode === "send") {
    if (!programId) throw new ConfigError("MODE=send requires PRICELAND_PROGRAM_ID");
    if (!keypair) throw new ConfigError("MODE=send requires KEEPER_KEYPAIR");
  }

  const healthPort = Number(get("HEALTH_PORT") ?? "8080");
  if (!Number.isInteger(healthPort) || healthPort < 0 || healthPort > 65535) {
    throw new ConfigError("HEALTH_PORT must be a port number");
  }

  const feeRaw = get("PRIORITY_FEE_MICROLAMPORTS") ?? "1000";
  if (!/^\d+$/.test(feeRaw)) throw new ConfigError("PRIORITY_FEE_MICROLAMPORTS must be a non-negative integer");

  const logLevel = get("LOG_LEVEL") ?? "info";
  if (!isLogLevel(logLevel)) throw new ConfigError("LOG_LEVEL must be debug, info, warn or error");

  return {
    mode,
    rpcUrl,
    wsUrl,
    rpcIsPublicDefault: get("RPC_URL") === undefined,
    programId,
    keypair,
    healthPort,
    priorityFeeMicroLamports: BigInt(feeRaw),
    logLevel,
    paramsFile: get("PARAMS_FILE") ?? null,
  };
}

/** Safe-to-log summary: hosts only (RPC URLs often carry API keys), keypair presence only. */
export function describeConfig(cfg: KeeperConfig): Record<string, string | number> {
  return {
    mode: cfg.mode,
    rpc: new URL(cfg.rpcUrl).host,
    ws: new URL(cfg.wsUrl).host,
    programId: cfg.programId ?? "unset (dry-run placeholder)",
    keypair: cfg.keypair ? "configured" : "none",
    healthPort: cfg.healthPort,
    priorityFeeMicroLamports: cfg.priorityFeeMicroLamports.toString(),
  };
}

/**
 * Program id used to derive PDAs in dry-run when PRICELAND_PROGRAM_ID is unset:
 * sha256("priceland-keeper:dry-run-placeholder") read as an address. Nothing lives there.
 */
export function placeholderProgramId(): Address {
  const bytes = createHash("sha256").update("priceland-keeper:dry-run-placeholder").digest();
  return getAddressDecoder().decode(new Uint8Array(bytes));
}

function parseUrl(value: string, name: string, protocols: string[]): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError(`${name} is not a valid URL`);
  }
  if (!protocols.includes(url.protocol)) throw new ConfigError(`${name} must use ${protocols.join(" or ")}`);
  return url;
}

function deriveWsUrl(rpc: URL): string {
  const ws = new URL(rpc.href);
  ws.protocol = rpc.protocol === "https:" ? "wss:" : "ws:";
  return ws.href;
}

export type ReadTextFile = (path: string) => Promise<string>;

/**
 * KEEPER_KEYPAIR is either a solana-keygen JSON byte array or a path to such a file.
 * Errors never include the value or the file contents.
 */
export async function parseKeypairBytes(
  value: string,
  readText: ReadTextFile = (p) => readFile(p, "utf8"),
): Promise<Uint8Array> {
  const trimmed = value.trim();
  let text: string;
  if (trimmed.startsWith("[")) {
    text = trimmed;
  } else {
    const path = trimmed.startsWith("~/") ? `${homedir()}/${trimmed.slice(2)}` : trimmed;
    try {
      text = await readText(path);
    } catch {
      throw new ConfigError("KEEPER_KEYPAIR: not a JSON byte array and not a readable file (value not shown)");
    }
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ConfigError("KEEPER_KEYPAIR: keypair is not valid JSON (value not shown)");
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length !== 64 ||
    !parsed.every((n) => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 255)
  ) {
    throw new ConfigError("KEEPER_KEYPAIR: expected a JSON array of 64 bytes, as written by solana-keygen");
  }
  return Uint8Array.from(parsed as number[]);
}

export async function loadKeeperSigner(value: string): Promise<KeyPairSigner> {
  const bytes = await parseKeypairBytes(value);
  try {
    return await createKeyPairSignerFromBytes(bytes);
  } catch {
    throw new ConfigError("KEEPER_KEYPAIR: bytes are not a valid ed25519 keypair (value not shown)");
  } finally {
    bytes.fill(0);
  }
}
