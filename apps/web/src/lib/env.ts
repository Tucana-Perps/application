// Public (browser-visible) configuration. Every NEXT_PUBLIC_* value is inlined at build time.
// Server-only secrets live in src/server and are never imported from here.

import type { DataSourceKind } from "./data/types";

const DEFAULT_RPC = "https://api.devnet.solana.com";

function wsFromHttp(url: string): string {
  return url.replace(/^http(s?):\/\//, (_m, s: string) => `ws${s}://`);
}

function dataSource(value: string | undefined): DataSourceKind {
  return value === "chain" ? "chain" : "mock";
}

export const publicEnv = {
  /** mock (default) or chain. */
  dataSource: dataSource(process.env.NEXT_PUBLIC_DATA_SOURCE),
  rpcUrl: process.env.NEXT_PUBLIC_RPC_URL || DEFAULT_RPC,
  rpcWsUrl: process.env.NEXT_PUBLIC_RPC_WS_URL || wsFromHttp(process.env.NEXT_PUBLIC_RPC_URL || DEFAULT_RPC),
  /** PriceLand program id (chain mode). */
  programId: process.env.NEXT_PUBLIC_PROGRAM_ID || null,
  /** Demo USDC mint, for the wallet balance in chain mode (the program Config also stores it). */
  usdcMint: process.env.NEXT_PUBLIC_DEMO_USDC_MINT || null,
  turnstileSiteKey: process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || null,
} as const;

export { wsFromHttp };
