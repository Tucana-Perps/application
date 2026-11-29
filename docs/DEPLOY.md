# Deploying PriceLand to Solana devnet

This runbook is for the project owner. It takes you from a clean checkout to a working devnet
deployment: the program, the demo USDC mint, the one-time `admin_initialize`, the keeper on Fly.io
and the web app on Vercel. Every command runs on your machine, with your keys. Nothing here asks
you to paste a private key anywhere (security doc 4.2).

The on-chain tools live in `scripts/deploy/`, with their code in `packages/ops`. They all work the
same way:

- **Devnet only.** Each tool reads the RPC's genesis hash and refuses anything other than devnet,
  unless you pass `--cluster` explicitly (for example `--cluster localnet`). Mainnet is always refused.
- **They simulate first.** Without `--yes` a tool prints its plan, simulates the transaction with
  signatures verified, and sends nothing. With `--yes` it simulates again and then sends.
  `--dry-run` never sends, even when `--yes` is also given.
- **Keys are read from file paths only.** The tools never print or log key bytes, and they refuse
  any keypair file inside the repository.
- `--help` on any tool lists its flags.

| Tool | What it does |
|---|---|
| `scripts/deploy/ath-seed.sh` | Fetches Hyperliquid's daily BTC candles and computes `ath_band_seed`. Writes `rulebook/params/ath-seed.devnet.json` only with `--write --signed-off-by`. |
| `scripts/deploy/create-mint.sh` | Creates the 6-decimal demo USDC mint, with the faucet key as mint authority and no freeze authority. Prints the env lines for Vercel. |
| `scripts/deploy/initialize.sh` | Runs `admin_initialize` through the generated client. The signer must be the upgrade authority, and the tool uses the signed-off seed file. It is a no-op if Config already matches. |
| `scripts/deploy/open-periods.sh` | Opens every period that `public_open_period` accepts right now, so you can warm up before the keeper runs. Anyone can call it. It is a no-op once those periods are open. |
| `scripts/deploy/local-e2e.sh` | Rehearses all of the above against a local `solana-test-validator`, using throwaway keys. |

---

## 0. Before you start

- **Review gate (security doc 3.8).** Every item in security doc section 3 is ticked, every
  negative test passes (`cargo test --locked --manifest-path tests/solana-vectors/Cargo.toml`), and
  an internal `/code-review` has been run.
- **Toolchain.** You need Solana CLI 3.1.10, Anchor 1.1.2, Node 22, pnpm 10, the Fly CLI (`fly`)
  and the Vercel CLI (`vercel`):

  ```sh
  export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.avm/bin:$PATH"
  solana --version && anchor --version && node --version && pnpm --version
  pnpm install --frozen-lockfile
  ```

- **Local rehearsal (recommended).** It runs the whole on-chain flow against a local validator in
  about a minute. It never contacts a public cluster.

  ```sh
  anchor build
  scripts/deploy/local-e2e.sh        # ends with "all 20 checks passed"
  ```

## 1. Create the keys (offline)

Create four keypairs on your own machine, in a directory outside the repository. Security doc 4.1
lists where each one ends up.

```sh
mkdir -m 700 -p ~/keys/priceland-devnet && cd ~/keys/priceland-devnet
solana-keygen new -o program.json                 # the program id (needed for the first deploy only)
solana-keygen new -o upgrade-authority.json       # upgrade authority = admin; write its seed phrase down on paper
solana-keygen new -o keeper.json                  # keeper fee payer; has no authority in the program
solana-keygen new -o faucet-mint-authority.json   # demo USDC mint authority (the faucet key)
chmod 600 *.json
for k in program upgrade-authority keeper faucet-mint-authority; do printf '%-22s %s\n' "$k" "$(solana-keygen pubkey $k.json)"; done
cd -
```

| Key | Can do | Lives in (security doc 4.1) |
|---|---|---|
| `program.json` | Sets the program address at the first deploy. Not needed afterwards. | Offline. Delete the copy in `target/deploy/` after deploying. |
| `upgrade-authority.json` | Upgrades the program. It is also `Config.admin`: it can withdraw the treasury and pause. | Offline, on your machine only. It is used for deploys, `initialize`, and admin actions. |
| `keeper.json` | Pays fees for checkpoints and opening periods. It has no authority in the program. | A Fly.io secret (`KEEPER_KEYPAIR`). |
| `faucet-mint-authority.json` | Mints demo USDC. It also pays the faucet's fees and the rent for new token accounts. | Vercel server-side env (`FAUCET_MINT_AUTHORITY`), used by the faucet route only. |

`admin_initialize` records its signer as `Config.admin`, and that signer must be the upgrade
authority. So on devnet the admin key and the upgrade authority are the same key. Never reuse any
of these keys for mainnet (security doc 4.2).

Load the deploy env for the commands below:

```sh
cp scripts/deploy/.env.example ~/keys/priceland-devnet/deploy.env   # edit it if your paths differ
set -a; . ~/keys/priceland-devnet/deploy.env; set +a
```

## 2. Fund the keys with devnet SOL

Use https://faucet.solana.com. Signing in with GitHub raises the limits. `solana airdrop 2 <pubkey> -u devnet`
also works, but it is rate limited.

| Key | Amount | Why |
|---|---|---|
| upgrade authority | about 8 SOL | The program account rent is about 3.4 SOL for the 483 KB `.so`. A deploy or upgrade also needs a temporary buffer of the same size (refunded), plus fees. |
| keeper | about 5 SOL | About 0.15 SOL a day, plus 0.0014 SOL of rent for each period opened (services/keeper/README.md). |
| faucet mint authority | about 1 SOL | 0.0015 SOL of mint rent, plus about 0.002 SOL of token-account rent for each new faucet user. |

```sh
solana balance -u devnet "$(solana-keygen pubkey "$UPGRADE_AUTHORITY_KEYPAIR")"
```

## 3. Set the program id, build, and commit

```sh
mkdir -p target/deploy
cp ~/keys/priceland-devnet/program.json target/deploy/priceland-keypair.json   # gitignored
anchor keys sync          # rewrites declare_id! and Anchor.toml [programs.*] to your program id
anchor build
pnpm --filter @priceland/client-solana gen     # the client embeds the program id; CI checks it for drift
cargo test --locked --manifest-path tests/solana-vectors/Cargo.toml
git diff --stat           # expect: programs/priceland/src/lib.rs, Anchor.toml, packages/client-solana/{idl.json,src/generated/**}
git add -A programs Anchor.toml packages/client-solana && git commit -m "Set devnet program id"
```

Check that nothing secret was staged. `gitleaks git --staged` (from `scripts/setup-hooks.sh`)
runs on commit. Never `git add -f` anything under `target/`.

## 4. Deploy the program to devnet

```sh
PROGRAM_ID="$(solana-keygen pubkey ~/keys/priceland-devnet/program.json)"
solana program deploy target/deploy/priceland.so -u devnet \
  --program-id ~/keys/priceland-devnet/program.json \
  --upgrade-authority "$UPGRADE_AUTHORITY_KEYPAIR" \
  --keypair "$UPGRADE_AUTHORITY_KEYPAIR"
```

Then verify the program id:

```sh
solana program show "$PROGRAM_ID" -u devnet -k "$UPGRADE_AUTHORITY_KEYPAIR"
#   Program Id: <PROGRAM_ID>          must equal declare_id! in programs/priceland/src/lib.rs
#   Authority:  <upgrade authority>   must equal: solana-keygen pubkey "$UPGRADE_AUTHORITY_KEYPAIR"
grep -n 'declare_id' programs/priceland/src/lib.rs
grep -n 'priceland =' Anchor.toml
export PRICELAND_PROGRAM_ID="$PROGRAM_ID"      # and set it in deploy.env
rm target/deploy/priceland-keypair.json        # the program key is not needed again; the offline copy stays in ~/keys
```

To ship a later build, run the same `solana program deploy` command with `--program-id "$PROGRAM_ID"`.
That is an upgrade, so it needs only the upgrade authority. If the new `.so` is larger, run
`solana program extend` first.

## 5. Create the demo USDC mint

```sh
scripts/deploy/create-mint.sh          # prints the plan and simulates
scripts/deploy/create-mint.sh --yes    # creates the mint and prints DEMO_USDC_MINT / NEXT_PUBLIC_DEMO_USDC_MINT
export DEMO_USDC_MINT=<printed mint>   # and set it in deploy.env
```

The mint has 6 decimals and no freeze authority. Its mint authority is the faucet key.

## 6. ATH seed: compute it and sign it off

```sh
scripts/deploy/ath-seed.sh             # read-only: prints the sign-off summary, writes nothing
```

The summary shows the highest daily high on Hyperliquid (`candleSnapshot`, BTC, `1d`, field `h`)
and its date. It also shows the price in 1e-8 USD, `athBandSeed = band(price)`, and the band edges
`lower(band)` and `lower(band + 1)`. Check the max high against another source. If it is right,
record it:

```sh
scripts/deploy/ath-seed.sh --write --signed-off-by "<your name>"
git add rulebook/params/ath-seed.devnet.json && git commit -m "Sign off devnet ATH seed"
```

This file is the published seed (design spec 6). `initialize.sh` refuses the file if the sign-off
is missing or if any value is inconsistent with the band params. Run on 2026-11-29, the tool
reported a max high of 126297.0 USD on 2025-10-06, price 12629700000000, and **athBandSeed 4841**
(band $126,290.03 to $126,416.32). Re-run it yourself on deploy day.

## 7. Initialize (one time, permanent)

```sh
scripts/deploy/initialize.sh           # checks, simulates and prints the full plan; sends nothing
scripts/deploy/initialize.sh --yes     # sends admin_initialize and then verifies Config
```

Before sending, the tool checks five things:

- the cluster is devnet;
- the signer is the program's upgrade authority;
- the mint exists, belongs to SPL Token and has 6 decimals;
- the seed file is signed off and consistent with the band params;
- Config does not exist yet.

After sending, it reads Config back and compares the admin, mint, oracle feed, rulebook version,
params and `athBand` with the plan. The mint, params, oracle feed and ATH seed can never change
afterwards (security doc 3.6). Re-running the tool later is safe: it reports "Nothing to do" when
Config matches.

## 8. Warm up: open periods

```sh
scripts/deploy/open-periods.sh         # lists the openable periods (current .. current+24) and simulates
scripts/deploy/open-periods.sh --yes   # opens them, 6 per transaction (DEPLOY_PAYER_KEYPAIR pays the rent)
```

The keeper opens periods ahead of time once it runs, so this step only covers the gap until then.

## 9. Deploy the keeper to Fly.io

Run these from the repository root (services/keeper/README.md has the details):

```sh
fly apps create priceland-keeper       # or your own name; update `app` in services/keeper/fly.toml
fly secrets set --config services/keeper/fly.toml \
  RPC_URL='https://devnet.helius-rpc.com/?api-key=...' \
  PRICELAND_PROGRAM_ID="$PRICELAND_PROGRAM_ID"
fly secrets set --config services/keeper/fly.toml KEEPER_KEYPAIR="$(cat ~/keys/priceland-devnet/keeper.json)"
# set MODE = "send" under [env] in services/keeper/fly.toml (or: fly secrets set MODE=send), then:
fly deploy . --config services/keeper/fly.toml \
  --dockerfile services/keeper/Dockerfile --ignorefile services/keeper/Dockerfile.dockerignore --ha=false
fly scale count 1 --config services/keeper/fly.toml
fly logs --config services/keeper/fly.toml     # expect checkpoints after each Chainlink round
```

The keeper's program sender is wired to `@priceland/client-solana` (it opens periods and sends
checkpoints). In `MODE=send` it refuses to start until the program's Config account exists, so run
it only after step 7 (`initialize.sh --yes`). Try `MODE=dry-run` locally first against the deployed
program id to confirm it reads Config and plans the right accounts.

## 10. Deploy the web app to Vercel

Create a Vercel project from this repository with **Root Directory `apps/web`** (framework:
Next.js). Then set the following variables for Production, and for Preview if you use it:

| Variable | Value | Secret? |
|---|---|---|
| `NEXT_PUBLIC_DATA_SOURCE` | `chain` | no |
| `NEXT_PUBLIC_RPC_URL` | Helius devnet URL. Set allowed domains in Helius to your Vercel domain. | public by design |
| `NEXT_PUBLIC_RPC_WS_URL` | optional (it is derived from the RPC URL) | public |
| `NEXT_PUBLIC_PROGRAM_ID` | `$PRICELAND_PROGRAM_ID` | no |
| `NEXT_PUBLIC_DEMO_USDC_MINT` | the mint from step 5 | no |
| `DEMO_USDC_MINT` | the same mint | no |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Cloudflare Turnstile site key | no |
| `FAUCET_RPC_URL` | a devnet RPC for the faucet (defaults to `NEXT_PUBLIC_RPC_URL`) | yes if it carries a key |
| `FAUCET_MINT_AUTHORITY` | contents of `faucet-mint-authority.json` | **yes, mark it Sensitive** |
| `TURNSTILE_SECRET_KEY` | Turnstile secret | **yes** |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Upstash Redis for faucet rate limits | **yes** |

Pipe the secrets in from files so they never pass through your clipboard or a chat:

```sh
cd apps/web && vercel link
vercel env add FAUCET_MINT_AUTHORITY production --sensitive < ~/keys/priceland-devnet/faucet-mint-authority.json
printf %s "$DEMO_USDC_MINT" | vercel env add DEMO_USDC_MINT production
printf %s "$DEMO_USDC_MINT" | vercel env add NEXT_PUBLIC_DEMO_USDC_MINT production
printf %s "$PRICELAND_PROGRAM_ID" | vercel env add NEXT_PUBLIC_PROGRAM_ID production
vercel deploy --prod
cd -
```

## 11. Smoke test checklist

- [ ] `solana program show $PRICELAND_PROGRAM_ID -u devnet` shows your upgrade authority.
- [ ] `scripts/deploy/initialize.sh` (no flags) reports "Already initialized … Nothing to do".
- [ ] `scripts/deploy/open-periods.sh` (no flags) shows only the newest period or two still to open.
      That means the keeper is opening periods.
- [ ] The keeper's `/health` returns OK (`curl https://<app>.fly.dev/health`), its logs show
      checkpoints, and Config `lastObs` advances (run `initialize.sh` again to print it).
- [ ] The web app shows the DEVNET banner, the live BTC price, and the land grid with frontier
      bands above band 4841 (or whatever seed you signed off).
- [ ] The faucet sends demo USDC to a fresh wallet after the Turnstile check, and a second request
      straight away is rate limited.
- [ ] Place a minimum bid (1 USDC) on a future slot. The wallet shows the simulated transaction
      before you sign: action, slot, amount, max cost, fee payer and cluster.
- [ ] The keeper wallet holds more than 1 SOL. The faucet key has some SOL left.
- [ ] `gitleaks git --redact .` is clean, and no `*.json` keypair is tracked:
      `git ls-files | grep -i keypair` prints nothing.

## 12. Rolling keys

Rotate a key immediately if you suspect it leaked (security doc 4.2).

| Key | How to rotate |
|---|---|
| Keeper fee payer | `solana-keygen new -o ~/keys/priceland-devnet/keeper-2.json`, fund it, `fly secrets set KEEPER_KEYPAIR="$(cat …/keeper-2.json)"` (which restarts the machine), then move the old key's SOL out with `solana transfer`. The program does not change, because the keeper has no authority. |
| Faucet mint authority | Create a new key, then run `spl-token authorize <mint> mint <new pubkey> --owner <old key> -u devnet` (install it with `cargo install spl-token-cli`) (or create a new mint with `create-mint.sh` if the old key is gone). Update `FAUCET_MINT_AUTHORITY` in Vercel and redeploy. **Config pins the mint forever**, so a new *mint* means a new program deployment and `initialize`. Moving the authority of the existing mint does not. |
| Upgrade authority (= admin) | `solana program set-upgrade-authority $PRICELAND_PROGRAM_ID --new-upgrade-authority <new pubkey> --upgrade-authority <old key> -u devnet` moves upgrade rights. `Config.admin` stays the old key, because Config is fixed at init. So rotating the admin itself needs a program upgrade that adds an admin-transfer instruction, or a fresh deployment. Keep this key offline. |
| Program keypair | Not needed after the first deploy, so there is nothing to rotate. Losing it is harmless. |
| Helius / Upstash / Turnstile / Vercel / Fly tokens | Rotate in each provider's dashboard, update the Vercel or Fly secret, and redeploy. |

For a full reset (for example after a mint-authority leak during judging), generate new program
and mint keys and repeat steps 3 to 10. Do not reuse the old Config.
