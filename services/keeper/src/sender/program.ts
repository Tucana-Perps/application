// Real sender for MODE=send: the instruction builders (Codama-generated, @priceland/client-solana)
// and the transaction pipeline (priority fee, simulate before send, fresh blockhash per attempt,
// retries, expected-rejection handling).

import { getPublicCheckpointInstruction, getPublicOpenPeriodInstruction } from "@priceland/client-solana";
import {
  AccountRole,
  appendTransactionMessageInstructions,
  assertIsTransactionWithBlockhashLifetime,
  assertIsTransactionWithinSizeLimit,
  compileTransaction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  pipe,
  sendAndConfirmTransactionFactory,
  setTransactionMessageComputeUnitLimit,
  setTransactionMessageComputeUnitPrice,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type AccountMeta,
  type Address,
  type Instruction,
  type Rpc,
  type RpcSubscriptions,
  type SolanaRpcApi,
  type SolanaRpcSubscriptionsApi,
  type TransactionSigner,
} from "@solana/kit";
import { errorMessage, type Logger } from "../log.js";
import type { CheckpointAccounts, OpenPeriodAccounts } from "../planner.js";
import { sleep } from "../feed/watcher.js";
import { customErrorCode, programErrorName, PROGRAM_ERRORS } from "./errors.js";
import type { CheckpointRequest, CheckpointSender, OpenPeriodRequest, SendOutcome } from "./types.js";

export interface PricelandInstructionBuilders {
  publicCheckpoint(input: { payer: TransactionSigner; accounts: CheckpointAccounts }): Instruction;
  publicOpenPeriod(input: { payer: TransactionSigner; p: bigint; accounts: OpenPeriodAccounts }): Instruction;
}

/**
 * Builders for the program at `programAddress`, from the generated client.
 *
 * public_checkpoint: config, oracle_feed, event_authority, program, then the remaining accounts
 * [period(q0), slot(q0, b), period(q0 + 1), slot(q0 + 1, b)] (see CheckpointPlan.pairs). They are
 * writable: the program updates the ones that exist and skips the ones that do not.
 * public_open_period: payer (signer), config, period(p), system_program.
 */
export function createPricelandInstructions(programAddress: Address): PricelandInstructionBuilders {
  return {
    publicCheckpoint({ accounts }) {
      const ix = getPublicCheckpointInstruction(
        {
          config: accounts.config,
          oracleFeed: accounts.oracle,
          eventAuthority: accounts.eventAuthority,
          program: programAddress,
        },
        { programAddress },
      );
      const remaining: AccountMeta[] = accounts.pairs.flatMap(({ period, slot }) => [
        { address: period, role: AccountRole.WRITABLE },
        { address: slot, role: AccountRole.WRITABLE },
      ]);
      return { ...ix, accounts: [...ix.accounts, ...remaining] };
    },
    publicOpenPeriod({ payer, p, accounts }) {
      if (p < 0n || p > 0xffff_ffffn) throw new RangeError(`period ${p} does not fit u32`);
      return getPublicOpenPeriodInstruction(
        { payer, config: accounts.config, period: accounts.period, p: Number(p) },
        { programAddress },
      );
    },
  };
}

const MAX_COMPUTE_UNITS = 1_400_000;

export interface ProgramSenderOptions {
  rpc: Rpc<SolanaRpcApi>;
  rpcSubscriptions: RpcSubscriptions<SolanaRpcSubscriptionsApi>;
  payer: TransactionSigner;
  builders: PricelandInstructionBuilders;
  log: Logger;
  /** Small priority fee in micro-lamports per compute unit. */
  priorityFeeMicroLamports: bigint;
  maxAttempts?: number;
  retryDelayMs?: number;
  /** Override for tests; defaults to kit's sendAndConfirmTransactionFactory. */
  sendAndConfirm?: SendAndConfirm;
}

export type SendAndConfirm = ReturnType<typeof sendAndConfirmTransactionFactory>;

export class ProgramSender implements CheckpointSender {
  readonly mode = "send" as const;
  private readonly sendAndConfirm: SendAndConfirm;

  constructor(private readonly o: ProgramSenderOptions) {
    this.sendAndConfirm =
      o.sendAndConfirm ?? sendAndConfirmTransactionFactory({ rpc: o.rpc, rpcSubscriptions: o.rpcSubscriptions });
  }

  async checkpoint({ accounts }: CheckpointRequest): Promise<SendOutcome> {
    const ix = this.o.builders.publicCheckpoint({ payer: this.o.payer, accounts });
    // OracleNotNewer means this round (or a newer one) is already on chain: another keeper won.
    return this.simulateAndSend("public_checkpoint", [ix], [PROGRAM_ERRORS.OracleNotNewer]);
  }

  async openPeriod({ p, accounts }: OpenPeriodRequest): Promise<SendOutcome> {
    const ix = this.o.builders.publicOpenPeriod({ payer: this.o.payer, p, accounts });
    return this.simulateAndSend("public_open_period", [ix], [PROGRAM_ERRORS.PeriodAlreadyOpen]);
  }

  /**
   * Builds the transaction with a priority fee, simulates it (nothing is sent if simulation
   * fails), sets a compute limit from the simulation, then signs with a fresh blockhash and
   * sends. Transport failures retry from the top with a new blockhash.
   */
  private async simulateAndSend(label: string, instructions: Instruction[], ignore: number[]): Promise<SendOutcome> {
    const { rpc, payer, log } = this.o;
    const maxAttempts = this.o.maxAttempts ?? 3;
    const classify = (code: number | null, message: string, logs?: string[]): SendOutcome => {
      const name = programErrorName(code);
      if (code !== null && ignore.includes(code)) return { status: "ignored", code, name: name ?? String(code) };
      return { status: "rejected", code, name, message, ...(logs ? { logs } : {}) };
    };

    let lastError = "unknown error";
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const { value: simBlockhash } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
        let message = pipe(
          createTransactionMessage({ version: 0 }),
          (m) => setTransactionMessageFeePayerSigner(payer, m),
          (m) => setTransactionMessageLifetimeUsingBlockhash(simBlockhash, m),
          (m) => appendTransactionMessageInstructions(instructions, m),
          (m) => setTransactionMessageComputeUnitPrice(this.o.priorityFeeMicroLamports, m),
          (m) => setTransactionMessageComputeUnitLimit(MAX_COMPUTE_UNITS, m),
        );

        const sim = await rpc
          .simulateTransaction(getBase64EncodedWireTransaction(compileTransaction(message)), {
            encoding: "base64",
            sigVerify: false,
            replaceRecentBlockhash: true,
            commitment: "confirmed",
          })
          .send();
        if (sim.value.err) {
          const code = customErrorCode(sim.value.err);
          return classify(code, `simulation failed: ${JSON.stringify(sim.value.err)}`, sim.value.logs?.slice(-8));
        }

        const used = Number(sim.value.unitsConsumed ?? 200_000n);
        message = setTransactionMessageComputeUnitLimit(Math.min(MAX_COMPUTE_UNITS, Math.ceil(used * 1.2) + 1_000), message);
        // Simulation took time; sign against a fresh blockhash.
        const { value: blockhash } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
        message = setTransactionMessageLifetimeUsingBlockhash(blockhash, message);

        const signed = await signTransactionMessageWithSigners(message);
        assertIsTransactionWithBlockhashLifetime(signed);
        assertIsTransactionWithinSizeLimit(signed);
        const signature = getSignatureFromTransaction(signed);
        await this.sendAndConfirm(signed, { commitment: "confirmed" });
        return { status: "sent", signature };
      } catch (e) {
        const code = customErrorCode(e);
        if (code !== null) return classify(code, errorMessage(e));
        lastError = errorMessage(e);
        if (attempt < maxAttempts) {
          log.warn(`${label} attempt failed; retrying with a fresh blockhash`, { attempt, error: lastError });
          await sleep((this.o.retryDelayMs ?? 500) * attempt);
        }
      }
    }
    return { status: "failed", message: lastError };
  }
}
