#!/usr/bin/env bash
# See docs/DEPLOY.md. Run with --help for flags.
exec "$(dirname "${BASH_SOURCE[0]}")/_run.sh" create-mint "$@"
