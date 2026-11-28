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
| `Config` | `["config"]` | admin, USDC mint, oracle feed, params, `rulebook_version`, `ath_band`, `last_obs {time, price, band}`, ledger `{treasury, event_pool}`, `paused`, bumps | ~300 B | Admin at init |
| `Period` | `["period", p: u32]` | `sum_top`, `owned_secs`, `unowned_secs`, `gap_secs`, `bid_slot_count`, `claimed_count`, `swept` | ~80 B | Whoever calls `public_open_period`, normally the keeper, `OPEN_AHEAD` in advance |
| `Slot` | `["slot", p: u32, i: u16]` | `top_bidder`, `top_bid`, `bidders[3]`, `bidder_count`, `locked`, `secs`, `claimed`, `rent_payer` | ~200 B | First bidder, through `init` (about 0.002 SOL). Returned to them when the slot closes after its claim and sweep. |
| `Player` | `["player", user]` | `refund_amount` | ~50 B | The player, once, through `user_register`. The web app adds that instruction automatically to a new player's first transaction. |
| Escrow | token account owned by `Config` | Holds all USDC. Treasury and event pool are ledger figures in `Config`, not separate token accounts. | 165 B | Admin at init |

### 1.2 Instructions
| Instruction | Signer | Writes | Key checks |
|---|---|---|---|
| `admin_initialize` | admin | Config, escrow | Once only; `params` match `rulebook/params`; `ath_band` seed published |
| `user_register` | player | Player (`init`) | Once per wallet |
| `public_open_period` | anyone | Period (`init`) | `p` is within `OPEN_AHEAD` of now |
| `user_bid(p, i, amount)` | bidder | Slot, Period, escrow, the previous top bidder's Player | Not paused; `now < T(p)`; `now ≥ T(p) − OPEN_AHEAD`; not locked; amount ≥ min raise (spec 4.2) |
| `user_lock(p, i, max_cost)` | locker | Slot, Period, escrow, Config ledger, the previous top bidder's Player | Not paused; inside the lock window; a top bid exists; `L + F ≤ max_cost`; pays `L + F` |
| `public_checkpoint` | anyone | Config, Period(s), up to 2 Slots | Not paused; feed address and owner, `decimals = 8`, answer > 0, staleness, `time > last_obs.time` |
| `owner_claim_rent` | slot winner | Slot, Period, escrow | Works even when paused; period ended and covered by a checkpoint; not yet claimed |
| `user_withdraw_refund` | player | Player, escrow | Works even when paused; amount > 0 |
| `public_sweep_period` | anyone | Period, Config ledger | All claimed, or `SWEEP_DELAY` has passed |
| `admin_withdraw_treasury` | admin | Config ledger, escrow | Treasury only. Admin can never touch escrowed bids, rent or the event pool. |
| `admin_set_paused` | admin | Config | Pauses only bids, locks and checkpoints. Claims and refunds always work. |

No instruction uses `init_if_needed`. Every account is created by its own explicit instruction (see the [security doc](2026-11-28-priceland-security.md), section 3.2).

### 1.3 Details
- **Chainlink read:** the `chainlink_solana` crate's direct account read, with no CPI. The account is checked against `Config.oracle_feed`, and its owner against `HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny`.
- **Checkpoint accounts:** the slot for the previous band in the current period, plus the same band in the next period when an interval crosses a boundary. If an account doesn't exist yet, that band was unowned. The keeper computes both addresses with the engine.
- **Write contention:** every bid in a period writes that `Period` and the single escrow account, so bids are processed one at a time. That is fine for devnet. For mainnet, split escrow and `sum_top` into shards.
- **Events:** each instruction emits an Anchor event (`BidPlaced`, `Locked`, `Checkpointed`, `BandUnlocked`, `RentClaimed`) for the web app's live feed.
- **Upgrade authority:** a single admin key on devnet; a Squads multisig before mainnet.

## 2. Keeper

- A TypeScript service on Node 22, using `@solana/kit` and the Codama-generated client.
- **Loop:**
  1. Subscribe over websocket to the Chainlink feed account. Separately, call `public_open_period` for every period within `OPEN_AHEAD` that isn't open yet.
  2. On each new round, decode it with the engine's adapter and compute the band and periods.
  3. Derive the slot accounts and send `public_checkpoint`, after a simulation and with a small priority fee.
  4. On failure, retry. A rejected "no new round" is expected and ignored.
- **Health:** an HTTP `/health` endpoint reporting seconds since the last checkpoint, with an alert if that passes 30 s.
- **Cost:** about 28,800 transactions a day at 5,000 lamports each, roughly 0.15 SOL a day. Keep 5 devnet SOL in the keeper wallet.
- **Hosting:** Fly.io, one always-on machine. The README documents how anyone can run a second keeper, since the program accepts checkpoints from anyone.

## 3. Web app

**Screens:**
1. **Land grid:** the live price line, cells with top bid, owner and countdown, and frontier rows marked above the all-time high. About 40 band rows around the price × 24 period columns.
2. **Slot drawer:** bid, lock, the minimum raise and why it is what it is, and the bid history.
3. **My land:** owned slots with rent ticking live, claim buttons and refund balance.
4. **Pools:** the current period's rent pool, event pool, treasury and frontier unlocks.

**How it works:**
- **Loading:** reads the program accounts for the visible periods, then keeps them current with websocket subscriptions.
- **Rules:** imports the engine for minimum bid, lock cost, raise percentage and projected rent.
- **Signing:** the player's wallet signs every transaction; the app simulates first and shows the result.
- **Price chart:** drawn from the same Chainlink feed the program settles on.
- **Faucet:** an API route that mints demo USDC (the server holds the mint authority). It is rate-limited per wallet and per IP, and protected by a Cloudflare Turnstile challenge.
- **New players:** the first transaction also includes `user_register`, so players never see a separate sign-up step.

## 4. Testing

| Layer | What it proves |
|---|---|
| Engine unit and property tests | Each module is right; the invariants hold under random play |
| Engine vs vectors | The engine passes every core vector |
| Program vs vectors (LiteSVM) | The program matches the engine on core and generated vectors. Clock and oracle are set inside the test VM (spec section 2). |
| Integration (Surfpool, forking devnet with the real Chainlink account) | Keeper, program and client work end to end |
| Web smoke test (Playwright on the deployed devnet app) | A judge's path works: connect, faucet, bid, lock, claim |
| CI (GitHub Actions) | All of the above on every push; generated-file drift check; `anchor build` with a committed `Cargo.lock` |

## 5. Repository layout

```
priceland/                         one git repo, pnpm workspace + Cargo workspace
  docs/superpowers/specs/          spec + architecture docs
  rulebook/                        see the rulebook doc
  packages/
    engine/                        @priceland/engine
    client-solana/                 Codama-generated TS client (generated, committed)
  programs/
    priceland/                     Anchor program (Rust)
  tests/
    solana-vectors/                LiteSVM harness (Rust) replaying rulebook/vectors
  apps/
    web/                           Next.js app + faucet API route
  services/
    keeper/                        keeper service
  evm/                             (after the hackathon) Foundry project for HyperEVM
```

## 6. Decisions (approved 2026-11-28)

1. **One escrow token account,** with treasury and event pool kept as ledger figures in `Config`. The admin can withdraw only the treasury figure.
2. **Demo USDC:** our own devnet mint with an in-app faucet, so judges can play in one click. The alternative is Circle's devnet USDC, which needs Circle's faucet and has per-hour limits.
3. **Stretch goal:** sponsored transaction fees, where our server pays the SOL fee, so judges need no devnet SOL. Build it only if Dec 5 goes well.
