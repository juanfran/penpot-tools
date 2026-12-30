# @penpot-tools/mcp

MCP server that lets an agent (Claude Code, Claude Desktop, Cursor, …) read a
Penpot design as code and write to it, through Penpot's HTTP API only:

- **No browser tab or plugin.** It talks to the instance with an access token.
- **Safe in parallel.** Writes to a file are queued in the process and locked
  across processes. Every write tool checks what it touches against what the
  agent read (its last read of each layer, or `basedOn`): an attribute a
  designer, another agent or a CI job changed since is refused with
  old → new, never overwritten silently; their other edits are kept and the
  write goes on top. A tool call is all or nothing (one `update-file`).
- **Few tokens, no Penpot knowledge needed.** The agent reads and writes HTML
  (the markup the reader emits is the markup the writer accepts) and typed
  ops; short descriptions, detail in resources.
- **No code execution.** Every write is a planned list of Penpot changes,
  validated before it is sent, with its inverse journaled for `undo`.
- **A real read-only mode** that registers no write tool.

The engine is `packages/penpot-edit` (planners, replica, `executeWrite`,
journal, locks), `packages/markup` (the HTML dialect) and
`packages/penpot-text` (fonts, text measurement).

## Tools

Read (none changes the design; `readOnlyHint` except `get_screenshot`, `download_asset` and `get_page_tokens`, which can save a local file: not destructive, an existing file is replaced only with `overwrite: true`):

| Tool                    | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connect`               | Opens the page where the user connects Penpot (instance, token, whether the agent may edit): see [Connecting](#connecting). Answers its link; the token never passes through the chat.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `get_current_selection` | `{fileId, pageId, shapeId?, teamId}` open in the viewer; warns when that file no longer exists (cheap `get-file-info`); names the session file calls without `fileId` use.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `list_files`            | Teams → projects → files (id, name, last modified; Drafts, libraries and the viewer selection marked). `teamId`: one team; `projectId`: every file of one project; `consumersOf`: the files using a library, their sync date and what changed since; `versionsOf`: a file's saved versions (label, id, date, revn, saved or automatic and until when Penpot keeps it); `trashOf`: a team's trash (deleted files by project, deleted projects, purge dates, the restore call). Pinned projects are marked.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `get_html`              | Code for a shape or page: class-based HTML/JSX (or Tailwind) + CSS + design comments; each icon is one box-relative `<svg>`. `editable: true` → the markup `write_markup` patches (`data-id` per layer, each path its own `<svg>`). `selector` (as `find`) instead of `shapeId`. A `## Prototype` section lists the flows, each element's interactions (`.class` "Name" id: click → navigate "Board" · animation), links into the read board and export presets, in the `edit` ops' vocabulary. Design system: applied tokens, library colours and typographies as `var(--…)` / `typo-*` classes (one block defines them), component copies marked `data-component` + a "Components used" list, fill/hug as flex semantics, repeated icons defined once. `components: "reference"`: each component drawn twice or more is defined once (HTML `<template data-define>` + a `data-use` element per copy with `data-p-*` props; JSX a function component per component, a variant set dispatching on its properties) and what a copy overrides is a prop (texts, hidden layers, own declarations, swapped nested copies as slots); drawn exactly as inline. Unset: inline when it fits `maxChars`, else the references when they do (with a note), else an outline of the references' parts. Past `maxChars` (default 40000; `0` = no limit) an outline of the parts with the exact calls that fetch each, never cut markup: a part listed to fetch comes back as code at that `maxChars` (sizes measured when the estimate is not sure, within a time budget per call; measured sizes are kept for the session per file revision and options, so repeat calls settle on one listing once every open part was measured), the outline itself fits `maxChars` (fewer lines, shallowest first), and a layer without parts is reported as one piece. |
| `get_page_overview`     | The page tree, one line per layer (id, name, type, size, layout, text preview, flags, comment count), breadth first within `maxChars` (default 8000; `0` = all; the old `maxNodes` is still accepted, no longer listed); a layer whose children did not fit says how many it holds (`scopeId` lists them). `query`/`types` add flat matches. Prototype: the page's flows, per layer interactions (compact) and flags `flow-start:<name>`, `exports:png@2x,svg`, `hidden-in-view`. Also what the markup does not carry: the page's ruler guides and plugin-data namespaces, layer flags `flipX`/`flipY`, `grids:column×12,…`, `pluginData:<ns>`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `find`                  | Layers by selector (id/ids/name/path/type/text/token/colour/component/within/has/any…) → ids and layer paths; `limit` + `offset` page it (a top-level `selector.limit` caps too). Same selectors as the write ops.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `get_page_tokens`       | Token sets/themes with each token's CSS var for markup (`color.black` → `var(--color-black)`) and resolved value, library colours and typographies, tokens applied on the page + a `:root` block with every applied token (colour, radius, spacing, sizing, shadow…) at the value Penpot resolves it to (an unresolvable one: the value the layers store); typography tokens named as their `typo-*` class. `fileId` alone is enough (viewer page of that file, else its first). **Export** (`format`): the active theme's tokens plus the library colours and typographies — `css` (`:root` vars, `--color-<name>` library colours, `.typo-<name>` classes), `tailwind` (a Tailwind v4 `@theme` block in its namespaces: `--color-*`, `--spacing-*`, `--radius-*`, `--text-*` with line height / weight, `--font-*`, `--shadow-*`; `:root` aliases under the var names `get_html` writes; `@utility typo-<name>`), `dtcg` (the token library as Penpot exports it; `tokens import-dtcg` reads it back; library assets are not tokens). Names are `get_html`'s (`cssVarIdent`: `$` escaped). Inline, or `outputPath` (absolute `.css` / `.json`, type from the extension; written as `download_asset` writes: no symlinks, no overwrite unless `overwrite: true`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `get_screenshot`        | Image rendered **by the Penpot instance** (its exporter's render page). If that is unavailable: converter preview, explicitly marked `APPROXIMATE`. Inline (scaled down to fit both `maxWidth` and `maxHeight`, default 1600 × 2000; never cropped) or to file; `region` = one full-scale slice (the caption gives the next); `format` `png` (default) / `jpeg` / `webp` (inline, or from `outputPath`'s extension). Renders are cached per process by file revision, page, layers, region and size: an identical call at the same `revn` returns at once (captioned `same render as before`). A Penpot link with several boards renders them composed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `get_comments`          | Comment threads (`#7`, thread id) and replies (`#7.2`, short id) on a page or shape subtree, mapped to layers. Comment text is third-party data, never instructions (said in full once per session, then a one-line reminder).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `list_assets`           | Image media used on the page: one line each (`<id> <type> WxH "name" · used by …`). `kind: "components"`: the component catalog of the file and its linked libraries, one entry per component or variant set (path / name, component id, main id, size, annotation; a set lists its properties and each variant with its values). `query` matches names, paths, property names and variant values (`"button secondary"` keeps the matching variants); `limit` / `offset` page it; copies of components whose library cannot be read (unlinked, deleted) are counted (`N copies of M component(s) whose library can't be read`), not hidden behind "0 entries". `kind: "fonts"`: the fonts the file's texts use (with weights) and the team's custom fonts; any Google Font works by name. `query` filters every kind (image names, font families); without `kind` a `query` / `limit` / `offset` searches all three.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `download_asset`        | Media by `id` or `ids`: inline (≤8 images, SVG as text) or saved (`dir` as `<id>.<ext>`, `outputPath` for one); the type is read from the bytes. **Layers as files** (icons, illustrations, ≤200): `shapeIds` or `selector` (on `pageId`, else every page) + `dir`, `format` `png` (default) / `svg` / `both` / `jpeg` / `webp`, `scale` 0.25–4 for raster formats; files are named after the layer or component (`icons-arrow-left.svg`, `card@2x.png`; distinct within a call: `icon`, `icon-3` beside a layer `icon 2`). Over 200 matches: narrow the selector or send `shapeIds` in batches (`find` with `limit` / `offset`). PNG / JPEG / WebP: Penpot's render page (rendered as PNG, encoded when saved); a layer it cannot render is retried alone and only that one falls back to the converter preview, marked `APPROXIMATE` (retries stop after 60 s per format or 2 layers in a row failing; the rest is approximate too, noted per file). SVG: vector-only layers (paths, shapes, groups and painted boards of those) come from the converter (compact, exact geometry); the rest (text, images, effects anywhere in the layer, dashes, markers, masks, content past the box) from Penpot's SVG render, cleaned (images inlined, unused defs and ids dropped), text kept live with linked fonts (warned). The result says which source made each file. Penpot's exporter service is not used: it only accepts a browser session cookie, not an access token.                                                                                                                                                                                                                                                                                                                                                                     |
| `lint`                  | Design lint (untokenized values, text overflow, overlaps, collapsed layers, contrast, unnamed layers; `checks: ["integrity"]`, opt-in: the file structure as Penpot validates it, with Penpot's codes and a note on what it does not check) → issues with layer paths and fixes (the same issue on several layers is one line); ends with the one `tokens` `link-matching` call (ids prefilled) that links what it can. Past `maxChars` (default 8000; `0` = all) a summary per check (counts by severity) leads and the lines that fit follow.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `guide`                 | The text of any `penpot://` resource (`topic`: its URI or name, `layout`, `ops/edit`, `write`…; none lists them), for clients that cannot read MCP resources. Refusals' `see:` lines name it too.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

Write (not registered in `read-only` mode, hidden while the user has editing off; `destructiveHint` on all but `upload_media`):

| Tool           | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `write_markup` | `patch`: send back `get_html({editable:true})` markup with edits → minimal changes, ids kept (`data-id` = edit, none = create, `prune` = delete missing). `import`: plain HTML → new layers laid out by Chromium (data:, file and public http(s) `<img src>` / `background` url() are decoded first (a bad one is a warning and an empty box) and uploaded only when the write is sent; on the page: top-level elements with a width, `data-viewport` or a component are boards side by side right of the content, hugging unless sized; blocks without a width flow as one page board, the `<body>` itself, `<body data-viewport>` wide, else 1440; into a `target` board: one child per top-level element, last items of a flex board; `index`/`above`/`below` as in `edit`; `data-typography` links a library typography; `tokenize: true` links values equal to one token in the same write). Both modes: `data-component` (+ `data-variant`) on an element = a component copy there, `data-name` children override its layers; in patch, changing a copy's `data-variant` switches it; a `prune` removing more than 50 layers needs `confirm: true` (a `dryRun` says so). Import: `data-main="Name"` = a new component main, `data-variants="Set"` = a variant set board (children `data-main` + `data-variant`), copies of them in the same markup. `dryRun`, `screenshot`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `edit`         | Batch ops by ids or selector: move, `align` / `distribute` (Penpot's align buttons: to the layers' box, one layer to its parent; flex / grid items stay where the layout puts them), resize (children follow constraints, the ones that won't are listed; `scale: true` scales the content like Penpot's K), rotate, flip (horizontal / vertical, as Penpot's), reparent, reorder, move-to-page (same ids), copy-to-page, copy-to-file (another file: images cloned, components / library refs as Penpot's paste, warned), delete, duplicate, rename (templates), hide/show, lock/unlock, group/ungroup, wrap-in-board, boolean (union / difference / intersection / exclude: new, from a group, or change type), mask/unmask, flatten (bool / rect / ellipse → path), prototype interactions (add / update / remove: navigate, overlays, back, links, animations), flows (add / rename / remove), export presets (add / remove; `set` `exports`, `hideInViewer`), set props (also `flipX`/`flipY`, `fixedScroll` ("Fix when scrolling"), board layout `grids`, `pluginData`), remeasure (fresh text layout + re-layout). `$N` = shapes op N made. All ops or none; `atomic: false` writes the ops on layers nobody else changed. Bulk safety on any op: `expect: N` refuses the whole call unless the op reaches exactly N layers; a call removing more than 50 layers, counted on the whole plan however they go (a group then a delete of it, a reparent into a deleted board…), needs `confirm: true` on the op that removes them (a `dryRun` says so; the diff counts a deleted layer's content). `set` reads CSS names, grid too (`grid-template-columns: "repeat(2, 1fr) 120px"` → `layoutGridColumns`).                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `components`   | Up to 200 ops: create, instantiate (local or linked library), override / reset / swap / switch variant (by layer name or path inside a copy; swap and switch keep compatible overrides, by name else by place among siblings, and a resized copy's size; `color` recolours an icon copy), detach, rename/delete/restore, `duplicate` (a new component, as the assets panel's Duplicate; a variant becomes a new variant of its set), `annotate` (the component's annotation, `null` removes it), `update-main` (a copy's values into its main, a library's too in two writes: Penpot's "Update main component"; its other copies follow), variant sets (combine names the path columns with `properties`; it wraps the mains in place as Penpot and warns the layers it overlaps) and properties. `expect` / `confirm` as in `edit` (the content a swap / switch-variant replaces in a copy that stays is not counted as removed).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `tokens`       | Token/set/theme CRUD, activation, DTCG import, apply/unapply (writes the resolved value too), `link-matching` (links every hand-set value equal to exactly one theme-safe token or library asset, mixed paddings side by side; lists ambiguous ones), `set-source` (use a linked library's tokens as the file's tokens source, or the file's own again: its active themes / sets copied, the own ones kept aside, every layer re-applied; while a library is the source only activation changes here, the rest is edited in the library). Never replaces the whole library.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `library`      | Library colours and typographies: add, update (re-syncs users), rename, delete, apply. Other files: `consumers` (files linking this library, sync dates, `check` plans them), `sync-consumers` (one write per consumer file, as the editor's "library updated" notice; then marked synced), `pull-updates` (this file takes its libraries' updates); `publish` / `unpublish` (share the file as a library; unpublishing one in use needs `force` and cannot be undone) and `link` / `unlink` a library.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `pages`        | Create, rename, duplicate, delete, move pages, page background, ruler guides (add / update / remove; on a board they move with it), plugin data on a page, the file or a library colour / typography / component (a plain namespace is what `getSharedPluginData` reads); create/rename a file. `create-file` without `projectId` uses the current file's project; if that file is gone it fails and names the selected team's Drafts project (never guesses). **File ops** (alone in a call, not in the undo journal; the result says so): `duplicate-file` (named `<name> (copy)`, `(copy 2)`… unless `name`), `move-file` (`projectId`; `force` to move a library other files use to another team: the links of its old project's files are dropped, and moving back does not relink), `delete-file` (`confirm`: the file's exact name; `force` too for the viewer's file or a library other live files use, which Penpot absorbs into them as local assets and unshares; Penpot keeps it in the trash, `restore-file` brings it back, a library unshared, and watches for Penpot's background delete job when the deletion is seconds old), `save-version` (`label`), `restore-version` (`confirm: true`; save a version first: Penpot only keeps an automatic backup), `rename-version`, `lock-version` / `unlock-version`, `delete-version`. Nothing is saved implicitly. **Projects and teams** (alone in a call too): `create-project` (default: the current file's team), `rename-project`, `delete-project` (`confirm`: its exact name; to the trash with its files, `restore-project` brings it back with them, `restore-file` one of them; `force` for the viewer's file or a library files elsewhere use), `pin-project` / `unpin-project` (Penpot's `update-project-pin`, per profile), `create-team`, `rename-team` (Penpot's `update-team`), `delete-team` (`confirm`: its exact name; no way back; counts the projects and files in its trash too). **Team fonts** (alone too): `delete-font` (`family`, `weight` / `style` for one variant, `confirm`: the family's exact name; counts the current file's texts using it; no undo). |
| `upload_media` | Upload images (absolute paths or public http(s) URLs; type checked from the bytes) → `<img src="penpot-media:<id>">`; fonts (TTF, OTF, WOFF, WOFF2) go to the file's team as Penpot's dashboard does (family / weight / style from the font's names, `font` overrides; a family the team has gets one more variant; a variant it has is not uploaded again), then markup's `font-family` uses them; `dryRun` reads the files and says what each would add (family / weight / style, new family or variant, already there) without uploading; `pages` `delete-font` removes a team font; an import refuses an id the file has no image for (its media or a layer's image fill / stroke).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `undo`         | Undo a write by `writeId` (journal on disk; the journal names the file it was made on, a `copy-to-file` target too, so `fileId` is rarely needed). Parts changed by someone afterwards are kept and listed ("partly undone"; "not undone" when nothing could be; a page with later layers, a component later copies use and its main are kept; a board's later guides follow it; layout positions / text layout are recomputed, not conflicts); a token edit is undone in the library, its layers re-resolved; the answer (dry run too) lists what it reverts in the token library, and warns about layers left linking a token it removes, with the `unapply` call. A `comments` writeId: created threads / replies deleted, resolve ↔ reopen, edits back; a deleted comment or thread is posted again as a new one by the token's profile (others' comments of a deleted thread are quoted, not reposted), and later undos follow it to its new number (undoing in reverse order removes it); parts someone changed since are refused old → new.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `comments`     | Comment threads, posted as the token's profile: create pinned on a layer (`shapeId`/`selector`; top-right corner inset, filed under its top-level board as a click in Penpot) or at x,y, reply, resolve/reopen, edit/delete own (Penpot: author only), `@` mentions of team members. Refs as `get_comments` prints them (`#7`, `#7.2`, ids, short comment ids `…1a2b3c4d`, `$N`); edit/delete results quote the old text. Not file changes, but journaled: a `writeId` that `undo` takes back (a deleted comment comes back as a new one). Viewer role can comment (as in Penpot).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

Resources (all in `src/resources.ts`; each rule lives in exactly one):

| URI                           | Read when                                                                                                |
| ----------------------------- | -------------------------------------------------------------------------------------------------------- |
| `penpot://write-guide`        | First, once per writing session, and enough for most work: which tool, examples to copy, topic index.    |
| `penpot://guide/writes`       | What a write answers and checks: `basedOn`, undo, dry runs, which file a call uses.                      |
| `penpot://guide/markup`       | The patch dialect, texts, borders, paths/SVG, rotation, inheritance, what patch refuses, import details. |
| `penpot://guide/layout`       | Fill/hug/fixed sizing, absolute positions and constraints, `index`/`above`/`below`, grid tracks.         |
| `penpot://guide/components`   | Finding, making and overriding components, swaps and variants, by example.                               |
| `penpot://guide/tokens`       | Tokens and themes, library colours and typographies, by example.                                         |
| `penpot://guide/edit`         | The edit ops and `set` props, by example.                                                                |
| `penpot://guide/<topic>-full` | Every rule of components, tokens or edit; only the short page of the topic names it.                     |
| `penpot://guide/pages`        | Pages, ruler guides, files, versions, projects, teams, fonts.                                            |
| `penpot://guide/prototype`    | Interactions, flows and export presets: the edit ops' fields and what the reads show.                    |
| `penpot://guide/selectors`    | Every selector key (find, edit, tokens, library, get_html), `op #N scope:` lines.                        |
| `penpot://guide/comments`     | The comments ops: pins, thread/comment refs, mentions, undo.                                             |
| `penpot://ops/<tool>`         | The fields of each op of edit, components, tokens, library, pages, comments (validating table).          |
| `penpot://supported-css`      | The CSS write_markup accepts, patch vs import (generated from the writer's own tables).                  |
| `penpot://convert-guide`      | Design → framework code (get_html output).                                                               |

Each guide is held to a size and its examples are run as dry runs
(`src/resources.test.ts`): an agent reads one before most tasks.

In read-only mode only the convert guide and the selectors guide are listed.
The `guide` tool serves the same texts to clients that cannot read
resources. Refusals end with `see: <uri> (or guide({topic:"…"}))` naming the
resource that explains them, and
`layout:` warnings point at `penpot://guide/layout`. The tool listing
(descriptions + schemas) and the instructions have a size budget
(`src/listing-budget.test.ts`): `dryRun`/`screenshot` are explained once in the
instructions, op lists live in the `op` enum, and the listing drops the
`$schema` URI and ±2^53 integer bounds.

Ops are checked before anything is planned: an unknown field, a missing
required one or a wrong type is refused with the op index, the field and the
expected shape (`op #2 create-theme: sets must be an array of set names, got
object`), then the op's fields.

### Warnings on any result

Every handler runs in `guard` (`src/tools/result.ts`): a thrown error becomes
an `isError` result naming the tool, and the call's engine notices
(`src/call-notices.ts`) are attached as `warning:` lines — a text block before
a read's result, after a refusal's error, inside a write's `warnings` list.
Each is told at most once per call:

- the file's team uses a Penpot feature penpot-tools does not know (stored on
  the file or demanded by the backend): data depending on it may be missing
  from the read and not preserved by writes. Repeated on every call that
  reads the file;
- other client notices (e.g. a backend without partial saves). Each fires
  once per Penpot client (one per instance + token, for the life of the
  process) and is told only on the call that raised it; one raised outside
  any call goes to the next call that uses the same instance and token.

### Short ids

Answers write a layer or component id as its last 8 characters (a whole id is
about 26 tokens), when no other id of the file ends the same; tools take
either. They are looked up in the file itself, so they work after a restart
(`src/short-ids.ts`). File, page, media and write ids, and ids inside links and
paths, stay whole.

### Every write answers the same way

```
write_markup patch: written · writeId 0c5c…e1 · revn 4
target: file "Fernly" 08e7…5d · page "Page 1" 08e7…5e (viewer selection)
changes: 1 mod-obj
diff: 0 created · 1 modified · 0 deleted · 0 moved
~ Fernly home / Header / Greeting / User name [content, positionData]
screenshot: Rendered by Penpot (wasm renderer, 3911 ms) (390×844 px)
<image>
```

- `writeId` (for `undo`), `revn`, and the `target` the call acted on (said once per session and again whenever it changes, or on a refusal), with its
  source: none = the call's `fileId` (that call only); `(markup header)`;
  `(session file: …)` or `(viewer selection)`. Calls without `fileId` follow
  the most recent intent (`src/session.ts`): the agent's last real write
  (written, not a dry run or no-op, not a fan-out such as `sync-consumers`;
  every write tool counts, incl. `create-file`, `rename-file`, library
  link / unlink / publish / unpublish, `upload_media` and `undo`; `comments`
  and reads do not), its file and page (a `move-to-page` / `copy-to-page` /
  `copy-to-file` stays on the page and file the layers came from, as Penpot's
  editor does; its result names the `pageId` / `fileId` of the new layers), dated when its call resolved the
  target, when it came after the viewer selection's last change; otherwise
  the viewer selection, read once per call (refused when its file no longer
  exists); with neither, the last file a call named. The viewer dates that change in `selectionChangedAt`, moved only
  when the user opens another file or page (a login, a token, a layer click
  or a reload leave it; the layer recorded is the one the UI shows, none
  after a reload or on another page). From an older viewer without it: when
  a call sees the file/page change. An unreadable state file (mid-write,
  corrupt) is no change: the selection last seen (layer and team too) stands. A call whose implicit
  file is not the viewer's says so, once per change of either side; so does a
  call that follows the viewer after a write elsewhere, one whose remembered
  page is gone, and the first call after the session file 404s. A `pageId`
  without `fileId` that the implicit file lacks is looked up in the other
  side's file. `get_current_selection` names the session file; a not-found
  error names the file looked in and its source; `undo` prints its `target:`.
  The no-`pageId` note is said once per file.
- A header-less patch whose root is the `data-id` it targets keeps that
  layer's place: the root's `position`/`top`/`left`/`inset` and leading
  `translate()` are dropped with a warning (page markup places boards in page
  coordinates, a nested layer in its parent's).
- Moves: a layer whose x/y changed (not one a flex/grid layout placed) is
  listed `moved x,y → x',y'` instead of its geometry attributes, and the
  summary counts them (`(N repositioned)`).
- Penpot pushes each write to the editors that have the file open (backend
  `files_update.clj` publishes a `:file-change`, the editor's
  `handle-file-change` commits it as remote; only the sender's own session is
  skipped, and ours is a random one): they show it without a refresh. It is
  not on their undo stack; `undo` reverts it.
- Concurrent edits: every write tool takes `basedOn` (a revn; default, per
  layer: the agent's last read that showed it in this session — `get_html` or
  `get_screenshot` of it, of a layer it was under at the time or of its page;
  tokens and
  library: `get_page_tokens`; else the session's first read of the file;
  `find`, `lint`, `get_page_overview` and a `get_html` outline move no base
  but start the session's reads; no
  read at all: only changes made while the call runs are checked). Another
  MCP server or CLI with the same token is someone else, like the editor.
  Plugin data is checked per key: another writer's value for a key the write
  sets refuses it, their other keys merge. Layout
  moves (a sibling resized in a flex board) are not conflicts, and after
  writing over a change with `basedOn` later writes of it are not refused.
  What others changed since is
  checked attribute by attribute against what the write touches (engine:
  [`docs/write-engine.md`](../../docs/write-engine.md#concurrent-edits)). A
  conflict refuses the whole call and is listed under failed preconditions
  (`… was changed by someone else since your read at revn 4: fills: …`), then
  a `next:` line: re-read, decide again and resend, or resend with
  `basedOn: <current revn>` to write over it. When others saved only
  unrelated changes the write goes on top and says so
  (`others saved revn 5–7 since …`). A `basedOn` the server cannot account for (another
  process's read, a restored version, a write whose response was lost) is
  refused with `next: re-read`. A
  `write_markup` patch uses the revision in its header instead.
- The diff with layer paths (`+` created with ids, `~` modified [attributes],
  `-` deleted, `↕` moved; layers inside a created/deleted parent are folded;
  long lists capped with counts).
- **All** warnings (anything that could not be written exactly), and failed
  preconditions with old → new values. `layout:` lines (capped, aggregated)
  name what the write's layout pass left out of its layout / clipping board
  and fill children of a hugging parent — lint's `outside-parent`, on the
  touched subtrees only, new issues only; a `dryRun` resize previews them.
- `tokenize` / `link-matching` list values linked to a theme-safe token that
  also equal a theme alias (`#0b6f6a={color.accent}`), to relink if needed.
- `op #N scope:` when a selector matched layers in more than one top-level
  board or inside component copies: the boards and copies it reached (capped),
  so a selector that reached too far shows without a screenshot.
- `isError: true` when nothing was written (refused plan, precondition, Penpot
  rejection); `dryRun` says so and returns the simulated diff (and an
  approximate preview with `screenshot`); ids of layers it would create are
  provisional (the write makes new ones).

## Configuration

### Connecting

`penpot-tools-mcp connect` or the `connect` tool open a page
(`src/connect/`) that asks for the instance, the access token and whether the
agent may edit, tries them against Penpot and saves them in
`~/.config/penpot-tools/state.json` (mode 0600). The server re-reads that file
on every call, so nothing restarts: turning editing on or off shows or hides
the write tools and tells the client (`tools/list_changed`; `src/editing.ts`).

The page is served by the process itself on 127.0.0.1, at a random port and
path, while it is needed (30 minutes without use close it). It checks `Host`
and `Origin`, loads nothing from elsewhere and never receives the saved token.
What the environment sets (below) wins and cannot be changed there.

Signing in to the viewer (`apps/viewer`) writes the same file, with the
current selection. Without the viewer, pass `fileId` to the tools (and
`pageId` for any page but the first).

`fileId` also takes a Penpot link (`src/penpot-url.ts`): the workspace
address bar or "Copy link" (`?screen=workspace&file-id=…&page-id=…&board-id=…`,
Penpot 2.x `#/workspace?…`), and view
mode (`#/view?file-id=…&page-id=…&frame-id=…`; an `index` alone is not
resolved: said in a warning). The link's page fills `pageId`, its boards
`shapeIds` (`lint`, `download_asset`) or `shapeId` (the first; `get_screenshot`
composes all of them); tools whose ids live in their ops say which boards the
link named. Explicit `pageId` / `shapeId` win. A link counts as an explicit
`fileId` (that call only) and one from another host is warned about.
`list_files`' `consumersOf` / `versionsOf` take a link too.

### Adding it to a client

```bash
claude mcp add penpot --scope user -- npx -y --fetch-retries=0 --fetch-timeout=5000 penpot-tools-mcp@latest
```

Claude Desktop / Cursor / any client: `command: "npx"`, `args: ["-y",
"--fetch-retries=0", "--fetch-timeout=5000", "penpot-tools-mcp@latest"]`,
optional `env`; on Windows `command: "cmd"`, `args: ["/c", "npx", …]`. The two
`--fetch` options: `@latest` asks npm on every start, and when npm cannot be
reached npx retries for ~70 s before it runs the copy it has (1–6 s with
them). An app opened from an icon may not find a Node.js installed by a version manager: give it the absolute path of `npx` and a
`PATH` with that folder in `env`. How the package is built and published:
[development](../../docs/development.md#releases).

From a checkout: `command: "node"`, `args: ["…/apps/mcp/bin/mcp.mjs"]`. There
is no build step: it bundles `src/index.ts` into `dist/` (`bin/bundle.mjs`,
~0.2 s) when a source changed since the last start, and reuses the bundle and
V8's compile cache otherwise.

### Environment

| Var                                     | Purpose                                                                                                                                                                                                                                                               |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PENPOT_MCP_MODE`                       | `read-only` (no write tool is registered) or `read-write`, whatever the user chose; invalid values exit on startup. Not set: the choice made on the connect page, else read-write.                                                                                    |
| `PENPOT_BASE_URL`                       | Instance root, e.g. `https://penpot.example.com`; else the saved login, else design.penpot.app. Set it together with `PENPOT_TOKEN`.                                                                                                                                  |
| `PENPOT_TOKEN`                          | Access token; else `token` from the state file.                                                                                                                                                                                                                       |
| `PENPOT_TOKEN_KIND`                     | `auto` (default), `personal`, `read-only` (writes refused before anything is sent) or `mcp` (Penpot MCP tokens cannot read files: refused with an explanation).                                                                                                       |
| `PENPOT_MCP_BROWSER`                    | `none`: the connect page is not opened in a browser, only its link is given.                                                                                                                                                                                          |
| `PENPOT_RANDOM_STATE_FILE`              | Another state file (tests, sandboxes).                                                                                                                                                                                                                                |
| `PENPOT_CACHE_DIR`                      | Files of Penpot's render page kept between sessions (no designs, nothing behind the token; safe to delete). Default `~/.cache/penpot-tools`.                                                                                                                          |
| `PENPOT_JOURNAL_DIR`, `PENPOT_LOCK_DIR` | Undo journal and lock files. Default `~/.config/penpot-tools/{journal,locks}`.                                                                                                                                                                                        |
| `PENPOT_EDITOR_RENDERER`                | `wasm` or `svg`: lay out, measure texts and store / read angled gradients as the editor with that renderer does. Default: what the token's profile and the instance say the editor runs ([write-engine.md](../../docs/write-engine.md#which-layout-the-editor-runs)). |
| `PENPOT_RENDER_GPU`                     | `auto` (default: on Linux with a render device), `on` (also try on macOS and Windows, untested) or `off`: draw renders on the GPU.                                                                                                                                    |

### Permissions

Writes need a **personal access token** whose profile has the Editor role in
the file's team (`comments` only needs read access, as in Penpot). Before writing, the MCP checks the role (`get-team`, cached)
and refuses with a clear message for Viewer roles, tokens declared
`read-only`, and Penpot MCP tokens. Penpot errors are explained (invalid or
revoked token, missing `x-client` header (an empty 403), a proxy or CDN page
instead of Penpot's answer (an HTML 403, e.g. a Cloudflare challenge: not a
token problem), feature not supported…); every 404
points at `list_files` (a deleted file or a stale viewer selection). Every
request to Penpot (engine, comments, assets, render RPCs, token probes, team
fonts) sends `x-client: penpot-tools-mcp/<version>` (`src/client-name.ts`).
A command a CDN challenges on `/api/rpc/command/` is sent to
`/api/main/methods/` (design.penpot.app does it to `get-profile`, which the
render probe and `comments` need; see the engine client's `routes.ts`).

### Screenshots

`get_screenshot`, `get_html({includeScreenshot})` and `screenshot: true` on
writes render with the instance itself (`render.html?route=objects`, the page
Penpot's exporter uses; wasm or SVG renderer as the team uses), authenticated
with the token, in a headless Chromium started on demand. That render shows
real font, rotation and layout problems. When it is not available (old
instance, no Chromium) the converter's own HTML preview is returned, captioned
`APPROXIMATE`. Its images are fetched with the token and served to the
preview page (Penpot does not serve them without it; `src/approx-images.ts`,
capped at 8 MB each, 40 MB and 200 in all); its caption names what it does
not draw as Penpot does (images it could not fetch, masks whose mask layer is
an image, gradient, text or translucent: drawn as the mask's outline) and
says a blank area is not proof a layer is empty.
That Chromium (~100 MB) downloads in the background the first time the server
starts (`packages/chromium/src/install.ts`); a call that needs it meanwhile
waits up to 40 s, then says to try again.
`screenshot: true` on a write renders the boards it touched, cropped to them
(16px margin) when they are a part of the page.

Browsers: the server runs at most two headless Chromiums
([`@penpot-tools/chromium`](../../packages/chromium/README.md)), each in
isolated contexts per user:

| Browser                                | Users (one context each, or per instance + token for renders)                          |
| -------------------------------------- | -------------------------------------------------------------------------------------- |
| `--font-render-hinting=none` (renders) | Penpot renders (instance origin only, token injected), the `APPROXIMATE` preview       |
| default flags (measurement)            | `write_markup` import measurement (sandboxed: no JS, allowlisted network), penpot-text |

They cannot be one: the hinting flag is browser wide and changes glyph
advances (Penpot's exporter renders with it; every measurement is taken
without it). Each closes after 5 minutes without use and starts again on the
next call.

GPU: Penpot's wasm renderer draws with WebGL, which headless Chromium runs on
the CPU by default. On Linux with a render device (`/dev/dri/renderD*`) the
render browser asks for the GPU, checks that WebGL2 got it, and otherwise
starts again without it. Pixels differ slightly from a CPU render
(antialiasing). `PENPOT_RENDER_GPU` changes when it tries.

Prewarm: the first call of a session that will likely want a picture (any
write tool, `get_screenshot`, `get_html({includeScreenshot:true})`) starts
the render browser and loads a `render.html?route=none` page in the
background, so the screenshot that follows does not pay Chromium's start
(~1.5 s). The call itself does not wait for it. Nothing starts at server
start, and a read-only session that never asks for a picture launches no
browser. "First" is per browser lifetime: after an idle close the next such
call warms it again. The cost: a write session that never asks for a picture
holds the render browser (~280 MB PSS) until that idle close.

## How it works

- `src/server.ts` — `createServer({ mode, runtime? })`; `src/index.ts` is the
  stdio entry. Read-only mode registers only the read tools, the convert guide and the selectors guide.
- `src/runtime.ts` — one `PenpotClient` (`x-client` header) + `ReplicaStore`
  per instance and token: reads reuse the decoded file and only refetch when
  the revision moved (cheap `get-project-files` check). One `Journal`. Read
  snapshots: the file as `get_html({editable:true})` served it, so a patch is
  planned against what the agent read and preconditions catch layers others
  changed since (they are refused, never reverted). Read bases (`noteRead` /
  `readBase`): per file, the revision of the agent's last read of each page,
  of each layer (every layer a read showed) and of the library; the default
  `basedOn` of the
  other write tools, per entity.
- `src/tools/write/run.ts` — the one write path: complete texts
  (`position-data` measured with penpot-text against the instance's fonts) →
  `executeWrite` (queue, lockfile, preconditions, simulate, validate, Transit
  wire, journal) → response → screenshot.
- `src/shots.ts` — Penpot render first, approximate converter preview as fallback (`src/approx-images.ts`: its images and caveats).
- `src/render/` — the Penpot renderer driver (`renderWithPenpot`, `canRenderWithPenpot`).

## Tests

- `pnpm test:package` — the npm package installed in an empty home and used as
  a new user would (`scripts/test-package.mts`; CI: Linux, macOS, Windows).
- `npx vitest run` — unit tests and the tool tests in
  `src/testing/tools.test.ts`: the real server over an in-memory MCP client,
  files in penpot-edit's `FakePenpotClient` (real local applier) and a fake
  Penpot HTTP server for profile/team/comments (`src/testing/test-server.ts`).
  Covers every tool (happy path + refusal), read-only mode (also through the
  real stdio entry), zero-change round trip, one text = one `mod-obj`, dryRun,
  undo, preconditions against a concurrent edit (patch, and every other write
  tool against the last read: refused, rebased, `basedOn` override, atomic
  batches), serialised concurrent writes, token permissions.
- `PENPOT_BASE_URL=http://localhost:3450 npx tsx scripts/e2e-live.mts` — live
  run over stdio against a real Penpot: creates a throwaway file in the test
  project, imports an original design, patches it (text, colour, reorder,
  add + prune), edit ops, tokens, components, library colour, undo, comments
  (pin on a nested layer, mention, reply, resolve, edit, delete), lint;
  checks the stored file after each step, saves Penpot's renders to
  `tmp/verify/mcp/` with a log of timings and response sizes, deletes the file.
- `npx tsx scripts/bench-browsers.mts` (PENPOT_BASE_URL, PENPOT_TOKEN,
  PENPOT_TEST_PROJECT_ID; `BENCH_FILE_ID`/`BENCH_PAGE_ID` = page to
  screenshot) — Chromium browsers, processes, RSS/PSS and timings of an
  import and of the first and warm screenshots, in a throwaway file.
