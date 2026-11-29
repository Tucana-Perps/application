import { describe, expect, it } from "vitest";
import {
  apply,
  bandOfPrice,
  checkpointSlots,
  currentPeriod,
  isFrontier,
  lockCost,
  minNextBid,
  projectedRent,
  raiseBps,
  RuleError,
} from "../src/index.js";
import { G, Game, L, T, priceIn } from "./helpers.js";

const P = 100n;
const I = 4210n;

function game(): Game {
  const g = new Game();
  g.at(T(P) - 3_600n).player("alice").player("bob").open(P);
  return g;
}

describe("views agree with the reducer", () => {
  it("minNextBid is exactly the smallest bid the reducer accepts", () => {
    const g = game();
    expect(minNextBid(g.state, P, I)).toBe(1_000_000n);
    g.bid("alice", P, I, 1_000_000n);
    g.checkpoint(priceIn(I - 30n));
    expect(raiseBps(g.state, P, I)).toBe(875n);
    const m = minNextBid(g.state, P, I) as bigint;
    expect(m).toBe(1_087_500n);
    expect(() => apply(g.state, { type: "Bid", user: "bob", p: P, i: I, amount: m - 1n }, g.now)).toThrow(RuleError);
    g.bid("bob", P, I, m);
  });

  it("lockCost matches what Lock charges; null without a top bid or once locked", () => {
    const g = game();
    expect(lockCost(g.state, P, I)).toBeNull();
    g.bid("alice", P, I, 1_000_001n);
    const c = lockCost(g.state, P, I);
    expect(c).toEqual({ lockBid: 1_200_002n, fee: 60_001n, total: 1_260_003n });
    const before = g.wallet("bob");
    g.at(T(P) - 5n).do({ type: "Lock", user: "bob", p: P, i: I, maxCost: c?.total ?? 0n });
    expect(before - g.wallet("bob")).toBe(1_260_003n);
    expect(lockCost(g.state, P, I)).toBeNull();
    expect(minNextBid(g.state, P, I)).toBeNull();
  });

  it("projectedRent: credited plus pending since the last checkpoint", () => {
    const g = new Game();
    g.at(G - 100n).player("alice").open(0n);
    g.bid("alice", 0n, 4100n, 36_000_000n); // pool 32_400_000 → 9_000 per second
    expect(projectedRent(g.state, 0n, 4101n, G)).toBeNull();
    g.at(G).checkpoint(priceIn(4100n));
    g.at(G + 10n).checkpoint(priceIn(4100n));
    expect(projectedRent(g.state, 0n, 4100n, G + 25n)).toEqual({
      pool: 32_400_000n,
      secs: 10n,
      pendingSecs: 15n,
      rent: 90_000n,
      projected: 225_000n,
    });
    // the gap cap applies to the pending part
    expect(projectedRent(g.state, 0n, 4100n, G + 1_000n)?.pendingSecs).toBe(60n);
    // a fresh observation bounds the pending interval
    expect(projectedRent(g.state, 0n, 4100n, G + 25n, { price: priceIn(4100n), time: G + 20n })?.pendingSecs).toBe(10n);
    // nothing pending once price has left the band
    g.at(G + 12n).checkpoint(priceIn(4102n));
    expect(projectedRent(g.state, 0n, 4100n, G + 30n)?.pendingSecs).toBe(0n);
    expect(projectedRent(g.state, 0n, 4100n, G + 30n)?.secs).toBe(12n);
  });

  it("checkpointSlots lists the slot accounts a checkpoint writes", () => {
    const g = new Game();
    g.at(G + L - 100n).open(0n).open(1n);
    expect(checkpointSlots(g.state, { price: 1n, time: G })).toEqual([]);
    g.at(G + L - 20n).checkpoint(priceIn(4100n));
    expect(checkpointSlots(g.state, { price: 1n, time: G + L + 5n })).toEqual([
      { p: 0n, i: 4100n },
      { p: 1n, i: 4100n },
    ]);
    expect(checkpointSlots(g.state, { price: 1n, time: G + L - 10n })).toEqual([{ p: 0n, i: 4100n }]);
  });

  it("misc", () => {
    const g = new Game();
    expect(bandOfPrice(g.state, 6_000_000_000_000n)).toBe(4096n);
    expect(bandOfPrice(g.state, 1n)).toBeNull();
    expect(currentPeriod(g.state, G + L)).toBe(1n);
    expect(currentPeriod(g.state, G - 1n)).toBeNull();
    const cfg = g.state.config!;
    expect(isFrontier(cfg, 4201n)).toBe(true);
    expect(isFrontier(cfg, 4200n)).toBe(false);
  });
});
