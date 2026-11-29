import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import {
  RuleError,
  apply,
  canonicalJson,
  createState,
  invariantViolations,
  lower,
  mergeJson,
  parseParams,
  stateToJson,
  transitionViolations,
  type Action,
  type EngineEvent,
  type ErrorName,
  type Json,
  type Params,
  type State,
} from "../src/index.js";

export const here = dirname(fileURLToPath(import.meta.url));
export const repoRoot = resolve(here, "../../..");

export function readJson(path: string): Json {
  return JSON.parse(readFileSync(path, "utf8")) as Json;
}

export function deploymentParamsJson(name: string): Json {
  return readJson(resolve(repoRoot, "rulebook/params", `${name}.json`));
}

export const rulebookVersion = readFileSync(resolve(repoRoot, "rulebook/VERSION"), "utf8").trim();

export function devnetParams(overrides?: Json): Params {
  return parseParams(mergeJson(deploymentParamsJson("solana-devnet"), overrides));
}

export const DEVNET = devnetParams();
export const G = DEVNET.genesis; // 1795824000
export const L = DEVNET.periodLen; // 3600
export const T = (p: bigint, params: Params = DEVNET) => params.genesis + p * params.periodLen;
/** A price in the middle of band i. */
export const priceIn = (i: bigint, params: Params = DEVNET) => (lower(params.bands, i) + lower(params.bands, i + 1n)) / 2n;

export function snapshot(s: State): string {
  return canonicalJson(stateToJson(s));
}

/** Applies an action that must succeed; checks purity and every invariant. */
export function ok(state: State, action: Action, now: bigint): { state: State; events: EngineEvent[] } {
  const before = snapshot(state);
  const r = apply(state, action, now);
  expect(snapshot(state), "apply mutated its input").toBe(before);
  expect(invariantViolations(r.state)).toEqual([]);
  expect(transitionViolations(state, action, now, r.state)).toEqual([]);
  return r;
}

/** Applies an action that must be rejected with `name`; checks the input is untouched. */
export function rejects(state: State, action: Action, now: bigint, name: ErrorName): RuleError {
  const before = snapshot(state);
  let err: unknown;
  try {
    apply(state, action, now);
  } catch (e) {
    err = e;
  }
  expect(err, `expected ${name}`).toBeInstanceOf(RuleError);
  expect((err as RuleError).name).toBe(name);
  expect(snapshot(state)).toBe(before);
  return err as RuleError;
}

/** A small stateful driver for scenario tests. */
export class Game {
  state: State;
  now: bigint;
  events: EngineEvent[] = [];
  readonly params: Params;

  constructor(params: Params = DEVNET, athBandSeed = 4200n, now = params.genesis) {
    this.params = params;
    this.now = now;
    this.state = ok(createState(), { type: "Initialize", admin: "admin", params, athBandSeed, rulebookVersion }, now).state;
  }

  at(t: bigint): this {
    this.now = t;
    return this;
  }

  do(action: Action): EngineEvent[] {
    const r = ok(this.state, action, this.now);
    this.state = r.state;
    this.events = r.events;
    return r.events;
  }

  fails(action: Action, name: ErrorName): RuleError {
    return rejects(this.state, action, this.now, name);
  }

  player(user: string, funds = 1_000_000_000n): this {
    this.do({ type: "Fund", user, amount: funds });
    this.do({ type: "Register", user });
    return this;
  }

  open(p: bigint): this {
    this.do({ type: "OpenPeriod", p });
    return this;
  }

  bid(user: string, p: bigint, i: bigint, amount: bigint): EngineEvent[] {
    return this.do({ type: "Bid", user, p, i, amount });
  }

  checkpoint(price: bigint, time: bigint = this.now): EngineEvent[] {
    return this.do({ type: "Checkpoint", obs: { price, time } });
  }

  slot(p: bigint, i: bigint) {
    return this.state.slots.get(`${p},${i}`);
  }

  period(p: bigint) {
    return this.state.periods.get(`${p}`);
  }

  wallet(user: string): bigint {
    return this.state.wallets.get(user) ?? 0n;
  }

  refund(user: string): bigint {
    return this.state.players.get(user)?.refundAmount ?? 0n;
  }
}
