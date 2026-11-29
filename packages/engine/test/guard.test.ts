// Security doc section 2: no floats and no clock in the rules. A simple source scan stands in for a lint rule.
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { here } from "./helpers.js";

const src = resolve(here, "../src");
const files = readdirSync(src).filter((f) => f.endsWith(".ts"));

// Checked on every line, comments included.
const banned: [string, RegExp][] = [
  ["Math.*", /\bMath\./],
  ["Date", /\bDate\b/],
  ["parseFloat", /\bparseFloat\b/],
  ["parseInt", /\bparseInt\b/],
  ["Number(", /\bNumber\s*\(/],
  ["toFixed", /\.toFixed\b/],
  ["performance.now", /\bperformance\./],
];
// Checked on code only (comments and string contents removed): float literals.
const bannedInCode: [string, RegExp][] = [
  ["decimal literal", /(?<![\w.])\d+\.\d+(?![\w.])/],
  ["exponent literal", /(?<![\w.])\d+e\d+\b/i],
];

function codeOnly(line: string): string {
  const t = line.trim();
  if (t.startsWith("*") || t.startsWith("/*")) return "";
  return line.replace(/\/\/.*$/, "");
}

describe("source guard", () => {
  it("scans the engine sources", () => expect(files.length).toBeGreaterThan(10));

  for (const f of files) {
    it(`${f} uses no floating point or clock`, () => {
      const text = readFileSync(join(src, f), "utf8")
        .split("\n")
        // version strings such as "1.0.0" inside quotes are not numbers
        .map((line) => line.replace(/"(?:[^"\\]|\\.)*"/g, '""'));
      const hits: string[] = [];
      text.forEach((line, k) => {
        for (const [name, re] of banned) if (re.test(line)) hits.push(`${f}:${k + 1} ${name}: ${line.trim()}`);
        for (const [name, re] of bannedInCode) if (re.test(codeOnly(line))) hits.push(`${f}:${k + 1} ${name}: ${line.trim()}`);
      });
      expect(hits).toEqual([]);
    });
  }

  it("has no runtime dependencies", () => {
    const pkg = JSON.parse(readFileSync(resolve(here, "../package.json"), "utf8")) as Record<string, unknown>;
    expect(pkg.dependencies ?? {}).toEqual({});
    expect(pkg.peerDependencies ?? {}).toEqual({});
  });
});
