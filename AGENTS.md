# CLAUDE.md

Monorepo for converting between Penpot design files and HTML, in both directions.

## Packages

- `packages/converter` — `@penpot-tools/converter`: Penpot JSON → HTML (read-mode). Library + CLI. Architecture in [`packages/converter/AGENTS.md`](packages/converter/AGENTS.md).
- `packages/html-to-penpot` — `@penpot-tools/html-to-penpot`: HTML+CSS → Penpot `update-file` changes (write-mode). Headless Chromium measure + tree builder + change emitter. Architecture in [`packages/html-to-penpot/AGENTS.md`](packages/html-to-penpot/AGENTS.md).
- `packages/penpot-model`, `penpot-geom`, `penpot-text`, `markup`, `penpot-edit` — the write engine every write path shares (model + Transit wire, geometry, text, editable markup, planners + `executeWrite`). Map in [`docs/write-engine.md`](docs/write-engine.md).
- `packages/chromium` — `@penpot-tools/chromium`: the one headless Chromium per set of launch flags that html-to-penpot, penpot-text and the MCP share (own contexts each, idle close). [`packages/chromium/README.md`](packages/chromium/README.md).
- `packages/local-state` — `@penpot-tools/local-state`: the saved Penpot login and selection (`~/.config/penpot-tools/state.json`), shared by the viewer and the MCP. [`packages/local-state/README.md`](packages/local-state/README.md).
- `apps/cli` — `penpot-tools` CLI on the engine (tokens/icons sync, markup, lint, undo, render). [`apps/cli/README.md`](apps/cli/README.md).
- `apps/viewer` — React app that consumes the converter. Writes the active selection (file/page/shape) and Penpot token to `~/.config/penpot-tools/state.json` so the MCP can read them.
- `evals` — real agent failures as repeatable cases, run with Claude Code itself. On demand. [`evals/README.md`](evals/README.md).
- `apps/landing` — Astro landing page for the MCP (copy-paste setup prompt in `src/setup-prompt.ts`), outside the pnpm workspace with its own lockfile, deployed to GitHub Pages at https://juanfran.github.io/penpot-tools/ by `.github/workflows/pages.yml` on push to main.
- `apps/mcp` — `@penpot-tools/mcp`: stdio MCP server. Read tools (`get_html` incl. `editable` markup, `get_page_overview`, `find`, `lint`, `get_page_tokens`, `get_comments`, Penpot-rendered `get_screenshot`, assets, `list_files`, `guide`; `fileId` also takes a Penpot link) and write tools on the `penpot-edit` engine (`write_markup` patch/import, `edit`, `components`, `tokens`, `library`, `pages`, `upload_media`, `undo`; `comments` writes comment threads (not file data, but journaled: `undo` reverts them)). `createServer({mode})` in `src/server.ts`; `read-only` registers no write tool. `connect` (tool and command) opens a local page where the user enters the token and allows editing (`src/connect`). Published on npm as `penpot-tools-mcp` by CI on every push to main that changes it ([`docs/development.md`](docs/development.md#releases)). Setup and tool reference in [`apps/mcp/README.md`](apps/mcp/README.md).

## Working here

Each rule comes from a failure that agents repeated ([`evals`](evals/README.md)).

- **Shell:** zsh. Quote globs (`--include='*.ts'`): one without matches cancels the command. Give `rm` absolute paths: after a failed `cd` it runs somewhere else.
- **Output:** send a check's output to a file (`> <scratch>/unit.log 2>&1; echo exit=$?`) and read the file. Never run a check again to see what `tail` or `grep` cut.
- **Before saying it is done:** `pnpm check:changed` (format, lint, types and tests of what changed; `--fix` formats). `pnpm format` only checks.
- **`CLAUDE.md` files are links to `AGENTS.md`:** edit `AGENTS.md`.
- **Throwaway scripts** go in the `tmp/` (git-ignored) of the package whose dependencies they import, as `.mts`, and run with `pnpm exec tsx tmp/x.mts` from that package. Plain `node` cannot run the sources, and nothing resolves from `/tmp`. Give `page.evaluate` a string.
- **Servers:** keep the PID (`node server.mjs & echo $!`) and `kill` it. `pkill -f` also kills the shell that runs it, and the rest of the command never happens.
- **Memory:** one test suite or Penpot-rendering process at a time across all agents; each Chromium with a Penpot page takes about 1 GB.
- **Conformance and screenshot suites are costly:** only when the owner asks, once, after everything is merged, and locally (`/new-penpot-version` sets its own order; [`local-ci`](.claude/skills/local-ci/SKILL.md)). To look into a failure run only its suite (`pnpm test:conformance --only <suite>`), and the same on main before blaming the change. Never the GitHub workflow for that.
- **Penpot is the spec,** for reads and UI too: find how Penpot does it in its source before you build it (`git show origin/develop:<path>` in a clone; the checkout may be old).
- **"Fixed" means** you saw the reported case fail before and work after, in the real page or call. Otherwise say "not verified".
- **A check that was already red** gets fixed if it is small, or an issue; not only a mention.
- **Shipping:** one PR for a request (`/new-penpot-version` says how it splits its own), reviewed by another agent. Merge only when the owner asked for it in that request: a push to main publishes the MCP on npm. Do not split it or stop to ask before a step already approved.
- **Reports to the owner:** in their language, one line for each thing they asked (done / in progress / blocked), then the decision you need from them. No internal names (batch codes, commit hashes, tool or suite names) without saying what they are.

## Where to look

Don't duplicate these here — link instead.

- **How the modules fit together (module map, read and write flows, where state lives)** → [`docs/architecture.md`](docs/architecture.md).
- **Setup, commands, CLI auth/flags, preview, tests, regenerating screenshots** → [`docs/development.md`](docs/development.md), [`docs/connecting-to-penpot.md`](docs/connecting-to-penpot.md) and [`packages/converter/README.md`](packages/converter/README.md).
- **Converter internals (Penpot → HTML)** → [`packages/converter/AGENTS.md`](packages/converter/AGENTS.md).
- **html-to-penpot internals (HTML → Penpot, wire schema gotchas, supported CSS subset)** → [`packages/html-to-penpot/AGENTS.md`](packages/html-to-penpot/AGENTS.md).
- **Any write to Penpot (rules, package map, write lifecycle, backend quirks)** → [`docs/write-engine.md`](docs/write-engine.md).
- **Which Penpot versions we support, and what is postponed for each** → [`docs/penpot-versions.md`](docs/penpot-versions.md). A new version is out: the owner runs `/new-penpot-version`.
- **Where the engine deliberately differs from Penpot (add a row for each new one)** → [`docs/penpot-deviations.md`](docs/penpot-deviations.md).
