// Build-and-simulate for chain mode (security doc 5.1: simulate, show, then sign).
// Program-independent: it works on any instruction list, so it is ready for the Codama client.

import {
  compileTransaction,
  getBase64EncodedWireTransaction,
  setTransactionMessageLifetimeUsingBlockhash,
  type Instruction,
} from "@solana/kit";
import { explainError, ruleError } from "../errors";
import type { AppClient } from "../solana-client";
import type { SimulationResult } from "./types";

/** Maps a simulateTransaction `err` to a rulebook error name when it is a program custom error. */
export function mapTransactionError(err: unknown): { error: string; message: string } {
  if (err && typeof err === "object" && "InstructionError" in err) {
    const detail = (err as { InstructionError: [number, unknown] }).InstructionError[1];
    if (detail && typeof detail === "object" && "Custom" in detail) {
      const code = Number((detail as { Custom: number | bigint }).Custom);
      const info = ruleError(code);
      if (info) return { error: info.name, message: explainError(info.name) };
      return { error: `Custom(${code})`, message: `Program error ${code}` };
    }
    return { error: String(detail), message: `Instruction failed: ${JSON.stringify(detail)}` };
  }
  const text = typeof err === "string" ? err : JSON.stringify(err, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  return { error: text, message: text };
}

/**
 * Plans the transaction with the connected wallet as fee payer and simulates it without a
 * signature. Returns the planned message so the same one is signed after review.
 */
export async function planAndSimulate(
  client: AppClient,
  instructions: Instruction[],
): Promise<{ message: Awaited<ReturnType<AppClient["planTransaction"]>>; simulation: SimulationResult }> {
  const message = await client.planTransaction(instructions);
  const { value: blockhash } = await client.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const withLifetime = setTransactionMessageLifetimeUsingBlockhash(blockhash, message);
  const wire = getBase64EncodedWireTransaction(compileTransaction(withLifetime));
  const { value } = await client.rpc
    .simulateTransaction(wire, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" })
    .send();
  const logs = [...(value.logs ?? [])];
  if (value.err) {
    const { error, message: text } = mapTransactionError(value.err);
    return { message, simulation: { ok: false, error, message: text, logs } };
  }
  return { message, simulation: { ok: true, logs, unitsConsumed: value.unitsConsumed ?? null } };
}
