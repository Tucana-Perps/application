## What and why

<!-- One or two sentences. Link the spec section this implements or changes. -->

## Checklist

- [ ] CI is green: TypeScript, generated-file drift, program build and vectors, secret scan.
- [ ] No keys, seed phrases, API tokens or `.env` files in this diff. Keypairs stay in wallets or offline.
- [ ] New or changed dependencies are pinned in the lockfile (`pnpm-lock.yaml`, `Cargo.lock`) and needed.

### Only if this changes a rule, parameter or error code

- [ ] The design spec was edited first (spec section 8.1, rulebook doc section 5).
- [ ] `rulebook/VERSION` is bumped and `rulebook/CHANGELOG.md` has an entry linking the spec section.
- [ ] Engine and vectors are updated; core vectors were hand-checked by a second person.
- [ ] Every chain passes every vector, and `scripts/check-generated.sh` passes.
- [ ] Two approvals.

### Only if this touches the Solana program

- [ ] Every item in security doc section 3 still holds (account checks, no `init_if_needed`, checked math, admin limits).
- [ ] Each new attack path has a negative LiteSVM test.
