#!/usr/bin/env bash
# Runs one of the @priceland/ops tools (TypeScript, through jiti) from the repository root,
# keeping the caller's working directory so relative keypair paths still resolve.
#   scripts/deploy/_run.sh <tool> [flags...]     tool: ath-seed | create-mint | initialize | open-periods
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
tool="${1:?usage: _run.sh <tool> [flags...]}"
shift

case "$tool" in
  ath-seed | create-mint | initialize | open-periods) ;;
  *) echo "unknown tool: $tool" >&2; exit 2 ;;
esac

jiti="$root/packages/ops/node_modules/.bin/jiti"
if [ ! -x "$jiti" ]; then
  echo "packages/ops is not installed. Run: pnpm install --frozen-lockfile" >&2
  exit 1
fi

exec "$jiti" "$root/packages/ops/src/$tool.ts" "$@"
