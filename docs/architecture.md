# Architecture

How the apps and packages of penpot-tools talk to each other and to Penpot.
This is the map only: each box links to its own doc for the details.

## In plain words

penpot-tools is a bridge between an AI agent and Penpot, in both directions.

- **Reading.** The agent asks for a design and gets it back as code: HTML and
  CSS, JSX or Tailwind, with tokens as CSS variables and repeated components
  written once. That is how a design becomes code.
- **Writing.** The agent sends HTML, or edits the HTML it read, and it becomes
  native Penpot layers: boards with flex or grid layout, texts, tokens,
  components. That is how an agent designs or edits in Penpot.

Penpot itself is never patched and no browser tab has to be open: everything
goes through Penpot's HTTP API with an access token.

The pieces, from the agent's side inward:

| Piece                            | Job in one line                                                                                                                                          |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/mcp`                       | The door the agent talks to. Read tools (`get_html`, `get_screenshot`, `lint`…) and write tools (`write_markup`, `edit`, `tokens`, `components`…).       |
| `converter`                      | Penpot → code. The read path.                                                                                                                            |
| `html-to-penpot` + `markup`      | HTML → Penpot layers. A headless Chromium lays the HTML out so the layers land where a browser would put them.                                           |
| `penpot-edit` (the engine)       | Before anything is saved: simulate the change, redo the layout the way Penpot would, check nobody changed the same layers meanwhile, record it for undo. |
| `penpot-model`, `-geom`, `-text` | The shared basics: Penpot's data shapes and wire format, geometry, text measuring.                                                                       |
| `apps/cli`, `apps/viewer`        | Other ways in. The CLI syncs tokens and icons in scripts or CI; the viewer is a web page that also tells the MCP which file you have selected.           |

A read: agent → `get_html` → fetch the file from Penpot → converter → code
(or an outline to pick a part from, when the page is too big).

A write: agent → `write_markup` or `edit` → Chromium lays out the HTML →
the engine plans the change, redoes the layout, checks it → one `update-file`
to Penpot → an undo entry → the answer lists what changed and every warning.

Two rules shape every write ([write-engine.md](write-engine.md#rules)):
nothing is lost silently (whatever Penpot can't express becomes a warning),
and the tools don't forbid what Penpot allows (a likely mistake is written in
its closest valid form and explained, not refused). The callers are AI
agents, so effort goes to what agents actually send and to answers that steer
them.

The rest of this page is the same picture in detail.

## Module map

Edges are real imports or data flows (checked against the `@penpot-tools/*`
imports, not the `package.json` lists). Every package also imports the shape
types from `@penpot-tools/converter/types` (dotted edge).

```mermaid
flowchart LR
  subgraph External
    AI[AI client]
    BROWSER[User browser]
    RPC[Penpot backend RPC<br/>get-file / update-file, Transit]
    RENDER[Penpot render page<br/>render.html]
    CHROME[Headless Chromium]
    STATE[(state.json<br/>selection + token)]
    JOURNAL[(Undo journal<br/>+ file locks)]
  end

  subgraph Apps
    MCP[apps/mcp<br/>stdio MCP server]
    CLI[apps/cli<br/>penpot-tools]
    VIEWER[apps/viewer<br/>TanStack Start app]
  end

  subgraph ReadPath[Read path]
    CONV[converter<br/>Penpot JSON to HTML/CSS]
  end

  subgraph WriteEngine[Write engine]
    MARKUP[markup<br/>editable markup, patch, import]
    H2P[html-to-penpot<br/>HTML+CSS to shapes]
    EDIT[penpot-edit<br/>client, replica, planners, executeWrite, lint]
    MODEL[penpot-model<br/>changes, schemas, Transit wire]
    GEOM[penpot-geom<br/>matrices, paths, SVG]
    TEXT[penpot-text<br/>fonts, text measurement]
  end

  subgraph SharedInfra[Shared infra]
    CHROMIUM[chromium<br/>shared browser pool]
  end

  AI -- MCP over stdio --> MCP
  BROWSER -- HTTP --> VIEWER
  VIEWER -- RPC reads --> RPC
  VIEWER -- writes --> STATE
  MCP -- re-reads every call --> STATE
  VIEWER --> CONV
  MCP -- get_html, preview --> CONV
  MCP -- write_markup --> MARKUP
  MCP -- edit, components, tokens, undo --> EDIT
  MCP -- screenshots --> CHROMIUM
  CLI --> MARKUP
  CLI --> EDIT
  CLI -. render, via mcp/src/render .-> MCP
  MARKUP -- import --> H2P
  MARKUP -- plans --> EDIT
  H2P -- measure --> CHROMIUM
  H2P --> TEXT
  EDIT --> MODEL
  EDIT --> GEOM
  EDIT --> TEXT
  TEXT -- measure --> CHROMIUM
  EDIT -- get-file, update-file --> RPC
  EDIT -- inverse per writeId --> JOURNAL
  CHROMIUM -- launches --> CHROME
  CHROME -- loads with token --> RENDER
  WriteEngine -. shape types .-> CONV
```

The viewer never writes to Penpot: it reads through its own server functions
(`apps/viewer/src/lib/server/`) and renders with the converter. Writes only
go through `penpot-edit` (from the MCP or the CLI). `apps/electron` wraps the
viewer as a desktop app.

## A read: `get_html`

```mermaid
sequenceDiagram
  participant AI as AI client
  participant MCP as apps/mcp
  participant EDIT as penpot-edit client + replica
  participant P as Penpot RPC
  participant CONV as converter
  AI->>MCP: get_html fileId, shapeId
  MCP->>MCP: resolve target from args, session file or state.json
  MCP->>EDIT: readFile
  EDIT->>P: get-file Transit, or a cheap revision check
  P-->>EDIT: file data
  EDIT-->>MCP: ReplicaFile, cached per revn
  MCP->>CONV: shapeToCode / pageToCode
  CONV-->>MCP: HTML or JSX + CSS, sizes per part
  MCP->>MCP: noteRead records the base revn of every layer shown
  MCP-->>AI: code, or an outline of parts past maxChars, plus warnings
```

`editable: true` returns `markup`'s `toEditableMarkup` instead (the dialect
`write_markup` patches), and the MCP keeps that snapshot as the patch's base.

## A write: `write_markup` / `edit`

```mermaid
sequenceDiagram
  participant AI as AI client
  participant MCP as apps/mcp
  participant MK as markup / html-to-penpot
  participant CH as Chromium
  participant ED as penpot-edit
  participant P as Penpot RPC
  participant J as Undo journal
  AI->>MCP: write_markup patch or import, or edit ops
  alt write_markup
    MCP->>MK: planMarkupPatch / planMarkupImport
    MK->>CH: lay out and measure HTML and text
    CH-->>MK: boxes, text position-data
    MK->>ED: shapes and edits to plan
  else edit / components / tokens
    MCP->>ED: typed ops to planners
  end
  ED->>ED: plan changes, inverse, preconditions, diff
  ED->>ED: layout reflow + component sync, then simulate and lint
  Note over ED: dryRun stops here
  ED->>ED: lock file, recheck preconditions and basedOn
  ED->>P: update-file, one Transit request
  P-->>ED: new revn, lagged changes
  ED->>J: inverse under writeId
  ED-->>MCP: WriteResult
  MCP-->>AI: writeId, diff, all warnings, layout lint, failed preconditions
```

Full lifecycle, concurrency rules and backend quirks:
[`write-engine.md`](write-engine.md#a-write-end-to-end).

## Modules

| Module                    | Responsibility                                                               | Key entry points                                                                                                                             |
| ------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/mcp`                | MCP server: read and write tools, sessions, Penpot-rendered screenshots      | `src/server.ts`, `src/runtime.ts`, `src/session.ts`, `src/tools/write/run.ts`, `src/render/penpot-render.ts`                                 |
| `apps/cli`                | The engine for scripts and CI: tokens/icons sync, markup, lint, undo, render | `src/main.ts`, `src/commands/*.ts`                                                                                                           |
| `apps/viewer`             | Browse files as HTML, export code, publish the selection to the MCP          | `src/lib/server/penpot-api.ts`, `src/lib/server/mcp-state.ts`                                                                                |
| `packages/converter`      | Penpot shapes to HTML/CSS (read mode) and code export                        | `src/converter/index.ts` (`convertPage`, `convertShape`), `src/converter/shape-code.ts`                                                      |
| `packages/markup`         | Editable markup out, patches and imports back in                             | `src/serialize.ts` (`toEditableMarkup`), `src/patch.ts` (`planMarkupPatch`), `src/import.ts` (`planMarkupImport`)                            |
| `packages/html-to-penpot` | HTML+CSS to Penpot shapes, laid out by Chromium                              | `src/index.ts` (`buildShapesFromHtml`, `htmlToChanges`)                                                                                      |
| `packages/penpot-edit`    | Client, replica, planners, layout, simulate, `executeWrite`, journal, lint   | `src/execute.ts`, `src/client/client.ts`, `src/replica.ts`, `src/ops/plan.ts`, `src/layout/engine.ts`, `src/journal.ts`, `src/lint/index.ts` |
| `packages/penpot-model`   | Change and shape types, schemas, Transit codec and wire encoder              | `src/changes.ts`, `src/schemas.ts` (`validateChanges`), `src/transit.ts`, `src/wire.ts`                                                      |
| `packages/penpot-geom`    | Geometry: matrices, selrect/transform, path parse, SVG to shapes             | `src/shape-geometry.ts`, `src/path/`, `src/svg/to-specs.ts`                                                                                  |
| `packages/penpot-text`    | Text content model, fonts, position-data matching Penpot's renderers         | `src/content.ts`, `src/measure.ts`, `src/fonts/`                                                                                             |
| `packages/local-state`    | The Penpot login and selection saved on this computer                        | `src/state-file.ts`, `src/login.ts`                                                                                                          |
| `packages/chromium`       | One shared headless Chromium per set of launch flags, idle close             | `src/index.ts` (`sharedChromium`)                                                                                                            |

## Where state lives

- **`~/.config/penpot-tools/state.json`** (0600; shape and
  writing in `packages/local-state`): token, instance URL, whether the agent
  may edit (the MCP's connect page, `apps/mcp/src/connect`) and the selected
  file/page/shape with `selectionChangedAt` (the viewer). The MCP re-reads it
  on every call (`apps/mcp/src/state.ts`). Env vars win over it, and `fileId`
  over the selection.
- **Session target** (`apps/mcp/src/session.ts`): a call without `fileId`
  acts on the most recent intent, the agent's last real write or the viewer
  selection's last change, whichever came later. Every result prints its
  `target:` and where it came from, once per session and again when it changes.
- **Undo journal**: `~/.config/penpot-tools/journal/<fileId>.jsonl`
  (`PENPOT_JOURNAL_DIR`), one inverse per `writeId`; lock files in
  `~/.config/penpot-tools/locks`. Shared by the MCP and the CLI.
- **In-process caches** (MCP): one `PenpotClient` + `ReplicaStore` per
  instance and token (refetch only when the revn moves, asked once per tool call
  and again under a write's lock; foreign change log for `basedOn`), read
  snapshots and read bases per layer (`runtime.ts`), page and layer code per
  state of what it was built from (`code-cache.ts`), renders per
  revn/page/layers/size (`shots.ts`), the editor-renderer choice (one minute, then
  read again beside the call that uses it).
- **Render page files**: `~/.cache/penpot-tools/render` (`PENPOT_CACHE_DIR`,
  `render/disk-cache.ts`): Penpot's versioned scripts, wasm and fonts between
  sessions, never designs or anything behind the token.
- **Semantic tags** chosen in the viewer:
  `~/.config/penpot-tools/semantics/<fileId>.json` (`converter/semantics-store`).

## Renderer choice

The Penpot editor runs one of two layout + text renderer pairs and saves what
it computes: WASM (`render-wasm/v1`) or the CLJS layout with the SVG text
renderer. A write must lay out and measure as the designer's editor does, or
boards jump on the next touch. `executeWrite` picks one per write
(`writeRenderer` in `penpot-edit/src/execute.ts`): `PENPOT_EDITOR_RENDERER`,
else the instance flags + the token owner's profile setting
(`client/editor-renderer.ts`). The layout engine has both
(`layout/flex.ts` / `grid.ts` vs `flex-cljs.ts` / `grid-cljs.ts`), and
penpot-text measures with the same renderer. Details:
[Which layout the editor runs](write-engine.md#which-layout-the-editor-runs).
Screenshots are separate: they come from Penpot's own `render.html`, never
from our layout.

## Safety

- **Atomic writes**: one tool call is one plan and one `update-file`, which
  Penpot applies all or nothing. A per-file queue + lockfile serialises
  writers across processes.
- **Preconditions and `basedOn`**: a plan carries hashes of what it read; an
  attribute someone else changed since the agent's read (per-layer base, or
  the explicit `basedOn` revn, or the patch header's snapshot) refuses the
  whole call with old → new values. Unrelated edits by others are kept.
- **Simulate first**: every plan is applied to a copy of the replica and
  validated before sending; `dryRun` returns that preview without writing.
- **Bulk guards** (`apps/mcp/src/tools/write/bulk-guard.ts`): `expect: N`
  refuses an op that reaches a different number of layers; removing more
  than 50 layers needs `confirm: true`. Nothing is deleted unless asked
  (`prune`, `force`).
- **Undo**: every write's inverse is journaled; `undo({writeId})` is itself a
  checked, undoable write. Comment writes are journaled too: `undo` sends
  the inverse comment calls (a deleted comment comes back as a new one).
- **Read-only mode**: `PENPOT_MCP_MODE=read-only` registers no write tool.
  Without it the user chooses on the connect page; while editing is off the
  write tools are hidden and refused (`apps/mcp/src/editing.ts`).
- **The token never goes through the agent**: the connect page takes it from
  the user's browser to the state file. It listens on 127.0.0.1 at a random
  port and path, and checks `Host` and `Origin`
  (`apps/mcp/src/connect/connect-server.ts`).

## Further reading

- [`write-engine.md`](write-engine.md): rules, package map, write lifecycle,
  concurrency, Penpot facts.
- [`penpot-deviations.md`](penpot-deviations.md): where the engine differs
  from Penpot on purpose.
- [`packages/converter/CLAUDE.md`](../packages/converter/CLAUDE.md),
  [`packages/html-to-penpot/CLAUDE.md`](../packages/html-to-penpot/CLAUDE.md),
  [`packages/chromium/README.md`](../packages/chromium/README.md).
- [`apps/mcp/README.md`](../apps/mcp/README.md),
  [`apps/cli/README.md`](../apps/cli/README.md),
  [`development.md`](development.md),
  [`connecting-to-penpot.md`](connecting-to-penpot.md).
