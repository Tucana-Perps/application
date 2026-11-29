// Test-vector replay (rulebook doc section 3). Pure: the caller supplies the vector JSON and a
// resolver for deployment params, so this runs anywhere (tests, generators, tooling).
//
// Vector file:
//   { name, rulebook?, params: "solana-devnet" | {inline params}, paramOverrides?, athBandSeed?, admin?,
//     steps: [{ now, action: {...}, expect: { ok: true, state?: {path: value}, events?: [...] }
//                                      | { ok: false, error: "Name" } }] }
// Amounts, times and indices are decimal strings (JSON integers are accepted when safe).
// Slots are `slot: [p, i]`. If the first step is not an Initialize, the runner initializes first
// with the file's params and `athBandSeed`, admin "admin" (or `admin`).
import { apply } from "./apply.js";
import { EngineError, RuleError } from "./errors.js";
import { invariantViolations, transitionViolations } from "./invariants.js";
import { mergeJson, paramsToJson, parseBig, parseParams, type Json } from "./params.js";
import { createState, periodKey, slotKey } from "./state.js";
import type { Action, EngineEvent, Params, State } from "./types.js";

type JsonObject = { [k: string]: Json };

function isObject(v: unknown): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Converts engine values (bigint, arrays, plain objects) to JSON values with decimal strings. */
export function toJsonValue(x: unknown): Json {
  if (x === null || x === undefined) return null;
  if (typeof x === "bigint") return `${x}`;
  if (typeof x === "string" || typeof x === "boolean") return x;
  if (typeof x === "number") return `${x}`;
  if (Array.isArray(x)) return x.map(toJsonValue);
  if (x instanceof Map) {
    const o: JsonObject = {};
    for (const [k, v] of x) o[`${k}`] = toJsonValue(v);
    return o;
  }
  if (typeof x === "object") {
    const o: JsonObject = {};
    for (const [k, v] of Object.entries(x as Record<string, unknown>)) o[k] = toJsonValue(v);
    return o;
  }
  throw new EngineError("BadInput", `cannot encode ${typeof x}`);
}

function compareKeys(a: string, b: string): number {
  const pa = a.split(",");
  const pb = b.split(",");
  for (let k = 0; k < pa.length && k < pb.length; k++) {
    const x = pa[k] as string;
    const y = pb[k] as string;
    if (/^-?[0-9]+$/.test(x) && /^-?[0-9]+$/.test(y)) {
      const bx = BigInt(x);
      const by = BigInt(y);
      if (bx !== by) return bx < by ? -1 : 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return pa.length - pb.length;
}

function sortedMap<V>(m: Map<string, V>): JsonObject {
  const o: JsonObject = {};
  for (const k of [...m.keys()].sort(compareKeys)) o[k] = toJsonValue(m.get(k));
  return o;
}

/** The whole state as JSON (decimal strings, keys sorted), e.g. for full-state comparison by a chain harness. */
export function stateToJson(state: State): JsonObject {
  const c = state.config;
  return {
    config: c
      ? {
          admin: c.admin,
          params: paramsToJson(c.params),
          rulebookVersion: c.rulebookVersion,
          athBand: `${c.athBand}`,
          lastObs: toJsonValue(c.lastObs),
          ledger: toJsonValue(c.ledger),
          paused: c.paused,
        }
      : null,
    periods: sortedMap(state.periods),
    slots: sortedMap(state.slots),
    players: sortedMap(state.players),
    wallets: sortedMap(state.wallets),
    escrow: `${state.escrow}`,
  };
}

/** Canonical JSON text: object keys sorted, so equal values give equal strings. */
export function canonicalJson(v: Json): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (isObject(v)) {
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k] as Json)}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}

export function encodeEvent(e: EngineEvent): JsonObject {
  return toJsonValue(e) as JsonObject;
}

const PATH = /^([A-Za-z]+)(?:\[([^\]]*)\])?((?:\.[A-Za-z]+)*)$/;

/**
 * Reads a state path such as "slot[100,4210].topBidder", "period[100].sumTop",
 * "player[alice].refundAmount", "wallet[alice]", "escrow", "config.ledger.treasury",
 * "config.athBand", "config.lastObs.band" ("ledger.X" is short for "config.ledger.X").
 * Returns the JSON value; a field of a missing account reads as null; a missing wallet reads "0".
 * Throws EngineError for a path that names no field.
 */
export function readStatePath(state: State, path: string): Json {
  const m = PATH.exec(path.replace(/\s+/g, ""));
  if (!m) throw new EngineError("BadPath", `bad state path ${path}`);
  const root = m[1] as string;
  const arg = m[2];
  const fields = (m[3] ?? "").split(".").filter((f) => f.length > 0);
  let base: Json;
  const needArg = (n: number): string[] => {
    const parts = arg === undefined ? [] : arg.split(",");
    if (parts.length !== n || parts.some((x) => x.length === 0)) throw new EngineError("BadPath", `${root} needs [${n === 1 ? "x" : "p,i"}] in ${path}`);
    return parts;
  };
  switch (root) {
    case "escrow":
      if (arg !== undefined) throw new EngineError("BadPath", path);
      base = `${state.escrow}`;
      break;
    case "wallet": {
      const [u] = needArg(1) as [string];
      base = `${state.wallets.get(u) ?? 0n}`;
      break;
    }
    case "player": {
      const [u] = needArg(1) as [string];
      base = toJsonValue(state.players.get(u) ?? null);
      break;
    }
    case "period": {
      const [p] = needArg(1) as [string];
      base = toJsonValue(state.periods.get(periodKey(parseBig(p, path))) ?? null);
      break;
    }
    case "slot": {
      const [p, i] = needArg(2) as [string, string];
      base = toJsonValue(state.slots.get(slotKey(parseBig(p, path), parseBig(i, path))) ?? null);
      break;
    }
    case "config":
    case "ledger": {
      if (arg !== undefined) throw new EngineError("BadPath", path);
      const cfg = stateToJson(state).config as Json;
      base = root === "ledger" ? (isObject(cfg) ? (cfg.ledger as Json) : null) : cfg;
      break;
    }
    default:
      throw new EngineError("BadPath", `unknown state root ${root} in ${path}`);
  }
  let cur: Json = base;
  for (const f of fields) {
    if (cur === null) return null;
    if (!isObject(cur) || !(f in cur)) throw new EngineError("BadPath", `no field ${f} in ${path}`);
    cur = cur[f] as Json;
  }
  return cur;
}

/** Expected values: JSON integers compare as decimal strings. */
function normalizeExpected(v: Json): Json {
  if (typeof v === "number") return `${v}`;
  if (Array.isArray(v)) return v.map(normalizeExpected);
  if (isObject(v)) {
    const o: JsonObject = {};
    for (const [k, x] of Object.entries(v)) o[k] = normalizeExpected(x);
    return o;
  }
  return v;
}

export interface ReplayOptions {
  /** Loads deployment params by name, e.g. "solana-devnet" → contents of rulebook/params/solana-devnet.json. */
  resolveParams: (name: string) => Json;
  /** The rulebook VERSION; a vector whose `rulebook` has another major version fails. */
  rulebookVersion?: string;
}

export interface ReplayResult {
  ok: boolean;
  failures: string[];
  /** Steps fully replayed (replay stops at the first failing step). */
  stepsRun: number;
  state: State;
}

interface Ctx {
  params: Params;
  athBandSeed: bigint | undefined;
  admin: string;
  rulebookVersion: string;
  resolveParams: (name: string) => Json;
}

function resolveParamsJson(spec: Json, overrides: Json | undefined, resolve: (n: string) => Json): Params {
  const base = typeof spec === "string" ? resolve(spec) : spec;
  if (!isObject(base)) throw new EngineError("BadParams", "vector params must be a deployment name or an object");
  return parseParams(mergeJson(base, overrides));
}

function str(o: JsonObject, key: string, fallback?: string): string {
  const v = o[key];
  if (typeof v === "string" && v.length > 0) return v;
  if (v === undefined && fallback !== undefined) return fallback;
  throw new EngineError("BadInput", `action.${key} must be a non-empty string`);
}

function num(o: JsonObject, key: string): bigint {
  if (o[key] === undefined) throw new EngineError("BadInput", `action.${key} is missing`);
  return parseBig(o[key], `action.${key}`);
}

function slotOf(o: JsonObject): { p: bigint; i: bigint } {
  const s = o.slot;
  if (Array.isArray(s)) {
    if (s.length !== 2) throw new EngineError("BadInput", "action.slot must be [p, i]");
    return { p: parseBig(s[0], "action.slot[0]"), i: parseBig(s[1], "action.slot[1]") };
  }
  return { p: num(o, "p"), i: num(o, "i") };
}

/** Converts a vector action (JSON) into an engine Action. */
export function parseVectorAction(o: JsonObject, ctx: Ctx): Action {
  const type = o.type;
  switch (type) {
    case "Initialize": {
      const params = o.params !== undefined ? resolveParamsJson(o.params, o.paramOverrides, ctx.resolveParams) : ctx.params;
      const seed = o.athBandSeed !== undefined ? parseBig(o.athBandSeed, "action.athBandSeed") : ctx.athBandSeed;
      if (seed === undefined) throw new EngineError("BadInput", "Initialize needs athBandSeed (on the action or the vector)");
      const admin = typeof o.admin === "string" ? o.admin : str(o, "user", ctx.admin);
      const rulebookVersion = typeof o.rulebookVersion === "string" ? o.rulebookVersion : ctx.rulebookVersion;
      return { type, admin, params, athBandSeed: seed, rulebookVersion };
    }
    case "Fund":
      return { type, user: str(o, "user"), amount: num(o, "amount") };
    case "Register":
      return { type, user: str(o, "user") };
    case "OpenPeriod":
      return { type, p: o.p !== undefined ? num(o, "p") : num(o, "period") };
    case "Bid":
      return { type, user: str(o, "user"), ...slotOf(o), amount: num(o, "amount") };
    case "Lock":
      return { type, user: str(o, "user"), ...slotOf(o), maxCost: num(o, "maxCost") };
    case "Checkpoint": {
      const obs = isObject(o.obs) ? o.obs : o;
      return { type, obs: { price: num(obs, "price"), time: num(obs, "time") } };
    }
    case "ClaimRent":
      return { type, user: str(o, "user"), ...slotOf(o) };
    case "WithdrawRefund":
      return { type, user: str(o, "user") };
    case "Sweep":
      return { type, p: o.p !== undefined ? num(o, "p") : num(o, "period") };
    case "WithdrawTreasury":
      return { type, user: str(o, "user", ctx.admin), amount: num(o, "amount") };
    case "SetPaused": {
      if (typeof o.paused !== "boolean") throw new EngineError("BadInput", "action.paused must be a boolean");
      return { type, user: str(o, "user", ctx.admin), paused: o.paused };
    }
    default:
      throw new EngineError("BadInput", `unknown action type ${JSON.stringify(type)}`);
  }
}

function major(v: string): string {
  return v.split(".")[0] ?? v;
}

/**
 * Replays a vector against the engine. After every step it checks the expectation, that a
 * rejected step left the state untouched, that the input state was never mutated, and every
 * invariant. Stops at the first failing step.
 */
export function replayVector(vector: unknown, opts: ReplayOptions): ReplayResult {
  const failures: string[] = [];
  let state = createState();
  let stepsRun = 0;
  const done = (): ReplayResult => ({ ok: failures.length === 0, failures, stepsRun, state });
  if (!isObject(vector)) {
    failures.push("vector must be a JSON object");
    return done();
  }
  const rulebookVersion = opts.rulebookVersion ?? "1.0.0";
  if (typeof vector.rulebook === "string" && major(vector.rulebook) !== major(rulebookVersion)) {
    failures.push(`vector is for rulebook ${vector.rulebook}, engine implements ${rulebookVersion}`);
    return done();
  }
  const steps = vector.steps;
  if (!Array.isArray(steps)) {
    failures.push("vector.steps must be an array");
    return done();
  }
  let ctx: Ctx;
  try {
    if (vector.params === undefined) throw new EngineError("BadParams", "vector.params is missing");
    ctx = {
      params: resolveParamsJson(vector.params, vector.paramOverrides, opts.resolveParams),
      athBandSeed: vector.athBandSeed !== undefined ? parseBig(vector.athBandSeed, "athBandSeed") : undefined,
      admin: typeof vector.admin === "string" ? vector.admin : "admin",
      rulebookVersion: typeof vector.rulebook === "string" ? vector.rulebook : rulebookVersion,
      resolveParams: opts.resolveParams,
    };
  } catch (e) {
    failures.push(`bad vector header: ${(e as Error).message}`);
    return done();
  }

  const first = steps[0];
  const firstIsInit = isObject(first) && isObject(first.action) && first.action.type === "Initialize";
  if (!firstIsInit && ctx.athBandSeed !== undefined) {
    state = apply(
      state,
      { type: "Initialize", admin: ctx.admin, params: ctx.params, athBandSeed: ctx.athBandSeed, rulebookVersion: ctx.rulebookVersion },
      0n,
    ).state;
  }

  let now = 0n;
  for (let k = 0; k < steps.length; k++) {
    const step = steps[k];
    const at = `step ${k}`;
    const fail = (msg: string) => failures.push(`${at}: ${msg}`);
    if (!isObject(step) || !isObject(step.action)) {
      fail("must be an object with an action");
      return done();
    }
    const label = `${at} (${String(step.action.type)})`;
    let action: Action;
    try {
      if (step.now !== undefined) now = parseBig(step.now, `${at}.now`);
      action = parseVectorAction(step.action, ctx);
    } catch (e) {
      fail(`bad step: ${(e as Error).message}`);
      return done();
    }
    const expect = isObject(step.expect) ? step.expect : { ok: true };
    const expectOk = expect.ok !== false;
    const before = canonicalJson(stateToJson(state));
    let result: { state: State; events: EngineEvent[] } | null = null;
    let error: unknown = null;
    try {
      result = apply(state, action, now);
    } catch (e) {
      error = e;
    }
    const n0 = failures.length;
    if (canonicalJson(stateToJson(state)) !== before) failures.push(`${label}: apply mutated its input state`);
    if (error !== null) {
      if (!(error instanceof RuleError)) {
        failures.push(`${label}: engine threw a non-rule error: ${(error as Error).message ?? String(error)}`);
      } else if (expectOk) {
        failures.push(`${label}: expected ok, got ${error.name} (${error.message})`);
      } else if (expect.error !== error.name) {
        failures.push(`${label}: expected error ${String(expect.error)}, got ${error.name}`);
      }
    } else if (result) {
      if (!expectOk) {
        failures.push(`${label}: expected error ${String(expect.error)}, got ok`);
      } else {
        for (const msg of invariantViolations(result.state)) failures.push(`${label}: ${msg}`);
        for (const msg of transitionViolations(state, action, now, result.state)) failures.push(`${label}: ${msg}`);
        if (expect.state !== undefined) {
          if (!isObject(expect.state)) failures.push(`${label}: expect.state must be an object`);
          else {
            for (const [path, want] of Object.entries(expect.state)) {
              let got: Json;
              try {
                got = readStatePath(result.state, path);
              } catch (e) {
                failures.push(`${label}: ${(e as Error).message}`);
                continue;
              }
              const w = canonicalJson(normalizeExpected(want));
              const g = canonicalJson(got);
              if (w !== g) failures.push(`${label}: ${path} expected ${w}, got ${g}`);
            }
          }
        }
        if (expect.events !== undefined) {
          const got = result.events.map(encodeEvent);
          // Matching rule (rulebook/vectors/README.md): every listed event must match a distinct
          // emitted event with the same type and every listed field equal. Unlisted fields are
          // ignored, extra emitted events are allowed, and order is not checked.
          if (!Array.isArray(expect.events)) failures.push(`${label}: expect.events must be an array`);
          else {
            const used = new Set<number>();
            expect.events.forEach((want, j) => {
              if (!isObject(want)) {
                failures.push(`${label}: expect.events[${j}] must be an object`);
                return;
              }
              const matches = (g: JsonObject): boolean =>
                Object.entries(want).every(([key, wv]) => {
                  const w = canonicalJson(normalizeExpected(wv));
                  return g[key] !== undefined && w === canonicalJson(g[key] as Json);
                });
              const idx = got.findIndex((g, gi) => !used.has(gi) && matches(g as JsonObject));
              if (idx < 0) failures.push(`${label}: expect.events[${j}] ${canonicalJson(want as Json)} matched no emitted event: ${canonicalJson(got)}`);
              else used.add(idx);
            });
          }
        }
        state = result.state;
      }
    }
    if (failures.length > n0) return done();
    stepsRun = k + 1;
  }
  return done();
}
