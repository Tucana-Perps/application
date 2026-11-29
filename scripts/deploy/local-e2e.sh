#!/usr/bin/env bash
# Local rehearsal of the devnet setup (docs/DEPLOY.md) against solana-test-validator.
# Nothing is sent to any public cluster: every command targets 127.0.0.1.
#
#   anchor build && scripts/deploy/local-e2e.sh
#
# It creates throwaway keypairs in a fresh temp directory outside the repo (deleted at the end
# unless KEEP_WORK=1), loads target/deploy/priceland.so at the program id from Anchor.toml with
# the throwaway upgrade authority, upgrades it once with `solana program deploy` (the same command
# the devnet deploy uses), then runs ath-seed (offline fixture), create-mint (a local stand-in for
# Circle's devnet USDC, which does not exist on a localnet), initialize and open-periods, including
# dry runs, re-runs and the refusals.
#
# Env: LOCAL_RPC_PORT (default 18899; the websocket is the next port), KEEP_WORK=1 (keeps the
# temp dir, including transcript.log with every tool's output).
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
deploy="$root/scripts/deploy"
port="${LOCAL_RPC_PORT:-18899}"
url="http://127.0.0.1:$port"

export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.avm/bin:$PATH"
for bin in solana solana-keygen solana-test-validator node; do
  command -v "$bin" > /dev/null || { echo "missing $bin on PATH" >&2; exit 1; }
done

so="$root/target/deploy/priceland.so"
[ -f "$so" ] || { echo "missing $so: run 'anchor build' first" >&2; exit 1; }
program_id="$(sed -n '/^\[programs\.localnet\]/,/^\[/s/^priceland *= *"\([^"]*\)".*/\1/p' "$root/Anchor.toml")"
[ -n "$program_id" ] || { echo "no [programs.localnet] priceland in Anchor.toml" >&2; exit 1; }

work="$(mktemp -d "${TMPDIR:-/tmp}/priceland-local-e2e.XXXXXX")"
case "$work/" in
  "$root"/*) echo "temp dir $work is inside the repo; set TMPDIR elsewhere" >&2; exit 1 ;;
esac
keys="$work/keys"
mkdir -m 700 "$keys"
validator_pid=""

cleanup() {
  if [ -n "$validator_pid" ]; then kill "$validator_pid" 2> /dev/null || true; wait "$validator_pid" 2> /dev/null || true; fi
  if [ "${KEEP_WORK:-0}" = "1" ]; then echo "kept $work"; else rm -rf "$work"; fi
}
trap cleanup EXIT

pass=0
step() { printf '\n\033[1m--- %s\033[0m\n' "$*"; }
ok() { pass=$((pass + 1)); printf '\033[32mPASS\033[0m %s\n' "$*"; }
die() { printf '\033[31mFAIL\033[0m %s\n' "$*" >&2; exit 1; }

# Runs a command that must succeed and whose output must match a pattern.
expect_ok() {
  local pattern="$1" name="$2"; shift 2
  local out
  if ! out="$("$@" 2>&1)"; then printf '%s\n' "$out"; die "$name (exit code)"; fi
  printf '%s\n' "$out" > "$work/last.log"
  printf '\n### %s\n%s\n' "$name" "$out" >> "$work/transcript.log"
  grep -Eq -- "$pattern" <<< "$out" || { printf '%s\n' "$out"; die "$name (no match for /$pattern/)"; }
  ok "$name"
}

# Runs a command that must fail with an error matching a pattern.
expect_fail() {
  local pattern="$1" name="$2"; shift 2
  local out
  if out="$("$@" 2>&1)"; then printf '%s\n' "$out"; die "$name (should have failed)"; fi
  printf '\n### %s (expected failure)\n%s\n' "$name" "$out" >> "$work/transcript.log"
  grep -Eq -- "$pattern" <<< "$out" || { printf '%s\n' "$out"; die "$name (wrong error, wanted /$pattern/)"; }
  ok "$name"
}

step "throwaway keypairs in $keys"
for k in upgrade-authority test-mint-authority payer; do
  solana-keygen new --no-bip39-passphrase --silent --force -o "$keys/$k.json" > /dev/null
  chmod 600 "$keys/$k.json"
done
authority="$(solana-keygen pubkey "$keys/upgrade-authority.json")"

step "solana-test-validator on $url with $program_id (upgrade authority $authority)"
solana-test-validator \
  --ledger "$work/ledger" --reset --quiet \
  --bind-address 127.0.0.1 --rpc-port "$port" --faucet-port "$((port + 2))" \
  --gossip-port "$((port + 3))" --dynamic-port-range "$((port + 10))-$((port + 60))" \
  --upgradeable-program "$program_id" "$so" "$keys/upgrade-authority.json" \
  > "$work/validator.log" 2>&1 &
validator_pid=$!
for _ in $(seq 1 90); do
  if solana -u "$url" cluster-version > /dev/null 2>&1; then break; fi
  kill -0 "$validator_pid" 2> /dev/null || { cat "$work/validator.log"; die "validator exited"; }
  sleep 1
done
solana -u "$url" cluster-version > /dev/null 2>&1 || die "validator did not start"
ok "validator up"

for k in upgrade-authority test-mint-authority payer; do
  solana -u "$url" airdrop 100 "$(solana-keygen pubkey "$keys/$k.json")" > /dev/null
done
ok "funded local keys"

export SOLANA_RPC_URL="$url"
export UPGRADE_AUTHORITY_KEYPAIR="$keys/upgrade-authority.json"
export TEST_MINT_AUTHORITY_KEYPAIR="$keys/test-mint-authority.json"
export DEPLOY_PAYER_KEYPAIR="$keys/payer.json"
export PRICELAND_PROGRAM_ID="$program_id"
L=(--url "$url" --cluster localnet)

step "program deploy (upgrade in place, as on devnet)"
expect_ok "Authority: $authority" "program show: upgrade authority" solana -u "$url" -k "$keys/payer.json" program show "$program_id"
expect_ok "Signature|Program Id" "solana program deploy (upgrade)" \
  solana -u "$url" program deploy "$so" --program-id "$program_id" \
  --upgrade-authority "$keys/upgrade-authority.json" --keypair "$keys/upgrade-authority.json"
sleep 2 # the upgraded program becomes usable from the next slot

step "ATH seed (offline fixture; the real run fetches Hyperliquid)"
node -e '
const day = (d, h) => { const t = Date.parse(d); return { t, T: t + 86399999, s: "BTC", i: "1d", o: h, c: h, h, l: h, v: "0", n: 0 }; };
require("fs").writeFileSync(process.argv[1], JSON.stringify([day("2024-03-14", "73650.0"), day("2025-10-06", "126297.0"), day("2026-11-28", "59620.0")]));
' "$work/candles.json"
expect_ok "athBandSeed +4841" "ath-seed read-only" "$deploy/ath-seed.sh" --input "$work/candles.json"
[ ! -e "$work/ath-seed.json" ] || die "read-only run wrote a file"
expect_fail "signed-off-by" "ath-seed --write needs a sign-off" "$deploy/ath-seed.sh" --input "$work/candles.json" --write --out "$work/ath-seed.json"
expect_ok "wrote" "ath-seed --write" "$deploy/ath-seed.sh" --input "$work/candles.json" --write --signed-off-by "local-e2e" --out "$work/ath-seed.json"

step "local test USDC mint (devnet uses Circle USDC)"
expect_fail "pass --cluster localnet" "create-mint refuses a non-devnet RPC without --cluster" "$deploy/create-mint.sh" --url "$url"
expect_ok "dry run: nothing sent" "create-mint dry run" "$deploy/create-mint.sh" "${L[@]}"
expect_ok "USDC_MINT=" "create-mint --yes" "$deploy/create-mint.sh" "${L[@]}" --yes
mint="$(sed -n 's/^  USDC_MINT=\(.*\)$/\1/p' "$work/last.log")"
[ -n "$mint" ] || die "no mint address in output"
export USDC_MINT="$mint"
echo "mint $mint"

step "admin_initialize"
seed=(--seed-file "$work/ath-seed.json")
expect_fail "pass --cluster localnet" "initialize refuses a non-devnet RPC without --cluster" "$deploy/initialize.sh" --url "$url" "${seed[@]}"
expect_fail "not the program's upgrade authority" "initialize refuses a non-authority signer" \
  "$deploy/initialize.sh" "${L[@]}" "${seed[@]}" --admin "$keys/payer.json" --yes
node -e '
const fs = require("fs");
const f = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
f.signedOff = { by: "", at: "" };
fs.writeFileSync(process.argv[2], JSON.stringify(f));
' "$work/ath-seed.json" "$work/ath-seed-unsigned.json"
expect_fail "ath seed file rejected" "initialize refuses an unsigned seed file" \
  "$deploy/initialize.sh" "${L[@]}" --seed-file "$work/ath-seed-unsigned.json"
expect_ok "dry run: nothing sent" "initialize dry run (simulates)" "$deploy/initialize.sh" "${L[@]}" "${seed[@]}"
grep -q "\[simulate\] admin_initialize: ok" "$work/last.log" || die "no successful simulation in dry run"
expect_ok "Config verified" "initialize --yes" "$deploy/initialize.sh" "${L[@]}" "${seed[@]}" --yes
grep -Eq "athBand +4841" "$work/last.log" || die "athBand not 4841 after init"
expect_ok "Nothing to do" "initialize re-run is a no-op" "$deploy/initialize.sh" "${L[@]}" "${seed[@]}" --yes
expect_fail "differs from this deploy" "initialize re-run with another mint is refused" \
  "$deploy/initialize.sh" "${L[@]}" "${seed[@]}" --mint "$authority"

step "open periods"
expect_ok "dry run: nothing sent" "open-periods dry run" "$deploy/open-periods.sh" "${L[@]}" --from 0 --to 100000
expect_ok "opened [0-9]+ period" "open-periods --yes" "$deploy/open-periods.sh" "${L[@]}" --yes
expect_ok "nothing to do" "open-periods re-run is a no-op" "$deploy/open-periods.sh" "${L[@]}" --yes

printf '\n\033[32mall %d checks passed\033[0m (local validator only; nothing sent to a public cluster)\n' "$pass"
