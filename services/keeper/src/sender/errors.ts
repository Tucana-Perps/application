// Program error codes the keeper reacts to. Names and codes come from rulebook/errors.json
// (test/errors.test.ts checks they still match). Anchor custom errors start at 6000.

import { isSolanaError, SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM } from "@solana/kit";

export const PROGRAM_ERRORS = {
  Paused: 6002,
  PeriodAlreadyOpen: 6005,
  OutsideOpenWindow: 6007,
  OracleWrongAccount: 6017,
  OracleWrongOwner: 6018,
  OracleBadDecimals: 6019,
  OracleBadAnswer: 6020,
  OracleStale: 6021,
  OracleNotNewer: 6022,
  PriceOutOfRange: 6023,
} as const;

/**
 * Anchor framework errors public_checkpoint raises when its remaining accounts were derived from a
 * different Config.last_obs than the one on chain (another keeper checkpointed in between).
 */
export const ANCHOR_ERRORS = {
  ConstraintSeeds: 2006,
  AccountNotEnoughKeys: 3005,
} as const;

export type KnownProgramError = keyof typeof PROGRAM_ERRORS | keyof typeof ANCHOR_ERRORS;

const NAMES = new Map<number, KnownProgramError>(
  Object.entries({ ...PROGRAM_ERRORS, ...ANCHOR_ERRORS }).map(([name, code]) => [code, name as KnownProgramError]),
);

export function programErrorName(code: number | null): string | null {
  if (code === null) return null;
  return NAMES.get(code) ?? `Custom(${code})`;
}

/**
 * Finds a custom program error code in anything an RPC call or kit can throw or return:
 * a SolanaError chain (preflight failures wrap the transaction error as `cause`), or a raw
 * simulation `err` such as `{ InstructionError: [1, { Custom: 6022 }] }`.
 */
export function customErrorCode(error: unknown): number | null {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current !== null && current !== undefined && !seen.has(current)) {
    seen.add(current);
    if (isSolanaError(current, SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM)) return Number(current.context.code);
    const raw = rawCustomCode(current);
    if (raw !== null) return raw;
    current = typeof current === "object" ? (current as { cause?: unknown }).cause : undefined;
  }
  return null;
}

function rawCustomCode(value: unknown): number | null {
  if (typeof value !== "object" || value === null || !("InstructionError" in value)) return null;
  const ie = (value as { InstructionError: unknown }).InstructionError;
  if (!Array.isArray(ie)) return null;
  const detail: unknown = ie[1];
  if (typeof detail !== "object" || detail === null || !("Custom" in detail)) return null;
  const code = (detail as { Custom: unknown }).Custom;
  return typeof code === "number" || typeof code === "bigint" ? Number(code) : null;
}
