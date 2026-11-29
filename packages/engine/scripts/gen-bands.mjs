// Writes rulebook/bands.json: lower(i) for i = 0 … bandCount inclusive, from the built engine.
// Usage: pnpm --filter @priceland/engine gen:bands   (builds dist first)
// A test (test/bands.test.ts) fails if the committed file drifts from what the engine computes.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { lowerTable, parseParams, renderBandsJson } from "../dist/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const deployment = process.argv[2] ?? "solana-devnet";
const paramsJson = JSON.parse(readFileSync(resolve(root, "rulebook/params", `${deployment}.json`), "utf8"));
const version = readFileSync(resolve(root, "rulebook/VERSION"), "utf8").trim();
const params = parseParams(paramsJson);
const out = resolve(root, "rulebook/bands.json");
writeFileSync(out, renderBandsJson(params.bands, version));
const t = lowerTable(params.bands);
console.log(`wrote ${out}: ${t.length} bounds, lower(0) = ${t[0]}, lower(${t.length - 1}) = ${t[t.length - 1]}`);
