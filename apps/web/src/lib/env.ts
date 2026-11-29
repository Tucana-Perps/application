// Public (browser-visible) configuration. Every NEXT_PUBLIC_* value is inlined at build time.
// There are no server-side secrets: the app only reads the chain and asks the wallet to sign.

import { CIRCLE_DEVNET_USDC_MINT } from "./constants";

const DEFAULT_RPC = "https://api.devnet.solana.com";
/** The PriceLand program on devnet (programs/priceland, declare_id!). */
export const DEFAULT_PROGRAM_ID = "GSJhnAUY7XrwPnmW7jLJGBNP5utHqD3BbQK7QBArKyNZ";

function wsFromHttp(url: string): string {
  return url.replace(/^http(s?):\/\//, (_m, s: string) => `ws${s}://`);
}

export const publicEnv = {
  rpcUrl: process.env.NEXT_PUBLIC_RPC_URL || DEFAULT_RPC,
  rpcWsUrl: process.env.NEXT_PUBLIC_RPC_WS_URL || wsFromHttp(process.env.NEXT_PUBLIC_RPC_URL || DEFAULT_RPC),
  /** PriceLand program id. */
  programId: process.env.NEXT_PUBLIC_PRICELAND_PROGRAM_ID || DEFAULT_PROGRAM_ID,
  /** USDC mint fallback, used only until the program's Config (which pins the mint) is readable. */
  usdcMint: process.env.NEXT_PUBLIC_USDC_MINT || CIRCLE_DEVNET_USDC_MINT,
} as const;

export { wsFromHttp };
