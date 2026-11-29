import { describe, expect, it } from "vitest";
import { InvariantError, checkInvariants, checkTransition, cloneState, invariantViolations, liabilities, type State } from "../src/index.js";
import { G, Game, priceIn } from "./helpers.js";

function sample(): State {
  const g = new Game();
  g.at(G - 100n).player("alice").player("bob").open(0n);
  g.bid("alice", 0n, 4100n, 10_000_000n);
  g.bid("bob", 0n, 4100n, 11_000_000n);
  for (let t = G; t <= G + 3_600n; t += 60n) g.at(t).checkpoint(priceIn(4100n));
  g.do({ type: "ClaimRent", user: "bob", p: 0n, i: 4100n });
  return g.state;
}

function corrupt(f: (s: State) => void): string[] {
  const s = cloneState(sample());
  f(s);
  return invariantViolations(s);
}

describe("invariants", () => {
  it("hold on a played state", () => {
    const s = sample();
    expect(invariantViolations(s)).toEqual([]);
    expect(() => checkInvariants(s)).not.toThrow();
    expect(liabilities(s)).toBe(s.escrow);
  });

  it("detect each kind of corruption", () => {
    expect(corrupt((s) => (s.escrow += 1n)).join()).toMatch(/invariant 3/);
    expect(
      corrupt((s) => {
        const p = s.periods.get("0")!;
        s.periods.set("0", { ...p, unownedSecs: 1n });
      }).join(),
    ).toMatch(/invariant 2/);
    expect(
      corrupt((s) => {
        const p = s.periods.get("0")!;
        s.periods.set("0", { ...p, claimedTotal: p.entitlement + 1n });
      }).join(),
    ).toMatch(/invariant 1/);
    expect(
      corrupt((s) => {
        const sl = s.slots.get("0,4100")!;
        s.slots.set("0,4100", { ...sl, topBid: sl.topBid + 1n });
      }).join(),
    ).toMatch(/sumTop/);
    expect(
      corrupt((s) => {
        const sl = s.slots.get("0,4100")!;
        s.slots.set("0,4100", { ...sl, bidders: ["bob", "bob"], bidderCount: 2n });
      }).join(),
    ).toMatch(/duplicates/);
    expect(corrupt((s) => s.wallets.set("x", -1n)).join()).toMatch(/u64/);
    expect(() => checkInvariants(cloneState(sample()))).not.toThrow();
    const bad = cloneState(sample());
    bad.escrow = 0n;
    expect(() => checkInvariants(bad)).toThrow(InvariantError);
  });

  it("transition checks: no bid at or after T(p); athBand never decreases", () => {
    const s = sample();
    const lowered = cloneState(s);
    lowered.config!.athBand -= 1n;
    expect(() => checkTransition(s, { type: "Fund", user: "a", amount: 1n }, G, lowered)).toThrow(/invariant 5/);
    expect(() => checkTransition(s, { type: "Bid", user: "a", p: 0n, i: 1n, amount: 1n }, G, s)).toThrow(/invariant 4/);
    expect(() => checkTransition(s, { type: "Bid", user: "a", p: 0n, i: 1n, amount: 1n }, G - 1n, s)).not.toThrow();
  });
});
