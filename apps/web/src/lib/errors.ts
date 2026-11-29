// Program error codes and messages from rulebook/errors.json (Anchor custom errors start at 6000).

import type { ErrorName } from "@priceland/engine";
import table from "@rulebook/errors.json";

export interface RuleErrorInfo {
  code: number;
  name: ErrorName;
  message: string;
}

const byName = new Map<string, RuleErrorInfo>();
const byCode = new Map<number, RuleErrorInfo>();
for (const e of table.errors) {
  const info = { code: e.code, name: e.name as ErrorName, message: e.message };
  byName.set(e.name, info);
  byCode.set(e.code, info);
}

/** Friendlier wording for the errors a player is most likely to hit. Falls back to errors.json. */
const PLAYER_HINTS: Partial<Record<ErrorName, string>> = {
  BidTooLow: "Someone raised the top bid. Refresh the minimum and try again.",
  BelowMinBid: "The first bid on a slot must be at least the minimum bid.",
  InsufficientFunds: "Your USDC balance is too low. Get devnet USDC from faucet.circle.com (select Solana Devnet).",
  AuctionClosed: "This slot's auction ended at the start of its period.",
  SlotLocked: "This auction was locked and has ended.",
  NotInLockWindow: "Locks are only allowed in the last 10 minutes before the slot starts.",
  LockCostExceedsMax: "The top bid moved, so the lock now costs more than you approved.",
  PeriodNotCovered: "Rent can be claimed once a checkpoint lands after the period ends.",
  Paused: "Bids, locks and checkpoints are paused by the admin. Claims and refunds still work.",
  OutsideOpenWindow: "This period's auction is not open yet.",
  PeriodNotOpen: "This period has not been opened on-chain yet.",
};

export function ruleError(nameOrCode: string | number): RuleErrorInfo | undefined {
  return typeof nameOrCode === "number" ? byCode.get(nameOrCode) : byName.get(nameOrCode);
}

export function explainError(name: string): string {
  const hint = PLAYER_HINTS[name as ErrorName];
  return hint ?? ruleError(name)?.message ?? name;
}
