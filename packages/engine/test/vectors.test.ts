// Replays every rulebook vector (rulebook/vectors/core and rulebook/vectors/gen) against the engine.
// Passes with zero vector files. The runner itself is tested against fixtures in test/fixtures/vectors.
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { readStatePath, replayVector, type Json } from "../src/index.js";
import { Game, deploymentParamsJson, here, priceIn, readJson, repoRoot, rulebookVersion } from "./helpers.js";

function jsonFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? jsonFiles(join(dir, e.name)) : e.name.endsWith(".json") ? [join(dir, e.name)] : []))
    .sort();
}

const opts = { resolveParams: (name: string): Json => deploymentParamsJson(name), rulebookVersion };
const vectorDirs = ["core", "gen"].map((d) => resolve(repoRoot, "rulebook/vectors", d));
const vectorFiles = vectorDirs.flatMap(jsonFiles);

describe("rulebook vectors", () => {
  it(`found ${vectorFiles.length} vector file(s) in rulebook/vectors/{core,gen}`, () => {
    expect(vectorFiles.length).toBeGreaterThanOrEqual(0);
  });

  for (const file of vectorFiles) {
    it(file.slice(repoRoot.length + 1), () => {
      const r = replayVector(readJson(file), opts);
      expect(r.failures).toEqual([]);
    });
  }
});

describe("vector runner self-test", () => {
  const fixtures = resolve(here, "fixtures/vectors");

  it("passes the good fixtures", () => {
    for (const f of ["lock-example.json", "inline-params.json"]) {
      const v = readJson(join(fixtures, f));
      const r = replayVector(v, opts);
      expect(r.failures, f).toEqual([]);
      expect(r.stepsRun).toBe((v as { steps: unknown[] }).steps.length);
    }
  });

  const why: Record<string, RegExp> = {
    "wrong-state": /step 8 \(Lock\): ledger.treasury expected "600001", got "600000"/,
    "wrong-error": /step 7 \(Lock\): expected error InsufficientFunds, got LockCostExceedsMax/,
    "expects-ok-but-rejected": /step 7 \(Lock\): expected ok, got LockCostExceedsMax/,
    "expects-error-but-ok": /step 8 \(Lock\): expected error SlotLocked, got ok/,
    "wrong-event": /step 8 \(Lock\): expect.events\[0\] .*"fee":"1".* matched no emitted event/,
    "event-count": /step 8 \(Lock\): expect.events\[1\] .* matched no emitted event/,
    "unknown-path": /step 8 \(Lock\): no field owner/,
    "major-version": /rulebook 2.0.0/,
  };
  const bad = jsonFiles(join(fixtures, "bad"));
  it("has a bad fixture per runner check", () => expect(bad.length).toBe(Object.keys(why).length));
  for (const f of bad) {
    const name = f.slice(fixtures.length + 5, -5);
    it(`detects ${name}`, () => {
      const r = replayVector(readJson(f), opts);
      expect(r.ok).toBe(false);
      expect(r.failures).toHaveLength(1);
      expect(r.failures[0]).toMatch(why[name] as RegExp);
    });
  }

  it("rejects malformed vectors without throwing", () => {
    expect(replayVector(null, opts).ok).toBe(false);
    expect(replayVector({ params: "solana-devnet" }, opts).ok).toBe(false);
    expect(replayVector({ steps: [] }, opts).ok).toBe(false);
    const r = replayVector({ params: "solana-devnet", athBandSeed: "1", steps: [{ now: "x", action: { type: "Register", user: "a" } }] }, opts);
    expect(r.failures[0]).toMatch(/bad step/);
    const r2 = replayVector({ params: "solana-devnet", steps: [{ now: "0", action: { type: "Register", user: "a" } }] }, opts);
    expect(r2.failures[0]).toMatch(/non-rule error/);
  });
});

describe("readStatePath", () => {
  const g = new Game();
  g.at(g.params.genesis - 100n).player("alice").open(0n);
  g.bid("alice", 0n, 4100n, 1_000_000n);
  g.checkpoint(priceIn(4100n));
  const s = g.state;

  it("reads every root", () => {
    expect(readStatePath(s, "escrow")).toBe("1000000");
    expect(readStatePath(s, "wallet[alice]")).toBe("999000000");
    expect(readStatePath(s, "wallet[nobody]")).toBe("0");
    expect(readStatePath(s, "player[alice].refundAmount")).toBe("0");
    expect(readStatePath(s, "player[nobody]")).toBeNull();
    expect(readStatePath(s, "period[0].sumTop")).toBe("1000000");
    expect(readStatePath(s, "period[9]")).toBeNull();
    expect(readStatePath(s, "period[9].sumTop")).toBeNull();
    expect(readStatePath(s, "slot[0,4100].topBidder")).toBe("alice");
    expect(readStatePath(s, "slot[0, 4100].bidders")).toEqual(["alice"]);
    expect(readStatePath(s, "slot[0,4100].locked")).toBe(false);
    expect(readStatePath(s, "config.athBand")).toBe("4200");
    expect(readStatePath(s, "config.lastObs.band")).toBe("4100");
    expect(readStatePath(s, "config.ledger.treasury")).toBe("0");
    expect(readStatePath(s, "ledger.eventPool")).toBe("0");
    expect(readStatePath(s, "config.paused")).toBe(false);
    expect(readStatePath(s, "config.params.minBid")).toBe("1000000");
  });

  it("throws on unknown paths", () => {
    expect(() => readStatePath(s, "slot[0,4100].owner")).toThrow();
    expect(() => readStatePath(s, "nothing")).toThrow();
    expect(() => readStatePath(s, "slot[0]")).toThrow();
    expect(() => readStatePath(s, "escrow[1]")).toThrow();
  });
});
