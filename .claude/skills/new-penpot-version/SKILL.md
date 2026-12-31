---
name: new-penpot-version
description: Bring penpot-tools up to date with a new Penpot version - what broke, what is new, what can now be deleted, all proven against that version. Optional arguments - the version (default the newest tag) and "merge".
argument-hint: '[version] [merge]'
disable-model-invocation: true
---

# New Penpot version

A new Penpot is out (or its release candidate). At the end penpot-tools
works on it, uses what it brings that is worth using, and is **smaller or
simpler** where Penpot now does the job.

Running this skill is the owner asking for the costly suites. `merge` in the
arguments is the owner asking to merge; without it, stop at PRs that are ready.

The ledger is [`docs/penpot-versions.md`](../../../docs/penpot-versions.md): the
oldest version supported, the last one reviewed in full, what was postponed and
why. Below, **oldest** is that oldest one, **old** is the last release reviewed
in full (never a release candidate, whose review is partial) and **new** the
version of this run.
Keep the work table of step 1 in `tmp/penpot-<new>.md`: it survives a
compaction, and the report comes from it.

## 1. Know every change

Read, for old → new:

- `node scripts/penpot-contract.mjs <old> <new>`: commands, schemas, migrations,
  validation codes and the layout, text and render files we re-implement. Open
  the diff of every file it lists.
- Penpot's `CHANGES.md` at the new tag, all the sections since old, patch
  versions included.
- `git log <old>..<new>` over `common/src/app/common`, `backend/src/app/rpc`,
  `frontend/src/app/main/data/workspace`, `render-wasm/src` and `mcp`: the
  changelog leaves out changes that broke us before. Use your own clone
  (`git clone --filter=blob:none` into `tmp/`), not the owner's checkout.
- `node scripts/penpot-contract.mjs` without arguments: what `develop` already
  brings after new. It gets a row too, and usually ends in the ledger.
- The rows the ledger postponed, and our open issues.

Every entry gets a row in the work table with one verdict:

| Verdict      | Means                                                                          |
| ------------ | ------------------------------------------------------------------------------ |
| **breaks**   | a read, write or screenshot of ours fails, loses data or gives another result  |
| **new**      | something a designer can now do, or Penpot can now store, that we do not cover |
| **simplify** | Penpot now does, fixes or offers what we work around                           |
| **nothing**  | with the reason, in a few words; entries of the same kind can share a row      |

A new attribute, type or enum value is at least **breaks** until you have seen
what we do with it: reading it, sending it back unchanged with `write_markup`
and copying it to a component copy must not lose it.

Done when no entry of these sources is without a verdict.

## 2. See it fail

Before changing code, on `main`. Every command names its instance: without
`penpot:docker exec` and these variables the suites write to the owner's devenv,
and another tag on the shared `penpot-verify` instance migrates its data for good.

1. The conformance suites on new, then on oldest, each in its own project:

   ```bash
   PENPOT_DOCKER_PROJECT=penpot-new PPV_PORT=9102 PPV_PENPOT_VERSION=<new> pnpm penpot:docker up --dev-frontend
   PENPOT_DOCKER_PROJECT=penpot-new PPV_PORT=9102 pnpm penpot:docker exec -- pnpm test:conformance --require-oracle --json tmp/new.json > tmp/new.log 2>&1
   PENPOT_DOCKER_PROJECT=penpot-new PPV_PORT=9102 pnpm penpot:docker down --destroy
   ```

   `--dev-frontend` compiles Penpot's editor for `components`,
   `components-sync` and `layout`. It needs the Clojure CLI and a JDK ≥ 23
   ([details](../../../docs/development.md#live-conformance-suites-real-penpot));
   without them, `--skip` those three and say so: they are not checked. A tag
   without a Docker image: [`release-candidate.md`](release-candidate.md).

2. The upgrade of a used instance, as a self-hosted one is. Penpot migrates its
   files, and migrations are where their format changes:

   ```bash
   PENPOT_DOCKER_PROJECT=penpot-upgrade PPV_PORT=9103 PPV_PENPOT_VERSION=<old> pnpm penpot:docker up
   PENPOT_DOCKER_PROJECT=penpot-upgrade PPV_PORT=9103 pnpm penpot:docker exec -- pnpm --dir apps/mcp exec tsx scripts/upgrade-check.mts make
   PENPOT_DOCKER_PROJECT=penpot-upgrade PPV_PORT=9103 PPV_PENPOT_VERSION=<new> pnpm penpot:docker up
   PENPOT_DOCKER_PROJECT=penpot-upgrade PPV_PORT=9103 pnpm penpot:docker exec -- pnpm --dir apps/mcp exec tsx scripts/upgrade-check.mts check
   PENPOT_DOCKER_PROJECT=penpot-upgrade PPV_PORT=9103 pnpm penpot:docker down --destroy
   ```

   Add to its design whatever a migration of this version rewrites.

3. The measures of step 6.

One of these instances fits beside an idle devenv in 32 GB; two suites at once
do not. For anything you try by hand, start the MCP of the working tree through
`penpot:docker exec`, as `upgrade-check.mts` does: the MCP connected to your
session is the published one, on the owner's Penpot.

Name the version each run really reached: `up` prints it. A suite that skipped
proves nothing.

Done when each **breaks** row has a failing test or call, or is shown not to
fail, and each red suite has a row.

## 3. Fix what breaks

- The Penpot source of the new tag is the spec; match its result, not our guess.
- Older versions keep getting the same bytes. Choose by what the file or the
  server says of itself (`isPenpot221File`, a refused command), never by a
  version number the user sets or an extra request on every call.
- One switch for each file format, in one place. A **second** format on top of
  `v221` is the moment to turn those booleans into one table per format, not to
  add another flag next to them.
- Test it twice: a unit test that fails without the fix, and a conformance case.
- An unknown newer Penpot must still answer clearly (nothing saved, update
  penpot-tools). Check that it does with a made-up refusal.

If people on the new version cannot save or read today, this step ships alone
and first: its own PR, checked with the suites it touches on new and on oldest.
Tell the owner at once that it is ready (merge it with `merge`), and go on.

## 4. Adopt what is new

For each **new** row, in this order:

1. **Keep it:** read, round trip, copies, undo. Always.
2. **Say it:** `get_html`, `find`, the overview and `compare` show it.
3. **Write it:** the tool where an agent would look for it, with the words an
   agent would try first. A new tool only when no existing one fits.

2 and 3 are for what a designer would ask an agent for. The tool listing has a
budget: details go to a guide or `penpot://ops/<tool>`. What costs more than it
gives, or is large enough that the owner should choose, goes to the ledger as
postponed with its reason. Compare with Penpot's own MCP and plugin API while
you are there and correct
[`comparison-official-mcp.md`](../../../docs/comparison-official-mcp.md).

Done when every **new** row is built or in the ledger.

## 5. Clean up

Its own commits, after 3 and 4 are green. Look at all of these:

- **Deviations** ([`penpot-deviations.md`](../../../docs/penpot-deviations.md)):
  read every row against the new source. Penpot fixed it → drop ours, or limit
  it to older files.
- **Workarounds:** comments and warnings that name a Penpot bug, a version or an
  issue (`git grep -nE "\b2\.(19|2[0-9])\b|before221|v221|known bug" -- packages apps docs`). A lint
  rule or warning about something Penpot now does is a false alarm.
- **Our own version of something Penpot now serves** (a command, a computed
  value, a render route): use Penpot's if it is as fast and works on every
  supported version.
- **`known-diffs.ts`, the reasons in the contract snapshot, "Penpot facts the
  code depends on"** in `write-engine.md`: remove what is no longer true.
- **The oldest supported version.** Propose raising it when two newer minors are
  out; it is the largest deletion there is. It leaves self-hosted users behind,
  so the owner decides. Once agreed: raise it in the ledger and wherever the old
  number is pinned (`git grep`), then delete each branch, fake, fixture and
  known difference that only served older versions.
- **Shape of the code we touched:** the same rule in two places, a file that
  grew past reading in one go, an option nobody sets, a test that cannot fail.

Deleting needs proof: record what the readers and planners give for real files
before and after, and compare. Where the output changes, it was not clean-up.

Done when each deviation row and each match of the grep is kept for a reason,
or gone.

## 6. Stay fast

Same machine, same large file, `main` against the branch, each measure repeated
until it is stable: server start; first and repeated `get_html` of a big page
and of one layer; dry run and real write of one text; first and repeated
screenshot; characters of the tool listing and of a typical `get_html`. Count
requests to Penpot too: they are what a remote user waits for.

More than 10 % worse needs a fix or a reason in the report. A new command that
saves a round trip is worth a try here.

## 7. Prove it

All of these, one heavy thing at a time ([`local-ci`](../local-ci/SKILL.md)
sorts the failures):

- `pnpm check:changed`, `pnpm test:unit`, `pnpm knip`, `pnpm test:screenshots`,
  and the MCP's `test:package`
- the suites of step 2 on new and on oldest, with the fixed code; `layout` also
  with `PENPOT_ORACLE_RENDERER=svg`
- the upgrade of step 2 again
- [`verify-penpot-design`](../verify-penpot-design/SKILL.md) for what steps 3
  and 4 changed, on new: `ppv` takes the same three variables
- `pnpm evals` for the cases that use what changed, before and after. They cost
  the owner's subscription and run on the devenv, so only those: they measure
  the agent, not the new version

Done when each is green, or its failure is explained with the same failure on
`main` against the same Penpot.

## 8. Ship

1. Two PRs, after the urgent one if there was: what breaks and what is new; then
   the clean-up, so that it can be reverted alone. Another agent reviews each one, with the work table
   and the Penpot tag to compare against.
2. In the last one: `node scripts/penpot-contract.mjs --update` once all it shows
   has a verdict (with a `why` for what differs on purpose), and the ledger: version reviewed, date, what was
   checked and what was not, what was postponed. Update user docs and the
   landing page if they name a version or gained a feature.
3. With `merge`: merge when green, then see the new version on npm. A push to
   `main` publishes to everybody.
4. Remove what you started: containers with their volumes, worktrees, branches,
   test files in Penpot.
5. Correct this skill where it was wrong or silent in this run.

## 9. Report

In the owner's language and without internal names:

- does it work on the new version, and what would have failed
- what users can do now, as text ready to send to a designer
- what was deleted, in lines, and the measures that moved
- what was not checked
- the decisions left: merge, oldest supported version, postponed features (your
  recommendation first)
