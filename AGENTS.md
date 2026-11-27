# CLAUDE.md

Monorepo for converting between Penpot design files and HTML, in both directions.

## Packages

- `packages/converter` — `@penpot-tools/converter`: Penpot JSON → HTML (read-mode). Library + CLI. Architecture in [`packages/converter/CLAUDE.md`](packages/converter/CLAUDE.md).
- `packages/html-to-penpot` — `@penpot-tools/html-to-penpot`: HTML+CSS → Penpot `update-file` changes (write-mode). Headless Chromium measure + tree builder + change emitter. Architecture in [`packages/html-to-penpot/CLAUDE.md`](packages/html-to-penpot/CLAUDE.md).
- `apps/viewer` — React app that consumes the converter. Writes the active selection (file/page/shape) and Penpot token to `~/.config/penpot-tools/state.json` so the MCP can read them.
- `apps/mcp` — `@penpot-tools/mcp`: stdio MCP server. Read tools (`get_html` incl. `editable` markup, `get_page_overview`, `find`, `lint`, `get_page_tokens`, `get_comments`, Penpot-rendered `get_screenshot`, assets) and write tools on the `penpot-edit` engine (`write_markup` patch/import, `edit`, `components`, `tokens`, `library`, `pages`, `upload_media`, `undo`). `createServer({mode})` in `src/server.ts`; `read-only` registers no write tool. Setup and tool reference in [`apps/mcp/README.md`](apps/mcp/README.md).

## Where to look

Don't duplicate these here — link instead.

- **Setup, commands, CLI auth/flags, preview, tests, regenerating screenshots** → [`README.md`](README.md) and [`packages/converter/README.md`](packages/converter/README.md).
- **Converter internals (Penpot → HTML)** → [`packages/converter/CLAUDE.md`](packages/converter/CLAUDE.md).
- **html-to-penpot internals (HTML → Penpot, wire schema gotchas, supported CSS subset)** → [`packages/html-to-penpot/CLAUDE.md`](packages/html-to-penpot/CLAUDE.md).
- **MCP write-mode plan and rationale** → [`tmp/MCP_WRITE_PLAN.md`](tmp/MCP_WRITE_PLAN.md).