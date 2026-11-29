import { getBase58Decoder } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { ipKey, MemoryLimiter } from "./rate-limit";
import { parseSecretKey, SecretKeyFormatError } from "./secret-key";
import { verifyTurnstile } from "./turnstile";

// Throwaway bytes for parsing tests only: not a real key, never used to sign anything.
const BYTES = Array.from({ length: 64 }, (_, k) => (k * 7) % 256);

describe("parseSecretKey", () => {
  it("accepts a JSON byte array and base58", () => {
    expect(Array.from(parseSecretKey(JSON.stringify(BYTES)))).toEqual(BYTES);
    const b58 = getBase58Decoder().decode(Uint8Array.from(BYTES));
    expect(Array.from(parseSecretKey(b58))).toEqual(BYTES);
  });

  it("rejects bad input without echoing it", () => {
    for (const bad of ["", "[1,2,3]", "[300," + BYTES.slice(1).join(",") + "]", "not base58 0OIl", "{}"]) {
      try {
        parseSecretKey(bad);
        throw new Error("should have thrown");
      } catch (e) {
        expect(e).toBeInstanceOf(SecretKeyFormatError);
        if (bad) expect((e as Error).message).not.toContain(bad);
      }
    }
  });
});

describe("MemoryLimiter", () => {
  it("allows N per window, then blocks until the window slides", async () => {
    let t = 1_000_000;
    const lim = new MemoryLimiter(2, 1000, () => t);
    expect((await lim.limit("a")).success).toBe(true);
    expect((await lim.limit("a")).success).toBe(true);
    const blocked = await lim.limit("a");
    expect(blocked.success).toBe(false);
    expect(blocked.reset).toBe(1_001_000);
    expect((await lim.limit("b")).success).toBe(true);
    t += 1001;
    expect((await lim.limit("a")).success).toBe(true);
  });

  it("hashes IPs before using them as keys", () => {
    expect(ipKey("203.0.113.7")).toMatch(/^[0-9a-f]{32}$/);
    expect(ipKey("203.0.113.7")).not.toContain("203");
    expect(ipKey("203.0.113.7")).toBe(ipKey("203.0.113.7"));
  });
});

describe("verifyTurnstile", () => {
  it("skips when unset outside production", async () => {
    expect(await verifyTurnstile({ secret: undefined, token: null, ip: null })).toBe("skipped");
  });

  it("fails without a token, and follows siteverify's answer", async () => {
    expect(await verifyTurnstile({ secret: "s", token: null, ip: null })).toBe("failed");
    const ok = (success: boolean) => (async () => new Response(JSON.stringify({ success }))) as unknown as typeof fetch;
    expect(await verifyTurnstile({ secret: "s", token: "t", ip: "1.2.3.4", fetchImpl: ok(true) })).toBe("ok");
    expect(await verifyTurnstile({ secret: "s", token: "t", ip: null, fetchImpl: ok(false) })).toBe("failed");
  });
});
