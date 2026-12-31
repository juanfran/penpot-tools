# penpot-tools MCP and Penpot's official MCP server

**Penpot's official MCP server** gives an AI agent a JavaScript sandbox inside an
open Penpot editor tab: the agent writes code against the Penpot Plugin API and a
plugin runs it there. **penpot-tools** is an MCP server that talks to Penpot's
HTTP API with an access token: the agent reads designs as HTML/CSS and writes
through typed tools, with no editor open.

Both can be configured in the same MCP client at once (give them different
server names). A penpot-tools write shows up live in an open
editor, including one the official plugin is connected to.

## At a glance

|                              | Official Penpot MCP                                                                                                                                                                                                                | penpot-tools MCP                                                                                                                                                                                                                      |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| How it connects              | MCP client → MCP server (Streamable HTTP, `/mcp`) → WebSocket → MCP plugin running in a Penpot tab                                                                                                                                 | MCP client → MCP server (stdio) → Penpot backend RPC (`get-file` / `update-file`)                                                                                                                                                     |
| Needs an open editor tab     | Yes. The plugin must stay connected; a tab the browser suspends or unloads stops the session (a browser extension keeps tabs from being discarded)                                                                                 | No                                                                                                                                                                                                                                    |
| Where it runs                | Hosted by Penpot (`<penpot>/mcp/stream`, design.penpot.app or self-hosted that enable it), or locally via `npx @penpot/mcp`                                                                                                        | Locally, via `npx penpot-tools-mcp@latest` or from a clone; also a CLI on the same engine                                                                                                                                             |
| Auth                         | Hosted: OAuth sign-in or a personal MCP key (`userToken`); local: the user's browser session in the tab                                                                                                                            | A Penpot access token, entered on a local page (`connect`) or as `PENPOT_TOKEN`; self-hosted needs `enable-access-tokens`                                                                                                             |
| Tools                        | `execute_code`, `high_level_overview`, `penpot_api_info`, `export_shape`; `import_image` (local mode only); `submit_feedback` (when configured); Clojure/devenv tools in Penpot's devenv                                           | 13 read tools (`get_html`, `get_page_overview`, `find`, `get_page_tokens`, `get_screenshot`, `lint`, …) and 9 write tools (`write_markup`, `edit`, `components`, `tokens`, `library`, `pages`, `upload_media`, `undo`, `comments`)    |
| How the AI reads a design    | Writes JS that walks Plugin API objects (`penpot.root`, `penpotUtils.shapeStructure`, …) and returns data; `penpot.generateStyle` / `generateMarkup` give CSS / HTML                                                               | `get_html`: class-based HTML/JSX/Tailwind + CSS with tokens as `var(--…)` and components marked; page tree, selectors, token export (CSS, Tailwind, DTCG)                                                                             |
| How it writes                | Arbitrary JS calling the Plugin API, run in the editor; the editor saves the changes                                                                                                                                               | Planned Penpot changes (no code execution), validated, sent as one `update-file` per call; HTML import or patch of the markup it read, plus typed ops                                                                                 |
| Layout calculation           | Penpot's own editor (`waitForLayoutUpdate`), live state of the tab                                                                                                                                                                 | Re-implemented in TypeScript (both of the editor's flex/grid layouts), checked by conformance tests against a real Penpot; HTML import measured in headless Chromium. Known differences: [penpot-deviations.md](penpot-deviations.md) |
| Tokens, components, variants | Whatever the Plugin API offers: token sets/themes, apply tokens, tokens source (`penpot.library.tokensSource`), components, variants, library colours/typographies, comments, file management (`penpotMgmt`, built-in plugin only) | Token/set/theme CRUD, DTCG import/export, `link-matching`, a linked library as tokens source (`set-source`); components, variants, overrides, swaps; library sync to consumer files; pages, versions, comments                        |
| Screenshots / exports        | `export_shape`: PNG or SVG through the Plugin API (in-browser renderer or Penpot's exporter); local mode can save to a file                                                                                                        | `get_screenshot` / `download_asset`: Penpot's render page loaded in headless Chromium with the token (PNG/JPEG/WebP/SVG); converter preview marked `APPROXIMATE` as fallback                                                          |
| Copy overrides into the main | `shape.updateMain()` in the Plugin API (the editor's "Update main component", a library's main too)                                                                                                                                | `components update-main`: attributes, tokens and structure (a swapped nested copy goes up); a library's main in two writes, library then file                                                                                         |
| File integrity check         | `File.validate()` in the Plugin API: Penpot's own validator (every code of `validate.cljc`)                                                                                                                                        | `lint({checks:["integrity"]})`: a subset of those codes, read-only; its answer lists what it does not check                                                                                                                           |
| Dry run                      | Not found in source                                                                                                                                                                                                                | `dryRun: true` on every write: diff and warnings, nothing written                                                                                                                                                                     |
| Undo                         | No undo tool; changes go through the editor, so its undo history applies in that tab (the Plugin API exposes undo blocks)                                                                                                          | `undo({writeId})` from an on-disk journal; keeps parts others changed since                                                                                                                                                           |
| Conflict detection           | Saves are awaited; if the backend rejects them the editor rolls back and the next tool response warns which shapes                                                                                                                 | A write is refused if what it touches changed since the agent read it; file locks across processes                                                                                                                                    |
| Read-only mode               | No (writes fail only when the user cannot edit the file)                                                                                                                                                                           | `PENPOT_MCP_MODE=read-only` registers no write tool                                                                                                                                                                                   |
| Several files / users        | One session per connected tab; the agent picks a session ID. Hosted multi-user mode with Redis for several instances                                                                                                               | Any file by `fileId` or Penpot link; one token (one Penpot user) per process                                                                                                                                                          |
| Works headless in CI         | No: every task runs in a connected editor tab                                                                                                                                                                                      | Yes (MCP and CLI); Chromium only for screenshots and HTML import                                                                                                                                                                      |
| Install                      | Hosted: add the URL and sign in, then **MCP → Connect** in the file toolbar. Local: `npx -y @penpot/mcp@latest`, load the plugin from `localhost:4400`, connect                                                                    | Add `npx -y penpot-tools-mcp@latest` to the client and enter the token on the page `connect` opens                                                                                                                                    |
| Maintained by                | Penpot (in the `penpot/penpot` repo, MPL-2.0), versioned with Penpot                                                                                                                                                               | Independent project ([juanfran/penpot-tools](https://github.com/juanfran/penpot-tools))                                                                                                                                               |

## When to use which

**The official MCP is the better fit when:**

- You want the supported option, maintained by Penpot and released with it.
  There is nothing to install for the hosted server.
- You work in the editor alongside the agent. It acts on the live state of your
  tab (selection, current page) and Penpot's own engine does layout, text and
  rendering, so there is no second implementation that can differ.
- You need something the typed tools don't cover. `execute_code` reaches the
  whole Plugin API (its type reference is served by `penpot_api_info`),
  including file and project management with the built-in plugin.
- Your organisation runs Penpot's hosted MCP with OAuth sign-in and per-user
  sessions.

**penpot-tools is the better fit when:**

- No browser should be involved: CI jobs, scripts, background agents, or
  machines without a Penpot tab open (token and icon sync via the CLI).
- You want design → code output directly: `get_html` returns HTML/JSX/Tailwind
  with tokens and components already mapped.
- You want guarded writes: `dryRun`, `undo` by write id, refusal on conflicting
  changes, bulk-delete confirmations, a real read-only mode, and no code
  execution.
- You want the agent to write HTML instead of learning the Plugin API, and to
  check its work with Penpot-rendered screenshots and `lint`.

**Trade-offs to keep in mind.** The official MCP depends on a browser tab
staying awake and on the agent writing correct Plugin API code (Penpot
recommends frontier, vision-capable models). penpot-tools re-implements what
the editor does client side (layout, text measurement, component sync); it is
tested against a real Penpot, but it can lag behind new Penpot features and
warns when a file uses one it does not know.

---

Based on Penpot `develop` at `c1b7019161` (2026-12-04), `@penpot/mcp` 2.20.0
([github.com/penpot/penpot/tree/develop/mcp](https://github.com/penpot/penpot/tree/develop/mcp),
[help center](https://help.penpot.app/mcp/)) and penpot-tools `035fb3c` (how it
runs, signs in and installs: `516e9bf1`).
