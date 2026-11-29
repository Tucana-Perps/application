import { readFileSync } from "node:fs";
import {
  getSolanaErrorFromTransactionError,
  SolanaError,
  SOLANA_ERROR__BLOCK_HEIGHT_EXCEEDED,
} from "@solana/kit";
import { describe, expect, it } from "vitest";
import { customErrorCode, programErrorName, PROGRAM_ERRORS } from "../src/sender/errors.js";
import { repoPath } from "./helpers.js";

describe("program error codes", () => {
  it("match rulebook/errors.json", () => {
    const json = JSON.parse(readFileSync(repoPath("rulebook/errors.json"), "utf8")) as {
      errors: { code: number; name: string }[];
    };
    const byName = new Map(json.errors.map((e) => [e.name, e.code]));
    for (const [name, code] of Object.entries(PROGRAM_ERRORS)) expect(byName.get(name)).toBe(code);
    expect(PROGRAM_ERRORS.OracleNotNewer).toBe(6022);
  });

  it("names codes", () => {
    expect(programErrorName(6022)).toBe("OracleNotNewer");
    expect(programErrorName(6005)).toBe("PeriodAlreadyOpen");
    expect(programErrorName(6031)).toBe("Custom(6031)");
    expect(programErrorName(null)).toBeNull();
  });
});

describe("customErrorCode", () => {
  it("reads a raw simulation err", () => {
    expect(customErrorCode({ InstructionError: [1, { Custom: 6022 }] })).toBe(6022);
    expect(customErrorCode({ InstructionError: [0, { Custom: 6005n }] })).toBe(6005);
    expect(customErrorCode({ InstructionError: [0, "InvalidAccountData"] })).toBeNull();
    expect(customErrorCode("BlockhashNotFound")).toBeNull();
  });

  it("reads kit's SolanaError for a custom instruction error", () => {
    const err = getSolanaErrorFromTransactionError({ InstructionError: [2, { Custom: 6022 }] });
    expect(customErrorCode(err)).toBe(6022);
  });

  it("follows cause chains (preflight failures wrap the transaction error)", () => {
    const inner = getSolanaErrorFromTransactionError({ InstructionError: [1, { Custom: 6007 }] });
    const outer = new Error("Transaction simulation failed", { cause: inner });
    expect(customErrorCode(outer)).toBe(6007);
  });

  it("returns null for transport errors", () => {
    const expired = new SolanaError(SOLANA_ERROR__BLOCK_HEIGHT_EXCEEDED, {
      currentBlockHeight: 10n,
      lastValidBlockHeight: 5n,
    });
    expect(customErrorCode(expired)).toBeNull();
    expect(customErrorCode(new Error("fetch failed"))).toBeNull();
    expect(customErrorCode(undefined)).toBeNull();
  });
});
