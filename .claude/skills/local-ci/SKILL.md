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
pnpm check:changed          # format, lint, types, unit tests of what changed; --fix formats first
```

It prints the first error of each failure and the path of its full log: read
the log, do not run the check again. A change to `*.md` or `.claude/skills/`
alone runs only the format check.

Add by what the change touches:

- **A package others import** (`penpot-model`, `penpot-geom`, `penpot-text`,
  `markup`, `penpot-edit`, `html-to-penpot`, `chromium`, `converter`):
  `pnpm test:unit`, every package one at a time with live suites off (what CI
  runs).
- **`packages/converter` output:** `pnpm knip` and `pnpm test:screenshots`
  (Docker, once, after everything is merged). `-u` rewrites baselines: only for
  an intended rendering change, after looking at each new image.
- **`apps/mcp` tool descriptions, schemas, instructions or guides:** their size
  budgets (`src/listing-budget.test.ts`, `src/resources.test.ts`) are nearly
  full. Before you write, move detail to a `penpot://guide/<topic>` or
  `penpot://ops/<tool>` resource, and cut with 100+ characters to spare instead
  of a few words at a time. Never raise a budget to fit text.
- **The write engine:** [conformance](#conformance), only when the user asks for
  it and after everything is merged. Say in the report that it was not run.
- **MCP write behaviour:** the
  [verify-penpot-design](../verify-penpot-design/SKILL.md) journeys.

Package names for `--filter`: `@penpot-tools/<dir>` for every directory in
`packages/` and for `apps/cli`, `apps/mcp`; `viewer` for `apps/viewer`.

## Conformance

Runs against the devenv (http://localhost:3450) by default; its development
frontend serves every suite.

```bash
pnpm test:conformance --list                                  # suites and their files
pnpm test:conformance --only tokens,ops                       # the suites of a change
pnpm --filter <package> exec vitest run <file> -t "<case>"    # one case, while you fix it
```

- Start it in the background: a suite takes minutes.
- Is a failure yours? Run only its suite, here and at the merge base
  ([Classify](#classify)), never the GitHub workflow: that one runs two
  released Penpots, when the user asks for it.
- For one release: `pnpm penpot:docker up` (`--dev-frontend` for `components`
  and `layout`), then `pnpm penpot:docker exec -- <the command>`. One Penpot at
  a time: ask before stopping the devenv.

## Run

- One heavy suite at a time: `test:unit`, `test:conformance`,
  `test:screenshots` and sweeps over many files never run in parallel (they
  ran a 32 GB machine out of memory). Check that no other agent's suite is
  running first (`pgrep -af 'vitest|test-conformance'`).
- Keep the full output and the exit status of every command:
  `pnpm test:unit > <scratch>/unit.log 2>&1; echo exit=$?`. `tail` and `grep`
  on a live run hide the failure and cost a second run.
- A new worktree has no dependencies: `pnpm install --frozen-lockfile` first,
  and `pnpm exec <tool>`, not `npx`.
- To see a new test fail without its fix, save your version in the scratch
  folder, `git show HEAD:<file> > <file>`, run it and put yours back, or use a
  throwaway worktree. Never `git stash`: the user's stashes are in that list.
- Scratch files stay out of the checkout (an untracked `*.test.ts` is picked
  up by everyone's typecheck and test runs), except scripts in a package's
  git-ignored `tmp/`.

## Classify

Every failure is a regression until the evidence says otherwise:

- **Environment.** Killed or out of memory, timeouts, Chromium that fails to
  launch or to capture a screenshot, `ERR_NETWORK_CHANGED`, a live suite against an instance that is down or answers `503`
  (the devenv without Nitrate's admin-console). Rerun that test alone on an
  idle machine; it counts only if it fails again. Missing Chromium:
  `pnpm --filter @penpot-tools/mcp exec playwright install chromium`.
- **Pre-existing.** The same test fails the same way at the merge base with
  main. Fix it if it is small, or open an issue: a mention in a report is not
  enough. Prove it in a throwaway worktree (`git worktree remove` it after):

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
counts. A viewer page or a call to Penpot is "fixed" only if you saw the
reported page or request fail before and work after; otherwise write "not
verified". For each failure: its class with the evidence (the rerun, or the
merge-base output). Then what was not run and why (for example, conformance
needs Docker).
