# PriceLand tech stack

- **Date:** 2026-11-28
- **Status:** Approved 2026-11-28
- **Part of:** [architecture index](2026-11-28-priceland-architecture.md)
- **Covers:** every tool, library and service the build uses, with versions and what still needs installing or signing up for. Pin exact versions in lockfiles on day one.

---

## 1. Toolchain

| Tool | Version | Status on this machine (Ubuntu 24.04, GLIBC 2.39) |
|---|---|---|
| Node.js | 22 LTS | 22.20.0 ✓ |
| pnpm | 10.x, for blocked install scripts and `minimumReleaseAge` (security doc 5.4) | 10.34.9, pinned in the root `package.json` (`packageManager`) |
| Rust (rustc / cargo) | stable ≥ 1.89 | 1.99.1 ✓ |
| Solana CLI (Agave) | 3.1.x, the pairing Anchor 1.1 is CI-tested with | 3.1.10, pinned in `Anchor.toml` and CI (checksum-verified) |
| Anchor | 1.1.x, through `avm` | 1.1.2, pinned in `Anchor.toml`, the program's `Cargo.toml` and CI |
| Surfpool | latest | Install |
| Foundry | latest (HyperEVM, after the hackathon) | Later |

GLIBC 2.39 meets Anchor 1.1's requirement, so the prebuilt binaries work here.

## 2. Libraries by component

| Component | Libraries |
|---|---|
| **Engine** | None at runtime. Vitest and `fast-check` for tests. |
| **Solana program** | `anchor-lang` 1.1.2 (with `event-cpi`) and `anchor-spl` 1.1.2. No `chainlink_solana`: version 2.0.8, the latest, needs the Solana 2.x crates, which Anchor 1.x does not allow, so the program decodes the feed account by hand, mirroring the crate's `read_feed_v2` (technical architecture 1.3). |
| **Program tests** | `litesvm` (Rust) |
| **Client codegen** | Codama: `@codama/nodes-from-anchor`, `@codama/renderers-js`, rendering `packages/client-solana` from the committed `idl.json` plus `idl-accounts.json` (the hand-created accounts Anchor leaves out of its IDL; technical architecture section 5). The client depends on `@solana/kit` 8.6.0. |
| **Keeper** | `@solana/kit` 8.6.0, `@solana/program-client-core` 8.6.0, the generated client and the engine (workspace packages, bundled into `dist/main.js` with rolldown); `litesvm` for tests |
| **Web app** | Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS v4, shadcn/ui on `radix-ui`, `@solana/kit` 8.6.0, `@solana/kit-plugin-wallet` 0.23 with `@solana/kit-plugin-rpc` and `@solana/kit-plugin-signer` (Wallet Standard: Phantom, Solflare, Backpack), `@solana/react` 8.6.0, `@solana-program/token`, TanStack Query, `lightweight-charts`, `@tanstack/react-virtual` if needed |
| **Devnet funds** | None of our own: Circle's devnet USDC (`4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`) from faucet.circle.com, and devnet SOL from faucet.solana.com. The web app links to both. |
| **Security tooling** | `gitleaks` (pre-commit), `cargo audit`, `pnpm audit`, Renovate; Trident (fuzzing, before mainnet) |
| **E2E tests** | Playwright |
| **HyperEVM, later** | Solidity 0.8.x, Foundry, viem, wagmi |

## 2a. Ready-made building blocks (what we don't build ourselves)

To save time, every common piece comes from an existing library. Only what is unique to PriceLand is custom.

| Need | Ready-made piece | What we still write |
|---|---|---|
| **Candlestick price chart** | TradingView `lightweight-charts` (Apache-2.0; keep its attribution logo on, as the licence requires) | Data feed: history from Hyperliquid's free `candleSnapshot` (1-minute candles); live ticks from the Chainlink devnet feed folded into the current candle. The chart is labelled "display only"; settlement uses Chainlink alone. Plus band lines drawn on the chart. |
| **Wallet connection** | `@solana/kit-plugin-wallet` + its React hooks (`useWallets`, `useConnect`, `useConnectedWallet`). Wallet Standard finds Phantom, Solflare and Backpack automatically. | One "Connect wallet" dialog: a shadcn `Dialog` listing the detected wallets. About one component. |
| **Program client** | Codama generates typed instructions, account decoders and PDA helpers from the Anchor IDL, plus `idl-accounts.json` for the hand-created accounts | Nothing: no hand-written serialisation |
| **Sending transactions** | `@solana/kit` plugin client: simulation, blockhash, confirmation | Error messages mapped from `rulebook/errors.json` |
| **Live account data** | `@solana/react` hooks + TanStack Query adapter; websocket subscriptions | Which accounts each screen watches |
| **UI components** | shadcn/ui: Dialog, Drawer (slot panel), Table, Tabs, Tooltip, Button, Input; `sonner` toasts | Layout and styling |
| **Big grid** | `@tanstack/react-virtual` (only if needed) | The land grid itself. No library fits a price × time land map, so it stays custom. |
| **Animations** | `motion` (Framer Motion): rent counter, new-bid flash, lock effect | Which moments get animated |
| **Number formatting** | `Intl.NumberFormat` | Shared format helpers for USDC, BTC price and percentages |
| **Devnet USDC and SOL** | Circle's devnet USDC and its faucet (faucet.circle.com, Solana Devnet); the Solana devnet faucet | Two links in the app, and an idempotent associated-token-account create prepended to a player's first transaction |
| **Explorer links** | Solana Explorer / Solscan URLs with `?cluster=devnet` | Link helper |
| **Chainlink read on-chain** | The account layout of `chainlink_solana`'s `read_feed_v2` (the crate itself is incompatible with Anchor 1.x); Chainlink's `solana-starter-kit` as the example | The checkpoint adapter, including a by-hand decoder tested against a real devnet snapshot |
| **Token handling on-chain** | `anchor-spl` (`transfer_checked`, token accounts) | Nothing extra |
| **Program tests** | LiteSVM, Surfpool | The vector-replay harness |
| **Keeper hosting** | Fly.io machine with a `Dockerfile` | The keeper loop (about 150 lines) |

**What stays custom:** the engine (the rules), the Anchor program, the land grid, the slot panel's bid and lock flow, and the keeper loop. That is the PriceLand-specific work.

## 3. Services and hosting

| Service | Used for | Plan | Account needed |
|---|---|---|---|
| Vercel | Web app (static and client-side; no API routes or server secrets) | Free | Yes |
| Fly.io (confirmed 2026-11-28) | Keeper: one always-on machine. Vercel can't run it, because its functions time out and its scheduled jobs run at most once a minute. | Pay as you go, about $2–5/month for the smallest machine. There is no free tier for new accounts. | Yes |
| Helius | Devnet RPC and websockets. The public devnet RPC is the fallback. | Free | Yes |
| Circle devnet faucet | Devnet USDC for players (faucet.circle.com, select Solana Devnet) | Free, no account | No |
| GitHub + Actions | Repo and CI | Free | Yes (you likely have it) |
| Chainlink | BTC/USD devnet feed | Free, no account | No |

## 4. Why these choices

- **Anchor over Pinocchio:** faster to build in six days, and it generates an IDL that Codama turns into a typed client. Pinocchio's savings in compute and binary size don't matter for this game.
- **`@solana/kit` 8 (8.6.0) and Wallet Standard:** the current Solana SDK. It replaces the older web3.js v1 and wallet-adapter libraries. Version 8 rather than 7, because the maintained wallet plugin (`@solana/kit-plugin-wallet`) and Codama's JS renderer both need kit 8.
- **LiteSVM for vector replay:** it runs in-process and fast, and the test can set the clock and the oracle account directly.
- **Surfpool for integration:** it forks devnet, so the real Chainlink account is present.
- **No database:** everything is read from the chain (see the [system architecture](2026-11-28-priceland-system-architecture.md)).

## 5. Decisions (approved 2026-11-28)

1. **Anchor 1.1** for the program, not Pinocchio.
2. **Hosting and services:** Vercel, Fly.io (low-cost, confirmed 2026-11-28), and the free tier of Helius. (Upstash and Turnstile were dropped with the in-app faucet: players use Circle's devnet USDC.)
