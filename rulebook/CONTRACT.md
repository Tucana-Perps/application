# Rulebook contract v1.0.0

This file pins down the exact behaviour that the engine, the vectors and every chain must share. The [design spec](../docs/superpowers/specs/2026-11-28-priceland-design.md) is the authority. This contract only fixes details the spec leaves to implementation, plus the names used in code. If the two ever disagree, the spec wins, and you should raise it rather than guess.

Types live in `packages/engine/src/types.ts`; error codes in `rulebook/errors.json`; parameters in `rulebook/params/*.json`.

## Conventions
- All amounts are micro-USDC; prices are in 10⁻⁸ USD; times are Unix seconds. All are `bigint` in TS and `u64`/`i64` on-chain.
- Any intermediate product uses 128-bit math (256-bit for band fixed-point). Every value must fit `u64` or the action fails with `MathOverflow`.
- `T(p) = genesis + p × periodLen`. `period(t) = floor((t − genesis) / periodLen)`, defined only for `t ≥ genesis`.
- A rejected action changes nothing.
- In vectors, users are string names ("alice"); the admin is "admin". Chains map names to keypairs.

## Actions, in check order
Each action carries `now` (the chain clock). Checks run in the listed order, and the first failure decides the error code.

### `Initialize { params, athBandSeed }` (admin)
`AlreadyInitialized` if already done. Sets config, `athBand = athBandSeed`, `lastObs = null`, ledger zero, `paused = false`.

### `Fund { user, amount }` (test harness only)
Credits a user's wallet. It is not an on-chain instruction; harnesses mint demo USDC instead.

### `Register { user }`
`AlreadyRegistered`. Creates `Player { refundAmount: 0 }`.

### `OpenPeriod { p }` (anyone)
1. `PeriodAlreadyOpen`.
2. `OutsideOpenWindow` unless `T(p) − openAheadPeriods × periodLen ≤ now < T(p) + periodLen`.

Creates an empty `Period`.

### `Bid { user, p, i, amount }`
1. `Paused`
2. `NotRegistered`: the bidder has no Player
3. `InvalidBand`: `i ≥ bandCount`
4. `PeriodNotOpen`
5. `AuctionClosed`: `now ≥ T(p)`
6. `OutsideOpenWindow`: `now < T(p) − openAheadPeriods × periodLen`
7. `SlotLocked`
8. If the slot has no top bid: `BelowMinBid` if `amount < minBid`. Otherwise: `BidTooLow` if `amount < ceil(top × (10000 + raiseBps) / 10000)`, where `raiseBps` is computed below.
9. `InsufficientFunds` if the wallet balance is below `amount`.

**Effects:**
- The wallet pays `amount` into escrow.
- If there was a top bid, the previous top bidder's `refundAmount += oldTop`.
- `period.sumTop += amount − oldTop`.
- If this is the slot's first bid, `period.bidSlotCount += 1`.
- If the bidder is not in `bidders` and `bidderCount < 3`, append them; `bidderCount` counts at most 3.
- The bidder becomes the top bidder.

**`raiseBps`:** `maxRaiseBps − bidderDiscount − distanceDiscount`.
- `bidderDiscount` uses `bidderCount` *before* this bid: 1 → 0; 2 → 125; 3 or more → 250.
- `distanceDiscount` uses `d = abs(i − lastObs.band)`: `d ≤ 10` → 250; `d ≤ 50` → 125; otherwise 0. If there is no `lastObs`, the discount is 0.

The thresholds come from `params.raise`.

### `Lock { user, p, i, maxCost }`
1. `Paused`
2. `NotRegistered`
3. `InvalidBand`
4. `PeriodNotOpen`
5. `AuctionClosed`: `now ≥ T(p)`
6. `NotInLockWindow`: `now < T(p) − lockWindowSecs`
7. `SlotLocked`
8. `NoTopBid`
9. `LockCostExceedsMax`: `L + F > maxCost`
10. `InsufficientFunds`

**Amounts:** `L = ceil(top × lockMultiplierBps / 10000)`, `F = ceil(L × lockFeeBps / 10000)`.

**Effects:**
- The wallet pays `L + F`. `treasury += F` immediately.
- The previous top bidder's refund goes up by `oldTop`; this is the locker themselves if they were top.
- `sumTop += L − oldTop`. The bidders list is updated as in `Bid`.
- The locker becomes the top bidder, and `locked = true`.

### `Checkpoint { obs: { price, time } }` (anyone)
1. `Paused`
2. `OracleStale` if `now − obs.time > maxStalenessSecs` or `obs.time > now`
3. `OracleNotNewer` if `lastObs` exists and `obs.time ≤ lastObs.time`
4. `PriceOutOfRange` if `band(price)` is undefined

The adapter's checks (wrong account, owner, decimals, answer ≤ 0) come first on-chain and are chain-specific. In the engine they surface as `OracleBadAnswer` when `price ≤ 0`.

**Effects, if `lastObs` exists:**
- Let the interval be `[lastObs.time, obs.time)` and `b = lastObs.band`.
- Only its first `maxGapSecs` seconds are credited; the rest is gap and is not recorded anywhere.
- The credited part is split at period boundaries. For each piece in period `q`:
  - If `Period q` isn't open, the piece is skipped.
  - Otherwise, if slot `(q, b)` exists with a top bid: `slot.secs += n`, `period.ownedSecs += n`.
  - Otherwise: `period.unownedSecs += n`.

Then:
- `lastObs = { time, price, band: band(price) }`.
- If `band(price) > athBand`, set `athBand = band(price)` and emit `BandsUnlocked { fromBand: old + 1, toBand: new }`.

**Note:** the credited part spans at most two periods, because `maxGapSecs < periodLen`. That is why a checkpoint never needs more than two slot accounts.

### Period settlement (implicit)
The first `ClaimRent` or `Sweep` on period `p` settles it. Settlement requires `lastObs.time ≥ T(p) + periodLen`, else `PeriodNotCovered`.
- `take = floor(sumTop × takeBps / 10000)`; `pool = sumTop − take`; `entitlement = floor(pool × ownedSecs / periodLen)`.
- `treasury += take`; `eventPool += pool − entitlement`; `period.settled = true`, and `pool` and `entitlement` are stored.

### `ClaimRent { user, p, i }`
1. `PeriodNotOpen`
2. `NoTopBid`: the slot is missing or has no top bid
3. `NotWinner`
4. `PeriodNotCovered`
5. `AlreadyClaimed`

**Effects:**
- Settle if needed.
- `amount = floor(pool × slot.secs / periodLen)`, paid to the wallet. It may be 0, and the claim still marks the slot claimed.
- `claimed = true`, `period.claimedCount += 1`, `period.claimedTotal += amount`.

### `WithdrawRefund { user }`
`NotRegistered`, then `NothingToRefund` if 0. Pays `refundAmount` to the wallet and sets it to 0. Works while paused.

### `Sweep { p }` (anyone)
1. `PeriodNotOpen`
2. `PeriodNotCovered`
3. `AlreadySwept`
4. `SweepNotAllowed` unless `claimedCount == bidSlotCount`

**Effects:** settle if needed; `eventPool += entitlement − claimedTotal`; `swept = true`.

**Not yet implemented:** the `SWEEP_DELAY` path, which would release rent nobody ever claims. It waits on a rule decision about whether unclaimed rent is forfeited after the delay.

### `WithdrawTreasury { amount }` (admin)
`Unauthorized` unless the caller is admin; `InsufficientTreasury` if `amount > treasury`. Pays the admin wallet.

### `SetPaused { paused }` (admin)
`Unauthorized` unless the caller is admin.

## Bands (spec 3.3, exact algorithm)
- `S = 10^18`; `R = 1_001_000_000_000_000_000` (1.001 × S).
- `pow(i)`: exponentiation by squaring, starting from `result = S` and `base = R`. For each bit of `i` from least significant: if the bit is set, `result = floor(result × base / S)`; then `base = floor(base × base / S)`. The final squaring after the last bit may be skipped, since it doesn't affect the result.
- `lower(i) = floor(P0 × pow(i) / S)`, with `P0 = 100_000_000_000`.
- `band(price)` is the largest `i` in `[0, bandCount)` with `lower(i) ≤ price`. It is undefined if `price < lower(0)` or `price ≥ lower(bandCount)`. Note that `lower(bandCount)` is computed with the same formula.

## Invariants (checked after every action)
1. For each settled period: `claimedTotal + (pool − entitlement) + (swept ? entitlement − claimedTotal : 0) ≤ pool`, and `claimedTotal ≤ entitlement`.
2. For each period: `ownedSecs + unownedSecs ≤ periodLen`.
3. `escrow = Σ refundAmount + Σ unsettled periods' sumTop + Σ settled periods' (entitlement − claimedTotal unless swept) + treasury + eventPool`. In the engine this is `==`. On-chain, `escrow.amount ≥` the same sum, because donations are ignored.
4. No slot of period `p` has a bid accepted at or after `T(p)`. This is enforced by the checks; a vector tests it.
5. `athBand` never decreases.
