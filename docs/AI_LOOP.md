# AI Development Loop (Ralph Loop)

This repo is designed for tight, repeatable edit-test-evaluate cycles that an automated agent can follow.

## Loop phases
1) **Plan**: pick a small, testable change
2) **Edit**: modify program or tests
3) **Test**: run a focused test command
4) **Evaluate**: read logs, refine hypotheses
5) **Repeat**: keep changes small and measurable

## Suggested commands
- Run the local stack: `scripts/local-deploy.sh` (see [../LOCALNET.md](../LOCALNET.md))
- Run tests: `scripts/test.sh`
- Fast feedback: `anchor test` (starts its own local validator)

## Guardrails
- Keep diffs small; avoid rewriting unrelated files
- Add at least one test per behavioral change
- Capture observations in `docs/NOTES.md`

## Add a new program (checklist)
- [ ] Run `scripts/new-program.sh <program-name>`
- [ ] Or run `scripts/new-program.sh` to be prompted
- [ ] Use snake_case for program names (the CLI will normalize hyphens)
- [ ] Run `npm run test` from repo root

## Minimal checklist
- [ ] Tests pass locally
- [ ] New behavior covered by a test
- [ ] Program IDs and clusters are correct
