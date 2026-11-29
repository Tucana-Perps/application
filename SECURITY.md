# Security policy

PriceLand is a hackathon build by Tucana (Perps). It runs on **Solana devnet only**: the USDC it uses is a demo token with no value, and no mainnet deployment exists yet.

## Reporting a vulnerability

Please report privately. **Do not open a public issue, pull request or discussion** for a security problem.

1. Go to the repository's [Security tab and choose "Report a vulnerability"](https://github.com/Tucana-Perps/application/security/advisories/new). This opens a private advisory that only the maintainers can see.
2. Include:
   - the component and commit or deployment you tested;
   - steps to reproduce, or a failing test or vector if you can;
   - what an attacker gains (for example: funds leave escrow, rent paid to the wrong owner, an auction won against the rules, the demo taken down).
3. **Never include private keys, seed phrases or API tokens** in a report, not even devnet ones. If you found a leaked secret, tell us where it is and we will rotate it.

We aim to acknowledge a report within 3 days and to agree a fix and disclosure date with you. We credit reporters in the advisory unless you ask us not to.

## Scope

| In scope | Examples |
|---|---|
| **On-chain program** (`programs/priceland`) | Account validation, PDA seeds, signer checks, oracle checks, arithmetic and rounding, admin powers beyond those listed in the security doc, anything that moves or locks escrowed USDC |
| **Engine** (`packages/engine`) and **rulebook** (`rulebook/`) | A rule that differs from the [design spec](docs/superpowers/specs/2026-11-28-priceland-design.md), rounding that favours the user, a missing invariant check |
| **Web app** (`apps/web`) | Transactions that sign something other than what is shown, XSS from on-chain data, CSP or header gaps, a USDC mint other than `Config.usdc_mint` being used |
| **Keeper** (`services/keeper`) | Key exposure, unsafe RPC trust, anything that lets a third party make it send harmful transactions |
| **CI and repository** (`.github/`, `scripts/`) | Workflow injection, secrets exposed to untrusted code, supply chain weaknesses |

**Out of scope:** findings that need a stolen maintainer key or a compromised wallet; volumetric denial of service against devnet RPCs or our hosting; bugs in third-party services (Solana, Chainlink, Helius, Vercel, Fly.io) unless our integration makes them worse; social engineering; the last-second bid and the race to lock, which are accepted parts of the rules (design spec 4.2, 4.3).

The threat model, trust boundaries and the list of admin powers are in the [security doc](docs/superpowers/specs/2026-11-28-priceland-security.md).

## Testing rules

- Test against devnet or a local validator (LiteSVM, Surfpool), never against other players' accounts beyond what the public rules allow.
- Do not disrupt the shared devnet demo, especially during judging.
- Use only your own wallets, funded from the public devnet faucets (faucet.circle.com for USDC, faucet.solana.com for SOL).

## Bug bounty

There is **no bug bounty yet**. One is planned, together with an external audit, before any mainnet launch (security doc section 3.8).
