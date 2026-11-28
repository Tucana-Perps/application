// Shared contract types for @priceland/engine.
// Semantics: rulebook/CONTRACT.md. Do not change names or meanings without updating the contract,
// the vectors and every chain. All money is micro-USDC, prices are 1e-8 USD, times are Unix seconds.

export type UserId = string; // "alice", "admin" in vectors; base58 address on-chain

export interface RaiseParams {
  maxRaiseBps: bigint;
  /** discount by bidderCount before the bid: key = minimum count (2, 3) */
  bidderDiscountBps: { count: bigint; bps: bigint }[];
  /** discount by band distance from lastObs.band, checked in order */
  distanceDiscountBps: { maxDistance: bigint; bps: bigint }[];
}

export interface BandParams {
  p0: bigint; // 100_000_000_000 ($1,000)
  r: bigint; // 1.001 * scale
  scale: bigint; // 1e18
  bandCount: bigint; // 9216
}

export interface Params {
  genesis: bigint;
  periodLen: bigint;
  openAheadPeriods: bigint;
  lockWindowSecs: bigint;
  minBid: bigint;
  raise: RaiseParams;
  lockMultiplierBps: bigint;
  lockFeeBps: bigint;
  takeBps: bigint;
  maxGapSecs: bigint;
  maxStalenessSecs: bigint;
  sweepDelaySecs: bigint;
  bands: BandParams;
}

export interface Observation {
  price: bigint; // 1e-8 USD
  time: bigint; // oracle time, Unix seconds
}

export interface LastObs extends Observation {
  band: bigint;
}

export interface Ledger {
  treasury: bigint;
  eventPool: bigint;
}

export interface Config {
  admin: UserId;
  params: Params;
  rulebookVersion: string;
  athBand: bigint;
  lastObs: LastObs | null;
  ledger: Ledger;
  paused: boolean;
}

export interface Period {
  p: bigint;
  sumTop: bigint;
  ownedSecs: bigint;
  unownedSecs: bigint;
  bidSlotCount: bigint;
  claimedCount: bigint;
  claimedTotal: bigint;
  settled: boolean;
  pool: bigint; // set at settlement
  entitlement: bigint; // set at settlement
  swept: boolean;
}

export interface Slot {
  p: bigint;
  i: bigint;
  topBidder: UserId | null;
  topBid: bigint;
  bidders: UserId[]; // first 3 distinct bidders
  bidderCount: bigint; // capped at 3
  locked: boolean;
  secs: bigint;
  claimed: boolean;
}

export interface Player {
  refundAmount: bigint;
}

export interface State {
  config: Config | null; // null before Initialize
  periods: Map<string, Period>; // key: `${p}`
  slots: Map<string, Slot>; // key: `${p},${i}`
  players: Map<UserId, Player>;
  wallets: Map<UserId, bigint>; // user token balances (outside escrow)
  escrow: bigint; // total USDC held by the program
}

export type Action =
  | { type: "Initialize"; admin: UserId; params: Params; athBandSeed: bigint; rulebookVersion: string }
  | { type: "Fund"; user: UserId; amount: bigint }
  | { type: "Register"; user: UserId }
  | { type: "OpenPeriod"; p: bigint }
  | { type: "Bid"; user: UserId; p: bigint; i: bigint; amount: bigint }
  | { type: "Lock"; user: UserId; p: bigint; i: bigint; maxCost: bigint }
  | { type: "Checkpoint"; obs: Observation }
  | { type: "ClaimRent"; user: UserId; p: bigint; i: bigint }
  | { type: "WithdrawRefund"; user: UserId }
  | { type: "Sweep"; p: bigint }
  | { type: "WithdrawTreasury"; user: UserId; amount: bigint }
  | { type: "SetPaused"; user: UserId; paused: boolean };

export type EngineEvent =
  | { type: "BidPlaced"; user: UserId; p: bigint; i: bigint; amount: bigint; refunded: UserId | null; refundAmount: bigint }
  | { type: "Locked"; user: UserId; p: bigint; i: bigint; lockBid: bigint; fee: bigint }
  | { type: "Checkpointed"; price: bigint; time: bigint; band: bigint; credited: bigint }
  | { type: "BandsUnlocked"; fromBand: bigint; toBand: bigint }
  | { type: "PeriodSettled"; p: bigint; take: bigint; pool: bigint; entitlement: bigint; eventShare: bigint }
  | { type: "RentClaimed"; user: UserId; p: bigint; i: bigint; amount: bigint }
  | { type: "RefundWithdrawn"; user: UserId; amount: bigint }
  | { type: "PeriodSwept"; p: bigint; amount: bigint }
  | { type: "TreasuryWithdrawn"; amount: bigint }
  | { type: "PausedSet"; paused: boolean };

/** Error names are the `name` fields of rulebook/errors.json (codes 6000+). */
export type ErrorName =
  | "AlreadyInitialized" | "Unauthorized" | "Paused" | "AlreadyRegistered" | "NotRegistered"
  | "PeriodAlreadyOpen" | "PeriodNotOpen" | "OutsideOpenWindow" | "InvalidBand" | "AuctionClosed"
  | "SlotLocked" | "BelowMinBid" | "BidTooLow" | "InsufficientFunds" | "NotInLockWindow" | "NoTopBid"
  | "LockCostExceedsMax" | "OracleWrongAccount" | "OracleWrongOwner" | "OracleBadDecimals"
  | "OracleBadAnswer" | "OracleStale" | "OracleNotNewer" | "PriceOutOfRange" | "PeriodNotCovered"
  | "NotWinner" | "AlreadyClaimed" | "NothingToRefund" | "AlreadySwept" | "SweepNotAllowed"
  | "InsufficientTreasury" | "MathOverflow";

export interface ApplyResult {
  state: State;
  events: EngineEvent[];
}

/** Engine entry point signature: pure, throws RuleError(name) on rejection. */
export type ApplyFn = (state: State, action: Action, now: bigint) => ApplyResult;
