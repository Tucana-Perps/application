// Default sender: logs the instruction it would send, with every account, and sends nothing.

import { formatCheckpointAccounts, formatFixed, formatPieces, isoTime } from "../format.js";
import type { Logger } from "../log.js";
import type { CheckpointRequest, CheckpointSender, OpenPeriodRequest, SendOutcome } from "./types.js";

export class DryRunSender implements CheckpointSender {
  readonly mode = "dry-run" as const;

  constructor(
    private readonly log: Logger,
    /** Fee payer shown in the log, when a keypair is configured. */
    private readonly payer: string | null,
  ) {}

  async checkpoint({ round, plan, accounts }: CheckpointRequest): Promise<SendOutcome> {
    this.log.info("dry-run public_checkpoint", {
      round: round.roundId,
      obsTime: plan.obs.time,
      price: formatFixed(plan.obs.price, 8),
      band: plan.band,
      prevBand: plan.prev?.band ?? null,
      intervalSecs: plan.intervalSecs,
      credited: formatPieces(plan.pieces),
      payer: this.payer ?? "none",
      ...formatCheckpointAccounts(accounts),
    });
    return { status: "dry-run" };
  }

  async openPeriod({ p, start, accounts }: OpenPeriodRequest): Promise<SendOutcome> {
    this.log.info("dry-run public_open_period", {
      p,
      start: isoTime(start),
      payer: this.payer ?? "none",
      config: accounts.config,
      period: accounts.period,
    });
    return { status: "dry-run" };
  }
}
