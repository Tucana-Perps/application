// The one interface every screen reads through. Two implementations:
//   MockData  (mock-data.ts)  in-memory, realistic bot bids around the live Chainlink price
//   ChainData (chain-data.ts) program accounts via the Codama client (@priceland/client-solana)
// Selected by NEXT_PUBLIC_DATA_SOURCE=mock|chain (default mock), see ./index.ts.
//
// Shapes are the engine's contract types (packages/engine/src/types.ts), so the program accounts,
// the engine state and the UI all use the same field names. UserId is a base58 address.

import type { Config, ErrorName, Observation, Period, Player, Slot, UserId } from "@priceland/engine";

export type DataSourceKind = "mock" | "chain";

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
  mode: DataSourceKind;
  /** Opaque, implementation-specific (e.g. the planned transaction message). */
  handle?: unknown;
}

export interface TxResult {
  signature: string | null;
  mode: DataSourceKind;
}

export interface FaucetResult {
  amount: bigint;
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
  readonly kind: DataSourceKind;

  /** Resolves once the source has its first data (mock: seeded; chain: config loaded). */
  ready(): Promise<void>;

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
  /** Demo USDC in the user's wallet (micro-USDC). */
  getWalletBalance(user: UserId): Promise<bigint>;
  getFrontierUnlocks(): Promise<UnlockRecord[]>;

  subscribe(listener: (event: DataEvent) => void): () => void;

  /** Live oracle observations from the browser's Chainlink reader. Mock applies them as checkpoints. */
  ingestObservation(obs: Observation): void;

  /** Build and simulate, without signing. Never throws for rule failures: see `simulation`. */
  preview(user: UserId, action: UserAction): Promise<TxPreview>;
  /** Sign and send (chain) or apply locally (mock) a previewed action. */
  execute(preview: TxPreview): Promise<TxResult>;

  /** Mock: credits the wallet locally. Chain: calls /api/faucet with a Turnstile token. */
  requestFaucet(user: UserId, turnstileToken: string | null): Promise<FaucetResult>;

  /** Mock only: hands the pre-seeded demo player's state to the first connected address. */
  adoptViewer?(user: UserId): void;

  dispose(): void;
}
