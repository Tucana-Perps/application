# @priceland/keeper

Calls PriceLand's permissionless `public_checkpoint` after every new Chainlink BTC/USD round
(about every 3 s on devnet) and `public_open_period` for every period within `OPEN_AHEAD`.
It holds only a fee-payer key and has no authority in the program. Rules: `rulebook/CONTRACT.md`;
design: `docs/superpowers/specs/2026-11-28-priceland-technical-architecture.md` section 2.

- **Feed:** websocket `accountNotifications` on `6PxBx93S8x3tno1TsFZwT5VqP8drrRCbCXygEXYNkFJe`,
  polling `getAccountInfo` while the socket is down or silent. Each update is owner-checked
  (`HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny`), decoded, checked for 8 decimals and deduped by timestamp.
- **Planner:** credited interval (first `maxGapSecs`, split at period boundaries), Period and Slot PDAs,
  periods to open. Band and period math are local copies until `@priceland/engine` ships.
- **Sender:** `DryRunSender` (default) logs the instruction and accounts. `ProgramSender` simulates first,
  adds a small priority fee, retries with a fresh blockhash and ignores `OracleNotNewer` (6022).
  It needs the Codama-generated client, so `MODE=send` refuses to start until that exists.
- **Health:** read-only `GET /health` → `{lastCheckpointAgeSecs, lastRoundTime, lastPrice, walletSol, mode, warnings}`.
  Logs `ALERT` when the last checkpoint is older than 30 s or the wallet holds less than 1 SOL.

## Run locally

```sh
pnpm install
pnpm --filter @priceland/keeper test
MODE=dry-run pnpm --filter @priceland/keeper start     # builds, then connects to devnet
curl localhost:8080/health
```

Configuration is environment only; see `.env.example`. `start` also reads `services/keeper/.env` if present
(gitignored). Set `RPC_URL` to a trusted RPC (Helius) for anything beyond a local try-out.

## Deploy to Fly.io

From the repository root (the image needs the workspace lockfile and `rulebook/params`):

```sh
fly apps create priceland-keeper            # or your own name; update `app` in fly.toml
fly secrets set --config services/keeper/fly.toml \
  RPC_URL='https://devnet.helius-rpc.com/?api-key=...' \
  PRICELAND_PROGRAM_ID='<program id>'
# Run this yourself; it reads the key file locally. Never paste keys into chats or issues.
fly secrets set --config services/keeper/fly.toml KEEPER_KEYPAIR="$(cat ~/keys/keeper-devnet.json)"
fly deploy . --config services/keeper/fly.toml \
  --dockerfile services/keeper/Dockerfile --ignorefile services/keeper/Dockerfile.dockerignore --ha=false
fly scale count 1 --config services/keeper/fly.toml   # exactly one machine
```

Switch `MODE` to `send` in `fly.toml` (or `fly secrets set MODE=send`) once the program client is wired in.
Keep about 5 devnet SOL in the keeper wallet (about 0.15 SOL a day).

## Run a second keeper

The program accepts checkpoints from anyone, and a second independent keeper limits how long one
operator could delay checkpoints (security doc 3.3). To run one:

1. Create your own devnet fee-payer key with `solana-keygen new -o ~/keys/my-keeper.json` and fund it.
2. Use your own RPC endpoint, so an outage of ours does not stop yours.
3. Run it as above (locally, any VM, or your own Fly app) with `MODE=send`, `PRICELAND_PROGRAM_ID` and `KEEPER_KEYPAIR`.

Two keepers racing for the same round is harmless: the loser's transaction fails simulation with
`OracleNotNewer`, which the keeper ignores, so it costs nothing. The same holds for `PeriodAlreadyOpen`.
