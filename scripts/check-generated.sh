#!/usr/bin/env bash
# Generated-file drift check (rulebook doc section 5). Run locally before pushing; CI runs it too.
#   1. Regenerates rulebook/bands.json with the engine (`pnpm --filter @priceland/engine gen:bands`)
#      and fails if the result differs from the committed file.
#   2. Checks rulebook/errors.json against the engine's ErrorName union and rulebook/VERSION
#      (scripts/check-rulebook-contract.mjs).
# Needs Node 22; step 1 also needs `pnpm install` to have been run.
set -euo pipefail

root=$(git rev-parse --show-toplevel)
cd "$root"

in_ci=false
[ "${GITHUB_ACTIONS:-}" = "true" ] && in_ci=true
status=0

drift() {
  echo "check-generated: $1" >&2
  if $in_ci; then echo "::error file=${2:-rulebook/bands.json}::$1"; fi
  status=1
}

# --- 1. bands.json ---------------------------------------------------------------------------
bands=rulebook/bands.json
engine_pkg=packages/engine/package.json
if [ -f "$engine_pkg" ] && node -e 'process.exit(require(process.argv[1]).scripts?.["gen:bands"] ? 0 : 1)' "./$engine_pkg"; then
  echo "check-generated: regenerating $bands"
  pnpm --filter @priceland/engine gen:bands
  if ! git ls-files --error-unmatch "$bands" >/dev/null 2>&1; then
    drift "$bands is not committed. Run 'pnpm --filter @priceland/engine gen:bands', review it and commit it."
  elif ! git diff --quiet HEAD -- "$bands"; then
    git --no-pager diff --stat HEAD -- "$bands" >&2
    drift "$bands differs from what the engine generates. Regenerate it and commit the result (and bump rulebook/VERSION if the bands changed)."
  else
    echo "check-generated: $bands matches the engine."
  fi
  # In CI the checkout is clean, so the generator must not touch anything else either.
  others=$(git status --porcelain --untracked-files=all -- . ":(exclude)$bands")
  if $in_ci && [ -n "$others" ]; then
    echo "$others" >&2
    drift "gen:bands changed files other than $bands (listed above)." "$engine_pkg"
  fi
else
  echo "check-generated: no gen:bands script in $engine_pkg yet; skipping the $bands check."
  if [ -f "$bands" ]; then
    echo "check-generated: WARNING: $bands exists but nothing can regenerate it." >&2
  fi
fi

# --- 2. errors.json, ErrorName and VERSION ---------------------------------------------------
node scripts/check-rulebook-contract.mjs || status=1

exit "$status"
