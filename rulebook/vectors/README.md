# Rulebook vectors

Shared test scenarios that every implementation (the TypeScript engine, the Solana program, later the HyperEVM contract) must pass. See the [rulebook spec](../../docs/superpowers/specs/2026-11-28-priceland-rulebook.md) section 3–4 and [CONTRACT.md](../CONTRACT.md).

```
vectors/
  core/*.json        40 hand-written vectors with hand-checked expectations
  gen/*.json         generated vectors (engine-computed), not here yet
  schema.json        JSON Schema (draft 2020-12) for one vector file
  tools/validate.py  schema + semantic validation
  tools/bands.py     lower(i) / band(price) straight from CONTRACT "Bands", used to pick prices
```

**Core vectors are independent of the engine.** They were derived from the design spec and CONTRACT.md only, without looking at engine code. Every expected value is worked out by hand; the arithmetic for non-obvious numbers is in each vector's `description` and in per-step `notes`. If the engine disagrees with a core vector, check the arithmetic in the notes first, then the contract; do not "fix" a vector to match the engine without that check.

## File format

| Field | Meaning |
|---|---|
| `name` | Short unique title |
| `description` | The rule proven, with spec/CONTRACT citations and the arithmetic |
| `rulebook` | Rulebook version the expectations were written for (must equal `rulebook/VERSION`) |
| `params` | A file name in `rulebook/params/` without `.json` (all core vectors use `"solana-devnet"`), or an inline params object of the same shape |
| `paramOverrides` | Optional. Top-level params keys that replace the file's value; `raise` and `bands` are replaced whole. Unused by the core vectors |
| `covers` | Optional tags (error names, action names, rule labels) for the coverage tables below |
| `steps` | Ordered steps |

A step is `{ "now", "action", "expect", "notes"? }`.

- `now` is the chain clock in Unix seconds. The harness sets the clock to exactly this value. It is non-decreasing in every vector except one tagged `clock-rewind` (014), which sets it back one second on purpose.
- `action` uses the field names of `Action` in `packages/engine/src/types.ts`. Every integer is a decimal string (`p`, `i`, `amount`, `maxCost`, `athBandSeed`, `obs.price`, `obs.time`). `obs.price` is signed because oracle answers are (026 uses `0` and a negative value). `paused` is a boolean.
  - `Initialize` is `{ "type": "Initialize", "admin": "admin", "athBandSeed": "<n>" }`. The harness supplies `params` (from `params` + `paramOverrides`) and `rulebookVersion` (the file's `rulebook`).
  - `Checkpoint` is `{ "type": "Checkpoint", "obs": { "price": "...", "time": "..." } }`. Chain harnesses turn the observation into their oracle account format inside the test VM.
  - `Fund` is harness-only: credit the user's wallet (on chain, mint demo USDC to them).
- `expect` is either
  - `{ "ok": false, "error": "<name from errors.json>" }`: the action must fail with exactly that error, and the full state must be unchanged; or
  - `{ "ok": true, "state"?: {...}, "events"?: [...] }`: the action must succeed, then:
    - every `state` path must equal the given value (partial: unlisted state is not checked here);
    - every listed event must match a distinct event emitted by this step: same `type`, and every listed field equal. Unlisted fields are ignored, extra emitted events are allowed, order is not checked.
- Chain harnesses also compare their full state with the engine's after every step (rulebook spec section 3).

### Starting state

Empty: `config = null`, no periods, slots or players, every wallet 0, `escrow = 0`. Every vector starts with `Initialize`. Users are names; `"admin"` is the admin. A user's wallet is 0 until funded.

### State paths

| Path | Value |
|---|---|
| `slot[P,I].topBidder` | user name, or `null` |
| `slot[P,I].topBid`, `.bidderCount`, `.secs` | decimal string |
| `slot[P,I].locked`, `.claimed` | boolean |
| `period[P].sumTop`, `.ownedSecs`, `.unownedSecs`, `.bidSlotCount`, `.claimedCount`, `.claimedTotal`, `.pool`, `.entitlement` | decimal string |
| `period[P].settled`, `.swept` | boolean |
| `player[NAME].refundAmount` | decimal string |
| `wallet[NAME]` | decimal string (0 for a user never funded) |
| `escrow` | decimal string: total USDC held by the program |
| `config.ledger.treasury`, `config.ledger.eventPool` | decimal string |
| `config.athBand`, `config.lastObs.band`, `config.lastObs.time` | decimal string |
| `config.paused` | boolean |

A path always names a slot, period or player that exists at that step (wallets always exist).

## Fixtures used throughout

- Params `solana-devnet`: genesis 1795824000, periodLen 3600, openAhead 24 periods, lock window 600 s, minBid 1_000_000, take 10%, maxGap 60 s, staleness 30 s.
- `T(0) = 1795824000` (the usual setup time), `T(1) = 1795827600`, `T(2) = 1795831200`, `T(3) = 1795834800`.
- `athBandSeed` is 4100 unless the vector says otherwise.
- Prices, all at least $20 inside their band (checked with `tools/bands.py`):

| Band | Price (1e-8 USD) | Band range |
|---|---|---|
| 4000 | 5450000000000 | [5448913545430, 5454362458975) |
| 4090 | 5964000000000 | [5961792967550, 5967754760518) |
| 4096 | 6000000000000 | [5997653271575, 6003650924847) |
| 4097 | 6006000000000 | [6003650924847, 6009654575772) |
| 4098 | 6012000000000 | [6009654575772, 6015664230348) |
| 4099 | 6018000000000 | [6015664230348, 6021679894578) |
| 4100 | 6024000000000 | [6021679894578, 6027701574472) |
| 4103 | 6042000000000 | [6039763005323, 6045802768328) |
| 4105 | 6055000000000 | [6051848571097, 6057900419668) |
| 4106 | 6060000000000 | [6057900419668, 6063958320087) |
| 4108 | 6073000000000 | [6070022278408, 6076092300686) |
| 4110 | 6085000000000 | [6082168392987, 6088250561380) |

Exact edges used in 025: `lower(0) = 100000000000`, `lower(4048) = 5716703084145`, `lower(9216) = 1001055254110890`. For 4048 and 9216 the fixed-point algorithm gives one less than the floor of the exact real value, so only a bit-exact implementation passes.

## Vectors

| # | Focus | Steps |
|---|---|---|
| [001](core/001-initialize.json) | initialize sets config once | 3 |
| [002](core/002-fund-and-register.json) | fund credits a wallet; register creates a player once | 6 |
| [003](core/003-open-period-window.json) | open period window boundaries and check order | 7 |
| [004](core/004-bid-first-min.json) | first bid must be at least minBid | 11 |
| [005](core/005-bid-insufficient-funds.json) | bid needs wallet funds; refunds must be withdrawn before reuse | 12 |
| [006](core/006-raise-one-bidder.json) | minimum raise with one prior bidder at near, mid and far distance | 16 |
| [007](core/007-raise-two-bidders.json) | minimum raise with two prior bidders at near, mid and far distance | 21 |
| [008](core/008-raise-three-bidders.json) | minimum raise with three or more bidders; bidderCount caps at 3 | 28 |
| [009](core/009-raise-no-lastobs.json) | minimum raise before any checkpoint (no distance discount) | 17 |
| [010](core/010-raise-distance-follows-checkpoint.json) | raise distance uses lastObs.band at the moment of the bid | 16 |
| [011](core/011-outbid-refund-and-withdraw.json) | outbid bid is credited to the refund balance and pulled once | 14 |
| [012](core/012-self-raise.json) | the top bidder can raise their own bid | 13 |
| [013](core/013-bid-check-order.json) | bid checks run in contract order | 22 |
| [014](core/014-bid-open-window-clock-rewind.json) | bid before the open window (clock set back) | 6 |
| [015](core/015-bid-last-second.json) | bid at T-1 is accepted, bid at T is rejected | 16 |
| [016](core/016-lock-math-and-maxcost.json) | lock price rounding, maxCost boundary and lock check order | 18 |
| [017](core/017-lock-window-and-check-order.json) | lock window boundaries and lock check order | 20 |
| [018](core/018-lock-by-top-bidder.json) | the top bidder can lock their own slot | 7 |
| [019](core/019-checkpoint-credit-previous-band.json) | checkpoint credits the interval to the previous band | 12 |
| [020](core/020-checkpoint-gap-cap.json) | gap cap: at most maxGapSecs (60) of an interval are credited | 11 |
| [021](core/021-checkpoint-split-period-boundary.json) | credited time is split at period boundaries | 12 |
| [022](core/022-checkpoint-unopened-period-skipped.json) | time in a period that is not open is skipped | 9 |
| [023](core/023-checkpoint-staleness.json) | checkpoint staleness boundaries | 5 |
| [024](core/024-checkpoint-not-newer-and-order.json) | observation must be newer; checkpoint check order | 8 |
| [025](core/025-checkpoint-price-range-and-exact-lower.json) | band edges from the exact integer algorithm | 8 |
| [026](core/026-checkpoint-bad-answer.json) | non-positive oracle answer is rejected first | 9 |
| [027](core/027-frontier-unlock.json) | frontier bands unlock when price first reaches them | 11 |
| [028](core/028-settlement-rounding-and-dust-sweep.json) | settlement rounding: take floor, entitlement floor, dust swept | 19 |
| [029](core/029-lock-bid-in-pool-fee-in-treasury.json) | lock bid joins the rent pool; the lock fee does not | 14 |
| [030](core/030-claim-zero-rent.json) | an owner with zero seconds claims 0, which still counts for the sweep | 11 |
| [031](core/031-claim-errors.json) | claim checks and their order | 23 |
| [032](core/032-sweep-errors-and-empty-period.json) | sweep checks; an empty period settles on sweep | 18 |
| [033](core/033-withdraw-treasury.json) | treasury withdrawal is admin-only and limited to the treasury figure | 13 |
| [034](core/034-pause.json) | pause blocks bids, locks and checkpoints but not claims or refunds | 29 |
| [035](core/035-math-overflow-lock.json) | lock price that does not fit u64 fails with MathOverflow | 9 |
| [036](core/036-uncovered-time-to-event-pool.json) | time before the first checkpoint is uncovered and goes to the event pool | 9 |
| [037](core/037-closed-pools-two-periods.json) | each period's pool pays only that period's owners | 15 |
| [038](core/038-scenario-two-periods.json) | scenario: two periods with bids, locks, checkpoints, claims and sweeps | 47 |
| [039](core/039-scenario-frontier-breakout.json) | scenario: breakout into frontier bands that were bid on beforehand | 30 |
| [040](core/040-scenario-bidding-war-pause-refunds.json) | scenario: bidding war, pause mid-period, claims while paused | 44 |

619 steps in all. The three scenarios (038–040) end with a full ledger check: escrow equals CONTRACT invariant 3's sum with every term accounted for, and every wallet is reconciled in the description.

### Error coverage

| Error | Vectors |
|---|---|
| `AlreadyInitialized` | 001 |
| `Unauthorized` | 033, 034 |
| `Paused` | 013, 026, 034, 040 |
| `AlreadyRegistered` | 002 |
| `NotRegistered` | 011, 013, 017 |
| `PeriodAlreadyOpen` | 003 |
| `PeriodNotOpen` | 013, 017, 031, 032 |
| `OutsideOpenWindow` | 003 (OpenPeriod), 014 (Bid) |
| `InvalidBand` | 013, 017 |
| `AuctionClosed` | 013, 015, 017, 038 |
| `SlotLocked` | 013, 016, 038 |
| `BelowMinBid` | 004, 013 |
| `BidTooLow` | 006–010, 012, 013, 038–040 |
| `InsufficientFunds` | 005, 013, 016, 035 |
| `NotInLockWindow` | 017 |
| `NoTopBid` | 017 (Lock), 031 (ClaimRent) |
| `LockCostExceedsMax` | 016 |
| `OracleBadAnswer` | 026 |
| `OracleStale` | 023, 024 |
| `OracleNotNewer` | 024 |
| `PriceOutOfRange` | 024, 025 |
| `PeriodNotCovered` | 028, 031, 032, 037 |
| `NotWinner` | 031 |
| `AlreadyClaimed` | 030, 031 |
| `NothingToRefund` | 011, 038, 040 |
| `AlreadySwept` | 028, 032 |
| `SweepNotAllowed` | 028, 030, 032, 038 |
| `InsufficientTreasury` | 033 |
| `MathOverflow` | 035 |
| `OracleWrongAccount`, `OracleWrongOwner`, `OracleBadDecimals` | none: chain-only account checks, tested in the Solana harness |

Check order where two failures overlap: OpenPeriod (003), Bid (004, 013), Lock (016, 017), Checkpoint (024, 026), ClaimRent (031), Sweep (032), WithdrawTreasury (033). Each overlapping step's `notes` lists the other checks it also fails.

### Rule coverage

Raise rule, all nine bidder x distance combinations at the tier edges plus no lastObs (006–010); outbid refund (011); self-raise (012); lock rounding and the maxCost boundary (016); lock window T-601 / T-600 / T-1 / T (017); bid at T-1 and T (015, invariant 4); open window (003, 014); credit to the previous band (019); gap cap at 60 / 61 (020); split across a period boundary (021); unopened period skipped (022); staleness 30 / 31 and future time (023); frontier unlock across several bands and invariant 5 (027, 039); settlement rounding, dust sweep (028, 038, 040); lock fee outside the pool (029); zero-rent claim (030); double and non-winner claims (031); empty period (032); treasury limit (033); pause (034, 040); uncovered time (036); closed pools (037); exact band edges (025).

## Readings of the contract

Where CONTRACT.md is ambiguous, the vectors follow the most literal reading. Each is listed so it can be confirmed or changed in the contract.

1. **`OracleBadAnswer` comes before every listed Checkpoint check, including `Paused`** (026). CONTRACT says the adapter's checks "come first on-chain" and surface in the engine as `OracleBadAnswer` when `price <= 0`. Alternative: check it after `Paused` or after `OracleStale`.
2. **A lock bid `L` that does not fit u64 fails with `MathOverflow`** (035), even with `maxCost = 2^64-1`. Alternative: compare in 128-bit and fail with `LockCostExceedsMax`. The same question applies to `L + F` and to a minimum raise above u64 (not tested).
3. **Bid check 6 (`OutsideOpenWindow`) is unreachable with a clock that only moves forward**, because OpenPeriod enforces the same lower bound. 014 reaches it by setting the clock back one second.
4. **Register, OpenPeriod, Sweep and WithdrawTreasury work while paused** (034): CONTRACT lists no `Paused` check for them.
5. **Paused time is only partly kept from owners.** Spec 5.2 says paused time "goes to the event pool, not to an owner". Under CONTRACT, the first checkpoint after unpausing credits up to `maxGapSecs` of the paused interval to the previous band's owner (040: bob gets 60 of 840 paused seconds). The vectors follow CONTRACT.
6. **No `gapSecs` field.** Spec 5.2 and the engine architecture mention `gapSecs(p)`. CONTRACT says gap time "is not recorded anywhere" and `types.ts` has no such field. The vectors follow CONTRACT.
7. **Events.** A first bid's `BidPlaced` has `refunded: null, refundAmount: "0"`. `PeriodSettled.eventShare = pool - entitlement` (dust not included). `PeriodSwept.amount = entitlement - claimedTotal`. `Checkpointed.credited` is not defined anywhere, so no vector checks it. Whether Lock also emits `BidPlaced` is open, so no vector depends on it.
8. **ClaimRent has no registration check**: an unregistered caller gets `NotWinner` (031).
9. **Format differences from the rulebook spec example**: that example uses `"slot": [100, 4210]` and the path `ledger.treasury`. These vectors use `p` / `i` fields and `config.ledger.treasury`.
10. **Params shape**: `raise.bidderDiscountBps` is an object keyed by count in the params JSON (`{"2": "125", "3": "250"}`) and an array of `{count, bps}` in `types.ts`. Harnesses convert it; the meaning (minimum count) is the same.
11. Not covered because it is unspecified: `t < genesis` in `period(t)` (crediting an interval that starts before genesis); u64 underflow of `T(p) - openAheadPeriods*periodLen` for small `T(p)`; zero amounts in `Fund` / `WithdrawTreasury`; actions before `Initialize`; an `athBandSeed >= bandCount`.

## Validate

```
python3 -I rulebook/vectors/tools/validate.py
```

This checks every `core/` and `gen/` file against `schema.json`, then that error names exist in `errors.json`, `rulebook` equals `VERSION`, the params file exists, the first step is `Initialize`, `now` never goes back (unless tagged `clock-rewind`), every number fits u64, and names are unique. It needs `jsonschema` 4.x. Without Python: `npx ajv-cli validate --spec=draft2020 -s rulebook/vectors/schema.json -d 'rulebook/vectors/core/*.json'` (schema only).

## Adding a core vector

Keep to one rule per vector, and keep it small. Work out every expected value by hand from the spec and CONTRACT, never from the engine, and write the arithmetic into `description` or `notes`. Pick prices well inside a band with `tools/bands.py`. Run the validator, then have a second person check the numbers before committing (security doc, "second pair of eyes").
