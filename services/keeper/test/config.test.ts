import { describe, expect, it } from "vitest";
import {
  ConfigError,
  describeConfig,
  loadConfig,
  loadKeeperSigner,
  parseKeypairBytes,
  placeholderProgramId,
  PUBLIC_DEVNET_RPC,
} from "../src/config.js";

const PROGRAM = "AZuv7MoUQ3PvcNSbcK131F1giGyyKQCcCGoiXNgCYnCW";
// Test data only: 64 bytes that are not a real keypair.
const BYTES = JSON.stringify(Array.from({ length: 64 }, (_, k) => k));

describe("loadConfig", () => {
  it("defaults to dry-run on the public devnet RPC", () => {
    const cfg = loadConfig({});
    expect(cfg.mode).toBe("dry-run");
    expect(cfg.rpcUrl).toBe(PUBLIC_DEVNET_RPC);
    expect(cfg.wsUrl).toBe("wss://api.devnet.solana.com/");
    expect(cfg.rpcIsPublicDefault).toBe(true);
    expect(cfg.programId).toBeNull();
    expect(cfg.keypair).toBeNull();
    expect(cfg.healthPort).toBe(8080);
    expect(cfg.priorityFeeMicroLamports).toBe(1000n);
  });

  it("derives WS_URL from RPC_URL, keeping the query string", () => {
    const cfg = loadConfig({ RPC_URL: "https://devnet.helius-rpc.com/?api-key=abc" });
    expect(cfg.wsUrl).toBe("wss://devnet.helius-rpc.com/?api-key=abc");
    expect(loadConfig({ RPC_URL: "http://127.0.0.1:8899" }).wsUrl).toBe("ws://127.0.0.1:8899/");
    expect(loadConfig({ WS_URL: "wss://example.com/ws" }).wsUrl).toBe("wss://example.com/ws");
  });

  it("validates values", () => {
    expect(() => loadConfig({ MODE: "live" })).toThrow(ConfigError);
    expect(() => loadConfig({ RPC_URL: "ftp://x" })).toThrow(/RPC_URL/);
    expect(() => loadConfig({ WS_URL: "https://x" })).toThrow(/WS_URL/);
    expect(() => loadConfig({ PRICELAND_PROGRAM_ID: "not-an-address" })).toThrow(/PRICELAND_PROGRAM_ID/);
    expect(() => loadConfig({ HEALTH_PORT: "99999" })).toThrow(/HEALTH_PORT/);
    expect(() => loadConfig({ PRIORITY_FEE_MICROLAMPORTS: "-1" })).toThrow(/PRIORITY_FEE/);
    expect(() => loadConfig({ LOG_LEVEL: "loud" })).toThrow(/LOG_LEVEL/);
  });

  it("send mode needs a program id and a keypair", () => {
    expect(() => loadConfig({ MODE: "send", KEEPER_KEYPAIR: BYTES })).toThrow(/PRICELAND_PROGRAM_ID/);
    expect(() => loadConfig({ MODE: "send", PRICELAND_PROGRAM_ID: PROGRAM })).toThrow(/KEEPER_KEYPAIR/);
    const cfg = loadConfig({ MODE: "send", PRICELAND_PROGRAM_ID: PROGRAM, KEEPER_KEYPAIR: BYTES });
    expect(cfg.mode).toBe("send");
    expect(cfg.programId).toBe(PROGRAM);
  });

  it("describeConfig hides API keys and the keypair", () => {
    const cfg = loadConfig({
      RPC_URL: "https://devnet.helius-rpc.com/?api-key=SECRET123",
      KEEPER_KEYPAIR: BYTES,
    });
    const text = JSON.stringify(describeConfig(cfg));
    expect(text).not.toContain("SECRET123");
    expect(text).not.toContain(BYTES);
    expect(text).toContain("devnet.helius-rpc.com");
    expect(describeConfig(cfg).keypair).toBe("configured");
  });

  it("has a stable dry-run placeholder program id", () => {
    expect(placeholderProgramId()).toBe(PROGRAM);
  });
});

describe("KEEPER_KEYPAIR parsing", () => {
  it("accepts an inline JSON byte array", async () => {
    const bytes = await parseKeypairBytes(` ${BYTES} `);
    expect(bytes).toHaveLength(64);
    expect(bytes[63]).toBe(63);
  });

  it("reads a file path", async () => {
    const reads: string[] = [];
    const bytes = await parseKeypairBytes("/secrets/keeper.json", async (p) => {
      reads.push(p);
      return BYTES;
    });
    expect(reads).toEqual(["/secrets/keeper.json"]);
    expect(bytes).toHaveLength(64);
  });

  it("never echoes the value in errors", async () => {
    const secretish = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi"; // looks like base58, is not a file (fake test value) gitleaks:allow
    const cases: Promise<unknown>[] = [
      parseKeypairBytes(secretish, async () => {
        throw new Error(`ENOENT: no such file '${secretish}'`);
      }),
      parseKeypairBytes("[1,2,3,SECRETJSON"),
      parseKeypairBytes("[1,2,3]"),
      parseKeypairBytes("/k.json", async () => "SECRETFILE{"),
    ];
    for (const c of cases) {
      const err = await c.then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(ConfigError);
      const msg = (err as Error).message;
      expect(msg).not.toContain(secretish);
      expect(msg).not.toContain("SECRET");
    }
  });

  it("rejects bytes whose public half does not match the private half", async () => {
    await expect(loadKeeperSigner(BYTES)).rejects.toThrow(/not a valid ed25519 keypair/);
  });
});
