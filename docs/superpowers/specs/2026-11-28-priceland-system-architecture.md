# PriceLand system architecture

- **Date:** 2026-11-28
- **Status:** Approved 2026-11-28
- **Part of:** [architecture index](2026-11-28-priceland-architecture.md). The rules are in the approved [design spec](2026-11-28-priceland-design.md).
- **Covers:** the parts of the system, what each one is trusted for, how they talk to each other, and how the Hyperliquid core reuses them.

---

## 1. Shape of the system (Solana hackathon build)

```mermaid
flowchart LR
  subgraph Offchain["Off-chain (ours)"]
    WEB["Web app<br/>Next.js on Vercel"]
    KEEP["Keeper<br/>Node service on Fly.io"]
  end
  subgraph Shared["Shared rulebook (no chain)"]
    ENGINE["@priceland/engine<br/>TypeScript, pure"]
    VEC["Test vectors<br/>JSON"]
  end
  subgraph Solana["Solana devnet"]
    PROG["priceland program<br/>Anchor"]
    CL["Chainlink BTC/USD feed<br/>6PxBx93…kFJe"]
    USDC["Circle devnet USDC mint<br/>4zMMC9s…ncDU"]
  end
  CLNODES["Chainlink nodes"] -- "new round every ~3 s" --> CL
  KEEP -- "watch feed" --> CL
  KEEP -- "public_checkpoint tx" --> PROG
  PROG -- "reads" --> CL
  WEB -- "bid / lock / claim (wallet-signed)" --> PROG
  WEB -- "read accounts + websocket" --> PROG
  CFAUCET["faucet.circle.com<br/>(Circle, Solana Devnet)"] -- "players get USDC" --> USDC
  ENGINE -. "imported by" .-> WEB
  ENGINE -. "imported by" .-> KEEP
  VEC -. "replayed against" .-> ENGINE
  VEC -. "replayed against" .-> PROG
```

## 2. Who does what

| Part | Job | Trusted for |
|---|---|---|
| **Program** (on-chain) | Holds all money and enforces every rule. It is the only thing that decides outcomes. | Everything |
| **Chainlink feed** | BTC/USD price, pushed by Chainlink's nodes | The price |
| **Keeper** | Calls `public_checkpoint` after each new oracle round. Anyone can run one. | Nothing. A missing or bad keeper only delays crediting, which the 60 s gap cap bounds. It cannot choose a price. |
| **Web app** | Shows the grid, sends wallet-signed transactions, and ticks rent on screen | Nothing. The display can be wrong, but the money can't. |
| **Circle's devnet faucet** (not ours) | Hands out Circle's devnet USDC; the web app links to it (and to faucet.solana.com for SOL) | Nothing. Devnet only. |
| **Engine** | The executable copy of the rulebook. Off-chain only. | It defines the expected results that the program is tested against. |

## 3. Main flows

1. **Bid or lock.**
   - The player picks a cell in the web app.
   - The app uses the engine to show the minimum bid or the lock cost.
   - The wallet signs, and the program checks the rule and moves USDC into escrow.
2. **Checkpoint.**
   - Chainlink posts a new round.
   - The keeper sees it and sends `public_checkpoint`.
   - The program reads the feed itself and credits the elapsed time to the previous band.
3. **Claim.** After a period ends and a checkpoint covers its end, the owner claims rent from escrow.
4. **Refund.** An outbid player's USDC goes to their refund balance, which they withdraw whenever they like.

## 4. Design choices at this level

- **No backend database and no indexer.** Everything the web app shows is read from program accounts, so no off-chain state can disagree with the chain.
- **Nothing off-chain is trusted with money or the price.** Losing the keeper or the web app stops convenience, not correctness.
- **The engine is shared code.** The web app, the keeper and the tests all use the same rule implementation, so the UI never shows a number the program would reject.

## 5. How the Hyperliquid core reuses this

| Piece | Reused as-is | New for HyperEVM |
|---|---|---|
| Rulebook, vectors, engine | ✓ | `params/hyperevm.json` |
| Contract | — | One Solidity contract with the same state and actions. The oracle adapter reads precompile `0x…0807`, and time is `block.timestamp`. |
| Tests | Same vectors | Foundry harness: `vm.parseJson` the vectors, mock the precompile with `vm.mockCall` |
| Keeper | Same service | EVM mode: no oracle account to watch, just a call to `checkpoint()` every ~3 s |
| Web app | Same app | A chain switch, with viem/wagmi for EVM wallets |

## 6. Decisions (approved 2026-11-28)

None at this level. The choices that need approval are in the [technical architecture](2026-11-28-priceland-technical-architecture.md), [engine](2026-11-28-priceland-engine-architecture.md) and [tech stack](2026-11-28-priceland-tech-stack.md) docs.
