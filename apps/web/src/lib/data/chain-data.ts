// CHAIN data source: reads the PriceLand program's accounts on devnet.
//
// STATUS: stub. The Anchor program and its Codama client (packages/client-solana) do not exist
// yet. What already works for real: the live price (lastObs is tracked from the Chainlink feed
// reader), the wallet's demo USDC balance, the faucet route, and build/simulate/sign plumbing
// (./simulate.ts). Everything marked TODO(client) needs the generated client.

import type { Config, Observation, Period, Player, Slot, UserId } from "@priceland/engine";
import { address, isAddress, type Instruction } from "@solana/kit";
import { findAssociatedTokenPda, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { band as bandOf } from "../bands";
import { CLUSTER } from "../constants";
import { publicEnv } from "../env";
import { DEVNET_PARAMS } from "../params";
import type { AppClient } from "../solana-client";
import { planAndSimulate } from "./simulate";
import type {
  BandRange,
  BidRecord,
  DataEvent,
  FaucetResult,
  PeriodRange,
  PriceLandData,
  TxPreview,
  TxResult,
  UnlockRecord,
  UserAction,
} from "./types";

const INSTRUCTION_NAMES: Record<UserAction["type"], string> = {
  Bid: "user_bid",
  Lock: "user_lock",
  ClaimRent: "owner_claim_rent",
  WithdrawRefund: "user_withdraw_refund",
};

export class ChainData implements PriceLandData {
  readonly kind = "chain" as const;
  private readonly listeners = new Set<(e: DataEvent) => void>();
  private lastObs: Config["lastObs"] = null;

  constructor(private readonly client: AppClient) {}

  async ready() {
    // TODO(client): fetch the Config PDA (findConfigPda + fetchConfig) and open subscriptions:
    //   rpcSubscriptions.programNotifications(programId, { encoding: "base64" }) decoded with the
    //   generated account decoders (which check owner, size and discriminator), emitting
    //   DataEvents for slots/periods/players/config as they change.
  }

  async getConfig(): Promise<Config> {
    // TODO(client): return the decoded Config account (athBand, lastObs, ledger, paused, params).
    // Until then: rulebook params, the live Chainlink observation, and empty ledger figures.
    return {
      admin: "",
      params: DEVNET_PARAMS,
      rulebookVersion: "1.0.0",
      athBand: this.lastObs?.band ?? 0n,
      lastObs: this.lastObs,
      ledger: { treasury: 0n, eventPool: 0n },
      paused: false,
    };
  }

  async getPeriods(_range: PeriodRange): Promise<Period[]> {
    // TODO(client): fetchAllMaybePeriod over findPeriodPda(p) for p in range (getMultipleAccounts).
    return [];
  }

  async getSlots(_range: PeriodRange, _bands?: BandRange): Promise<Slot[]> {
    // TODO(client): getProgramAccounts with a discriminator + `p` memcmp filter per period, or
    // fetchAllMaybeSlot over findSlotPda(p, i) for the visible grid (≈960 PDAs, chunks of 100).
    return [];
  }

  async getSlot(_p: bigint, _i: bigint): Promise<Slot | null> {
    // TODO(client): fetchMaybeSlot(rpc, await findSlotPda({ p, i })).
    return null;
  }

  async getBidHistory(_p: bigint, _i: bigint): Promise<BidRecord[]> {
    // TODO(client): getSignaturesForAddress(slotPda) + getTransaction, then decode the Anchor
    // `BidPlaced` / `Locked` events from "Program data:" log lines with the generated decoders.
    return [];
  }

  async getPlayer(_user: UserId): Promise<Player | null> {
    // TODO(client): fetchMaybePlayer(rpc, await findPlayerPda({ user })).
    return null;
  }

  async getOwnedSlots(_user: UserId): Promise<Slot[]> {
    // TODO(client): getProgramAccounts on Slot with a memcmp filter on `top_bidder` = user.
    return [];
  }

  async getWalletBalance(user: UserId): Promise<bigint> {
    // TODO(client): read the mint from Config.usdc_mint instead of the env var.
    if (!publicEnv.usdcMint || !isAddress(user)) return 0n;
    const [ata] = await findAssociatedTokenPda({
      owner: address(user),
      mint: address(publicEnv.usdcMint),
      tokenProgram: TOKEN_PROGRAM_ADDRESS,
    });
    try {
      const { value } = await this.client.rpc.getTokenAccountBalance(ata, { commitment: "confirmed" }).send();
      return BigInt(value.amount);
    } catch {
      return 0n; // no token account yet
    }
  }

  async getFrontierUnlocks(): Promise<UnlockRecord[]> {
    // TODO(client): decode `BandsUnlocked` events from the program's checkpoint transactions.
    return [];
  }

  subscribe(listener: (e: DataEvent) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  ingestObservation(obs: Observation) {
    // The keeper checkpoints on-chain; here the observation only feeds the display until the
    // Config account is readable. TODO(client): drop this once getConfig reads Config.last_obs.
    const b = bandOf(obs.price, DEVNET_PARAMS.bands);
    if (b === null || (this.lastObs && obs.time <= this.lastObs.time)) return;
    this.lastObs = { ...obs, band: b };
    for (const l of this.listeners) l({ scope: "config" });
  }

  /** TODO(client): build the instructions with the generated client. */
  private async buildInstructions(_user: UserId, _action: UserAction): Promise<Instruction[]> {
    // getUserRegisterInstruction (when the Player PDA is missing) + one of
    // getUserBidInstructionAsync({ p, i, amount }), getUserLockInstructionAsync({ p, i, maxCost }),
    // getOwnerClaimRentInstructionAsync({ p, i }), getUserWithdrawRefundInstructionAsync(),
    // with the previous top bidder's Player PDA passed for bids and locks.
    throw new Error("The PriceLand program client is not available yet (packages/client-solana).");
  }

  async preview(user: UserId, action: UserAction): Promise<TxPreview> {
    const base = {
      action,
      user,
      instructions: [INSTRUCTION_NAMES[action.type]], // TODO(client): prepend user_register for new players
      amount: action.type === "Bid" ? action.amount : action.type === "Lock" ? action.maxCost : 0n,
      maxCost: action.type === "Lock" ? action.maxCost : null,
      receive: null,
      feePayer: user,
      cluster: CLUSTER,
      programId: publicEnv.programId,
      mode: "chain" as const,
    };
    try {
      const instructions = await this.buildInstructions(user, action);
      const { message, simulation } = await planAndSimulate(this.client, instructions);
      return { ...base, simulation, handle: message };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return { ...base, simulation: { ok: false, error: "ClientUnavailable", message, logs: [] } };
    }
  }

  async execute(preview: TxPreview): Promise<TxResult> {
    if (!preview.simulation.ok || !preview.handle) throw new Error("Nothing to send: the simulation did not pass.");
    // The wallet signs exactly the message that was simulated and shown.
    const result = await this.client.sendTransaction(preview.handle as Parameters<AppClient["sendTransaction"]>[0]);
    for (const l of this.listeners) l({ scope: "all" });
    return { signature: result.context.signature, mode: "chain" };
  }

  async requestFaucet(user: UserId, turnstileToken: string | null): Promise<FaucetResult> {
    const res = await fetch("/api/faucet", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wallet: user, turnstileToken }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string; amount?: string; signature?: string };
    if (!res.ok) throw new Error(body.error ?? `Faucet failed (${res.status})`);
    for (const l of this.listeners) l({ scope: "wallet", user });
    return { amount: BigInt(body.amount ?? "0"), signature: body.signature ?? null };
  }

  dispose() {
    this.listeners.clear();
  }
}
