// The one interface every screen reads through. Implemented by ChainData (chain-data.ts): the
// deployed program's accounts via the Codama client (@priceland/client-solana). There is no mock
// source: when the program is not initialized the screens show honest empty states.
//
// Shapes are the engine's contract types (packages/engine/src/types.ts), so the program accounts,
// the engine state and the UI all use the same field names. UserId is a base58 address.

import type { Config, ErrorName, Observation, Period, Player, Slot, UserId } from "@priceland/engine";

/** What the cluster says about the deployment, for honest empty states. */
export interface ChainStatus {
  rpc: "ok" | "unreachable";
  /** Whether the program's Config account exists on this cluster. */
  initialized: boolean;
  /** Config.usdc_mint when initialized, else the NEXT_PUBLIC_USDC_MINT fallback (Circle devnet USDC). */
  usdcMint: string;
  paused: boolean;
}

/** Inclusive range of period indices. */
export interface PeriodRange {
  from: bigint;
  to: bigint;
}

/** Inclusive range of band indices. */
export interface BandRange {
  from: bigint;
  to: bigint;
}

export interface BidRecord {
  p: bigint;
  i: bigint;
  user: UserId;
  /** For a lock: the lock bid L (the fee is separate). */
  amount: bigint;
  kind: "bid" | "lock";
  fee: bigint;
  /** Unix seconds (chain: block time). */
  time: bigint;
  signature: string | null;
}

export interface UnlockRecord {
  fromBand: bigint;
  toBand: bigint;
  time: bigint;
  signature: string | null;
}

/** Actions a player signs. The register step is added automatically for new players. */
export type UserAction =
  | { type: "Bid"; p: bigint; i: bigint; amount: bigint }
  | { type: "Lock"; p: bigint; i: bigint; maxCost: bigint }
  | { type: "ClaimRent"; p: bigint; i: bigint }
  | { type: "WithdrawRefund" };

export type SimulationResult =
  | { ok: true; logs: string[]; unitsConsumed: bigint | null }
  | { ok: false; error: ErrorName | string; message: string; logs: string[] };

/** Everything the review dialog shows before the player signs (security doc 5.1). */
export interface TxPreview {
  action: UserAction;
  user: UserId;
  /** Instruction names, in order, e.g. ["user_register", "user_bid"]. */
  instructions: string[];
  /** USDC leaving the wallet (bid amount, or L + F for a lock). 0 for claims and refunds. */
  amount: bigint;
  /** Upper bound the program enforces (lock: maxCost). null when not applicable. */
  maxCost: bigint | null;
  /** USDC arriving in the wallet (claim, refund), when known in advance. */
  receive: bigint | null;
  feePayer: UserId;
  cluster: string;
  programId: string | null;
  simulation: SimulationResult;
  /** Opaque, implementation-specific (e.g. the planned transaction message). */
  handle?: unknown;
}

export interface TxResult {
  signature: string | null;
}

/** What changed, so the UI refetches only what it shows. */
export type DataEvent =
  | { scope: "config" }
  | { scope: "slots"; p: bigint; i: bigint }
  | { scope: "periods"; p: bigint }
  | { scope: "player"; user: UserId }
  | { scope: "wallet"; user: UserId }
  | { scope: "unlocks" }
  | { scope: "all" }
  /** Not an invalidation: tells the UI that `user` lost the top bid on (p, i). */
  | { scope: "outbid"; user: UserId; p: bigint; i: bigint; amount: bigint };

export interface PriceLandData {
  /** Resolves once the source has its first data (config loaded). */
  ready(): Promise<void>;

  getStatus(): Promise<ChainStatus>;
  getConfig(): Promise<Config>;
  /** Open periods in the range (missing entries are not open). */
  getPeriods(range: PeriodRange): Promise<Period[]>;
  /** Slots that exist (have been bid on) in the period range, optionally limited to bands. */
  getSlots(range: PeriodRange, bands?: BandRange): Promise<Slot[]>;
  getSlot(p: bigint, i: bigint): Promise<Slot | null>;
  getBidHistory(p: bigint, i: bigint): Promise<BidRecord[]>;
  getPlayer(user: UserId): Promise<Player | null>;
  /** Slots where `user` is the top bidder (won, winning or locked), newest period first. */
  getOwnedSlots(user: UserId): Promise<Slot[]>;
  /** USDC in the user's wallet (micro-USDC). */
  getWalletBalance(user: UserId): Promise<bigint>;
  getFrontierUnlocks(): Promise<UnlockRecord[]>;

  subscribe(listener: (event: DataEvent) => void): () => void;

  /** Live oracle observations from the browser's Chainlink reader. Shown only until Config is readable. */
  ingestObservation(obs: Observation): void;

  /** Build and simulate, without signing. Never throws for rule failures: see `simulation`. */
  preview(user: UserId, action: UserAction): Promise<TxPreview>;
  /** Sign and send a previewed action. */
  execute(preview: TxPreview): Promise<TxResult>;

  dispose(): void;
}
