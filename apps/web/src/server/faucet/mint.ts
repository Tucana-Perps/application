import "server-only";

// Mints the fixed faucet amount of demo USDC to a wallet's associated token account.
// The mint authority keypair exists only inside this module's call and is never logged.

import { createClient, createKeyPairSignerFromBytes, type Address } from "@solana/kit";
import { solanaRpc } from "@solana/kit-plugin-rpc";
import { signer } from "@solana/kit-plugin-signer";
import {
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstructionAsync,
  getMintToCheckedInstruction,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";
import { DEMO_USDC_DECIMALS, DEVNET_GENESIS_HASH } from "@/lib/constants";
import { parseSecretKey } from "./secret-key";

const genesisChecked = new Map<string, Promise<boolean>>();

/** True only if the RPC reports the devnet genesis hash. Cached per RPC URL. */
export function isDevnetRpc(rpcUrl: string): Promise<boolean> {
  let p = genesisChecked.get(rpcUrl);
  if (!p) {
    p = fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getGenesisHash" }),
      signal: AbortSignal.timeout(8000),
    })
      .then((r) => r.json() as Promise<{ result?: string }>)
      .then((j) => j.result === DEVNET_GENESIS_HASH)
      .catch(() => false);
    p.then((ok) => {
      if (!ok) genesisChecked.delete(rpcUrl); // retry later on failure
    });
    genesisChecked.set(rpcUrl, p);
  }
  return p;
}

export async function mintDemoUsdc(opts: {
  rpcUrl: string;
  mint: Address;
  recipient: Address;
  amount: bigint;
  secretKey: string;
}): Promise<{ signature: string }> {
  const authority = await createKeyPairSignerFromBytes(parseSecretKey(opts.secretKey));
  const client = createClient()
    .use(signer(authority))
    .use(solanaRpc({ rpcUrl: opts.rpcUrl, transactionConfig: { version: 0 } }));
  const [ata] = await findAssociatedTokenPda({ owner: opts.recipient, mint: opts.mint, tokenProgram: TOKEN_PROGRAM_ADDRESS });
  const createAta = await getCreateAssociatedTokenIdempotentInstructionAsync({
    payer: authority,
    owner: opts.recipient,
    mint: opts.mint,
  });
  const mintTo = getMintToCheckedInstruction({
    mint: opts.mint,
    token: ata,
    mintAuthority: authority,
    amount: opts.amount,
    decimals: DEMO_USDC_DECIMALS,
  });
  const result = await client.sendTransaction([createAta, mintTo]);
  return { signature: result.context.signature };
}
