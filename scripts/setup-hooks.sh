#!/usr/bin/env bash
# Point git at the repo's hooks in .githooks/ (pre-commit secret scan). Run once per clone.
set -euo pipefail

root=$(git rev-parse --show-toplevel)
cd "$root"

chmod +x .githooks/*
git config core.hooksPath .githooks
echo "setup-hooks: core.hooksPath set to .githooks"

if command -v gitleaks >/dev/null 2>&1; then
  echo "setup-hooks: gitleaks $(gitleaks version) found; staged changes will be scanned on every commit."
else
  echo "setup-hooks: gitleaks not found. Install it with scripts/install-gitleaks.sh"
  echo "             (until then the hook only blocks keypair and .env file names)."
fi
