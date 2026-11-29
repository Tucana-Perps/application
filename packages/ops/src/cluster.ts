// Which cluster an RPC endpoint serves, decided by its genesis hash rather than its URL.
// Pure helpers (unit tested); the RPC call lives in solana.ts.

export type Cluster = "devnet" | "testnet" | "mainnet-beta" | "localnet";

export const GENESIS_HASHES: Readonly<Record<string, Cluster>> = Object.freeze({
  EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG: "devnet",
  "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY": "testnet",
  "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d": "mainnet-beta",
});

export const DEFAULT_RPC: Readonly<Record<Exclude<Cluster, "mainnet-beta">, string>> = Object.freeze({
  devnet: "https://api.devnet.solana.com",
  testnet: "https://api.testnet.solana.com",
  localnet: "http://127.0.0.1:8899",
});

/** Any genesis hash we do not know is treated as a local validator (solana-test-validator). */
export function clusterFromGenesisHash(hash: string): Cluster {
  return GENESIS_HASHES[hash] ?? "localnet";
}

export function parseClusterFlag(v: string | undefined): Exclude<Cluster, "mainnet-beta"> | undefined {
  if (v === undefined) return undefined;
  if (v === "devnet" || v === "testnet" || v === "localnet") return v;
  if (v === "localhost" || v === "local") return "localnet";
  if (v === "mainnet" || v === "mainnet-beta") {
    throw new Error("--cluster mainnet is not supported: these tools and the program constants are for the solana-devnet deployment");
  }
  throw new Error(`--cluster must be devnet, testnet or localnet (got ${JSON.stringify(v)})`);
}

/**
 * The tools run on devnet unless --cluster names another cluster explicitly, and the RPC's
 * genesis hash must match the expected cluster. Mainnet is always refused.
 */
export function assertCluster(detected: Cluster, explicit: Cluster | undefined): void {
  if (detected === "mainnet-beta") {
    throw new Error("refusing to run: the RPC endpoint is mainnet-beta (genesis hash). These tools are devnet-only.");
  }
  const expected = explicit ?? "devnet";
  if (detected !== expected) {
    const hint = explicit === undefined ? ` If that is intended, pass --cluster ${detected}.` : "";
    throw new Error(`refusing to run: expected ${expected} but the RPC endpoint is ${detected} (by genesis hash).${hint}`);
  }
}

/** ws(s) URL for an http(s) RPC URL; the local validator's websocket is on RPC port + 1. */
export function deriveWsUrl(rpcUrl: string): string {
  const u = new URL(rpcUrl);
  if (u.protocol === "https:") u.protocol = "wss:";
  else if (u.protocol === "http:") u.protocol = "ws:";
  else throw new Error(`RPC URL must be http(s): ${u.protocol}`);
  if (u.port) u.port = String(Number(u.port) + 1);
  return u.toString();
}

/** Host only: RPC URLs often carry API keys in the path or query, so never print them whole. */
export function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "(invalid URL)";
  }
}

export function explorerTxUrl(signature: string, cluster: Cluster, rpcUrl: string): string {
  if (cluster === "localnet") {
    return `https://explorer.solana.com/tx/${signature}?cluster=custom&customUrl=${encodeURIComponent(rpcUrl)}`;
  }
  return `https://explorer.solana.com/tx/${signature}?cluster=${cluster}`;
}
