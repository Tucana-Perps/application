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
| pnpm | 10.x, for blocked install scripts and `minimumReleaseAge` (security doc 5.4) | 9.15.9 installed. Upgrade. |
| Rust (rustc / cargo) | stable ≥ 1.89 | 1.99.1 ✓ |
| Solana CLI (Agave) | 3.1.x, the pairing Anchor 1.1 is CI-tested with | Install |
| Anchor | 1.1.x, through `avm` | Install |
| Surfpool | latest | Install |
| Foundry | latest (HyperEVM, after the hackathon) | Later |

GLIBC 2.39 meets Anchor 1.1's requirement, so the prebuilt binaries work here.

## 2. Libraries by component

| Component | Libraries |
|---|---|
| **Engine** | None at runtime. Vitest and `fast-check` for tests. |
| **Solana program** | Anchor 1.1.x, `chainlink_solana` (latest compatible with Anchor 1.1), `anchor-spl` |
| **Program tests** | `litesvm` (Rust) |
| **Client codegen** | Codama: `@codama/nodes-from-anchor`, `@codama/renderers-js` |
| **Keeper** | `@solana/kit` v7 + plugins, the generated client, the engine |
| **Web app** | Next.js (App Router), React 19, TypeScript, Tailwind CSS v4, shadcn/ui, `@solana/kit` v7, `@solana/kit-plugin-wallet` (Wallet Standard: Phantom, Solflare, Backpack), `@solana/react` v7, TanStack Query, `lightweight-charts`, `@tanstack/react-virtual` if needed |
| **Faucet protection** | Upstash Redis client (rate limit), Cloudflare Turnstile (bot check) |
| **Security tooling** | `gitleaks` (pre-commit), `cargo audit`, `pnpm audit`, Renovate; Trident (fuzzing, before mainnet) |
| **E2E tests** | Playwright |
| **HyperEVM, later** | Solidity 0.8.x, Foundry, viem, wagmi |

## 3. Services and hosting

| Service | Used for | Plan | Account needed |
|---|---|---|---|
| Vercel | Web app and faucet API | Free | Yes |
| Fly.io | Keeper (one always-on machine) | Free or low-cost tier | Yes |
| Helius | Devnet RPC and websockets. The public devnet RPC is the fallback. | Free | Yes |
| Upstash | Faucet rate limit per wallet and per IP | Free | Yes |
| Cloudflare Turnstile | Bot check on the faucet | Free | Yes |
| GitHub + Actions | Repo and CI | Free | Yes (you likely have it) |
| Chainlink | BTC/USD devnet feed | Free, no account | No |

## 4. Why these choices

- **Anchor over Pinocchio:** faster to build in six days, and it generates an IDL that Codama turns into a typed client. Pinocchio's savings in compute and binary size don't matter for this game.
- **`@solana/kit` v7 and Wallet Standard:** the current Solana SDK. It replaces the older web3.js v1 and wallet-adapter libraries.
- **LiteSVM for vector replay:** it runs in-process and fast, and the test can set the clock and the oracle account directly.
- **Surfpool for integration:** it forks devnet, so the real Chainlink account is present.
- **No database:** everything is read from the chain (see the [system architecture](2026-11-28-priceland-system-architecture.md)).

## 5. Decisions (approved 2026-11-28)

1. **Anchor 1.1** for the program, not Pinocchio.
2. **Hosting and services:** Vercel, Fly.io, and the free tiers of Helius and Upstash.
