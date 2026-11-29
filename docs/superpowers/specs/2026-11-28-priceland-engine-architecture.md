# PriceLand engine architecture

- **Date:** 2026-11-28
- **Status:** Approved 2026-11-28
- **Part of:** [architecture index](2026-11-28-priceland-architecture.md)
- **Covers:** `@priceland/engine`, the TypeScript reference engine. It is the executable copy of the [design spec](2026-11-28-priceland-design.md), and its results are what every chain is tested against (see the [rulebook](2026-11-28-priceland-rulebook.md)).

---

## 1. Principles

- TypeScript, ESM, **no runtime dependencies**.
- Money, prices and time are `bigint` everywhere. There are no floats, and `Date.now()` is never called: the caller passes every time in.
- **A pure reducer.** `apply(state, action, now) → { state, events }`, or it throws `RuleError(code)`. A rejected action leaves the state untouched, just as a failed transaction does.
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
| `adapters` | `fromChainlinkSolana(accountBytes)`, `fromHyperliquidPrecompile(raw, szDecimals, blockTimestamp)` → observation | 3.2 |
| `invariants` | The five checks from spec 5.4. Run after every action in tests and in debug builds. | 5.4 |
| `views` | Read-only helpers for the UI and keeper: `raiseBps`, `minNextBid`, `lockCost`, `projectedRent(state, p, i, now, obs?)`, `checkpointSlots`, `currentPeriod` | — |
| `vectors` | `replayVector`: replays a rulebook vector against the engine; the JSON encoding of state and events | — |

## 3. State

| Object | Fields |
|---|---|
| `Config` | `admin`, params, `rulebookVersion`, `athBand`, `lastObs {time, price, band}` (null until the first checkpoint), ledger `{treasury, eventPool}`, `paused` |
| `Period[p]` | `p`, `sumTop`, `ownedSecs`, `unownedSecs`, `bidSlotCount`, `claimedCount`, `claimedTotal`, `settled`, `pool`, `entitlement`, `swept` (`pool` and `entitlement` are set when the period settles) |
| `Slot[p, i]` | `p`, `i`, `topBidder`, `topBid`, `bidders[3]`, `bidderCount`, `locked`, `secs`, `claimed` |
| `Player[user]` | `refundAmount` |
| `wallets` | Each user's USDC outside escrow (test harness view of their token accounts) |
| `escrow` | Total USDC held. Must always cover every liability (spec 5.4, invariant 3). |

There is no `gapSecs` field anywhere: gap time is simply not credited (section 5).

## 4. Actions

`Initialize`, `Register`, `OpenPeriod`, `Bid`, `Lock`, `Checkpoint`, `ClaimRent`, `WithdrawRefund`, `Sweep`, `WithdrawTreasury`, `SetPaused`, plus `Fund`, which exists only for tests: it credits a user's wallet (on chain, the harness mints demo USDC to them).

- `now`, the chain clock, is passed to `apply` alongside each action.
- `Lock` carries `maxCost` and fails if `L + F` exceeds it.
- While paused, `Bid`, `Lock` and `Checkpoint` fail; `ClaimRent` and `WithdrawRefund` still work.
- Bidding without a `Player` fails, and so does acting on a period that hasn't been opened.
- `Checkpoint` also carries the observation from an adapter.
- Each emits events that match the program's events by name and fields: `BidPlaced`, `Locked`, `Checkpointed`, `BandsUnlocked`, `PeriodSettled`, `RentClaimed`, `RefundWithdrawn`, `PeriodSwept`, `TreasuryWithdrawn`, `PausedSet`.
- Exact check order, effects and error names for every action are in `rulebook/CONTRACT.md`.

## 5. How the event share is computed (fills in spec 5.3)

The spec gives the event pool everything not owed to owners. To avoid writing a period account for every period an outage spans, each `Period` stores only `ownedSecs`, plus `unownedSecs` for display. Gap time (the part of an interval beyond `MAX_GAP`) is not stored anywhere; it is simply not credited:

- the owners' total entitlement is `floor(pool × ownedSecs / PERIOD_LEN)`;
- the event share is `pool − floor(pool × ownedSecs / PERIOD_LEN)`.

Each owner claims `floor(pool × secs / PERIOD_LEN)`. The sum of those floors is never more than the floor of the sum, so spec invariant 1 holds. Uncovered time, gap time and time in a period that was not open when the checkpoint ran all land in the event share automatically.

**Effect:** same rule, simpler bookkeeping. The event pool's rounding moves by at most 1 micro-USDC per period. The spec gets a one-line note in 5.3.

## 6. Tests

As built (2026-11-29): 189 Vitest tests, all passing, including the replay of all 40 core vectors.

- Unit tests for each module, using Vitest.
- Property tests (`fast-check`) that play random games and check the invariants after every action.
- The engine must pass every core vector in the rulebook.

## 7. Decisions (approved 2026-11-28)

1. **Event share computed as `pool − owners' entitlement`** (section 5).
2. **No runtime dependencies,** so the engine can be audited line by line and runs anywhere: browser, Node, tests.
