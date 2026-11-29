// Rule errors. Names and codes come from rulebook/errors.json through the generated ERROR_TABLE.
import { ERROR_TABLE } from "./errorCodes.js";
import type { ErrorName } from "./types.js";

export { ERROR_TABLE };

type TableName = (typeof ERROR_TABLE)[number]["name"];
// Compile-time guard: the ErrorName union in types.ts and the generated table must list the same names.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const namesMatch: Same<TableName, ErrorName> = true;
void namesMatch;

const BY_NAME = new Map<string, { code: number; message: string }>(
  ERROR_TABLE.map((e) => [e.name, { code: e.code, message: e.message }]),
);
const BY_CODE = new Map<number, ErrorName>(ERROR_TABLE.map((e) => [e.code, e.name]));

/** The error code (6000+) for a rule error name. */
export function errorCode(name: ErrorName): number {
  const e = BY_NAME.get(name);
  if (!e) throw new Error(`unknown rule error ${name}`);
  return e.code;
}

/** The rule error name for a code, or undefined. */
export function errorName(code: number): ErrorName | undefined {
  return BY_CODE.get(code);
}

/** A rejected action. `name` is the errors.json name, `code` its numeric code. */
export class RuleError extends Error {
  override readonly name: ErrorName;
  readonly code: number;
  readonly detail: string | undefined;

  constructor(name: ErrorName, detail?: string) {
    const e = BY_NAME.get(name);
    if (!e) throw new Error(`unknown rule error ${name}`);
    super(detail ? `${e.message} (${detail})` : e.message);
    this.name = name;
    this.code = e.code;
    this.detail = detail;
  }
}

export function isRuleError(e: unknown): e is RuleError {
  return e instanceof RuleError;
}

/** Throws RuleError(name). Typed `never` so it can end an expression. */
export function fail(name: ErrorName, detail?: string): never {
  throw new RuleError(name, detail);
}

/**
 * Raised for misuse of the engine that is not a rule outcome, for example acting before
 * Initialize or passing malformed params. These never appear in vectors as `expect.error`.
 */
export class EngineError extends Error {
  override readonly name = "EngineError";
  readonly reason: string;
  constructor(reason: string, message?: string) {
    super(message ?? reason);
    this.reason = reason;
  }
}
