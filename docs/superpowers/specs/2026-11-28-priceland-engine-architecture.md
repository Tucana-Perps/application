# PriceLand engine architecture

- **Date:** 2026-11-28
- **Status:** Approved 2026-11-28
- **Part of:** [architecture index](2026-11-28-priceland-architecture.md)
- **Covers:** `@priceland/engine`, the TypeScript reference engine. It is the executable copy of the [design spec](2026-11-28-priceland-design.md), and its results are what every chain is tested against (see the [rulebook](2026-11-28-priceland-rulebook.md)).

---

## 1. Principles

- TypeScript, ESM, **no runtime dependencies**.
- Money, prices and time are `bigint` everywhere. There are no floats, and `Date.now()` is never called: the caller passes every time in.
- **A pure reducer.** `apply(state, action) → { state, events }`, or it throws `RuleError(code)`. A rejected action leaves the state untouched, just as a failed transaction does.
- **The state mirrors the on-chain accounts one to one** (`Config`, `Period[p]`, `Slot[p,i]`, `Player[user]`, plus ledger balances). A chain harness can then compare the engine's state with the program's accounts field by field.
- **Used in three places:** the tests (as the reference), the web app (for previews) and the keeper (to work out which accounts a checkpoint needs).

## 2. Modules

| Module | Contents | Spec |
|---|---|---|
| `math` | `mulDivFloor`, `mulDivCeil`, bps helpers, 256-bit-safe fixed point | 3.1 |
| `bands` | `pow1001(i)` by fixed-point squaring, `lower(i)`, `band(price)` by binary search | 3.3 |
| `time` | `period(t)`, `T(p)`, lock window | 3.4, 4.1 |
| `auction` | `bid`, `lock`, `minRaiseBps(slot, lastBand)`, `lockPrice` | 4.2, 4.3 |
| `rent` | `checkpoint` (credit to the previous band, split at period boundaries, gap cap), `claimRent`, `sweep` | 5 |
| `frontier` | Updates `athBand`; emits unlock events | 6 |
| `adapters` | `fromChainlinkSolana(accountBytes)`, `fromHyperliquidPrecompile(raw, szDecimals)` → observation | 3.2 |
| `invariants` | The five checks from spec 5.4. Run after every action in tests and in debug builds. | 5.4 |
| `views` | Read-only helpers for the UI: `minNextBid`, `lockCost`, `projectedRent(slot, now, lastObs)` | — |

## 3. State

| Object | Fields |
|---|---|
| `Config` | params, `rulebookVersion`, `athBand`, `lastObs {time, price, band}`, ledger `{treasury, eventPool}`, `paused` |
| `Period[p]` | `sumTop`, `ownedSecs`, `unownedSecs`, `gapSecs`, `bidSlotCount`, `claimedCount`, `swept` |
| `Slot[p, i]` | `topBidder`, `topBid`, `bidders[3]`, `bidderCount`, `locked`, `secs`, `claimed` |
| `Player[user]` | `refundAmount` |
| `escrow` | Total USDC held. Must always cover every liability (spec 5.4, invariant 3). |

## 4. Actions

`Initialize`, `Register`, `OpenPeriod`, `Bid`, `Lock`, `Checkpoint`, `ClaimRent`, `WithdrawRefund`, `Sweep`, `WithdrawTreasury`, `SetPaused`.

- Each action carries `now`, the chain clock.
- `Lock` carries `maxCost` and fails if `L + F` exceeds it.
- While paused, `Bid`, `Lock` and `Checkpoint` fail; `ClaimRent` and `WithdrawRefund` still work.
- Bidding without a `Player` fails, and so does acting on a period that hasn't been opened.
- `Checkpoint` also carries the observation from an adapter.
- Each emits events (`BidPlaced`, `Locked`, `Checkpointed`, `BandUnlocked`, `RentClaimed` …) that match the program's events.

## 5. How the event share is computed (fills in spec 5.3)

The spec gives the event pool everything not owed to owners. To avoid writing a period account for every period an outage spans, each `Period` stores only `ownedSecs`, plus `unownedSecs` and `gapSecs` for display:

- the owners' total entitlement is `floor(pool × ownedSecs / PERIOD_LEN)`;
- the event share is `pool − floor(pool × ownedSecs / PERIOD_LEN)`.

Each owner claims `floor(pool × secs / PERIOD_LEN)`. The sum of those floors is never more than the floor of the sum, so spec invariant 1 holds. Uncovered time and gap time land in the event share automatically.

**Effect:** same rule, simpler bookkeeping. The event pool's rounding moves by at most 1 micro-USDC per period. The spec gets a one-line note in 5.3.

## 6. Tests

- Unit tests for each module, using Vitest.
- Property tests (`fast-check`) that play random games and check the invariants after every action.
- The engine must pass every core vector in the rulebook.

## 7. Decisions (approved 2026-11-28)

1. **Event share computed as `pool − owners' entitlement`** (section 5).
2. **No runtime dependencies,** so the engine can be audited line by line and runs anywhere: browser, Node, tests.
