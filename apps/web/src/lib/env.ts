// Public (browser-visible) configuration. Every NEXT_PUBLIC_* value is inlined at build time.
// Server-only secrets live in src/server and are never imported from here.

import type { DataSourceKind } from "./data/types";

const DEFAULT_RPC = "https://api.devnet.solana.com";
/** The PriceLand program on devnet (programs/priceland, declare_id!). */
export const DEFAULT_PROGRAM_ID = "4x3oXdLeCbuWzPXBZa884P1XsmgcxXeceVA38hyw955D";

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
  programId: process.env.NEXT_PUBLIC_PRICELAND_PROGRAM_ID || DEFAULT_PROGRAM_ID,
  /** Demo USDC mint: fallback until the program's Config (which pins the mint) is readable. */
  usdcMint: process.env.NEXT_PUBLIC_DEMO_USDC_MINT || null,
  turnstileSiteKey: process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || null,
} as const;

export { wsFromHttp };
