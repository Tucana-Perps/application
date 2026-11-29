// Constants shared by the browser and the faucet route. Nothing secret belongs here.

/** Fixed faucet amount: 100 demo USDC (micro-USDC). Security doc 5.2: fixed amount per request. */
export const FAUCET_AMOUNT = 100_000_000n;

/** Demo USDC has 6 decimals (rulebook/params usdc.decimals). */
export const DEMO_USDC_DECIMALS = 6;

/** Genesis hash of Solana devnet. The faucet refuses any RPC that reports something else. */
export const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";

export const CLUSTER = "devnet" as const;
export const WALLET_CHAIN = "solana:devnet" as const;
