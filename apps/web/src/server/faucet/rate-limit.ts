// Faucet rate limits, per wallet and per IP (security doc 5.2). Upstash Redis in production;
// an in-memory sliding window for local development only.

import { createHash } from "node:crypto";
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

export interface LimitResult {
  success: boolean;
  /** Unix ms when the next request is allowed. */
  reset: number;
}

export interface Limiter {
  limit(key: string): Promise<LimitResult>;
}

export const WALLET_LIMIT = { requests: 1, windowMs: 60 * 60 * 1000 }; // 1 per wallet per hour
export const IP_LIMIT = { requests: 5, windowMs: 60 * 60 * 1000 }; // 5 per IP per hour

/** Sliding-window limiter in process memory. Per server instance, so for local dev only. */
export class MemoryLimiter implements Limiter {
  private readonly hits = new Map<string, number[]>();
  constructor(
    private readonly requests: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  async limit(key: string): Promise<LimitResult> {
    const t = this.now();
    const recent = (this.hits.get(key) ?? []).filter((h) => h > t - this.windowMs);
    if (recent.length >= this.requests) {
      this.hits.set(key, recent);
      return { success: false, reset: recent[0]! + this.windowMs };
    }
    recent.push(t);
    this.hits.set(key, recent);
    if (this.hits.size > 10_000) {
      for (const [k, v] of this.hits) if (v.every((h) => h <= t - this.windowMs)) this.hits.delete(k);
    }
    return { success: true, reset: t + this.windowMs };
  }
}

/** IPs are hashed before they are used as keys, and keys expire with the window. */
export function ipKey(ip: string): string {
  return createHash("sha256").update(`priceland-faucet:${ip}`).digest("hex").slice(0, 32);
}

export interface Limiters {
  wallet: Limiter;
  ip: Limiter;
  kind: "upstash" | "memory";
}

let cached: Limiters | null = null;

export function getLimiters(env: { url?: string; token?: string }): Limiters | null {
  if (cached) return cached;
  if (env.url && env.token) {
    const redis = new Redis({ url: env.url, token: env.token });
    const mk = (prefix: string, l: { requests: number; windowMs: number }) =>
      new Ratelimit({ redis, prefix, limiter: Ratelimit.slidingWindow(l.requests, `${l.windowMs / 1000} s`) });
    const wallet = mk("priceland:faucet:wallet", WALLET_LIMIT);
    const ip = mk("priceland:faucet:ip", IP_LIMIT);
    cached = {
      kind: "upstash",
      wallet: { limit: async (k) => wallet.limit(k) },
      ip: { limit: async (k) => ip.limit(k) },
    };
    return cached;
  }
  if (process.env.NODE_ENV === "production") return null; // refuse rather than run unlimited
  console.warn("[faucet] UPSTASH_REDIS_REST_URL/TOKEN unset: using an in-memory rate limiter (development only)");
  cached = {
    kind: "memory",
    wallet: new MemoryLimiter(WALLET_LIMIT.requests, WALLET_LIMIT.windowMs),
    ip: new MemoryLimiter(IP_LIMIT.requests, IP_LIMIT.windowMs),
  };
  return cached;
}
