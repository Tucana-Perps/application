// The app's single Kit client: Wallet Standard wallet as payer + identity, devnet RPC.
// Both plugins are SSR-safe; the wallet status stays "pending" on the server.

import { createClient } from "@solana/kit";
import { solanaRpc } from "@solana/kit-plugin-rpc";
import { walletSigner } from "@solana/kit-plugin-wallet";
import { WALLET_CHAIN } from "./constants";
import { publicEnv } from "./env";

export function createAppClient() {
  return createClient()
    .use(walletSigner({ chain: WALLET_CHAIN }))
    .use(
      solanaRpc({
        rpcUrl: publicEnv.rpcUrl,
        rpcSubscriptionsUrl: publicEnv.rpcWsUrl,
        // Version 0 messages: every Wallet Standard wallet signs them (v1 support is not universal).
        transactionConfig: { version: 0 },
      }),
    );
}

export type AppClient = ReturnType<typeof createAppClient>;

let singleton: AppClient | null = null;

/** One client per browser tab (and one per server render, which never connects a wallet). */
export function getAppClient(): AppClient {
  if (typeof window === "undefined") return createAppClient();
  singleton ??= createAppClient();
  return singleton;
}

export function explorerTxUrl(signature: string): string {
  return `https://explorer.solana.com/tx/${signature}?cluster=devnet`;
}

export function explorerAddressUrl(address: string): string {
  return `https://explorer.solana.com/address/${address}?cluster=devnet`;
}
