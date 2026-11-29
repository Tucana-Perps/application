import type { Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { healthBody, HealthMonitor, newStatus, serverPort, startHealthServer } from "../src/health.js";
import { createLogger } from "../src/log.js";

const SOL = 1_000_000_000n;

describe("health body", () => {
  it("reports the fields the spec asks for", () => {
    const status = newStatus("dry-run", 1_000_000);
    status.lastCheckpointAtMs = 1_000_000;
    status.lastRound = { roundId: 7, time: 1795870653n, price: 5922565000000n };
    status.walletLamports = 5n * SOL + 250_000_000n;
    expect(healthBody(status, 1_012_400)).toEqual({
      lastCheckpointAgeSecs: 12,
      lastRoundTime: 1795870653,
      lastPrice: 59225.65,
      walletSol: 5.25,
      mode: "dry-run",
      warnings: [],
    });
  });

  it("warns when the last checkpoint is older than 30 s or the wallet is under 1 SOL", () => {
    const status = newStatus("send", 0);
    expect(healthBody(status, 10_000).warnings).toEqual([]);
    expect(healthBody(status, 31_000).warnings[0]).toMatch(/no checkpoint since start 31s/);
    status.lastCheckpointAtMs = 100_000;
    expect(healthBody(status, 130_000).warnings).toEqual([]);
    expect(healthBody(status, 131_000).warnings).toEqual(["last checkpoint 31s ago (> 30s)"]);
    status.walletLamports = SOL - 1n;
    expect(healthBody(status, 101_000).warnings).toEqual(["keeper wallet holds 0.999999999 SOL (< 1 SOL)"]);
    status.walletLamports = SOL;
    expect(healthBody(status, 101_000).warnings).toEqual([]);
  });
});

describe("HealthMonitor", () => {
  it("logs an alert once per repeat window and logs when it clears", () => {
    const lines: string[] = [];
    let now = 0;
    const status = newStatus("send", 0);
    const monitor = new HealthMonitor(status, createLogger({ sink: (l) => lines.push(l) }), 30_000, () => now);
    now = 40_000;
    monitor.tick();
    now = 45_000;
    monitor.tick();
    expect(lines.filter((l) => l.includes("ALERT"))).toHaveLength(1);
    now = 71_000;
    monitor.tick();
    expect(lines.filter((l) => l.includes("ALERT"))).toHaveLength(2);
    status.lastCheckpointAtMs = now;
    monitor.tick();
    expect(lines.at(-1)).toMatch(/alert cleared: checkpoint/);
  });
});

describe("health server", () => {
  let server: Server | null = null;
  afterEach(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    server = null;
  });

  it("serves read-only GET /health and nothing else", async () => {
    const status = newStatus("dry-run", Date.now());
    server = await startHealthServer({ status, port: 0, host: "127.0.0.1" });
    const base = `http://127.0.0.1:${serverPort(server)}`;

    const ok = await fetch(`${base}/health`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("application/json");
    const body = (await ok.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(
      ["lastCheckpointAgeSecs", "lastPrice", "lastRoundTime", "mode", "walletSol", "warnings"].sort(),
    );
    expect(body.mode).toBe("dry-run");

    expect((await fetch(`${base}/health`, { method: "POST" })).status).toBe(405);
    expect((await fetch(`${base}/`)).status).toBe(404);
    expect((await fetch(`${base}/health/../admin`)).status).toBe(404);
  });
});
