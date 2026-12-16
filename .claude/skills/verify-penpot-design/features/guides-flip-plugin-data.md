# Guides, layout grids, flip and plugin data

A designer asks for ruler guides (free or attached to a board), board layout
grids (columns, rows, square), a mirrored layer, or data a Penpot plugin will
read. Each lands in the file exactly as the Penpot editor or a plugin would
store it, a dry run writes nothing, and `undo` takes it back.

## Sub-features

- `ruler-guides`: `pages` add-guide / update-guide / remove-guide; a board
  guide (`board`) follows the board when it moves.
- `layout-grids`: `edit` `set` `grids` on a board (Penpot's "Guides" panel);
  missing params from Penpot's defaults.
- `flip`: `edit` `flip` (Shift+H / Shift+V over the selection) and `set`
  `flipX` / `flipY` (per layer).
- `plugin-data`: `edit` `set` `pluginData` (layers), `pages`
  `set-plugin-data` (page, `scope: "file" | "color" | "typography" |
"component"` with `id`), as read by `getSharedPluginData(namespace, key)`
  (plain namespace → stored `:shared/<ns>`) or the plugin's own
  `getPluginData(key)` (namespace = the plugin's UUID → `:plugin/<uuid>`);
  `":name"` is stored verbatim (no plugin API reads it).

## How to get to it (user POV)

- "Add a 12-column grid to the card": `edit` `set` `{grids:[{type:"column",size:12}]}`.
- "Put a guide 40 px from the card's top": `pages` add-guide `{axis:"y", position:40, board:<id>}`.
- "Mirror the arrow": `edit` `flip {axis:"horizontal"}`.
- "Tag this layer for my plugin": `edit` `set` `{pluginData:{ns:{key:"value"}}}`.

## Driving it with ppv

Preconditions: `ppv doctor` prints `DOCTOR OK`; a run with a board holding a
rect, a text and an asymmetric `<svg>` path (`write_markup` import).

- **Editor reference.** A second run with the same import, flipped in the
  real editor: `node <evidence>/probes/editor-act.mjs <run>/run.json
flip-actions.json <prefix>` (Playwright, logs in as the ppv bot, expands
  the layer tree, clicks a layer name, presses `Shift+H` / `Shift+V`; a
  `mouse` action drags from a ruler to make a guide). Snapshot both runs and
  diff the layers (`probes/diffshapes.mjs`): only random text keys differ.
- **What a plugin reads.** `node <evidence>/probes/plugin-act.mjs
<run>/run.json plugin-read.js` opens the editor and loads an inline-code
  plugin through Penpot's own `globalThis.ɵloadPlugin({pluginId, name,
code, host:'', permissions})`; the plugin `console.log`s
  `getSharedPluginData`, `board.guides`, `page.rulerGuides`, `flipX`.
- **Stored keys.** `ppv snapshot` (JSON camel-cases keyword namespaces:
  `:my-plugin` and `:shared/my-plugin` both print as `myPlugin`); read the
  transit form (`get-file` with `Accept: application/transit+json`) to see
  the real plugin-data keyword.
- `ppv editor $R` shows guides and grids on the canvas.

## Gotchas

- Proof run 2026-12-14, `2ef4bd4` (runs `20261214-195159-slice-d`,
  `20261214-195329-ref-editor`, evidence in
  `tmp/verify/designer-report/2ef4bd4/D`): flip identical to the editor's
  (`transform` a=-1, mirrored `points`, path `content` transformed); grids
  match Penpot's defaults and schema and a plugin reads them as
  `board.guides`; guides match the editor's (`frame-id` omitted instead of
  `null` for a free guide, optional in Penpot's schema); board guide moved
  with its board; undo restored each.
- Fixed at `4cfbe54` (was FAIL at `2ef4bd4`): `"my-plugin"` is stored as
  `:shared/my-plugin`, a UUID namespace as `:plugin/<uuid>`. Proof run
  2026-12-15 (`tmp/verify/designer-report/4cfbe54/D`, run
  `20261215-152316-plugin`, `probes/plugin-read3.js`): a real plugin read the
  shape's shared and private data, the page, the file, a library colour,
  typography and component; after `undo` (no `fileId`) the undone ones read
  `null`. Overview shows `pluginData:my-plugin,<uuid>,:raw-tool` and `Page
plugin data: …`; the diff lists `~ Card [pluginData]`, `~ page … [guide
added]`, `~ color "Brand" [pluginData my-plugin]`.
- The plugin harness loads with `pluginId
00000000-0000-0000-0000-00000000a11d`: write that UUID as a namespace to
  test `getPluginData`.
- `page.rulerGuides` lists only free guides (Penpot filters out board
  guides); board guides are `board.rulerGuides`.
- `pages` takes no top-level `pageId`: put it on each op.
- Each `ppv mcp` call is a new MCP process: session state (the last write's
  page, uploaded media ids) does not carry over. Drive multi-step journeys
  with one session (`probes/session.mjs`).
- Proof run 2026-12-15, `8ca3e6f` (evidence
  `tmp/verify/designer-report/8ca3e6f/D`, runs `20261215-163831-slice-d`,
  `20261215-164108-ref-editor`; probes `probes/session.mjs`,
  `probes/plugin-act.mjs`, `probes/flipdiff.mjs`): guides (free, board,
  colour), grids (Penpot's defaults), flip (`flip` and `set flipX/flipY`)
  and plugin data (layer shared + private, page, file, colour, typography,
  component) PASS; a real plugin read each; the editor reference (plugin
  `flipX = true`, `addRulerGuide`) stores the same keys; undo restored each
  in reverse order. FAIL (medium): a `pluginData` / `set-plugin-data` write
  silently overwrites a key someone else changed after the agent's read (no
  precondition), while guides and layer attributes are refused.
- Plugins that write (`flipX = …`, `addRulerGuide`, `setPluginData`) need
  the plugin registered on the profile first (`add-profile-plugin` RPC with
  `content:write`; `probes/reg-plugin.mjs add|remove`), then
  `ɵloadPlugin({…, host: ''})` with the same `pluginId`; a non-empty `host`
  makes the runtime fetch the code from it (SES then rejects the HTML).
- Concurrency probes: a second MCP session with the same journal dir (or the
  same profile through the MCP) counts as "ours"; make "someone else" with a
  raw `update-file` (fresh `sessionId`) from the probe instead.
- Proof run 2026-12-15, `9044ad3` (evidence
  `tmp/verify/designer-report/9044ad3/D`, run `20261215-200751-slice-d`;
  probes `probes/plugin-read.js`, `probes/plugin-read-lib.js`,
  `probes/c1-plugin-conc.mjs` … `c4-merge.mjs`): guides (free, board,
  colour; board guide followed a `move`; `board: null` frees it), grids
  (Penpot's schema and defaults; `grids` on a rect = warning, size 0
  refused), flip (`set flipX`, `flip` vertical; again = nothing to write),
  plugin data on layer / page / file / colour / typography PASS, each read
  by a real plugin; transit shows `:shared/my-plugin` and `:plugin/<uuid>`.
  The plugin-data precondition (FAIL at `8ca3e6f`) now holds: another
  writer's value for a key the write sets refuses it (shape, page, file),
  their other keys merge, undo keeps them.
- `get_page_overview` moves no read base (README): after a refused write,
  re-read with `get_html` of the layer, not the overview, or the retry is
  refused again.
- `copy-to-page` / `copy-to-file` also copy a board's ruler guides; Penpot's
  cross-page paste does not (`generate-duplicate-guides` looks on the
  target page).
- Proof run 2026-12-15, `284a4b8` (evidence
  `tmp/verify/designer-report/284a4b8/D`, runs `20261215-211640-slice-d`,
  `20261215-211640-slice-d-target`; scenarios `probes/s4-gfp.mjs`,
  `s8-undo-all.mjs`, `s10-libpd.mjs`, `s11-conc.mjs`, `s12-conc-grids.mjs`;
  plugins `probes/plugin-read.js`, `plugin-read-lib.js`, `plugin-write.js`;
  stored-key diff `probes/cmp.mjs`): guides, grids, flip, plugin data (layer
  shared + private, page, file, colour, typography, component) PASS, each
  read by a real plugin; flip identical to a plugin's `flipX = true` (float
  noise only); dry runs left revn and journal alone; undo of each in reverse
  left a plugin reading `null` (empty namespace maps remain, as Penpot's own
  nil `set-plugin-data`); another writer's plugin key or `grids` refuses the
  write. Low: `add-guide {axis:"horizontal"}` is refused without saying that
  a horizontal line is `axis:"y"`.
- Penpot's own `page.addRulerGuide(o, value, board)` stores `value` raw
  (board-relative) while the editor's drag, the plugin `position` setter and
  getter, and the MCP store page coordinates: compare MCP board guides with
  an editor drag or the `position` setter, not with `addRulerGuide`.
- Raw `update-file` probes that set keyword-valued attributes (`grids`
  `type`) need a transit body (`Content-Type: application/transit+json`):
  JSON leaves `"row"` a string and Penpot answers 500 `invalid shape`.
- Proof run 2026-12-15, `ff30c4f` (evidence
  `tmp/verify/designer-report/ff30c4f/D`, run `20261215-215813-slice-d`,
  single `ppv mcp` calls with args in `args/`; plugin probe
  `plugin-probe.mjs <teamId> <fileId> <pageId> <out.png>`, inline plugin with
  `pluginId 11111111-2222-3333-4444-555555555555`): guides (free, board +
  colour), grids (column + square, Penpot's schema and defaults), `set
flipX` / `flipY` (render mirrored; again = nothing to write; undo exact),
  plugin data on layer (shared + private), page, file, colour, typography,
  component PASS; transit shows `:shared/my-plugin` / `:plugin/<uuid>`; a
  real plugin read every value; dry runs left revn alone; undo of each, then
  undo of the undo, restored them; editor shows guides, grids, flip.
  Low: `move-to-page` drops a board guide's `color` (plain `move` keeps it).
- The plugin probe needs no `add-profile-plugin` for reads: `ɵloadPlugin`
  with `host: ''` and inline `code` and `content:read` / `library:read`.
- Proof run 2026-12-16, `df29ad4` (evidence
  `tmp/verify/designer-report/df29ad4/D`, run `20261215-225947-slice-d`;
  single `ppv mcp` calls through `m.sh <run> <tool> '<json>'`; plugin probe
  `plugin-probe.mjs <teamId> <fileId> <pageId> <out.png>`, Penpot's own
  validator `validate-probe.mjs` (same args; runs `debug.validate()` in the
  editor)): guides (free + colour, board; board guide followed `move`;
  `duplicate` copies it), grids (column / square / row with Penpot's
  schema and defaults; size 0 and `columns` refused), `set flipX` (Penpot
  render mirrored; again = nothing to write), plugin data on layer (shared
  - private), page, file, colour, typography, component PASS; a real
    plugin read every value plus `rulerGuides`, `guides` and `flipX`.
    FAIL (medium): undoing a board `move` after any other guide of the page
    changed leaves the board's guide behind (the guides precondition covers
    the whole page map; warned only as "depends on <pageId>").
    Low: `add-guide {board:"Card"}` (a name) answers "Card is not a board".
- `debug.validate()` in the editor (dev frontend build) is Penpot's own file
  validator: run it after any undo or copy that touches components.
- Proof run 2026-12-16, `70a7281` (evidence
  `tmp/verify/designer-report/70a7281/final`, run
  `20261216-000600-undo-slice`; single calls through `m.sh <run> <tool>
'<json>'`, guide dump `guides.mjs <snapshot> <pageId>`, editor + Penpot
  validator `editor-check.mjs <teamId> <fileId> <pageId> <out.png>`):
  `board` by id, name or path (`"A / B"`) on add / update / remove PASS;
  ambiguous name (lists both ids), unknown name and path (lists the page's
  boards), a rect or text name ("is not a board (a rect)") refused. Undo of a
  board `move` after another guide changed restores the board's guide
  (PASS); after its own guide changed, the guide keeps its later page
  coordinate and the answer says so, but it is no longer where the later
  write put it relative to the board (MEDIUM). Undo of `move-to-page` restores
  the board's guides with colour (PASS); FAIL (high) when the board's guide
  was changed on the target page: the old guide is re-added on the board's
  page and the changed one stays on the target page with a `frameId` of a
  board that is not there (same id on two pages). Undo of an import whose
  boards later got guides deletes the boards and leaves those guides
  dangling; the editor draws them as free full-canvas guides (MEDIUM).
- Pick writeIds from a response file by its number (`NN-<tool>`), not with
  `ls | tail -1`: `100-…` sorts before `70-…`.
- Proof run 2026-12-16, `6149260` (evidence
  `tmp/verify/designer-report/6149260/final2`, runs `*-s2-guides` (second),
  `*-s3-pages`, `*-s6-probes`; scenarios `probes/s2-guides.mjs`,
  `s3-pages.mjs`, `s6-probes.mjs`, one MCP session each through
  `probes/lib.mjs`; `probes/ev.mjs <run>` opens every page in the editor and
  runs Penpot's `debug.validate()`). PASS: undo of a board `move` after its
  own guide changed puts the board back and keeps the guide at the later
  board-relative offset (80), answer "moved with its board (-500 on x)";
  `move-to-page` + guide changed / added on the target + undo: one guide per
  id, on the board's page, at the later offset; another guide changed
  meanwhile → plain "undone"; undo of an import / `edit duplicate` /
  `copy-to-page` whose boards got guides removes them ("removed with its
  board"); `debug.validate()` 0 errors. FAIL (high): page `duplicate`, a
  guide on a board of the duplicate, undo the duplicate → the duplicate's
  layers are deleted, the page stays empty, and the guide lands on the
  ORIGINAL page's board of the same id (Penpot's duplicate-page keeps shape
  ids; `guidesWithTheirBoards` in `packages/penpot-edit/src/journal.ts`
  looks the board up on every page).
- A seed `<div>` with only a size and a background imports as a rect, not a
  board: give it a child (or `display:flex`) before `add-guide … board`.
- Proof run 2026-12-16, `c95ec9d` (evidence
  `tmp/verify/designer-report/c95ec9d/final3`, runs `*-s3-guides`,
  `*-s1-pages`, `*-s1b-pages`; scenario `probes/s3-guides.mjs`). Board
  guide `position` is board-relative on add / update (page coordinate in
  the stored guide). PASS: board `move` then its guide changed → undo puts
  the board back and keeps the later offset ("moved with its board (-50 on
  x)"); `move-to-page` then guide changed + a new guide on the target →
  undo: one guide per id, both on the board's page, colour kept; undo of an
  import / `edit duplicate` / `copy-to-page` whose board got a guide removes
  it ("removed with its board"); unrelated free and board guides changed
  meanwhile do not block a move undo and stay; page `duplicate` + guide on
  its board + undo keeps the page, the original page's board guide
  untouched. `debug.validate()` 0 errors on every page.
