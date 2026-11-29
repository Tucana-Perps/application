import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { inOpenWindow } from "@priceland/engine";
import { chunk, openablePeriods } from "../src/checks.js";
import { assertCluster, clusterFromGenesisHash, deriveWsUrl, parseClusterFlag, safeHost } from "../src/cluster.js";
import { loadParams, REPO_ROOT } from "../src/rulebook.js";
import { isInsideRepo, loadKeypairFile } from "../src/solana.js";

describe("cluster checks", () => {
  it("maps genesis hashes", () => {
    expect(clusterFromGenesisHash("EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG")).toBe("devnet");
    expect(clusterFromGenesisHash("5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d")).toBe("mainnet-beta");
    expect(clusterFromGenesisHash("SomethingLocal111111111111111111111111111111")).toBe("localnet");
  });

  it("requires devnet unless --cluster is explicit, and never allows mainnet", () => {
    expect(() => assertCluster("devnet", undefined)).not.toThrow();
    expect(() => assertCluster("localnet", undefined)).toThrow(/pass --cluster localnet/);
    expect(() => assertCluster("testnet", undefined)).toThrow(/expected devnet/);
    expect(() => assertCluster("localnet", "localnet")).not.toThrow();
    expect(() => assertCluster("devnet", "localnet")).toThrow(/expected localnet/);
    expect(() => assertCluster("mainnet-beta", undefined)).toThrow(/mainnet/);
    expect(() => assertCluster("mainnet-beta", "devnet")).toThrow(/mainnet/);
    expect(() => parseClusterFlag("mainnet-beta")).toThrow(/not supported/);
    expect(parseClusterFlag("localhost")).toBe("localnet");
    expect(() => parseClusterFlag("prod")).toThrow();
  });

  it("derives websocket URLs and hides API keys", () => {
    expect(deriveWsUrl("http://127.0.0.1:8899")).toBe("ws://127.0.0.1:8900/");
    expect(deriveWsUrl("https://devnet.helius-rpc.com/?api-key=abc")).toBe("wss://devnet.helius-rpc.com/?api-key=abc");
    expect(safeHost("https://devnet.helius-rpc.com/?api-key=abc")).toBe("devnet.helius-rpc.com");
  });
});

describe("openablePeriods", () => {
  const { params } = loadParams();

  it("agrees with the engine's open window", () => {
    for (const offset of [-200_000n, -86_400n, -86_399n, -1n, 0n, 1n, 3_599n, 3_600n, 50_000n, 1_000_000n]) {
      const now = params.genesis + offset;
      const got = openablePeriods(params, now);
      const want: bigint[] = [];
      for (let p = 0n; p < 400n; p++) if (inOpenWindow(params, p, now)) want.push(p);
      expect(got, `offset ${offset}`).toEqual(want);
    }
  });

  it("opens the current period and openAheadPeriods more", () => {
    const now = params.genesis + 10n * params.periodLen + 17n;
    const got = openablePeriods(params, now);
    expect(got[0]).toBe(10n);
    expect(got.length).toBe(Number(params.openAheadPeriods) + 1);
  });

  it("chunks", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(() => chunk([1], 0)).toThrow();
  });
});

describe("keypair loading", () => {
  it("refuses keypair files inside the repository", async () => {
    expect(isInsideRepo(join(REPO_ROOT, "target/deploy/x.json"))).toBe(true);
    expect(isInsideRepo(tmpdir())).toBe(false);
    await expect(loadKeypairFile(join(REPO_ROOT, "Anchor.toml"), "test key", "TEST_KEY")).rejects.toThrow(/inside the repository/);
  });

  it("never echoes file contents in errors", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ops-test-"));
    const f = join(dir, "not-a-key.json");
    writeFileSync(f, "SENTINEL-CONTENT-123", { mode: 0o600 });
    const err = await loadKeypairFile(f, "test key", "TEST_KEY").catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).not.toContain("SENTINEL");
    writeFileSync(f, JSON.stringify([1, 2, 3]), { mode: 0o600 });
    await expect(loadKeypairFile(f, "test key", "TEST_KEY")).rejects.toThrow(/64-byte/);
    await expect(loadKeypairFile(undefined, "test key", "TEST_KEY")).rejects.toThrow(/set TEST_KEY/);
  });
});
