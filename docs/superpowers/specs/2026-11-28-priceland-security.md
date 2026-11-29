# PriceLand security

- **Date:** 2026-11-28
- **Status:** Approved 2026-11-28, including all five decisions in section 7
- **Part of:** [architecture index](2026-11-28-priceland-architecture.md)
- **Covers:** security for the engine, the on-chain program, secrets and keys, and the applications (web app, keeper). The program checks follow the Solana security checklist (the `solana-dev` skill's `security.md`) and are applied to PriceLand's actual accounts and instructions.

---

## 1. Threat model

### 1.1 What we protect
| Asset | Where it lives | Worst case |
|---|---|---|
| Escrowed USDC (live bids, refunds, unclaimed rent, event pool, treasury) | The program's escrow token account | Stolen or locked forever |
| Fair settlement | Rent credit, auction outcomes | Rent paid to the wrong owner; an auction won against the rules |
| Program control | Upgrade authority, admin key | Malicious upgrade that drains escrow |
| The demo | Devnet deployment used by judges | Demo broken or flooded during judging |

### 1.2 Who might attack
- **Players and bots:** craft any accounts and arguments, order transactions, run their own keeper.
- **Keeper operators,** including us: choose when to checkpoint.
- **A malicious or observing RPC:** sees transactions before the leader, can delay them or show wrong data.
- **Supply chain:** a compromised npm or crates package.
- **A leaked secret:** a key or API token ends up in git, a log or a screenshot.

### 1.3 Trust boundaries
Only the program and the Chainlink feed are trusted with money and price (see the [system architecture](2026-11-28-priceland-system-architecture.md), section 2). Everything off-chain is designed so that compromising it causes, at worst, downtime or a wrong display, never a loss of funds.

---

## 2. Engine security

The engine is not trusted at runtime: the program re-checks everything. It is still security-critical, because it **defines** correct behaviour. A bug in the engine becomes a bug in the program that the tests then approve.

| Control | How |
|---|---|
| Same limits as the chain | `bigint` has no size limit, but the chain uses `u64`. The engine rejects any value that would overflow `u64` on-chain, with the same error code, so the two can't diverge at the edges. |
| Rounding direction | Fixed in one table (below) and tested by vectors. Every rounding site favours the protocol. |
| Invariants | The five invariants from spec 5.4 run after every action in tests, property tests and generated vectors. |
| Second pair of eyes | Core vectors are hand-checked by a second team member before they are committed. A rule change needs two approvals. |
| No runtime dependencies | Nothing third-party in the code that defines the rules. Dev dependencies are pinned in the lockfile. |
| No floats, no clock | Enforced by lint (`no-restricted-syntax` on `Math.*`, `Date`, number literals in money paths). |

**Rounding table:**
| Amount | Direction | Why |
|---|---|---|
| Minimum next bid, lock bid `L`, lock fee `F` | Up | Users owe at least the full amount |
| Platform take | Down | The platform never takes more than 10% |
| Rent per owner, owners' total entitlement | Down | Payouts can never exceed the pool |
| Event share | The remainder (`pool − owners' entitlement`) | All dust stays with the protocol |

---

## 3. Contract security (Solana program)

### 3.1 Account validation
| Check | Applied to |
|---|---|
| Owner + discriminator | Every program account. `Config` and token accounts are typed `Account<…>`. Accounts that may not exist yet (`Player`, `Period`, `Slot`, and `Config` at init) are unchecked accounts with a seeds constraint, read through one helper that checks owner and discriminator, so each instruction can return the rulebook error in `CONTRACT.md` order. |
| Seeds and stored canonical bump | `Config`, `Period`, `Slot`, `Player`, escrow |
| `has_one` / address constraints | `Config.admin` (`has_one`), `Config.usdc_mint`, `Config.escrow`; `Config.oracle_feed` is checked by the oracle adapter on every read |
| Slot belongs to its period and band | `Slot` seeds include `p` and `i`; instructions take `p` and `i` as arguments and re-derive them |
| Signer | Bidder, locker, claimer (must equal `Slot.top_bidder`), refund owner, admin. `admin_initialize` must be signed by the upgrade authority recorded in the program's `ProgramData`. |
| No duplicate mutable accounts | Anchor 1.x rejects them by default; there is a test for each instruction that takes two mutable token accounts, plus one passing the bidder's own `Player` as the previous bidder's |
| `remaining_accounts` | Used only by `public_checkpoint`, for up to two `[Period, Slot]` pairs (the previous band in the current period and, across a boundary, the next). Count, address (re-derived from seeds), owner, discriminator, stored `p`, `i` and bump, and writability are checked by hand. |
| Program IDs | The only CPI is to SPL Token, a pinned program ID. No arbitrary CPI. |

### 3.2 Account lifecycle
- **No `init_if_needed`.** Accounts are created only by explicit instructions:
  - `Player` account `["player", user]` holds the refund balance. It is created once by `user_register`, and the web app adds that instruction automatically to a new player's first transaction. Every bidder has one before bidding, so outbidding never has to create an account for someone else.
  - `public_open_period` creates `Period[p]`. Anyone can call it, and the keeper opens periods `OPEN_AHEAD` in advance.
  - `Slot` is created by the first bid on that slot.

  Each is created by hand, with the same steps as Anchor's `init`.

  This replaced the original `init_if_needed` plan and the `Refund` account (decision 1). The [technical architecture](2026-11-28-priceland-technical-architecture.md) has been updated to match.
- **Pre-funded addresses:** the creation helper copes with an address someone has already sent lamports to (top up, allocate, assign), as Anchor's `init` does. `Config`, `Player`, `Period` and `Slot` each have a test where the address is pre-funded.
- **Closing (not yet built):** slots are to close with Anchor's `close =` constraint, sending rent back to `rent_payer` (already stored in `Slot`), which prevents revival. There is no close-slot instruction yet, so slot rent is not returned.

### 3.3 Oracle
- The feed address is a compile-time constant, copied into `Config` at init. No instruction can change it.
- Every read re-checks, in this order:
  - the address and the owner program (`HEvSK…HWny`);
  - the layout: `Transmissions` discriminator, a single live transmission, at least one round;
  - `decimals = 8`;
  - answer > 0;
  - not paused (the adapter checks above come first, so a bad answer is reported before `Paused`);
  - staleness ≤ `MAX_STALENESS`;
  - round time > `last_obs.time`;
  - the price falls inside the band range.
- The account is decoded by hand, mirroring `chainlink_solana`'s `read_feed_v2`, because that crate needs Solana 2.x crates that Anchor 1.x does not allow. The decoder is tested against a snapshot of the real devnet feed.

  The owner is checked on every read and never saved as trusted, which stops transient owner spoofing.
- **Checkpoint timing:** time is credited to the band at the previous checkpoint (spec 5.2), so whoever calls a checkpoint can't choose which band gets credit. They can only delay it. A delay is limited to 60 s per gap, and anyone else can checkpoint first.
- **Leftover risk:** an owner who also runs the only keeper could delay checkpoints while price sits in their band, gaining up to 60 s per gap. The keeper runs every 3 s, and a second independent keeper is documented, so this is a monitored risk rather than a rule change.

### 3.4 Arithmetic
- `overflow-checks = true` in the release profile, plus `checked_*` everywhere money is computed.
- Intermediate products in `u128`. No `as` casts on value paths; `try_from` with an error instead.
- Rounding follows the table in section 2.

### 3.5 Money handling
- USDC moves only between users and the program's escrow (owned by `Config`), always with `transfer_checked` and the mint fixed in `Config`.
- **Accounting comes from internal counters, never from the escrow token balance.** Tokens sent straight to escrow (a "donation") are ignored. The invariant is `escrow.amount ≥ liabilities`, never `==`.
- **Pinned terms against front-running:**
  - `user_bid(p, i, amount)` fails if `amount` is below the current minimum. The caller is never charged more than `amount`.
  - `user_lock(p, i, max_cost)` fails if `L + F > max_cost`. A rival bid landing first can't make a locker pay more than they agreed to (decision 2).
- The last-second bid and the race to lock are accepted parts of the rules (spec 4.2, 4.3).

### 3.6 Admin powers (complete list)
| Power | Limit |
|---|---|
| `admin_initialize(ath_band_seed)` | Once. Must be signed by the program's upgrade authority, so nobody can front-run initialization and become admin. Takes only the published ATH band seed (`InvalidBand` if it is `≥ bandCount`) and the USDC mint account (Circle's devnet USDC); params, oracle feed and rulebook version are compile-time constants. Params, mint, oracle feed and `ath_band` seed can never be changed afterwards (`ath_band` only rises through checkpoints). |
| `admin_withdraw_treasury` | Only up to the `treasury` ledger figure. Never bids, refunds, rent or the event pool. |
| `admin_set_paused` (decision 3) | Pauses only bids, locks and checkpoints. `owner_claim_rent` and `user_withdraw_refund` always work, so funds can always leave. |
| Program upgrade | Devnet: one key held offline by the project owner. Mainnet: Squads multisig (2 of 3) and verifiable builds. |

All params, including the 10% take, 5% lock fee and raise bounds, are compile-time constants (`programs/priceland/src/constants.rs`), checked against `rulebook/params/solana-devnet.json` by a test, so the admin can't raise them.

### 3.7 Events and logs
Events use `emit_cpi!`, so log truncation can't hide them. Nothing (UI, keeper, tests) parses raw program logs for decisions.

### 3.8 Security testing
- **Negative vectors and LiteSVM tests, one per attack** (in `tests/solana-vectors/tests/instructions.rs` and the core vectors, all passing as of 2026-11-29):
  - a fake oracle account, and one owned by another program;
  - a stale or old round;
  - the wrong mint;
  - a slot from another period passed to checkpoint;
  - a non-winner claiming, and a double claim;
  - a lock outside its window, and a lock above `max_cost`;
  - a bid at or after `T`;
  - a double refund withdrawal;
  - duplicate accounts;
  - a pre-funded PDA;
  - admin trying to withdraw more than the treasury.
- **Fuzzing:** Trident on `user_bid`, `user_lock` and `public_checkpoint`, with invariants as fuzz assertions. Before mainnet; on devnet if time allows. Not yet built (2026-11-29).
- **Review gates:**
  - **Before devnet deploy:** every item in section 3 is ticked, every negative test passes, and an internal `/code-review` is run.
  - **Before mainnet:** an external audit, a bug bounty, Squads for upgrades, and a verified build.

---

## 4. Secrets and keys

### 4.1 Inventory
| Secret | Can do | Lives in | If leaked |
|---|---|---|---|
| Program upgrade authority | Replace the program | Offline keypair (devnet); Squads multisig, hardware wallets (mainnet) | Full loss. Rotate by transferring authority. |
| Admin key | Withdraw treasury, pause | Offline keypair; Squads on mainnet | Treasury loss; pause misuse (claims still work) |
| Keeper key | Pay fees for checkpoints. No authority in the program. | Fly.io secret | Loss of its SOL only |
| Helius API key | Use our RPC quota | Vercel env; browser use limited by Helius allowed-domains | Quota drained; fall back to public RPC |
| Vercel, Fly.io, GitHub tokens | Deploy | Each platform's secret store; GitHub Actions OIDC where possible | Malicious deploy of the web app |

### 4.2 Rules
- **Nothing secret in the repo.** `.gitignore` covers `*.json` keypairs outside `rulebook/`, `.env*`, `target/deploy/*-keypair.json`.
- **Scanning:** a `gitleaks` pre-commit hook, plus GitHub secret scanning with push protection.
- **Separate keys per environment** (local, devnet, mainnet). Never reuse a devnet key on mainnet.
- **Least privilege:** the keeper key has no program authority, and we hold no mint authority at all (USDC is Circle's devnet mint). The web app has no server-side secrets.
- **People and AI:** private keys and seed phrases are never pasted into chats, issues or AI tools. Claude doesn't read, generate or store key material. Signing happens in wallets or on the CLI on your machine.
- **Rotation:** a short runbook per secret: how to rotate it and who does it. Rotate immediately on any suspected leak.

---

## 5. Application security

### 5.1 Web app
- **Signing UX:**
  - Every transaction is built in the app, simulated, then shown before signing: action, slot, amount, maximum cost, fee payer, cluster.
  - No blind `signMessage`.
  - A permanent "DEVNET" banner.
- **On-chain data is untrusted input.** Accounts are decoded only through the generated decoders, which check owner, size and discriminator. No `dangerouslySetInnerHTML`; text from the chain is rendered as text.
- **Headers:**
  - a strict Content Security Policy (scripts only from our domain; `connect-src` limited to our RPC and websocket hosts);
  - `frame-ancestors 'none'`;
  - HSTS.
- **Framework patches:** stay on a patched Next.js and React release. Both had critical server-side issues in 2025, including the React Server Components remote-code-execution bug. Use no server actions or API routes: the app is client-side only.
- **Wrong data from a malicious RPC** is caught at signing: the wallet's simulation runs against its own RPC.

### 5.2 Devnet funds (no in-app faucet)
- There is no PriceLand faucet, mint authority or rate limiter. Players get Circle's devnet USDC (`4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`) from faucet.circle.com (Solana Devnet) and SOL from faucet.solana.com; the app only links to them.
- `Config.usdc_mint` pins the mint; the app reads it from Config and never trusts a mint from the URL or the RPC beyond that.
- A missing USDC associated token account is created in the player's own transaction with the idempotent ATA instruction (payer = the player), shown in the review dialog before signing.

### 5.3 Keeper
- Holds only the fee-payer key. Simulates before sending. Has no inbound endpoints except a read-only `/health`.
- An alert when the last checkpoint is more than 30 s old, or when the keeper wallet holds less than 1 SOL.
- Talks to a trusted RPC (Helius), not a random public one.

### 5.4 Supply chain
- Installs only from the lockfile (`pnpm install --frozen-lockfile`, `cargo build --locked`).
- **Upgrade to pnpm 10** (decision 5). Then:
  - dependency install scripts are blocked by default; only listed packages may run them (`onlyBuiltDependencies`);
  - `minimumReleaseAge` makes new package versions wait a few days before install, which blocks fresh malicious releases like the 2025 npm worm attacks.
- Renovate for updates, grouped weekly and reviewed. `pnpm audit` and `cargo audit` run in CI.
- Few dependencies overall; the engine has none at runtime.

---

## 6. Incident response
1. **Detect:** keeper alerts, invariant monitors (a script compares escrow balance with the sum of liabilities every minute), player reports.
2. **Contain:** pause bids, locks and checkpoints (if decision 3 is approved). Claims and refunds stay open. Rotate the affected secret.
3. **Fix:** a patch with a new negative test, reviewed, then an upgrade through the upgrade authority.
4. **Tell players:** a status note in the app and the project's social channels.

---

## 7. Decisions (approved 2026-11-28)

All five are now written into the technical architecture, engine, rulebook, tech stack and design docs.

1. **`Player` account plus explicit period opening, replacing `init_if_needed` and `Refund`** (section 3.2). Changes the technical architecture doc.
2. **`max_cost` on `user_lock`** (section 3.5). Adds one argument; no rule change.
3. **Pause switch** for bids, locks and checkpoints only, with claims and refunds always open (section 3.6). Time during a pause falls under the gap cap and goes to the event pool. This adds one line to the design spec (section 5.2).
4. ~~Cloudflare Turnstile on the faucet~~ (section 5.2). Superseded 2026-11-29: the in-app faucet was removed in favour of Circle's devnet USDC.
5. **Upgrade pnpm 9 → 10** for blocked install scripts and `minimumReleaseAge` (section 5.4).
