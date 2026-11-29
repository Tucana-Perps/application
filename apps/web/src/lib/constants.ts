// Constants shared across the browser app. Nothing secret belongs here.

/** Circle's devnet USDC (classic SPL Token, 6 decimals). The program's Config.usdc_mint is authoritative. */
export const CIRCLE_DEVNET_USDC_MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";

/** USDC has 6 decimals (rulebook/params usdc.decimals). */
export const USDC_DECIMALS = 6;

/** Where players get devnet funds. Circle's faucet: select Solana Devnet. */
export const USDC_FAUCET_URL = "https://faucet.circle.com";
export const SOL_FAUCET_URL = "https://faucet.solana.com";

export const CLUSTER = "devnet" as const;
export const WALLET_CHAIN = "solana:devnet" as const;
