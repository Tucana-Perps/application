import type { FeedRound } from "../feed/watcher.js";
import type { CheckpointAccounts, CheckpointPlan, OpenPeriodAccounts } from "../planner.js";

export type KeeperMode = "dry-run" | "send";

export interface CheckpointRequest {
  round: FeedRound;
  plan: CheckpointPlan;
  accounts: CheckpointAccounts;
}

export interface OpenPeriodRequest {
  p: bigint;
  /** T(p), Unix seconds. */
  start: bigint;
  accounts: OpenPeriodAccounts;
}

export type SendOutcome =
  /** Logged only; nothing was sent. */
  | { status: "dry-run" }
  /** Landed and confirmed. */
  | { status: "sent"; signature: string }
  /** An expected rejection (OracleNotNewer for checkpoints, PeriodAlreadyOpen for opens). */
  | { status: "ignored"; code: number; name: string }
  /** The program rejected it in simulation or preflight; nothing landed. */
  | { status: "rejected"; code: number | null; name: string | null; message: string; logs?: string[] }
  /** Transport or confirmation failure after all retries. */
  | { status: "failed"; message: string };

/** Sends (or pretends to send) the keeper's two permissionless instructions. */
export interface CheckpointSender {
  readonly mode: KeeperMode;
  checkpoint(request: CheckpointRequest): Promise<SendOutcome>;
  openPeriod(request: OpenPeriodRequest): Promise<SendOutcome>;
}
