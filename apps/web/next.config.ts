import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

// Security doc 5.1: strict CSP (connect-src limited to our RPC + websocket hosts and the chart
// API), frame-ancestors 'none', HSTS. Hosts are derived from the same env vars the app uses.

const isDev = process.env.NODE_ENV !== "production";
const here = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.join(here, "../..");

const rpcUrl = process.env.NEXT_PUBLIC_RPC_URL || "https://api.devnet.solana.com";
const wsUrl = process.env.NEXT_PUBLIC_RPC_WS_URL || rpcUrl.replace(/^http/, "ws");
const origin = (url: string) => new URL(url).origin; // strips paths and API-key query strings
const TURNSTILE = "https://challenges.cloudflare.com";

const csp = [
  "default-src 'self'",
  // Next.js App Router hydration uses inline scripts; nonces would force every page dynamic.
  // Turnstile's script is the only third-party script. 'unsafe-eval' only for dev tooling.
  `script-src 'self' 'unsafe-inline' ${TURNSTILE}${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:", // wallet icons are data: URIs
  "font-src 'self'",
  [
    "connect-src 'self'",
    origin(rpcUrl),
    origin(wsUrl),
    "https://api.hyperliquid.xyz",
    TURNSTILE,
    ...(isDev ? ["ws://localhost:*", "ws://127.0.0.1:*"] : []),
  ].join(" "),
  `frame-src ${TURNSTILE}`,
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  // allow-popups keeps wallet pop-up flows working
  { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ["@priceland/engine", "@priceland/client-solana"],
  // The app imports rulebook JSON, the engine and the program client from the workspace root.
  turbopack: { root: workspaceRoot },
  outputFileTracingRoot: workspaceRoot,
  // The workspace packages are TypeScript sources with NodeNext-style "./x.js" imports. Turbopack
  // cannot map those to ".ts" (no extensionAlias), so dev and build use webpack (see package.json).
  webpack(config: { resolve?: { extensionAlias?: Record<string, string[]> } }) {
    config.resolve ??= {};
    config.resolve.extensionAlias = { ".js": [".ts", ".tsx", ".js"], ".mjs": [".mts", ".mjs"] };
    return config;
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
