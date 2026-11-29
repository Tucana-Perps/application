// Read-only health endpoint (security doc 5.3: no inbound endpoints except GET /health) and the
// alert rules: last checkpoint older than 30 s, or keeper wallet below 1 SOL.

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { formatFixed, LAMPORTS_PER_SOL, lamportsToSolNumber } from "./format.js";
import type { Logger } from "./log.js";
import type { KeeperMode } from "./sender/types.js";

export const CHECKPOINT_AGE_ALERT_SECS = 30;
export const MIN_WALLET_LAMPORTS = 1n * LAMPORTS_PER_SOL;

export interface KeeperStatus {
  mode: KeeperMode;
  startedAtMs: number;
  /** Last checkpoint that landed (send), was logged (dry-run), or was already on chain. */
  lastCheckpointAtMs: number | null;
  lastRound: { roundId: number; time: bigint; price: bigint } | null;
  /** null when no keypair is configured or the balance is not known yet. */
  walletLamports: bigint | null;
}

export interface HealthBody {
  lastCheckpointAgeSecs: number | null;
  lastRoundTime: number | null;
  lastPrice: number | null;
  walletSol: number | null;
  mode: KeeperMode;
  warnings: string[];
}

export function newStatus(mode: KeeperMode, nowMs: number): KeeperStatus {
  return { mode, startedAtMs: nowMs, lastCheckpointAtMs: null, lastRound: null, walletLamports: null };
}

export function healthWarnings(status: KeeperStatus, nowMs: number): string[] {
  const warnings: string[] = [];
  const since = status.lastCheckpointAtMs ?? status.startedAtMs;
  const ageSecs = Math.floor((nowMs - since) / 1000);
  if (ageSecs > CHECKPOINT_AGE_ALERT_SECS) {
    warnings.push(
      status.lastCheckpointAtMs === null
        ? `no checkpoint since start ${ageSecs}s ago (> ${CHECKPOINT_AGE_ALERT_SECS}s)`
        : `last checkpoint ${ageSecs}s ago (> ${CHECKPOINT_AGE_ALERT_SECS}s)`,
    );
  }
  if (status.walletLamports !== null && status.walletLamports < MIN_WALLET_LAMPORTS) {
    warnings.push(`keeper wallet holds ${formatFixed(status.walletLamports, 9)} SOL (< 1 SOL)`);
  }
  return warnings;
}

export function healthBody(status: KeeperStatus, nowMs: number): HealthBody {
  return {
    lastCheckpointAgeSecs:
      status.lastCheckpointAtMs === null ? null : Math.floor((nowMs - status.lastCheckpointAtMs) / 1000),
    lastRoundTime: status.lastRound ? Number(status.lastRound.time) : null,
    lastPrice: status.lastRound ? Number(formatFixed(status.lastRound.price, 8)) : null,
    walletSol: status.walletLamports === null ? null : lamportsToSolNumber(status.walletLamports),
    mode: status.mode,
    warnings: healthWarnings(status, nowMs),
  };
}

export interface HealthServerOptions {
  status: KeeperStatus;
  port: number;
  host?: string;
  now?: () => number;
}

export async function startHealthServer({ status, port, host = "0.0.0.0", now = Date.now }: HealthServerOptions): Promise<Server> {
  const server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    if (path !== "/health") {
      res.writeHead(404, { "content-type": "application/json" }).end('{"error":"not found"}');
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { allow: "GET, HEAD", "content-type": "application/json" }).end('{"error":"method not allowed"}');
      return;
    }
    const body = JSON.stringify(healthBody(status, now()));
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(req.method === "HEAD" ? undefined : body);
  });
  server.requestTimeout = 5_000;
  server.headersTimeout = 5_000;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  return server;
}

export function serverPort(server: Server): number {
  return (server.address() as AddressInfo).port;
}

/** Logs each alert condition, at most once per `repeatMs` while it lasts. */
export class HealthMonitor {
  private lastLogged = new Map<string, number>();

  constructor(
    private readonly status: KeeperStatus,
    private readonly log: Logger,
    private readonly repeatMs = 30_000,
    private readonly now: () => number = Date.now,
  ) {}

  tick(): string[] {
    const t = this.now();
    const warnings = healthWarnings(this.status, t);
    const active = new Set<string>();
    for (const w of warnings) {
      const kind = w.startsWith("keeper wallet") ? "wallet" : "checkpoint";
      active.add(kind);
      const last = this.lastLogged.get(kind);
      if (last === undefined || t - last >= this.repeatMs) {
        this.log.warn(`ALERT ${w}`);
        this.lastLogged.set(kind, t);
      }
    }
    for (const kind of this.lastLogged.keys()) {
      if (!active.has(kind)) {
        this.lastLogged.delete(kind);
        this.log.info(`alert cleared: ${kind}`);
      }
    }
    return warnings;
  }
}
