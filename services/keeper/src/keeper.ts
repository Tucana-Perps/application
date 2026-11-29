// The keeper loop (technical architecture section 2):
//   - each new Chainlink round → plan → derive Period/Slot PDAs → public_checkpoint
//   - every few seconds → open every period within OPEN_AHEAD that is not open yet
// Rounds that arrive while a checkpoint is in flight are coalesced to the newest one.

import type { Address, Rpc, SolanaRpcApi } from "@solana/kit";
import type { FeedRound } from "./feed/watcher.js";
import { formatFixed, formatPieces } from "./format.js";
import type { KeeperStatus } from "./health.js";
import { errorMessage, type Logger } from "./log.js";
import type { PdaCache } from "./pdas.js";
import {
  deriveCheckpointAccounts,
  deriveOpenPeriodAccounts,
  openablePeriods,
  planCheckpoint,
  planOpenPeriods,
  type PrevCheckpoint,
} from "./planner.js";
import { bandOf } from "./rules/bands.js";
import type { Params } from "./rules/params.js";
import { periodStart } from "./rules/time.js";
import { PROGRAM_ERRORS } from "./sender/errors.js";
import type { CheckpointSender, SendOutcome } from "./sender/types.js";

/**
 * The keeper predicts OracleStale from its own clock, which can differ from the chain clock
 * (Clock::unix_timestamp) by a second or more; only predict it with this much margin.
 */
export const CLOCK_TOLERANCE_SECS = 5n;

export interface ChainReader {
  /** For each address: whether an account exists there and is owned by `owner`. */
  ownedBy(addresses: Address[], owner: Address): Promise<boolean[]>;
  balance(address: Address): Promise<bigint>;
}

export function createChainReader(rpc: Rpc<SolanaRpcApi>): ChainReader {
  return {
    async ownedBy(addresses, owner) {
      if (addresses.length === 0) return [];
      const { value } = await rpc
        .getMultipleAccounts(addresses, { encoding: "base64", dataSlice: { offset: 0, length: 0 }, commitment: "confirmed" })
        .send();
      // A system-owned account at a PDA (someone sent it lamports) does not count as open.
      return value.map((account) => account !== null && account.owner === owner);
    },
    async balance(address) {
      const { value } = await rpc.getBalance(address, { commitment: "confirmed" }).send();
      return value;
    },
  };
}

export interface KeeperOptions {
  params: Params;
  programId: Address;
  /** True when programId is the dry-run placeholder: skip on-chain Period lookups. */
  programIdIsPlaceholder: boolean;
  oracle: Address;
  pdas: PdaCache;
  sender: CheckpointSender;
  chain: ChainReader;
  status: KeeperStatus;
  log: Logger;
  payer: Address | null;
  nowMs?: () => number;
}

export class Keeper {
  private lastCheckpoint: PrevCheckpoint | null = null;
  private pending: FeedRound | null = null;
  private draining: Promise<void> | null = null;
  private readonly knownOpen = new Set<bigint>();
  private openBusy = false;
  private readonly nowMs: () => number;

  constructor(private readonly o: KeeperOptions) {
    this.nowMs = o.nowMs ?? Date.now;
  }

  get previousCheckpoint(): PrevCheckpoint | null {
    return this.lastCheckpoint;
  }

  /** Called by the feed watcher for every new round. Never throws, never blocks. */
  onRound(round: FeedRound): void {
    const { log, status, params } = this.o;
    status.lastRound = { roundId: round.roundId, time: round.timestamp, price: round.answer };
    const lagSecs = Math.floor(this.nowMs() / 1000) - Number(round.timestamp);
    log.info("round", {
      id: round.roundId,
      time: round.timestamp,
      price: formatFixed(round.answer, round.decimals),
      band: round.answer > 0n ? (bandOf(params.bands, round.answer) ?? "out-of-range") : "invalid",
      slot: round.slot,
      lagSecs,
      via: round.source,
    });
    this.pending = round;
    if (!this.draining) {
      this.draining = this.drain().finally(() => {
        this.draining = null;
      });
    }
  }

  /** Resolves once the queued checkpoint work is done (tests and shutdown). */
  async idle(): Promise<void> {
    while (this.draining) await this.draining;
  }

  private async drain(): Promise<void> {
    while (this.pending) {
      const round = this.pending;
      this.pending = null;
      try {
        await this.checkpoint(round);
      } catch (e) {
        this.o.log.error("checkpoint failed unexpectedly", { error: errorMessage(e) });
      }
    }
  }

  private async checkpoint(round: FeedRound): Promise<void> {
    const { params, sender, log, status } = this.o;
    const now = BigInt(Math.floor(this.nowMs() / 1000));
    const plan = planCheckpoint({
      params,
      prev: this.lastCheckpoint,
      obs: { price: round.answer, time: round.timestamp },
      now,
      clockToleranceSecs: CLOCK_TOLERANCE_SECS,
    });

    switch (plan.expectedRejection) {
      case "OracleBadAnswer":
      case "PriceOutOfRange":
        log.warn("skipping checkpoint: the program would reject this round", {
          reason: plan.expectedRejection,
          price: formatFixed(round.answer, 8),
        });
        return;
      case "OracleNotNewer":
        log.debug("skipping checkpoint: round is not newer than the last checkpoint", { time: round.timestamp });
        return;
      case "OracleStale":
        // The chain clock decides; in send mode simulation rejects it for free. Dry-run mirrors that.
        log.warn("round looks stale or future-dated by the local clock", {
          time: round.timestamp,
          ageSecs: now - round.timestamp,
          maxStalenessSecs: params.maxStalenessSecs,
        });
        if (sender.mode === "dry-run") return;
        break;
      case null:
        break;
    }

    const accounts = await deriveCheckpointAccounts(this.o.pdas, this.o.oracle, plan);
    const outcome = await sender.checkpoint({ round, plan, accounts });
    const landed = (): void => {
      if (plan.band !== null) this.lastCheckpoint = { time: plan.obs.time, band: plan.band, price: plan.obs.price };
      status.lastCheckpointAtMs = this.nowMs();
    };

    switch (outcome.status) {
      case "dry-run":
        landed();
        return;
      case "sent":
        landed();
        log.info("checkpoint sent", {
          signature: outcome.signature,
          round: round.roundId,
          band: plan.band,
          credited: formatPieces(plan.pieces),
        });
        return;
      case "ignored":
        // OracleNotNewer: this round or a newer one is already on chain (another keeper got there).
        // TODO(codama): read Config.last_obs instead of assuming it equals this round.
        landed();
        log.info("checkpoint not needed; chain already has this round", { round: round.roundId, reason: outcome.name });
        await this.refreshLastCheckpoint();
        return;
      default:
        this.logFailure("public_checkpoint", outcome, { round: round.roundId });
    }
  }

  /**
   * TODO(codama): fetch Config with the generated decoder and set lastCheckpoint from
   * config.last_obs {time, band}. Until the client exists the keeper relies on its own record,
   * which is right as long as it is the only keeper.
   */
  async refreshLastCheckpoint(): Promise<void> {
    if (this.o.sender.mode === "send") {
      this.o.log.debug("Config.last_obs refresh needs the generated client (TODO)");
    }
  }

  /** Opens every period inside the open window that is not open yet. */
  async openTick(): Promise<void> {
    if (this.openBusy) return;
    this.openBusy = true;
    try {
      await this.openPeriods();
    } catch (e) {
      this.o.log.warn("open-period check failed", { error: errorMessage(e) });
    } finally {
      this.openBusy = false;
    }
  }

  private async openPeriods(): Promise<void> {
    const { params, pdas, chain, sender, log } = this.o;
    const now = BigInt(Math.floor(this.nowMs() / 1000));
    const range = openablePeriods(params, now);
    if (!range) return;

    for (const p of this.knownOpen) if (p < range.first) this.knownOpen.delete(p);
    pdas.prune(range.first - 1n);

    const unknown: bigint[] = [];
    for (let p = range.first; p <= range.last; p++) if (!this.knownOpen.has(p)) unknown.push(p);
    if (unknown.length === 0) return;

    if (!this.o.programIdIsPlaceholder) {
      const addresses = await Promise.all(unknown.map((p) => pdas.period(p)));
      const owned = await chain.ownedBy(addresses, this.o.programId);
      unknown.forEach((p, k) => {
        if (owned[k]) this.knownOpen.add(p);
      });
    }

    for (const p of planOpenPeriods(params, now, (q) => this.knownOpen.has(q))) {
      const accounts = await deriveOpenPeriodAccounts(pdas, p);
      const outcome = await sender.openPeriod({ p, start: periodStart(params, p), accounts });
      if (outcome.status === "dry-run" || outcome.status === "sent" || outcome.status === "ignored") {
        this.knownOpen.add(p);
        if (outcome.status === "sent") log.info("period opened", { p, signature: outcome.signature });
        continue;
      }
      if (outcome.status === "rejected" && outcome.code === PROGRAM_ERRORS.OutsideOpenWindow) {
        log.debug("period not openable yet by the chain clock", { p });
        continue;
      }
      this.logFailure("public_open_period", outcome, { p });
      break; // e.g. out of SOL: do not hammer the RPC with the rest this tick
    }
  }

  async walletTick(): Promise<void> {
    if (!this.o.payer) return;
    try {
      this.o.status.walletLamports = await this.o.chain.balance(this.o.payer);
    } catch (e) {
      this.o.log.warn("wallet balance check failed", { error: errorMessage(e) });
    }
  }

  private logFailure(label: string, outcome: SendOutcome, fields: Record<string, unknown>): void {
    if (outcome.status === "rejected") {
      this.o.log.warn(`${label} rejected in simulation; not sent`, {
        ...fields,
        code: outcome.code,
        error: outcome.name ?? outcome.message,
        logs: outcome.logs,
      });
    } else if (outcome.status === "failed") {
      this.o.log.error(`${label} failed after retries`, { ...fields, error: outcome.message });
    }
  }
}
