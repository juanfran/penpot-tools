# Development

Working on penpot-tools itself: setup, commands, and the suites that prove writes land in Penpot as intended. Architecture: [`write-engine.md`](write-engine.md); deliberate differences from Penpot: [`penpot-deviations.md`](penpot-deviations.md).

Agents: [`local-ci`](../.claude/skills/local-ci/SKILL.md) picks the checks for a change and classifies failures; the [independent verifier](../.claude/skills/verify-penpot-design/SKILL.md#independent-verifier) proves a change against its spec before it is called done.

## Setup

```bash
pnpm install
```

Users get the MCP from npm ([Releases](#releases)). To use the one in this checkout, give your client `node` and the absolute path of `apps/mcp/bin/mcp.mjs`; `pnpm mcp:install` installs only what that needs (in a checkout installed that way, `pnpm install` asks to rebuild `node_modules`).

`node apps/mcp/bin/mcp.mjs` bundles the MCP into `apps/mcp/dist` when a source changed since the last start, so there is nothing to build by hand.

The converter's integration tests use Vitest browser mode with Playwright. The first time you run them you also need:

```bash
pnpm exec playwright install chromium
```

## Commands

```bash
pnpm test         # run tests across all packages
pnpm test:unit    # same, one package at a time, live suites forced off (what CI runs)
pnpm test:conformance   # every live suite against a real Penpot (see below)
pnpm test:screenshots   # converter visual baselines, in the pinned Playwright image (Docker)
pnpm penpot:docker up   # disposable Penpot in Docker for the live suites
pnpm lint         # oxlint
pnpm format       # oxfmt --check
pnpm check        # oxlint --fix-dangerously && oxfmt
pnpm typecheck    # tsc --noEmit across all packages
pnpm check:changed      # what a change needs: format, lint, types and unit tests of what it touches (--fix formats it first)
pnpm evals --list # real agent failures as cases, run with Claude Code (evals/README.md); on demand
pnpm knip         # detect unused code in converter
pnpm viewer-dev   # start the viewer app (http://localhost:3000)
pnpm penpot-to-html ...   # shortcut to the converter CLI (see its README)
```

`check:changed` compares with the merge base with `main`, uncommitted and untracked files included, and prints one line per check. A failing one shows what failed and the path of its full log, so there is no need to run it again. A changed `pnpm-lock.yaml` touches every package; `test:conformance`, `test:screenshots` and `knip` stay apart.

## Releases

The MCP is published on npm as [`penpot-tools-mcp`](https://www.npmjs.com/package/penpot-tools-mcp), and nobody has to do it: on every push to `main` that passes CI, the `publish` job of [`ci.yml`](../.github/workflows/ci.yml) builds the package and, if its files differ from the last published ones, publishes them with the patch number raised by one (`apps/mcp/scripts/next-version.mjs`). Users run `@latest`, so they have it at their next start. For a new minor or major version, change `version` in `apps/mcp/package.json`.

The package is `apps/mcp/bin`'s bundle plus the files in `apps/mcp/npm` (`pnpm --filter @penpot-tools/mcp package` → `apps/mcp/dist-npm`). `pnpm --filter @penpot-tools/mcp test:package` installs it into an empty home and uses it as a new user would; CI does it on Linux, macOS and Windows.

There is no npm token anywhere: npm trusts this repository's `ci.yml` ([trusted publishing](https://docs.npmjs.com/trusted-publishers)). To set it up again, with an npm account that owns the package:

```bash
npx -y npm@latest trust github penpot-tools-mcp --repo juanfran/penpot-tools --file ci.yml --allow-publish
```

npm drops that permission if nothing is published with it in 2 days: raise `version` in `apps/mcp/package.json` to publish at once.

To take back a bad version: `npm deprecate penpot-tools-mcp@<version> "<why>"` and `npm dist-tag add penpot-tools-mcp@<good version> latest`, then fix it on `main`.

## Verifying MCP writes in Penpot

`.claude/skills/verify-penpot-design` checks that a design written through the
MCP write tools ends up in Penpot as intended. It acts as an MCP client: it
starts the real MCP (`apps/mcp/bin/mcp.mjs`) and makes the same tool calls an
LLM would. The MCP's own answer is never taken as proof. The result is checked
three ways:

1. **Stored file.** It reads what Penpot saved (`get-file`) and compares it with
   a `spec.json` describing the perfect result: tokens, sets and themes,
   components and variants, typographies, flex layout, fonts, rotation, layer
   order, and that nothing already in the file was lost.
2. **Penpot's render.** Penpot draws the result with its own renderer (the
   exporter's `render.html`). That image is compared pixel by pixel with the
   original HTML drawn in Chromium.
3. **Editor.** It opens the file in the Penpot editor and collects any errors.

It runs against its own Penpot 2.19.5 in Docker (Compose project
`penpot-verify`, `http://localhost:9101`). Your devenv, design.penpot.app and
`~/.config/penpot-tools/state.json` are never touched.

### Requirements

- Docker.
- `pnpm install`, plus `pnpm --filter @penpot-tools/mcp exec playwright install chromium`.
- Network access: the reference render loads Google Fonts.

### With Claude Code

Ask for it in plain words, for example _"verify the MCP write path with the
verify-penpot-design skill"_ or _"run the tokens journey"_. The skill
([`SKILL.md`](../.claude/skills/verify-penpot-design/SKILL.md)) and its feature
map ([`features/`](../.claude/skills/verify-penpot-design/features/README.md))
tell the agent what to run and what counts as proof.

### By hand

From the repo root:

```bash
P=.claude/skills/verify-penpot-design/scripts/ppv
F=.claude/skills/verify-penpot-design/fixtures

$P up                                   # start + seed Penpot (first time pulls images)
$P doctor                               # must print DOCTOR OK

R=$($P new-run pricing-card)            # new Penpot project + file, prints the run id
$P play $R $F/pricing-card/seed.json    # content that must survive
$P snapshot $R before
$P play $R $F/pricing-card/steps.json   # the LLM's tool calls, through the real MCP
$P snapshot $R after                    # always snapshot BEFORE `editor`
$P render $R "Pricing card" card        # Penpot's own render
$P reference $R $F/pricing-card/design.html
$P compare $R reference.png render-card.png card
$P editor $R
$P audit $R $F/pricing-card/spec.json after

$P clean-run $R                         # delete the run's Penpot project
$P down                                 # stop (keeps data); `down --destroy` wipes it
```

Every command exits non-zero on failure. Everything a run produces stays in
`tmp/verify/<run-id>/` (git-ignored), even after cleanup. Start with
`audit-after.md` (every check, PASS/FAIL and why), then look at
`render-card.png`, `reference.png` and `compare-card-diff.png`. Every MCP request and
response is saved as `NN-<tool>.*`.

### Checking a new design

Copy `fixtures/pricing-card` and change three files:

- `design.html`: the HTML the LLM writes. It may carry intent the MCP does not
  support yet (`data-component`, `data-variant`, `data-typography`).
- `steps.json`: the tool calls, as `{ "tool", "args" }`. `{"$file": "x.html"}`
  inlines a file; `${shape:<layer name>}` becomes that layer's id.
- `spec.json`: what the perfect Penpot file looks like. Write it from the
  design's intent, never from what the MCP produced.

The key list for `spec.json` is in
[`SKILL.md`](../.claude/skills/verify-penpot-design/SKILL.md#fixtures). The
`edit-button` fixture checks edits on the card built by `pricing-card` (same
run).

## Live conformance suites (real Penpot)

The engine's contract with Penpot is pinned by suites that write to a real
instance and read back what it stored (client, Transit wire, applier, ops,
concurrency, tokens, legacy attributes, components, text, html-to-penpot,
markup, Penpot render, geometry, the CLI and the MCP end to end).
They skip unless `PENPOT_CONFORMANCE=1`; `pnpm test:conformance` sets it,
runs them one after the other and prints a summary (`--list`, `--only a,b`,
`--skip a,b`, `--bail`, `--json out.json`, `--jobs <n>` to run n at a time:
most start a Chromium, so mind the memory).

The list is [`conformance-suites.mjs`](../scripts/lib/conformance-suites.mjs);
a unit test fails when a live test file is missing from it. Two suites are
quick enough for every write change (no editor, about 25 s together):

```bash
pnpm test:conformance --only api,set-keys
```

`api` sends the commands nothing else covers (versions, files, projects, teams,
comments, library links, team fonts) through the MCP's tools, in a team it
creates and deletes. `set-keys` sends every property of `set` once and undoes
it; a new key needs a sample there.

All suites read one configuration
([`conformance-env.ts`](../packages/penpot-edit/src/testing/conformance-env.ts),
also exported from `@penpot-tools/penpot-edit/testing`):

| Variable                 | Default                                                                       |
| ------------------------ | ----------------------------------------------------------------------------- |
| `PENPOT_BASE_URL`        | `http://localhost:3450` (the devenv)                                          |
| `PENPOT_TOKEN`           | `token` of `~/.config/penpot-tools/state.json`, if it belongs to the base URL |
| `PENPOT_TEST_PROJECT_ID` | the devenv test team's Drafts on localhost:3450; required anywhere else       |
| `PENPOT_TEST_TEAM_ID`    | read from the project                                                         |

Throwaway files are created in that project and deleted at the end.

```bash
pnpm test:conformance                      # devenv, viewer token

pnpm penpot:docker up                      # Penpot 2.19.5 on :9101, seeded user + project
pnpm penpot:docker dev-frontend            # development JS for the editor oracle (components, layout)
pnpm penpot:docker exec -- pnpm test:conformance
# another image tag: its own Compose project, port and volumes
PENPOT_DOCKER_PROJECT=penpot-latest PPV_PORT=9102 PPV_PENPOT_VERSION=latest pnpm penpot:docker up
pnpm penpot:docker down                    # stop, keep volumes (`--destroy` removes them)
```

`penpot:docker` (`scripts/penpot-docker.mjs`) drives the same Compose project
and seed as the verify skill's `ppv` (`penpot-verify`, `tmp/verify/.instance.json`),
so both work against one instance. `exec` passes the token to the command
without printing it.

The `components` and `layout` suites drive Penpot's own editor as their
oracle (`?wasm=true`, so it lays out with render-wasm) and need a development
frontend build: the devenv has one; release images do not, and the suites skip
there. `pnpm penpot:docker dev-frontend` (or `up --dev-frontend`) compiles one
for the instance's exact frontend version (`scripts/penpot-dev-frontend.mjs`:
the tag's sources, shadow-cljs `compile`, ~1 min; needs the Clojure CLI and
JDK ≥ 23; cached in `tmp/penpot-dev-frontend/<version>`) and copies it into
the frontend container (gone after `down`). `--require-oracle` turns their
skip into a failure. `PENPOT_ORACLE_RENDERER=wasm|svg|profile` picks how the
oracle's editor lays out (default `wasm`, i.e. `?wasm=true`; `svg` is the
SVG renderer and its CLJS layout, a profile's default; `profile` follows the
token's profile setting); the `layout` suite makes the engine lay out the
same way (`renderer` of the layout pass, see
[`write-engine.md`](write-engine.md#which-layout-the-editor-runs)). Where a release's
editor is known to differ from the engine, the case is listed per suite, case
and version range in
[`known-diffs.ts`](../packages/penpot-edit/src/testing/known-diffs.ts) with a
one-line reason: covered diff lines are reported as `known diff` in the
summary instead of failing, and a listed difference that no longer shows fails
the run, so the list cannot rot (unless it is marked `intermittent`); so does
an entry whose case never ran its comparison (a renamed case).

They are slow (about 8 min locally), so no PR or push runs them. On demand,
GitHub runs the whole set in parallel jobs, with the development build and
`--require-oracle`, against Penpot `2.19.5` and the highest released version on
Docker Hub (named in the run's summary; the run fails if both are the same
minor), the `layout` suite also with `PENPOT_ORACLE_RENDERER=svg`
(`.github/workflows/conformance.yml`):

```bash
gh workflow run conformance.yml --ref <branch>
```

## Daily check of Penpot's source

`.github/workflows/penpot-contract.yml` compares, every day and without running
Penpot, the parts of its source we depend on (`develop` and the newest tag)
with [`penpot-contract.snapshot.json`](../scripts/penpot-contract.snapshot.json):
the commands we call and their parameters, change types, shape schemas,
validation codes, touched groups, migrations, and the layout, text and render
files. A difference opens one GitHub issue, or updates the open one. It is a
hint to look, not a failure of ours: check what changed, run the suites it
touches, then accept it. An accepted value can carry its reason in the snapshot
(`{values, why}`): each run prints it, and `--update` keeps it while the value
is the same.

```bash
node scripts/penpot-contract.mjs                       # against the snapshot
node scripts/penpot-contract.mjs 2.20.2 2.21.0-RC1     # between two refs
node scripts/penpot-contract.mjs --update              # accept today's Penpot
```

`--repo <dir>` reads a local clone instead of downloading.
