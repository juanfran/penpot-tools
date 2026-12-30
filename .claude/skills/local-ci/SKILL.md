---
name: local-ci
description: Pick and run penpot-tools' local checks for a change, and tell a regression from a pre-existing or environment failure. Use before committing, before calling a change done, or when a local check fails.
---

# Local CI

What each command does and how the live suites are configured:
[docs/development.md](../../../docs/development.md). CI runs lint, format,
typecheck, `test:unit` and `test:screenshots` on every PR
(`.github/workflows/ci.yml`). The conformance suites against a real Penpot
run only when someone asks for them (`.github/workflows/conformance.yml`).

## Pick

Every code change, from the repo root:

```bash
pnpm lint                               # oxlint; errors fail, warnings do not
pnpm format                             # oxfmt --check; `pnpm exec oxfmt <files>` fixes
pnpm typecheck                          # every package
pnpm --filter <package> test --run      # each package you touched
```

A change to `*.md` or `.claude/skills/` alone needs only `pnpm format`.

Add by what the change touches:

- **A package others import** (`penpot-model`, `penpot-geom`, `penpot-text`,
  `markup`, `penpot-edit`, `html-to-penpot`, `chromium`, `converter`):
  `pnpm test:unit`, every package one at a time with live suites off (what CI
  runs).
- **`packages/converter` output:** `pnpm knip` and `pnpm test:screenshots`
  (Docker). `-u` rewrites baselines: only for an intended rendering change,
  after looking at each new image.
- **`apps/mcp` tool descriptions, schemas or instructions:**
  `pnpm --filter @penpot-tools/mcp exec vitest run src/listing-budget.test.ts`.
  Raise a budget only for a new tool or argument, after moving detail into a
  resource.
- **Conformance, only when the user asks for it** (for a change to the write
  engine, say in the report that it was not run):
  `pnpm test:conformance --only <suites>` for the touched packages (`--list`
  maps suites to files); the whole set for `penpot-model`, the client, the
  wire or the applier. `components` and `layout` need the dev frontend.
- **MCP write behaviour:** the
  [verify-penpot-design](../verify-penpot-design/SKILL.md) journeys.

Package names for `--filter`: `@penpot-tools/<dir>` for every directory in
`packages/` and for `apps/cli`, `apps/mcp`; `viewer` for `apps/viewer`.
Conformance against the disposable instance:

```bash
pnpm penpot:docker up                   # once; `up --dev-frontend` for components/layout
pnpm penpot:docker exec -- pnpm test:conformance --only tokens,ops
```

## Run

- One heavy suite at a time: `test:unit`, `test:conformance`,
  `test:screenshots` and sweeps over many files never run in parallel (they
  ran a 32 GB machine out of memory). Check that no other agent's suite is
  running first (`pgrep -af 'vitest|test-conformance'`).
- Keep the full output and the exit status of every command:
  `pnpm test:unit > <scratch>/unit.log 2>&1; echo exit=$?`.
- Scratch files stay out of the checkout: an untracked `*.test.ts` is picked
  up by everyone's typecheck and test runs.

## Classify

Every failure is a regression until the evidence says otherwise:

- **Environment.** Killed or out of memory, timeouts, Chromium that fails to
  launch, a live suite against an instance that is down or answers `503`
  (the devenv without Nitrate's admin-console). Rerun that test alone on an
  idle machine; it counts only if it fails again. Missing Chromium:
  `pnpm --filter @penpot-tools/mcp exec playwright install chromium`.
- **Pre-existing.** The same test fails the same way at the merge base with
  main. Prove it in a throwaway worktree (`git worktree remove` it after):

  ```bash
  git worktree add --detach <scratch>/base "$(git merge-base HEAD main)"
  cd <scratch>/base && pnpm install --frozen-lockfile && pnpm --filter <package> test --run <file>
  ```

- **Accepted.** Conformance lines marked `known diff` are listed in
  `packages/penpot-edit/src/testing/known-diffs.ts`. A listed diff that no
  longer shows fails the run on purpose: remove the entry.
- **Regression.** Anything else. Fix the code; change a test or a budget
  only when the new output is the intended one, and say why in the report.

## Report

For each command: the command, the exit status, and the pass and fail
counts. For each failure: its class with the evidence (the rerun, or the
merge-base output). Then what was not run and why (for example, conformance
needs Docker).
