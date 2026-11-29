# PriceLand design (Hyperliquid core, Solana hackathon build)

- **Date:** 2026-11-28
- **Status:** Approved 2026-11-28
- **Precedence:** This doc overrides *PriceLand — Proposal & Design (Hyperliquid)* (https://claude.ai/artifact/GfZfKAT3Tmt1jJxG3vppUk) wherever they disagree. Section 9 lists every override.
- **Hackathon:** Solana, Perps & Prediction Markets, Dec 1–6, 2026 (https://hackathons.solana.com/hackathons/perps-and-prediction-markets). Check the rules and judging criteria on Dec 1.

> Rebuilt on 2026-11-28 from the one-paragraph summary and the Hyperliquid doc. The earlier draft and the Solana build brief (with its comparison table) were lost. Anything that came only from that brief has to be added back. The places I had to choose a rule myself are marked **[decision]** and collected in section 10.

---

## 1. The game in one paragraph

You bet on where Bitcoin's price will spend its time by owning that price as land. The price chart is cut into bands 0.1% wide. Each band in each period (1 hour in the demo, 1 day in production) is a **slot**. Every slot is won in an open USDC auction. Each auction ends sharp at the slot's start. In the last 10 minutes anyone can **lock** the auction by bidding 1.2× the top bid and paying a 5% fee, which ends it at once. Each period's winning bids, minus a 10% platform take, form a **rent pool**. The pool is paid to slot owners by how long BTC sat in their band, measured at oracle checkpoints, so payouts can never exceed what came in. Rent for time spent in unowned slots goes to the **event pool**. Bands above the all-time high are **frontier land**, which unlocks permanently when BTC first reaches it.

## 2. Principles

1. **One rulebook, many chains.** The rules live in three places that must agree:
   - this spec;
   - a TypeScript reference engine (`engine/`; built as `packages/engine`);
   - shared test vectors (`vectors/*.json`; built as `rulebook/vectors`).

   Every chain's program must pass every vector. When they disagree, the spec is the authority and the engine is fixed to match it.
2. **Each chain takes its price from one fixed, independent oracle feed** (section 3.2). The feed is set at deploy and never changed by an instruction. There is no admin price, no demo override and no test-only instruction in shipped program code. Tests feed prices by writing correctly formatted oracle accounts inside the local test VM (LiteSVM), or by mocking the precompile address (Foundry). The program itself has no code path that skips the oracle.
3. **Closed pools.** Each period pays out only what that period took in.
4. **Chains:**
   - **Hyperliquid (HyperEVM)** is the long-term home.
   - **Solana** is the hackathon build. It stays a real second chain afterwards, not a throwaway prototype.

## 3. Units and geometry

### 3.1 Money
- USDC, 6 decimals. All amounts are integers in micro-USDC (`u64`).
- Fractions are expressed in basis points (bps). Every multiplication is done before the division, in 128-bit, and rounds down unless stated otherwise.

### 3.2 Price (oracle adapters)
The rulebook doesn't read any oracle directly. It consumes **observations** `(price, time)`:
- `price` is a BTC/USD price in units of 10⁻⁸ USD (`u64`).
- `time` is in Unix seconds.

Each chain has an adapter that turns its oracle into observations. The engine and the shared test vectors work only with observations, so the same vectors run on every chain whatever oracle it uses.

| | Solana | Hyperliquid (HyperEVM) |
|---|---|---|
| Oracle | Chainlink Data Feed, BTC/USD | Hyperliquid's native BTC oracle price (weighted median of exchange prices, set by validators) |
| Where | Devnet: `6PxBx93S8x3tno1TsFZwT5VqP8drrRCbCXygEXYNkFJe`. Mainnet: `Cv4T27XbjVoKUYwP72NQQanvZeA7W4YF9L4EnYT9kx5o`. Owner program `HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny`. | Read precompile `0x0000000000000000000000000000000000000807`, perp index 0 (BTC) |
| Update cadence (measured 2026-11-28) | Devnet: every 3 s. Mainnet: every 1–3 min. | About every 3 s |
| `price` | Latest round answer. The feed's `decimals` must be 8, or the adapter rejects it. | `raw × 10^(2 + szDecimals)`. Raw is in units of 10^−(6 − szDecimals); BTC `szDecimals` is 5, so raw `599810` → $59,981.0. `szDecimals` is fixed at deploy. |
| `time` | The round's transmission timestamp | `block.timestamp`. The precompile returns the price as it stood when the block was built, with no timestamp of its own. |
| Rejected when | The account isn't the configured feed, isn't owned by the Chainlink program, the answer is ≤ 0, or the round is older than `MAX_STALENESS` compared with the chain clock | The call fails, or the price is 0 |

Solana oracle decided 2026-11-28: Chainlink. References:
- Chainlink's guide [Using Data Feeds Onchain (Solana)](https://docs.chain.link/data-feeds/solana/using-data-feeds-solana), which lists the devnet BTC/USD account and the OCR2 program above.
- The [solana-starter-kit](https://github.com/smartcontractkit/solana-starter-kit), an example of reading a feed from an Anchor program. Start the `checkpoint` adapter from it.

Verified live on 2026-11-28: the HyperEVM precompile returned `0x92702` = $59,981.0, the same as `oraclePx` from Hyperliquid's info API. Chainlink devnet read $59,889, with transmissions 3 s apart.

### 3.3 Bands (log scale, 0.1%)
- `P0 = 1_000 × 10^8` ($1,000), `R = 1.001`, bands `i = 0 … N_BANDS−1`, `N_BANDS = 9_216` (top ≈ $9.9M).
- `lower(i) = floor(P0 × R^i)`. Band `i` covers `[lower(i), lower(i+1))`.
- **The exact integer algorithm is part of the rulebook,** so every chain gets the same bands:
  - `R^i` is computed in fixed point with scale `S = 10^18`, by exponentiation by squaring.
  - Each multiply is `floor(a × b / S)` in 256-bit math. On Solana this means `u128` with a split multiply.
  - `lower(i) = floor(P0 × Ri / S)`.
- `band(price)` is the largest `i` with `lower(i) ≤ price`, found by binary search. Prices below `lower(0)` or at or above `lower(N_BANDS)` are rejected.
- The engine exports `lower(i)` for every `i`, and a vector file pins all 9,216 values.

### 3.4 Periods
- `period(t) = floor((t − GENESIS) / PERIOD_LEN)`. Period `p` starts at `T(p) = GENESIS + p × PERIOD_LEN`.
- `PERIOD_LEN` is 3,600 s in the demo and 86,400 s in production. It is a deploy-time constant; nothing else in the rules changes with it.
- A slot is the pair `(p, i)`.

## 4. Auctions

Each slot runs one open, ascending, single-winner auction. Escrow is in USDC.

### 4.1 Timeline of slot `(p, i)`
| Moment | Rule |
|---|---|
| Opens | `T(p) − OPEN_AHEAD`. Bids before this are rejected. |
| Lock window | `[T(p) − 10m, T(p))`, the last 10 minutes |
| Close | `T(p)` sharp, the slot's start, unless a lock ended it earlier. Bids never move the close (decided 2026-11-28). |

### 4.2 Bid
- Minimum first bid: `MIN_BID`.
- Each later bid must be at least `top × (10_000 + raise) / 10_000`, rounded up. `raise` runs from 500 bps (5%) on a liquid slot to 1,000 bps (10%) on a quiet one. Liquidity combines bidder count and distance from price (decided 2026-11-28):

  `raise = 1_000 − bidderDiscount − distanceDiscount`

  | Measure | No discount | −125 bps | −250 bps |
  |---|---|---|---|
  | Distinct bidders on this slot so far (the current top bidder included) | 1 | 2 | 3 or more |
  | Distance `d = abs(i − band(last checkpoint price))`, in bands | over 50 (about 5%) | 11–50 | 10 or fewer (about 1%) |

  - *Example:* a slot 5 bands from the price with 3 bidders needs a 5% raise. A frontier slot 200 bands up with one bidder needs 10%.
  - Both inputs are read from on-chain state at the moment of the bid, so the rule is deterministic and every chain computes the same raise. The thresholds (10 and 50 bands, 2 and 3 bidders) are tunable **[decision]**.
  - The slot stores the first three distinct bidder addresses, which is enough to count up to "3 or more".
- The full bid is escrowed. The bid that was beaten is credited to its bidder's **refund balance**, which they withdraw whenever they like. **[decision]** Refunds are pulled by the bidder rather than pushed. This way a closed or frozen token account cannot block new bids.
- There is no anti-snipe extension. A bid in the last seconds before `T(p)` can win. The lock is the end-game tool: a bidder who wants to be sure can lock early (section 4.3).
- Bids at or after `T(p)` are rejected. If no bid has been placed by then, the slot stays unowned for the period.

### 4.3 Lock
- Allowed only inside the lock window, and only when a top bid exists. Anyone can lock, including the current top bidder.
- Lock bid: `L = ceil(top × 12_000 / 10_000)`. Lock fee: `F = ceil(L × 500 / 10_000)`, paid to the platform treasury.
- The locker pays `L + F`. The auction ends at once with the locker as winner.
- `L` counts as the winning bid, so it goes into the rent pool like any other. `F` never goes into the pool.

### 4.4 Why the auction ends at the slot's start
Every auction for period `p` has ended by `T(p)`. So the period's rent pool is final before the first second of rent accrues. That is what makes "payouts never exceed what came in" hold without a settle step.

### 4.5 Ownership
- The winner of `(p, i)` is the locker, or else the top bidder at `T(p)`.
- No settle transaction is needed: ownership is read from the slot state. For the hackathon, ownership cannot be transferred. On Hyperliquid, slots become transferable NFTs (Hyperliquid doc, "Slot NFTs").

## 5. Rent

### 5.1 Pool per period
- The engine tracks `sumTop(p)`, the sum of the current top bid across every slot in period `p`. Each new top bid adds `new − old`.
- At `T(p)`, `sumTop(p)` is final:
  - `take(p) = floor(sumTop(p) × TAKE_BPS / 10_000)`, sent to the platform;
  - `pool(p) = sumTop(p) − take(p)`.
- Rent rate is `pool(p) / PERIOD_LEN` per second. It is never stored as a rounded rate; payouts are computed as in 5.3.

### 5.2 Checkpoints
`checkpoint()` can be called by anyone. It reads one observation through the chain's adapter (section 3.2). The observation's `time` is the clock for rent.

- If `time` isn't strictly greater than the last checkpoint's time, the call is rejected and nothing changes. This happens when the oracle hasn't updated since the last checkpoint.
- **Credit to the previous band:** the interval `[t_prev, t_now)` is credited to `band(price_prev)`, the band held at the previous checkpoint. A caller therefore cannot time a checkpoint to land on their own band.
- The interval is split at period boundaries, and each piece is credited to its own period.
- **Pause (added 2026-11-28):** the admin can pause bids, locks and checkpoints, but never claims or refund withdrawals. While paused, no time is credited. When checkpoints resume, the paused time falls under the gap cap below, so it goes to the event pool, not to an owner. (The built code credits up to `MAX_GAP` of it to the previous band's owner; see section 10, "Open rule questions".)
- **Gap cap [decision]:** at most `MAX_GAP` seconds of any interval are credited to a band. The rest is gap time, `gapSecs(p)`, which pays the event pool. If checkpoints stop, no single owner collects the whole outage. *Implementation note (2026-11-29):* gap time is not stored anywhere; it is simply not credited, so it lands in the event share through the computation in 5.3.
- Where each credited second goes:
  - if slot `(p, band)` has an owner, to `secs(p, band)`;
  - otherwise to `unownedSecs(p)`, which pays the event pool.
- The checkpoint also updates the all-time high (section 6).
- **Known error:** when price crosses several bands between two checkpoints, the bands in between get no credit. The error is bounded by the oracle's update interval. The keeper calls `checkpoint` each time the oracle updates: every 3 s on Solana devnet and HyperEVM, every 1–3 min on Solana mainnet.

### 5.3 Claims
- Claims open after period `p` ends (`T(p) + PERIOD_LEN`) and its last interval has been credited, meaning a checkpoint exists at or after the end of the period.
- An owner claims `floor(pool(p) × secs(p, i) / PERIOD_LEN)`, once.
- Event pool share: `floor(pool(p) × (unownedSecs + gapSecs + uncoveredSecs) / PERIOD_LEN)`. `uncoveredSecs` is the time before the first checkpoint ever made.
  - *Computation note (2026-11-28, engine architecture section 5):* this is computed as `pool(p) − floor(pool(p) × ownedSecs / PERIOD_LEN)`. It is the same rule, because every second not owned is unowned, gap or uncovered time. The only dust left for the sweep is the gap between each owner's rounded-down claim and the owners' rounded-down total.
- Rounding dust stays in escrow. It is swept to the event pool when every owner of the period has claimed, or after `SWEEP_DELAY`.

### 5.4 Invariants (each one is a test vector)
1. For every period `p`, the sum of all payouts and the event share is at most `pool(p)`.
2. The credited seconds of a period (owned + unowned + gap + uncovered) add up to exactly `PERIOD_LEN`.
3. Escrow always holds at least: all refund balances, plus every live top bid, plus all unclaimed rent and event share.
4. No bid or lock is accepted for slot `(p, i)` at or after `T(p)`.
5. Bands only ever unlock; they never re-lock.

## 6. Frontier land

- **ATH:** `athBand` is stored in config.
  - It is seeded once at deploy from the highest BTC price on record before launch, taken from Hyperliquid's free daily candles (`candleSnapshot`, interval `1d`, field `h`). That seed is a deploy constant: it is published, and no instruction can change it afterwards.
  - Each checkpoint sets `athBand = max(athBand, band(price))`.
- A band is **frontier** while `i > athBand`. It unlocks permanently when `athBand ≥ i`. A jump through several bands unlocks all of them.
- Frontier slots can be bid on and won before they unlock, like any other slot (confirmed 2026-11-28). They earn only while price is inside them, and price being inside them unlocks them. So winning a frontier slot is a cheap bet that BTC breaks out into that band during that period.
- **Frontier day:** each unlock is recorded as an event `(band, time)`. The payout to owners of newly unlocked bands uses the event-pool rules in the Hyperliquid doc. For the hackathon, unlocks are recorded and shown, and the payout comes after.

## 7. Event pool

- Inflows:
  - rent for unowned time;
  - rent for gaps and uncovered time;
  - rounding dust.
- Payout rules, all from the Hyperliquid doc and all after the hackathon:
  - 20% of the balance is released each week;
  - frontier day;
  - storm bonus;
  - new-user rebate;
  - leaderboard.
- For the hackathon, the event pool only accumulates and is shown live.

## 8. Builds

### 8.1 Shared rulebook (both chains)
```
spec/      this document, plus parameter tables per deployment
engine/    TypeScript reference engine: pure functions, BigInt only, no floats
vectors/   JSON scenarios: config, ordered actions (bid, lock, checkpoint,
           claim, withdraw), expected state and errors after each step
```
- Each chain has a harness that replays every vector against its program and compares the full state.
- New rules land in three steps, in this order:
  1. the spec;
  2. the engine and its vectors;
  3. the chains.

### 8.2 Solana (hackathon)
- **Program:** Anchor, `priceland`.
  - `Config`: params, USDC mint, Chainlink feed address, `athBand`, last checkpoint `(time, price, band)`.
  - `Period[p]`: `sumTop`, `ownedSecs`, `unownedSecs`, the bid-slot and claim counts, the claimed total, the settled flag with the `pool` and owners' entitlement fixed at settlement, and the swept flag. There is no `gapSecs` field (5.2).
  - `Slot[p, i]` PDA: top bidder, top bid, the first three distinct bidders, locked flag, `secs`, claimed flag. Created at the first bid.
  - `Player[user]`: the player's refund balance, created once at registration (see the technical architecture doc).
  - One escrow token account owned by the program. Treasury and event pool are ledger figures in `Config` (technical architecture, decision 1).
- **Instructions:**
  - `initialize`;
  - `bid`;
  - `lock`;
  - `checkpoint`: takes the Chainlink BTC/USD feed account and, for each period the credited interval touches, that period's account and the slot PDA for the previous band. If that slot PDA is empty, the time counts as unowned.
  - `claim_rent`;
  - `withdraw_refund`;
  - `sweep`;
  - `withdraw_treasury` (admin, treasury only).

  As built, the instructions are named `admin_initialize`, `user_register`, `public_open_period`, `user_bid`, `user_lock`, `public_checkpoint`, `owner_claim_rent`, `user_withdraw_refund`, `public_sweep_period`, `admin_withdraw_treasury` and `admin_set_paused` (technical architecture 1.2).
- **Chainlink:**
  - The program reads the feed account directly, using the account layout. It decodes it by hand, mirroring the `chainlink_solana` crate's `read_feed_v2`, because the crate needs Solana 2.x crates that Anchor 1.x does not allow. Nothing is posted and no oracle fee is paid: Chainlink's own nodes push each round.
  - The program checks the feed address, owner program, decimals, answer and staleness, and that the round time keeps increasing (section 3.2).
- **Keeper:** a TypeScript service that watches the feed account and calls `checkpoint` after each new round, about every 3 s on devnet. It pays only the transaction fee. Anyone can run one.
- **Frontend:**
  - A grid with rows for bands around the current price and columns for periods.
  - Each cell shows the top bid, the owner and a countdown.
  - Bid and lock actions.
  - Live "rent ticking" for the viewer's own slots, the event pool balance and frontier unlocks.
  - Wallet: Solana wallet standard.
- **Network:** devnet with Circle's devnet USDC and the live Chainlink BTC/USD devnet feed. Demo parameters are in 8.4.
- **Solana mainnet, later:** the mainnet Chainlink feed updates only every 1–3 min. With `MAX_GAP` at 60 s, any gap over a minute sends its excess to the event pool, so up to two-thirds of the rent could miss its owners. Solana mainnet therefore needs an oracle that updates at least every 60 s. Before mainnet:
  - re-measure the Chainlink mainnet cadence;
  - if it is still slower than 60 s, move the Solana adapter to Switchboard On-Demand, with the keeper requesting a fresh signed price every few seconds.

  Only the adapter changes; the rulebook and vectors stay the same.
- **Tests:** LiteSVM harness that replays `vectors/`, plus Anchor unit tests.

### 8.3 Hyperliquid (core, after the hackathon)
- Solidity on HyperEVM, built to the same rulebook and passing the same vectors (Foundry harness).
- The price comes from Hyperliquid's native oracle through the read precompile (section 3.2). Why:
  - It is free, built in, and updates about every 3 s. That is fine enough for 0.1% bands.
  - It is the price Hyperliquid's BTC perp funding is computed from, so it is the price Hyperliquid traders already watch and hedge against.
  - Chainlink and RedStone BTC feeds on HyperEVM update only on deviations of about 0.5% or on long heartbeats. That would let price jump about five bands between updates.
- Costs of this choice:
  - There is no timestamp of its own, so rent time comes from `block.timestamp`, and staleness can't be checked directly. If validators stopped updating the oracle, the price would freeze while blocks kept coming.
  - Mitigation for later: a read-only cross-check against a second feed (for example Chainlink on HyperEVM) that pauses checkpoints when the two prices disagree by more than a set amount. The cross-check never sets the price.
- Hyperliquid-only features from the Hyperliquid doc stay on the roadmap as extensions to the rulebook. Each one goes into the spec and vectors before it is coded:
  - vaults and the priority window, with vault-member edges;
  - standing orders;
  - slot NFTs and resale;
  - points and anti-farming;
  - idle-USDC lending through CoreWriter;
  - hedges routed with a builder code;
  - v2 Merkle settlement.

### 8.4 Parameters

| Parameter | Demo (Solana devnet) | Solana mainnet | HyperEVM |
|---|---|---|---|
| Oracle | Chainlink `6PxBx93…kFJe` | Chainlink `Cv4T27…kx5o` if it updates at least every 60 s, else Switchboard On-Demand (section 8.2) | Hyperliquid precompile `0x…0807`, index 0 |
| `PERIOD_LEN` | 3,600 s | 86,400 s | 86,400 s |
| `OPEN_AHEAD` | 24 periods | 30 periods | 30 periods |
| Close | At the slot's start | same | same |
| Lock window | Last 10 min | same | same |
| Lock bid / lock fee | 1.2× top / 5% of the lock bid | same | same |
| `MIN_BID` | 1 USDC | 1 USDC | 1 USDC |
| Minimum raise | 5–10%, by bidder count and distance from price (section 4.2) | same | same |
| `TAKE_BPS` | 1,000 (10%) | 1,000 | 1,000 |
| Band width | 0.1%, log scale | same | same |
| Checkpoint cadence | Every round, about 3 s | Every round, 60 s at most | About 3 s |
| `MAX_GAP` (decided 2026-11-28) | 60 s | 60 s | 60 s |
| `MAX_STALENESS` | 30 s | 60 s | Not checkable (no oracle timestamp) |
| `SWEEP_DELAY` | 7 days | 30 days | 30 days |

With 1-hour periods and 0.1% bands, BTC usually crosses several bands within a period, so the demo shows rent moving between owners in real time using live prices.

## 9. Overrides of the Hyperliquid doc

| Topic | Hyperliquid doc | This spec |
|---|---|---|
| Price source | Hyperliquid oracle, read through a precompile | Unchanged on HyperEVM. Solana uses Chainlink. Both go through adapters that produce the same observations (section 3.2). |
| Lock | Only the top bidder can lock; threshold 1.1× (vault) or 1.2× (public) | Anyone can lock, at 1.2× plus the 5% fee. Vault edges come later. |
| Anti-snipe | +10 min per bid in the last 10 minutes | Removed. The auction ends sharp at the slot's start; the lock is the only end-game rule. |
| Minimum raise | 5% (vault) or 10% (public) over a vault bid | 5–10% for every bid, by the slot's liquidity |
| Slot length | 1 UTC day | A parameter: 1 h in the demo, 1 day in production |
| Losing bids | Refunded when the slot resolves; 1% fee to cancel | Credited to the refund balance at once when outbid; no cancel step |
| Phases | Vault, then priority window, then public window | Public auction only, for now |
| Gaps | Whole gap credited to the previous slot | Credit capped at `MAX_GAP` per interval; the rest goes to the event pool |
| Token, points, NFTs, lending, hedges | MVP and v2 | After the hackathon |

## 10. Open questions and decisions to confirm

1. **Decided (2026-11-28): close.** Auctions end sharp at the slot's start.
2. **Decided (2026-11-28): no extension.** Bids never move the close; the lock is the only end-game rule.
3. **Decided (2026-11-28): frontier bidding.** Frontier slots can be bid on before they unlock.
4. **Decided (2026-11-28): gap cap.** `MAX_GAP` is 60 s on every chain. On Solana mainnet this requires an oracle that updates at least every 60 s (section 8.2).
5. **Decided (2026-11-28): minimum raise.** 5–10%, combining bidder count and distance from price (section 4.2). **[decision]** The thresholds in its table are starting values to tune.
6. **Decided (2026-11-28): ATH seed.** Taken from Hyperliquid's daily candles (section 6). The project owner checks the value and publishes it before each deploy.
7. **Oracle risks to watch.**
   - Chainlink is moving some Solana feeds to its paid Data Streams product, and three other devnet BTC/USD accounts are already dead. Check that the devnet feed is still live on Dec 1.
   - Before Solana mainnet, measure the error from mainnet's 1–3 min cadence (section 8.2).
   - Before HyperEVM launch, build the cross-check for a frozen oracle (section 8.3).
8. **Decided (2026-11-28): hackathon rules.** Work before Dec 1 is allowed. The submission is a working product: the deployed devnet program and the live frontend, which judges can use.
9. **Lost brief.** Restore the Solana brief and its comparison table, then check this spec against them.

### Open rule questions

Found while building (2026-11-29). None is resolved here; each lists the behaviour the engine, the vectors and the program currently share, which follows `rulebook/CONTRACT.md`.

- **(a) Paused time.** Section 5.2 says paused time goes to the event pool, not to an owner. Built behaviour: checkpoints are rejected while paused, so the first checkpoint after unpausing credits up to `MAX_GAP` (60 s) of the paused interval to the previous band's owner; only the rest goes to the event pool (vector 040).
- **(b) `OracleBadAnswer` before `Paused`.** Built behaviour: the oracle adapter's checks (wrong account, owner, decimals, answer ≤ 0) run before the `Paused` check, so a checkpoint with a bad answer fails with `OracleBadAnswer` even while paused (vector 026).
- **(c) Unclaimed rent after `SWEEP_DELAY`.** Section 5.3 allows a sweep after `SWEEP_DELAY`, but not whether rent nobody claimed is then forfeited to the event pool. Built behaviour: that path is not built; a sweep needs every owned slot to have claimed (`SweepNotAllowed` otherwise).
- **(d) `ClaimRent` by an unregistered caller.** Built behaviour: there is no registration check on claims, so an unregistered caller gets `NotWinner` (vector 031).

## 11. Hackathon plan (Dec 1–6)

| Day | Work |
|---|---|
| Nov 28–30 (pre-work allowed) | Write the engine (bands, auctions, rent) and the first vectors. Scaffold Anchor. |
| Dec 1 | Finish the vectors. Check the devnet oracle feed is live. |
| Dec 2 | Program: `initialize`, `bid`, `lock`, refunds. Vectors pass for auctions. |
| Dec 3 | Program: `checkpoint` reading Chainlink, rent, claims, frontier. All vectors pass in LiteSVM. |
| Dec 4 | Deploy to devnet. Keeper running. First frontend grid. |
| Dec 5 | Finish the frontend. Run real 1-hour periods end to end. Fix what breaks. |
| Dec 6 | Submit the working product: live devnet program and frontend, with a README showing judges how to play. |
