#!/usr/bin/env node
// Drift checks between rulebook/ and the engine's types (rulebook doc section 5).
//   1. Every error name in rulebook/errors.json is in the ErrorName union in
//      packages/engine/src/types.ts, and the reverse.
//   2. errors.json has unique names and codes, and codes run 6000, 6001, ... in file order
//      ("Order is permanent: append only").
//   3. errors.json and rulebook/params/*.json carry the version in rulebook/VERSION.
// No dependencies; run from anywhere: node scripts/check-rulebook-contract.mjs
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const inCI = process.env.GITHUB_ACTIONS === "true";
const problems = [];

function fail(file, message) {
  problems.push({ file, message });
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(join(root, path), "utf8"));
  } catch (err) {
    fail(path, `cannot read JSON: ${err.message}`);
    return null;
  }
}

const versionPath = "rulebook/VERSION";
const errorsPath = "rulebook/errors.json";
const typesPath = "packages/engine/src/types.ts";
const paramsDir = "rulebook/params";

const version = existsSync(join(root, versionPath))
  ? readFileSync(join(root, versionPath), "utf8").trim()
  : null;
if (version === null) fail(versionPath, "missing");

// --- errors.json ---------------------------------------------------------------------------
const errorsDoc = existsSync(join(root, errorsPath)) ? readJson(errorsPath) : null;
const jsonNames = [];
if (errorsDoc) {
  if (!Array.isArray(errorsDoc.errors)) {
    fail(errorsPath, 'expected an "errors" array');
  } else {
    const seenNames = new Set();
    const seenCodes = new Set();
    errorsDoc.errors.forEach((e, idx) => {
      const expectedCode = 6000 + idx;
      if (typeof e.name !== "string" || e.name === "") fail(errorsPath, `entry ${idx} has no name`);
      if (seenNames.has(e.name)) fail(errorsPath, `duplicate error name ${e.name}`);
      if (seenCodes.has(e.code)) fail(errorsPath, `duplicate error code ${e.code}`);
      if (e.code !== expectedCode) {
        fail(errorsPath, `${e.name} has code ${e.code}, expected ${expectedCode} (codes are append-only, starting at 6000)`);
      }
      seenNames.add(e.name);
      seenCodes.add(e.code);
      jsonNames.push(e.name);
    });
  }
  if (version !== null && errorsDoc.rulebook !== version) {
    fail(errorsPath, `"rulebook" is ${JSON.stringify(errorsDoc.rulebook)} but ${versionPath} is ${version}`);
  }
}

// --- ErrorName union in the engine ---------------------------------------------------------
if (errorsDoc && existsSync(join(root, typesPath))) {
  const src = readFileSync(join(root, typesPath), "utf8");
  const match = src.match(/export\s+type\s+ErrorName\s*=([^;]*);/);
  if (!match) {
    fail(typesPath, "could not find `export type ErrorName = ...;`");
  } else {
    const tsNames = [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    const tsSet = new Set(tsNames);
    const jsonSet = new Set(jsonNames);
    for (const name of jsonNames) {
      if (!tsSet.has(name)) fail(typesPath, `ErrorName is missing "${name}" (present in ${errorsPath})`);
    }
    for (const name of tsNames) {
      if (!jsonSet.has(name)) fail(typesPath, `ErrorName has "${name}", which is not in ${errorsPath}`);
    }
  }
} else if (errorsDoc) {
  console.log(`check-rulebook-contract: ${typesPath} not found; skipping the ErrorName check.`);
}

// --- params versions -----------------------------------------------------------------------
if (existsSync(join(root, paramsDir))) {
  for (const file of readdirSync(join(root, paramsDir)).filter((f) => f.endsWith(".json")).sort()) {
    const path = `${paramsDir}/${file}`;
    const doc = readJson(path);
    if (doc && version !== null && doc.rulebook !== version) {
      fail(path, `"rulebook" is ${JSON.stringify(doc.rulebook)} but ${versionPath} is ${version}`);
    }
  }
}

// --- report --------------------------------------------------------------------------------
if (problems.length > 0) {
  for (const p of problems) {
    if (inCI) console.log(`::error file=${p.file}::${p.message}`);
    else console.error(`${relative(process.cwd(), join(root, p.file)) || p.file}: ${p.message}`);
  }
  console.error(`check-rulebook-contract: ${problems.length} problem(s).`);
  process.exit(1);
}
console.log(
  `check-rulebook-contract: OK (${jsonNames.length} error names match ErrorName; rulebook version ${version}).`,
);
