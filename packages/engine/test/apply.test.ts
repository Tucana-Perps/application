import { describe, expect, it } from "vitest";
import { EngineError, RuleError, U64_MAX, apply, cloneState, createState, type Action, type State } from "../src/index.js";
import { DEVNET, G, Game, T, ok, priceIn, rejects, rulebookVersion, snapshot } from "./helpers.js";

const init = (seed = 4200n): Action => ({ type: "Initialize", admin: "admin", params: DEVNET, athBandSeed: seed, rulebookVersion });

function deepFreeze(s: State): State {
  const c = cloneState(s);
  const freeze = (o: object) => Object.freeze(o);
  if (c.config) {
    freeze(c.config.ledger);
    if (c.config.lastObs) freeze(c.config.lastObs);
    freeze(c.config);
  }
  for (const v of c.periods.values()) freeze(v);
  for (const v of c.slots.values()) {
    freeze(v.bidders);
    freeze(v);
  }
  for (const v of c.players.values()) freeze(v);
  return freeze(c) as State;
}

describe("Initialize", () => {
  it("sets the config with athBand = seed, no lastObs, zero ledger, unpaused", () => {
    const { state, events } = ok(createState(), init(4321n), 0n);
    expect(events).toEqual([]);
    expect(state.config).toEqual({
      admin: "admin",
      params: DEVNET,
      rulebookVersion,
      athBand: 4321n,
      lastObs: null,
      ledger: { treasury: 0n, eventPool: 0n },
      paused: false,
    });
    expect(state.config?.params).not.toBe(DEVNET); // copied, not aliased
  });

  it("only once", () => {
    const s = ok(createState(), init(), 0n).state;
    rejects(s, init(), 1n, "AlreadyInitialized");
  });

  it("other actions before Initialize are engine misuse (EngineError), except Fund", () => {
    const s0 = createState();
    expect(() => apply(s0, { type: "Register", user: "alice" }, 0n)).toThrow(EngineError);
    expect(() => apply(s0, { type: "OpenPeriod", p: 0n }, 0n)).toThrow(EngineError);
    expect(apply(s0, { type: "Fund", user: "alice", amount: 5n }, 0n).state.wallets.get("alice")).toBe(5n);
  });

  it("rejects malformed params with EngineError", () => {
    const bad = { ...DEVNET, periodLen: 0n };
    expect(() => apply(createState(), { ...init(), params: bad } as Action, 0n)).toThrow(EngineError);
  });
});

describe("Register, Fund", () => {
  it("Register once per user", () => {
    const g = new Game();
    g.do({ type: "Register", user: "alice" });
    expect(g.state.players.get("alice")).toEqual({ refundAmount: 0n });
    g.fails({ type: "Register", user: "alice" }, "AlreadyRegistered");
  });

  it("Fund adds to the wallet, bounded by u64", () => {
    const g = new Game();
    g.do({ type: "Fund", user: "alice", amount: 7n });
    g.do({ type: "Fund", user: "alice", amount: 3n });
    expect(g.wallet("alice")).toBe(10n);
    g.fails({ type: "Fund", user: "alice", amount: U64_MAX }, "MathOverflow");
  });
});

describe("OpenPeriod", () => {
  it("opens within [T(p) − openAhead × periodLen, T(p) + periodLen)", () => {
    const g = new Game();
    const p = 100n;
    g.at(T(p) - 86_401n).fails({ type: "OpenPeriod", p }, "OutsideOpenWindow");
    g.at(T(p) + 3_600n).fails({ type: "OpenPeriod", p }, "OutsideOpenWindow");
    g.at(T(p) + 3_599n).open(p);
    expect(g.period(p)).toMatchObject({ p, sumTop: 0n, settled: false, swept: false });
    g.fails({ type: "OpenPeriod", p }, "PeriodAlreadyOpen");
    g.at(T(p + 1n) - 86_400n).open(p + 1n);
  });

  it("PeriodAlreadyOpen is checked before the window", () => {
    const g = new Game();
    g.at(G).open(0n);
    g.at(G + 999_999n).fails({ type: "OpenPeriod", p: 0n }, "PeriodAlreadyOpen");
  });

  it("works while paused", () => {
    const g = new Game();
    g.do({ type: "SetPaused", user: "admin", paused: true });
    g.at(G).open(0n);
  });
});

describe("admin actions", () => {
  it("SetPaused: admin only", () => {
    const g = new Game();
    g.fails({ type: "SetPaused", user: "alice", paused: true }, "Unauthorized");
    expect(g.do({ type: "SetPaused", user: "admin", paused: true })).toEqual([{ type: "PausedSet", paused: true }]);
    expect(g.state.config?.paused).toBe(true);
    g.do({ type: "SetPaused", user: "admin", paused: false });
    expect(g.state.config?.paused).toBe(false);
  });

  it("WithdrawTreasury: admin only, up to the treasury, paid to the admin wallet", () => {
    const g = new Game();
    g.at(T(1n) - 3_600n).player("alice").player("bob").open(1n);
    g.bid("alice", 1n, 4100n, 10_000_000n);
    g.at(T(1n) - 1n).do({ type: "Lock", user: "bob", p: 1n, i: 4100n, maxCost: 12_600_000n });
    expect(g.state.config?.ledger.treasury).toBe(600_000n);
    g.fails({ type: "WithdrawTreasury", user: "alice", amount: 1n }, "Unauthorized");
    g.fails({ type: "WithdrawTreasury", user: "admin", amount: 600_001n }, "InsufficientTreasury");
    expect(g.do({ type: "WithdrawTreasury", user: "admin", amount: 600_000n })).toEqual([{ type: "TreasuryWithdrawn", amount: 600_000n }]);
    expect(g.wallet("admin")).toBe(600_000n);
    expect(g.state.config?.ledger.treasury).toBe(0n);
    g.do({ type: "WithdrawTreasury", user: "admin", amount: 0n });
  });

  it("Unauthorized is checked before InsufficientTreasury", () => {
    const g = new Game();
    g.fails({ type: "WithdrawTreasury", user: "alice", amount: 1n }, "Unauthorized");
  });
});

describe("WithdrawRefund", () => {
  it("NotRegistered, then NothingToRefund", () => {
    const g = new Game();
    g.fails({ type: "WithdrawRefund", user: "zed" }, "NotRegistered");
    g.player("alice");
    g.fails({ type: "WithdrawRefund", user: "alice" }, "NothingToRefund");
  });
});

describe("purity", () => {
  it("never mutates its input, accepted or rejected (frozen input)", () => {
    const g = new Game();
    g.at(T(1n) - 3_600n).player("alice").player("bob").open(1n);
    g.bid("alice", 1n, 4100n, 1_000_000n);
    g.checkpoint(priceIn(4100n));
    const frozen = deepFreeze(g.state);
    const before = snapshot(frozen);
    const now = g.now + 1n;
    const actions: Action[] = [
      { type: "Bid", user: "bob", p: 1n, i: 4100n, amount: 2_000_000n },
      { type: "Bid", user: "bob", p: 1n, i: 4100n, amount: 1n },
      { type: "Checkpoint", obs: { price: priceIn(4300n), time: now } },
      { type: "SetPaused", user: "admin", paused: true },
      { type: "Fund", user: "carol", amount: 5n },
      { type: "Register", user: "carol" },
      { type: "OpenPeriod", p: 2n },
    ];
    for (const a of actions) {
      try {
        apply(frozen, a, now);
      } catch (e) {
        expect(e).toBeInstanceOf(RuleError);
      }
      expect(snapshot(frozen)).toBe(before);
    }
  });

  it("a successful result shares no mutable objects that it changed", () => {
    const g = new Game();
    g.at(T(1n) - 3_600n).player("alice").player("bob").open(1n);
    const s0 = g.state;
    g.bid("alice", 1n, 4100n, 1_000_000n);
    expect(s0.slots.size).toBe(0);
    expect(s0.periods.get("1")?.sumTop).toBe(0n);
    expect(s0.wallets.get("alice")).toBe(1_000_000_000n);
    expect(s0.escrow).toBe(0n);
  });
});

describe("input bounds", () => {
  it("values outside u64 are MathOverflow before any rule check", () => {
    const g = new Game();
    g.fails({ type: "Bid", user: "zed", p: -1n, i: 0n, amount: 1n }, "MathOverflow");
    g.fails({ type: "Bid", user: "zed", p: 0n, i: 0n, amount: U64_MAX + 1n }, "MathOverflow");
    g.fails({ type: "Lock", user: "zed", p: 0n, i: 0n, maxCost: -1n }, "MathOverflow");
    g.fails({ type: "Checkpoint", obs: { price: 1n, time: -1n } }, "MathOverflow");
    g.fails({ type: "Checkpoint", obs: { price: U64_MAX + 1n, time: G } }, "MathOverflow");
    rejects(g.state, { type: "Register", user: "x" }, -1n, "MathOverflow");
  });

  it("a period whose start does not fit u64 cannot be opened", () => {
    const g = new Game();
    g.fails({ type: "OpenPeriod", p: U64_MAX }, "MathOverflow");
  });
});
