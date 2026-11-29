#!/usr/bin/env bash
# Exports IDL entries for the accounts the program creates by hand (Period, Slot, Player)
# into idl-accounts.json. Needs the Rust toolchain; run after changing programs/priceland/src/state.rs.
set -euo pipefail
cd "$(dirname "$0")/../../.."
out=$(cargo test -p priceland --features idl-build --test export_idl_accounts -- --nocapture 2>/dev/null \
  | sed -n 's/.*IDL_ACCOUNTS_BEGIN\(.*\)IDL_ACCOUNTS_END.*/\1/p')
[ -n "$out" ] || { echo "export-accounts: no output from the export test" >&2; exit 1; }
printf '%s\n' "$out" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.stringify(JSON.parse(s),null,2)+"\n"))' \
  > packages/client-solana/idl-accounts.json
echo "wrote packages/client-solana/idl-accounts.json"
