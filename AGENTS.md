# CLAUDE.md

Monorepo for converting between Penpot design files and HTML, in both directions.

## Packages

- `packages/converter` — `@penpot-tools/converter`: Penpot JSON → HTML (read-mode). Library + CLI. Architecture in [`packages/converter/CLAUDE.md`](packages/converter/CLAUDE.md).
- `packages/html-to-penpot` — `@penpot-tools/html-to-penpot`: HTML+CSS → Penpot `update-file` changes (write-mode). Headless Chromium measure + tree builder + change emitter. Architecture in [`packages/html-to-penpot/CLAUDE.md`](packages/html-to-penpot/CLAUDE.md).
- `packages/penpot-model`, `penpot-geom`, `penpot-text`, `markup`, `penpot-edit` — the write engine every write path shares (model + Transit wire, geometry, text, editable markup, planners + `executeWrite`). Map in [`docs/write-engine.md`](docs/write-engine.md).
- `packages/chromium` — `@penpot-tools/chromium`: the one headless Chromium per set of launch flags that html-to-penpot, penpot-text and the MCP share (own contexts each, idle close). [`packages/chromium/README.md`](packages/chromium/README.md).
- `packages/local-state` — `@penpot-tools/local-state`: the saved Penpot login and selection (`~/.config/penpot-tools/state.json`), shared by the viewer and the MCP. [`packages/local-state/README.md`](packages/local-state/README.md).
- `apps/cli` — `penpot-tools` CLI on the engine (tokens/icons sync, markup, lint, undo, render). [`apps/cli/README.md`](apps/cli/README.md).
- `apps/viewer` — React app that consumes the converter. Writes the active selection (file/page/shape) and Penpot token to `~/.config/penpot-tools/state.json` so the MCP can read them.
- `apps/landing` — Astro landing page for the MCP (copy-paste setup prompt in `src/setup-prompt.ts`), outside the pnpm workspace with its own lockfile, deployed to GitHub Pages at https://juanfran.github.io/penpot-tools/ by `.github/workflows/pages.yml` on push to main.
- `apps/mcp` — `@penpot-tools/mcp`: stdio MCP server. Read tools (`get_html` incl. `editable` markup, `get_page_overview`, `find`, `lint`, `get_page_tokens`, `get_comments`, Penpot-rendered `get_screenshot`, assets, `list_files`, `guide`; `fileId` also takes a Penpot link) and write tools on the `penpot-edit` engine (`write_markup` patch/import, `edit`, `components`, `tokens`, `library`, `pages`, `upload_media`, `undo`; `comments` writes comment threads (not file data, but journaled: `undo` reverts them)). `createServer({mode})` in `src/server.ts`; `read-only` registers no write tool. `connect` (tool and command) opens a local page where the user enters the token and allows editing (`src/connect`). Published on npm as `penpot-tools-mcp` by CI on every push to main that changes it ([`docs/development.md`](docs/development.md#releases)). Setup and tool reference in [`apps/mcp/README.md`](apps/mcp/README.md).

## Where to look

Don't duplicate these here — link instead.

- **How the modules fit together (module map, read and write flows, where state lives)** → [`docs/architecture.md`](docs/architecture.md).
- **Setup, commands, CLI auth/flags, preview, tests, regenerating screenshots** → [`docs/development.md`](docs/development.md), [`docs/connecting-to-penpot.md`](docs/connecting-to-penpot.md) and [`packages/converter/README.md`](packages/converter/README.md).
- **Converter internals (Penpot → HTML)** → [`packages/converter/CLAUDE.md`](packages/converter/CLAUDE.md).
- **html-to-penpot internals (HTML → Penpot, wire schema gotchas, supported CSS subset)** → [`packages/html-to-penpot/CLAUDE.md`](packages/html-to-penpot/CLAUDE.md).
- **Any write to Penpot (rules, package map, write lifecycle, backend quirks)** → [`docs/write-engine.md`](docs/write-engine.md).
- **Where the engine deliberately differs from Penpot (add a row for each new one)** → [`docs/penpot-deviations.md`](docs/penpot-deviations.md).
