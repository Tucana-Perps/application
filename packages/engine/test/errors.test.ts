import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ERROR_TABLE, RuleError, errorCode, errorName, isRuleError } from "../src/index.js";
import { here, readJson, repoRoot } from "./helpers.js";

interface ErrorsJson {
  rulebook: string;
  note: string;
  errors: { code: number; name: string; message: string }[];
}

describe("errors", () => {
  const json = readJson(resolve(repoRoot, "rulebook/errors.json")) as unknown as ErrorsJson;

  it("src/errorCodes.ts is generated from rulebook/errors.json (run gen:errors after a change)", async () => {
    const gen = (await import(resolve(here, "../scripts/gen-errors.mjs"))) as { renderErrorCodes: (j: ErrorsJson) => string };
    const committed = readFileSync(resolve(here, "../src/errorCodes.ts"), "utf8");
    expect(committed).toBe(gen.renderErrorCodes(json));
    expect(ERROR_TABLE.map((e) => ({ ...e }))).toEqual(json.errors);
  });

  it("codes start at 6000 and are consecutive", () => {
    json.errors.forEach((e, k) => expect(e.code).toBe(6000 + k));
  });

  it("the ErrorName union in types.ts lists exactly the errors.json names", () => {
    const src = readFileSync(resolve(here, "../src/types.ts"), "utf8");
    const m = /export type ErrorName =([^;]*);/.exec(src);
    expect(m).not.toBeNull();
    const names = [...(m?.[1] ?? "").matchAll(/"([A-Za-z]+)"/g)].map((x) => x[1]);
    expect(names.sort()).toEqual(json.errors.map((e) => e.name).sort());
  });

  it("RuleError carries the name, code and message", () => {
    const e = new RuleError("BidTooLow", "5 < 6");
    expect(e).toBeInstanceOf(Error);
    expect(isRuleError(e)).toBe(true);
    expect(e.name).toBe("BidTooLow");
    expect(e.code).toBe(6012);
    expect(e.message).toBe("Bid below the minimum raise (5 < 6)");
    expect(errorCode("MathOverflow")).toBe(6031);
    expect(errorName(6000)).toBe("AlreadyInitialized");
    expect(errorName(5999)).toBeUndefined();
  });
});
