import "server-only";

// Demo USDC faucet (security doc 5.2):
// - devnet only: the RPC's genesis hash must be devnet's, or the route refuses to run;
// - fixed amount per request;
// - rate limited per wallet and per (hashed) IP via Upstash; in-memory limiter in development;
// - Cloudflare Turnstile challenge (skipped with a loud warning in development when unset);
// - the mint authority comes from FAUCET_MINT_AUTHORITY and never leaves this server.
// Logs contain a shortened wallet and the outcome only: no IPs, no secrets.

import { address, isAddress } from "@solana/kit";
import { NextResponse, type NextRequest } from "next/server";
import { CLUSTER, FAUCET_AMOUNT } from "@/lib/constants";
import { shortAddress } from "@/lib/format";
import { isDevnetRpc, mintDemoUsdc } from "@/server/faucet/mint";
import { getLimiters, ipKey } from "@/server/faucet/rate-limit";
import { verifyTurnstile } from "@/server/faucet/turnstile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY = 4096;

function rpcUrl() {
  return process.env.FAUCET_RPC_URL || process.env.NEXT_PUBLIC_RPC_URL || "https://api.devnet.solana.com";
}

function json(status: number, body: Record<string, unknown>, headers?: Record<string, string>) {
  return NextResponse.json(body, { status, headers: { "cache-control": "no-store", ...headers } });
}

function clientIp(req: NextRequest): string | null {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0]!.trim() || null;
  return req.headers.get("x-real-ip");
}

function configured() {
  const mint = process.env.DEMO_USDC_MINT;
  const secret = process.env.FAUCET_MINT_AUTHORITY;
  return mint && isAddress(mint) && secret ? { mint: address(mint), secret } : null;
}

export async function GET() {
  return json(200, {
    enabled: configured() !== null,
    cluster: CLUSTER,
    amount: FAUCET_AMOUNT.toString(),
    mint: configured()?.mint ?? null,
    turnstile: Boolean(process.env.TURNSTILE_SECRET_KEY),
  });
}

export async function POST(req: NextRequest) {
  // Same-origin only: browsers always send Origin on cross-site POSTs.
  const origin = req.headers.get("origin");
  if (origin && origin !== req.nextUrl.origin) return json(403, { error: "Cross-origin requests are not allowed" });
  if (!req.headers.get("content-type")?.includes("application/json")) return json(415, { error: "Expected JSON" });

  const text = await req.text();
  if (text.length > MAX_BODY) return json(413, { error: "Request too large" });
  let body: { wallet?: unknown; turnstileToken?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return json(400, { error: "Invalid JSON" });
  }
  const wallet = typeof body.wallet === "string" ? body.wallet : "";
  if (!isAddress(wallet)) return json(400, { error: "Invalid wallet address" });
  const token = typeof body.turnstileToken === "string" ? body.turnstileToken : null;

  const cfg = configured();
  if (!cfg) return json(503, { error: "The faucet is not configured on this deployment" });

  const url = rpcUrl();
  if (!(await isDevnetRpc(url))) {
    console.error("[faucet] refusing: RPC is not Solana devnet (genesis hash mismatch)");
    return json(503, { error: "The faucet only runs on devnet" });
  }

  const ip = clientIp(req);
  const captcha = await verifyTurnstile({ secret: process.env.TURNSTILE_SECRET_KEY, token, ip });
  if (captcha === "failed") return json(403, { error: "Bot check failed. Please retry the challenge." });

  const limiters = getLimiters({ url: process.env.UPSTASH_REDIS_REST_URL, token: process.env.UPSTASH_REDIS_REST_TOKEN });
  if (!limiters) {
    console.error("[faucet] refusing: rate limiter not configured (UPSTASH_REDIS_REST_URL/TOKEN)");
    return json(503, { error: "The faucet is not configured on this deployment" });
  }
  for (const [limiter, key] of [
    [limiters.ip, `ip:${ipKey(ip ?? "unknown")}`],
    [limiters.wallet, `wallet:${wallet}`],
  ] as const) {
    const r = await limiter.limit(key);
    if (!r.success) {
      const retry = Math.max(1, Math.ceil((r.reset - Date.now()) / 1000));
      return json(429, { error: "Faucet limit reached. Try again later.", retryAfter: retry }, { "retry-after": String(retry) });
    }
  }

  try {
    const { signature } = await mintDemoUsdc({
      rpcUrl: url,
      mint: cfg.mint,
      recipient: address(wallet),
      amount: FAUCET_AMOUNT,
      secretKey: cfg.secret,
    });
    console.info(`[faucet] minted ${FAUCET_AMOUNT} to ${shortAddress(wallet)} ${signature}`);
    return json(200, { amount: FAUCET_AMOUNT.toString(), signature });
  } catch (e) {
    // Never echo internals (they could include RPC URLs with API keys).
    console.error(`[faucet] mint to ${shortAddress(wallet)} failed: ${e instanceof Error ? e.name : "error"}`);
    return json(502, { error: "Minting failed. Please try again in a minute." });
  }
}
