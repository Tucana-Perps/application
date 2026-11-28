# Contributing to PriceLand

The design spec is the authority: [docs/superpowers/specs/2026-11-28-priceland-design.md](docs/superpowers/specs/2026-11-28-priceland-design.md). Code that disagrees with it is fixed to match. The [architecture index](docs/superpowers/specs/2026-11-28-priceland-architecture.md) links every other doc.

## Set up

| Tool | Version |
|---|---|
| Node.js | 22 (`.nvmrc`) |
| pnpm | 10, the exact version in `package.json` `packageManager` (`corepack enable` picks it up) |
| Rust | stable |
| Solana CLI (Agave) | 3.1.10 |
| Anchor | 1.1.2 |

```sh
pnpm install --frozen-lockfile
scripts/install-gitleaks.sh   # pinned, checksum-verified gitleaks into ~/.local/bin
scripts/setup-hooks.sh        # turns on the pre-commit secret scan (core.hooksPath=.githooks)
```

pnpm 10 blocks dependency install scripts unless the package is listed in `onlyBuiltDependencies`, and `minimumReleaseAge` holds back releases younger than 3 days (security doc 5.4). Adding a package to `onlyBuiltDependencies` needs a reviewer to agree in the pull request.

## Run the checks CI runs

```sh
pnpm -r run --if-present typecheck
pnpm -r run --if-present lint
pnpm -r run --if-present test
scripts/check-generated.sh            # bands.json, errors.json vs ErrorName, rulebook VERSION
anchor build                          # from the Anchor workspace
cargo test --locked --manifest-path tests/solana-vectors/Cargo.toml
```

CI (`.github/workflows/ci.yml`) runs these on every push and pull request, plus `pnpm audit --prod`, `cargo audit` and a gitleaks scan. Jobs for parts of the repo that don't exist yet are skipped. **CI result** is the one check that sums them up.

## Keys and secrets

Security doc section 4.2 applies to everyone, people and AI tools alike:

- **Never commit a key, seed phrase, API token or `.env` file**, not even a devnet one. `.gitignore` covers `.env*` (except `.env.example`), `*keypair*.json`, `id.json` and `target/deploy/*-keypair.json`. Don't force-add around it.
- The pre-commit hook blocks keypair and `.env` file names and runs gitleaks on staged changes. CI scans again. Don't bypass the hook with `--no-verify`.
- **Never paste private keys or seed phrases** into chats, issues, pull requests, screenshots or AI tools. AI assistants don't read, generate or store key material; signing happens in a wallet or on the CLI on your own machine.
- Keep keys separate per environment (local, devnet, mainnet). Never reuse a devnet key on mainnet.
- **If a secret leaks, rotate it first**, then clean up. Removing it from git doesn't un-leak it. Tell the project owner straight away.
- A gitleaks false positive: add `gitleaks:allow` in a comment on that line, or add the finding's fingerprint to `.gitleaksignore`, and say why in the pull request. Don't widen `.gitleaks.toml` allowlists.

## Changing a rule

A rule, parameter or error code changes in this order (rulebook doc section 5, design spec 8.1):

1. **Edit the spec.**
2. **Update the rulebook and engine:** bump `rulebook/VERSION`, add a `rulebook/CHANGELOG.md` entry linking the spec section, update the engine and the vectors. Regenerate `rulebook/bands.json` if bands changed (`pnpm --filter @priceland/engine gen:bands`).
3. **Update each chain** until it passes every vector.

Version rule: any change to a rule, parameter or error code bumps `VERSION`. A change that would alter the outcome of an existing vector needs a new major version. Error codes in `rulebook/errors.json` are append-only.

CI fails if `bands.json` drifts from what the engine generates, if `errors.json` and the engine's `ErrorName` disagree, or if `errors.json` or a `rulebook/params/*.json` file carries a version other than `VERSION`.

## Review rules

- Everything lands through a pull request with a green **CI result**. No direct pushes to `main`.
- **Rule changes need two approvals.** Core vectors are hand-checked by a second team member before they are committed (security doc section 2).
- **Program changes:** the reviewer checks the security doc section 3 list (typed accounts, seeds and stored bumps, signers, no `init_if_needed`, checked math with `u128` intermediates, admin powers). Every new attack path gets a negative LiteSVM test.
- **Before a devnet deploy:** every section 3 item ticked, every negative test passing, and an internal code review run.
- **Workflows:** actions are pinned to full commit SHAs with the release in a comment; jobs get `contents: read` unless they need more, and say why. Downloaded tools are pinned to a version and SHA-256.
- **Dependencies:** Renovate (`renovate.json`) opens grouped pull requests weekly, after a 3-day wait. A person reviews each one. Solana and Anchor crate updates and `Cargo.lock` maintenance are never opened automatically: approve them from the Dependency Dashboard issue after checking the Anchor 1.1 / Solana 3.1 pairing.

## Dependency audits

`pnpm audit --prod` and `cargo audit` run in CI as **report-only** for now: findings show as warnings and don't fail the build, because the Solana crate tree carries advisories we can't fix yet. To deal with a finding:

1. Upgrade if a fix exists.
2. Otherwise record it with a reason: `cargo audit` ignores go in `.cargo/audit.toml` (`[advisories] ignore = ["RUSTSEC-…"]`), and pnpm ignores in its `auditConfig.ignoreGhsas` setting.
3. Once both audits are clean, set `AUDIT_BLOCKING: "true"` in the `audit` job of `.github/workflows/ci.yml` so new advisories fail CI.

## Commit messages

- First line: imperative, at most about 70 characters ("Add lock window check to user_lock"). Then a blank line and a body explaining why, when it isn't obvious.
- Reference the spec or doc section a change implements (for example "design spec 4.3").
- **Attribution for AI-assisted work:** when an AI assistant wrote or co-wrote a commit, end the message with a blank line and a `Co-Authored-By:` trailer naming the model, for example:

  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

  Pull request descriptions written with Claude Code end with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`. The person who opens the pull request is still responsible for reviewing what it contains.

## Reporting security problems

See [SECURITY.md](SECURITY.md). Report privately, never in a public issue.
