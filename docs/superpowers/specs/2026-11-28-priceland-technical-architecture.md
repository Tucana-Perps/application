# PriceLand technical architecture

- **Date:** 2026-11-28
- **Status:** Approved 2026-11-28
- **Part of:** [architecture index](2026-11-28-priceland-architecture.md)
- **Covers:** the internals of each component in the [system architecture](2026-11-28-priceland-system-architecture.md): the Solana program, the keeper, the web app, testing and the repository layout.

---

## 1. Solana program

### 1.1 Accounts (all PDAs)
| Account | Seeds | Fields | Size | Rent paid by |
|---|---|---|---|---|
| `Config` | `["config"]` | `admin`, `usdc_mint`, `oracle_feed`, `escrow`, `params` (a copy of the compile-time constants), `rulebook_version`, `ath_band`, `last_obs: Option<{time, price, band}>`, ledger `{treasury, event_pool}`, `paused`, `bump`, `escrow_bump` | ~400 B | Admin at init |
| `Period` | `["period", p: u32 LE]` | `p`, `sum_top`, `owned_secs`, `unowned_secs`, `bid_slot_count`, `claimed_count`, `claimed_total`, `settled`, `pool`, `entitlement`, `swept`, `bump`. `pool` and `entitlement` are set when the period settles (first claim or sweep). There is no `gap_secs`: gap time is not credited and not stored. | 79 B | Whoever calls `public_open_period`, normally the keeper, `OPEN_AHEAD` in advance |
| `Slot` | `["slot", p: u32 LE, i: u16 LE]` | `p`, `i`, `top_bidder`, `top_bid`, `bidders[3]`, `bidder_count`, `locked`, `secs`, `claimed`, `rent_payer`, `bump` | 194 B | First bidder, created by the first bid (about 0.002 SOL). `rent_payer` is stored so the rent can be returned when the slot closes after its claim and sweep, but there is no close-slot instruction yet (not yet built). |
| `Player` | `["player", user]` | `refund_amount`, `bump` | 17 B | The player, once, through `user_register`. The web app adds that instruction automatically to a new player's first transaction. |
| Escrow | `["escrow"]`, an SPL token account whose authority is the `Config` PDA | Holds all USDC. Treasury and event pool are ledger figures in `Config`, not separate token accounts. | 165 B | Admin at init |

### 1.2 Instructions
| Instruction | Signer | Writes | Key checks |
|---|---|---|---|
| `admin_initialize(ath_band_seed)` | the program's upgrade authority | Config, escrow | Once only (`AlreadyInitialized`); the signer must be the upgrade authority recorded in the program's `ProgramData`, so nobody can front-run initialization (`Unauthorized`); `ath_band_seed < bandCount` (`InvalidBand`); USDC mint has 6 decimals. Takes only the published ATH band seed: params, oracle feed and rulebook version are compile-time constants copied into `Config`. |
| `user_register` | player | Player (`init`) | Once per wallet |
| `public_open_period` | anyone | Period (`init`) | `p` is within `OPEN_AHEAD` of now |
| `user_bid(p, i, amount)` | bidder | Slot, Period, escrow, the previous top bidder's Player | Not paused; `now < T(p)`; `now ≥ T(p) − OPEN_AHEAD`; not locked; amount ≥ min raise (spec 4.2) |
| `user_lock(p, i, max_cost)` | locker | Slot, Period, escrow, Config ledger, the previous top bidder's Player | Not paused; inside the lock window; a top bid exists; `L + F ≤ max_cost`; pays `L + F` |
| `public_checkpoint` | anyone | Config, plus up to 2 `[Period, Slot]` pairs in `remaining_accounts` | Feed checks first (address, owner, layout, `decimals = 8`, answer > 0), then not paused, staleness, `time > last_obs.time`, price inside the band range |
| `owner_claim_rent(p, i)` | slot winner | Slot, Period, Config ledger, escrow | Works even when paused; period ended and covered by a checkpoint; not yet claimed. The first claim settles the period: take to the treasury, event share to the event pool. |
| `user_withdraw_refund` | player | Player, escrow | Works even when paused; amount > 0 |
| `public_sweep_period(p)` | anyone | Period, Config ledger | Period covered; not yet swept; every owned slot has claimed (`claimed_count == bid_slot_count`). Settles the period if no claim has. The `SWEEP_DELAY` path is not yet built. |
| `admin_withdraw_treasury` | admin | Config ledger, escrow | Treasury only. Admin can never touch escrowed bids, rent or the event pool. |
| `admin_set_paused` | admin | Config | Pauses only bids, locks and checkpoints. Claims and refunds always work. |

No instruction uses `init_if_needed`. Every account is created by its own explicit instruction (see the [security doc](2026-11-28-priceland-security.md), section 3.2). Accounts that may legitimately not exist yet (Config before init, Player before register, Period before open, Slot before its first bid) are taken as unchecked accounts with a seeds constraint, read through a helper that checks owner and discriminator, and created by hand with the same steps as Anchor's `init`, including the pre-funded case. This lets each instruction return the rulebook error (`NotRegistered`, `PeriodNotOpen`, `NoTopBid` …) in the order `rulebook/CONTRACT.md` gives. The cost is that Anchor leaves `Period`, `Slot` and `Player` out of its IDL (section 5).

Not yet built: an instruction that closes a claimed and swept slot and returns its rent to `rent_payer`.

### 1.3 Details
- **Chainlink read:** a direct account read, with no CPI. The program decodes the feed account by hand (`programs/priceland/src/oracle.rs`), mirroring `chainlink_solana::v2::read_feed_v2` byte for byte. The crate itself can't be used: `chainlink_solana` 2.0.8, the latest, depends on the Solana 2.x crates, while Anchor 1.x is built on the 3.x line and does not allow `solana-program` as a project dependency. The decoder is tested against a snapshot of the real devnet BTC/USD account. The account is checked against `Config.oracle_feed`, and its owner against `HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny`.
- **Checkpoint accounts:** passed in `remaining_accounts` as zero, one or two pairs `[Period(q), Slot(q, b)]`, for `q = q0` and `q = q0 + 1`, where `q0` is the period of the previous checkpoint and `b` its band. The second pair is needed only when the credited interval crosses a period boundary; an extra pair is accepted and ignored, so a keeper can always pass both. Every address is re-derived. A Period that doesn't exist means the period isn't open, and the piece is skipped; a Slot that doesn't exist means the band was unowned. The keeper computes the addresses.
- **Params:** compile-time constants (`programs/priceland/src/constants.rs`), checked against `rulebook/params/solana-devnet.json` by a test. `admin_initialize` copies them into `Config` so clients can read them; no instruction can change them.
- **Write contention:** every bid in a period writes that `Period` and the single escrow account, so bids are processed one at a time. That is fine for devnet. For mainnet, split escrow and `sum_top` into shards.
- **Events:** every instruction except `admin_initialize`, `user_register` and `public_open_period` emits Anchor events with `emit_cpi!` for the web app's live feed: `BidPlaced`, `Locked`, `Checkpointed`, `BandsUnlocked`, `PeriodSettled`, `RentClaimed`, `RefundWithdrawn`, `PeriodSwept`, `TreasuryWithdrawn`, `PausedSet`. Names and fields match the engine's events.
- **Compute units (measured 2026-11-29 in the LiteSVM tests):** the highest seen per instruction, all far below the 200,000 CU default.

  | Instruction | CU |
  |---|---|
  | `public_checkpoint` | ~78,000 in the full-round test; up to ~85,000 (84,957) across the band range and when crossing a period boundary with both slots owned |
  | `user_bid`, `user_lock` | ~34,000 (34,337 and 34,371) |
  | `owner_claim_rent` | ~26,000 |
  | `user_withdraw_refund` | ~22,000 |
  | `admin_initialize` | ~17,500 |
  | `admin_withdraw_treasury`, `user_register`, `public_sweep_period`, `public_open_period`, `admin_set_paused` | 8,600 to 14,100 |
- **Upgrade authority:** a single admin key on devnet; a Squads multisig before mainnet.

## 2. Keeper

- A TypeScript service on Node 22 (`services/keeper`), using `@solana/kit` 8.6.0, the Codama-generated client and the engine.
- **Loop:**
  1. Subscribe over websocket to the Chainlink feed account, polling `getAccountInfo` while the socket is down or silent. Separately, call `public_open_period` for every period within `OPEN_AHEAD` that isn't open yet.
  2. On each new round, check the owner, decode it, check 8 decimals, dedupe by timestamp, and compute the band and periods.
  3. Derive the `[Period, Slot]` accounts and send `public_checkpoint`, after a simulation and with a small priority fee.
  4. On failure, retry with a fresh blockhash. A rejected "no new round" (`OracleNotNewer`) or `PeriodAlreadyOpen` is expected and ignored.
- **As built (2026-11-29):** `MODE=dry-run` (the default) logs the planned instructions and accounts and sends nothing. `MODE=send` builds `public_checkpoint` and `public_open_period` with the generated client, reads `Config.last_obs` at startup and after an `OracleNotNewer` (so several keepers can run side by side), and refuses to start if Config doesn't exist. Band and period maths come from `@priceland/engine`. Send mode is tested against the real program in LiteSVM.
- **Configuration** (environment only, see `services/keeper/.env.example`): `MODE`, `RPC_URL`, `WS_URL` (derived from `RPC_URL` when unset), `KEEPER_KEYPAIR` (a keypair file path or its JSON byte array), `PRICELAND_PROGRAM_ID`; optional `HEALTH_PORT` (8080), `PRIORITY_FEE_MICROLAMPORTS` (1000), `LOG_LEVEL`, `PARAMS_FILE`.
- **Health:** a read-only HTTP `GET /health` reporting `lastCheckpointAgeSecs`, `lastRoundTime`, `lastPrice`, `walletSol`, `mode` and `warnings`. It logs an alert when the last checkpoint is older than 30 s or the wallet holds less than 1 SOL.
- **Cost:** about 28,800 transactions a day at 5,000 lamports each, roughly 0.15 SOL a day. Keep 5 devnet SOL in the keeper wallet.
- **Hosting:** Fly.io, one always-on `shared-cpu-1x` machine with 256 MB (`services/keeper/fly.toml`, built from `services/keeper/Dockerfile` at the repo root). Fly health-checks `/health`. `RPC_URL`, `WS_URL`, `KEEPER_KEYPAIR` and `PRICELAND_PROGRAM_ID` are set with `fly secrets set`; `MODE`, `HEALTH_PORT` and `LOG_LEVEL` are in `fly.toml`. `services/keeper/README.md` documents how anyone can run a second keeper, since the program accepts checkpoints from anyone.

## 3. Web app

**Screens:**
1. **Land grid:** the live price line, cells with top bid, owner and countdown, and frontier rows marked above the all-time high. About 40 band rows around the price × 24 period columns.
2. **Slot drawer:** bid, lock, the minimum raise and why it is what it is, and the bid history.
3. **My land:** owned slots with rent ticking live, claim buttons and refund balance.
4. **Pools:** the current period's rent pool, event pool, treasury and frontier unlocks.

**How it works:**
- **Data source:** the app always reads the deployed program; there is no mock mode and no fake or seeded data. When the program has no Config account on the cluster, the app says "Program not initialized on this cluster" and shows empty states ("No bids yet") instead of placeholders; the live Chainlink price and the Hyperliquid candle chart still show. It reads Config, Period, Slot and Player through the generated decoders (owner, discriminator and size checked first), keeps them live with one `programNotifications` subscription, reads bid history and frontier unlocks from `emit_cpi` events, and builds every instruction with the generated builders (prepending `user_register` for a new player, and `CreateIdempotent` for the player's USDC associated token account, payer = the player, when it does not exist yet). It is tested against the real program in LiteSVM, not yet against a devnet deployment. Known limits: frontier-unlock history scans only recent Config transactions, and bid history the last 40 per slot.
- **Loading:** reads the program accounts for the visible periods, then keeps them current with websocket subscriptions.
- **Rules:** imports the engine for minimum bid, lock cost, raise percentage and projected rent. Band maths and rule previews call the engine. The app builds with webpack (`--webpack`) because Turbopack can't resolve the `.js` import extensions in the engine and client TypeScript sources.
- **Signing:** the player's wallet signs every transaction; the app simulates first and shows the result.
- **Price chart:** drawn from the same Chainlink feed the program settles on.
- **USDC:** Circle's devnet USDC (`4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`, classic SPL Token, 6 decimals), pinned in `Config.usdc_mint` by `admin_initialize`. The app shows and uses the mint from Config. There is no in-app faucet: the app links to faucet.circle.com (select Solana Devnet) and faucet.solana.com.
- **Configuration** (`apps/web/.env.example`). All public, inlined into the browser bundle: `NEXT_PUBLIC_RPC_URL`, `NEXT_PUBLIC_RPC_WS_URL` (derived when unset), `NEXT_PUBLIC_PRICELAND_PROGRAM_ID`, `NEXT_PUBLIC_USDC_MINT` (fallback until Config is readable; defaults to Circle's devnet USDC). There are no server-only variables.
- **New players:** the first transaction also includes `user_register`, so players never see a separate sign-up step.

## 4. Testing

| Layer | What it proves |
|---|---|
| Engine unit and property tests | Each module is right; the invariants hold under random play |
| Engine vs vectors | The engine passes every core vector |
| Program vs vectors (LiteSVM) | The program matches the engine on core and generated vectors. Clock and oracle are set inside the test VM (spec section 2). |
| Program instruction tests (LiteSVM) | The security doc 3.8 negative cases, the oracle decoder against a real devnet snapshot, params against `rulebook/params`, and compute units |
| Integration (Surfpool, forking devnet with the real Chainlink account) | Keeper, program and client work end to end |
| Web smoke test (Playwright on the deployed devnet app) | A judge's path works: connect, fund from the Circle and Solana faucets, bid, lock, claim |
| CI (GitHub Actions) | All of the above on every push; generated-file drift check; `anchor build` with a committed `Cargo.lock` |

**As built (2026-11-29):** `tests/solana-vectors` holds 28 Rust tests, all passing, including the replay of all 40 core vectors. The replay checks every listed state path and event, the exact error with no state change on a rejected step, and invariants 1–3 and 5 after every step; it does not yet compare the full state with the engine's. Generated vectors, Surfpool integration and the Playwright smoke test are not yet built. CI runs five jobs: TypeScript (typecheck, lint, test), generated-file drift (`bands.json`, `errors.json`, the `ErrorName` type and `VERSION`), the Solana program (`anchor build` with Solana CLI 3.1.10 and Anchor 1.1.2, checksum-verified, then the LiteSVM tests), a report-only dependency audit, and a `gitleaks` secret scan. The generated client in `packages/client-solana` is not yet drift-checked in CI.

## 5. Repository layout

```
(repo root)                        one git repo, pnpm workspace + Cargo workspace
  docs/superpowers/specs/          spec + architecture docs
  rulebook/                        see the rulebook doc
  packages/
    engine/                        @priceland/engine
    client-solana/                 @priceland/client-solana: Codama-generated TS client
                                   (src/generated, committed), built from idl.json + idl-accounts.json
  programs/
    priceland/                     Anchor program (Rust); tests/export_idl_accounts.rs
  tests/
    solana-vectors/                LiteSVM harness (Rust) replaying rulebook/vectors
  apps/
    web/                           Next.js app (client-side; no API routes)
  services/
    keeper/                        keeper service
  scripts/                         CI and generated-file checks
  evm/                             (after the hackathon) Foundry project for HyperEVM
```

**The client package:** `pnpm --filter @priceland/client-solana gen` runs Codama (`@codama/nodes-from-anchor`, `@codama/renderers-js`) over `idl.json`, which is copied from `target/idl/priceland.json` after `anchor build` and committed, so the client can be regenerated without a Solana toolchain. Anchor omits the accounts the program creates by hand (`Period`, `Slot`, `Player`) from its IDL, so `programs/priceland/tests/export_idl_accounts.rs` exports their definitions into `idl-accounts.json` (`packages/client-solana/scripts/export-accounts.sh`), and the generator merges them in. The client depends on `@solana/kit` 8.6.0.

## 6. Decisions (approved 2026-11-28)

1. **One escrow token account,** with treasury and event pool kept as ledger figures in `Config`. The admin can withdraw only the treasury figure.
2. **USDC (revised 2026-11-29):** Circle's devnet USDC (`4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`), funded from faucet.circle.com. This replaces the earlier plan of our own mint with an in-app faucet: no mint authority to guard, and no faucet route, rate limiter or bot check to run.
3. **Stretch goal:** sponsored transaction fees, where our server pays the SOL fee, so judges need no devnet SOL. Build it only if Dec 5 goes well.
