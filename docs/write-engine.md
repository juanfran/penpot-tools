# Write engine

How penpot-tools writes to Penpot: the rules every write path keeps, which
package owns what, and how a tool call becomes an `update-file`. Package
internals live in each package's README / AGENTS.md; this file is the map.

## Rules

1. **No Penpot code.** Nothing compiled from or copied out of Penpot's
   `common/` or `@penpot/library`. Penpot's source is read as a spec.
2. **Penpot is the oracle, over HTTP.** What we mirror (geometry, text
   layout, touched groups, component sync, wire quirks) is checked against a
   real instance by the live suites (`pnpm test:conformance`), which run only
   on demand. Not every behaviour has a case yet: add one with each new one.
3. **No silent data loss.** Whatever cannot be expressed in Penpot goes to
   `warnings`; nothing deletes more than was asked (`prune`, `force` are
   explicit); `simulate` refuses accidental removals unless the plan declares
   the intent (`WritePlan.intents`).
4. **Writing is editing what was read.** The editable markup
   (`get_html({editable:true})`) is the format `write_markup` patches, and an
   unchanged round trip writes nothing.
5. **Help, don't gatekeep.** Whatever Penpot's API accepts, the tools allow:
   checks exist to prevent mistakes, not to narrow what can be done. A write is
   refused only when Penpot would reject it or store invalid data, when it
   would delete more than was asked (with an explicit override such as
   `confirm`), or to protect the machine (private-network fetches, unbounded
   file reads, sizes that would hang or exhaust memory). Anything else that
   looks like a mistake is written in its closest valid form and explained in
   `warnings`, the way a browser drops an invalid CSS declaration.

## Packages

| Package                   | Owns                                                                                                                                                                        |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/penpot-model`   | Change and shape types, schemas (`validateChanges`), Transit codec and the typed `update-file` wire encoder                                                                 |
| `packages/penpot-geom`    | Matrices, selrect/points/transform, move/resize/rotate patches, path parse/serialize, SVG → shape specs                                                                     |
| `packages/penpot-text`    | Text content model, font catalog/resolution, position-data measurement matching Penpot's renderers                                                                          |
| `packages/chromium`       | The process-wide headless Chromium per set of launch flags (lazy, idle close); every user opens its own contexts                                                            |
| `packages/html-to-penpot` | HTML+CSS → shapes (sandboxed Chromium measure, layout, visuals, text)                                                                                                       |
| `packages/markup`         | Editable markup out (`toEditableMarkup`) and patches back in (`planMarkupPatch`, `planMarkupImport`)                                                                        |
| `packages/penpot-edit`    | The engine: client, replica, planners (`ops`, `find`, `pages`, `tokens`, `library`, `components`), apply/inverse/simulate, preconditions, `executeWrite`/undo journal, lint |
| `apps/mcp`                | MCP tools on top of the engine, Penpot-rendered screenshots (`src/render`)                                                                                                  |
| `apps/cli`                | `penpot-tools` CLI (tokens/icons sync, markup, lint, undo, render) for scripts and CI                                                                                       |

## A write, end to end

1. **Read.** `PenpotClient.getFile` (one Transit request; keeps token ids the
   JSON API drops) fills the `ReplicaStore`. Later reads cost a 304
   (`getFileIfChanged`) or a `getRevision` while the revision is unchanged.
   What other sessions changed goes to the store's foreign change log
   (`changelog.ts`): entity, attributes and the value before, from the
   refetch (old vs new replica, ~0.1 s for 10k shapes) or from the `lagged`
   rows replayed after our own write. Our own writes are not logged.
2. **Plan.** A planner turns intent into a `WritePlan`: `changes`, their
   `inverse`, `preconditions` (hashes of the attributes it read), a `diff` for
   the caller, `warnings`, `rootIds`. Planners are pure: no I/O.
3. **Layout + component sync.** What the editor does client side after an
   edit, and the backend never does: `withLayout` (`penpot-edit/src/layout`)
   re-lays out every flex/grid board the changes affect and its hugging
   ancestors (the editor's layout, re-implemented in both its versions, the
   one the user's editor runs: [Which layout the editor runs](#which-layout-the-editor-runs);
   texts it resizes are measured with penpot-text for the same renderer), then `withComponentSync` makes copies follow
   the mains, then layout again on what the sync changed, until stable. Both
   append ordinary `mod-obj`s (`ignoreTouched`, as the editor) that the
   inverse, preconditions and diff cover; the diff folds them per board
   ("reflowed N layers") and per copy. An exact undo does not re-lay out nor
   re-sync copies (its inverse restores the old geometry and the copies the
   write's sync changed; a second sync would rebuild what was already missing,
   a copy child someone else removed); a partial or out-of-order one does.
   Every write path passes the same text measurer (undo included): any text
   the changes leave without position-data, inside a layout or not, is
   measured; a copy text the sync moves keeps its glyphs on its box. The
   `remeasure` edit op (`WritePlan.remeasure`) forces it on subtrees.
4. **Simulate.** `simulate` applies the plan to a copy of the replica with the
   local applier (`apply/`), checks postconditions and data-loss hazards.
   Lint's layout checks run on the subtrees the write touched or re-laid out
   (`lint/fit.ts`): what it pushed out of its board comes back as `layout:`
   warnings; a min / max size the write leaves on an axis that fits its
   content, which Penpot up to 2.20 ignores, is warned (`lint/hug-bounds.ts`).
   A flex board the write re-laid out whose `fill` layers with a min / max
   Penpot now sizes unlike CSS flexbox in the same box (equal shares from the
   min vs a 0 basis with clamped items frozen) is warned once, with both
   sizes and the resize ops for CSS's (`lint/fill-shares.ts`; not a gap the
   board already had).
   `dryRun` stops here and returns the preview.
5. **Send.** `executeWrite` takes the per-file lock (in-process queue + file
   lock across processes), re-checks preconditions against the latest
   revision (a shape changed by someone else since the read is refused with
   old → new values; unrelated edits are kept), encodes the changes as
   Transit and calls `update-file` (`update-file-v2` on Penpot ≥ 2.21, chosen
   by the client). With `basedOn` (the revision the caller
   read; see [Concurrent edits](#concurrent-edits)) the preconditions are
   also checked against what others changed since then. Work that must not
   happen for a refused write runs in `beforeSend`, after every check: its
   substitutions (write_markup's placeholder media ids → the ids of the
   images uploaded only then) reach the changes, journal and result, and the
   replica is refetched.
6. **Commit.** Other sessions' `lagged` changes are replayed into the replica,
   ours applied once (Penpot ≥ 2.21 does not send them: the write warns and
   the next read refetches); the inverse goes to the undo journal under a `writeId`.
   `undo({writeId})` is another `executeWrite` of the inverse, itself undoable.
   Derived attributes changed since (a text's position-data, a layout's
   positions and fill/hug/auto sizes) are not conflicts: the inverse skips
   them and the layout pass recomputes them (`undo-derived.ts`), unless the
   undo itself makes them the layer's own again (sizing back to fixed, a
   text back to fixed width, a layer moved back out of a layout: judged on
   the simulated inverse); then the old box is restored.
   A token-library write whose layers changed since is undone at the token
   level instead (library inverse + re-resolve the layers from the current
   file; `packages/penpot-edit/src/tokens/README.md`).
   The journal keeps what each touched entity looked like after the write;
   when the local result was approximate (a boolean over coincident curves)
   that baseline is the file re-read from the server, else Penpot's own
   content would read as someone's later edit. An undo whose parts were all
   refused writes nothing and says so (`status: 'refused'`); one with some
   parts refused is `partial`.
   Later work an undo would take with it is kept (`partition.ts`,
   `journal.ts`): a page with layers added or changed since is not deleted
   (nor moved, nor emptied: kept whole), a subtree whose root changed keeps
   its children, a component keeps its main and stays while copies use it
   (in a shared library always: linked files' copies are out of sight). A board guide changed or
   added since follows its board where the undo puts it, or is removed with
   it (as Penpot's own move and delete do); a guide's halves on two pages
   (an undone `move-to-page`) are undone together or not at all.

Comment threads are not file data and never go through this path: the MCP's
`comments` tool calls Penpot's comment RPCs directly (`apps/mcp/src/tools/write/comments.ts`),
with no plan or `update-file`. Each op it sends yields an inverse step
(`apps/mcp/src/tools/write/comments-undo.ts`) and the call's steps go to the
same undo journal under a `writeId` (an entry with empty `changes` and a
`comments` list), so `undo({writeId})` takes it back: the MCP's undo tool
runs those steps newest first instead of `executeUndo`. Each step checks
what it undoes first (the thread's comments and resolved state, a comment's
text) and is refused with old → new when someone changed it, the others
still run (partly undone); what it sends is journaled again, so undoing it
redoes. Penpot cannot restore a deleted comment or thread: undoing a delete
posts it again as a new one by the token's profile (new id and date, at the
end of its thread, a thread at its old pin); other people's comments of a
deleted thread are quoted in the warnings, not reposted under that name.
The CLI's `undo` does not run comment steps. Pin placement (`pinOnShape`, `commentFrameIdAt`)
lives with the pin anchoring in `packages/converter/src/converter/comments.ts`.

## Concurrent edits

A designer in the editor, another agent or a CI job may save while a caller
decides. Two windows, one answer (failed preconditions, old → new):

- **Planning → send.** The plan's preconditions (hashes of the attributes it
  writes, of the entities it relies on) against the latest replica. Always on.
- **Read → planning.** Planners plan on the current file, so a change made
  after the caller read is invisible to those hashes. `executeWrite` with
  `basedOn` asks the store's foreign log what others changed since that
  revision (no request: the log is local) and fails a precondition only when
  an attribute it covers was changed by someone else and differs from its
  value at the read (`baseConflicts`): other attributes and other layers are
  written over ("rebased"), changed-and-back is no conflict, our own writes
  in between never conflict, and attributes the layout or the content
  recomputes (a flow child's position, fill / hug / auto sizes, a text's
  position-data: `undo-derived.ts`) are not someone's edit of that layer; a
  layer inside a grouped flow item counts as moved by the layout only when it
  moved exactly with its group. Existence-only preconditions and a parent's
  children list (`shapes`: others' inserts and moves merge with ours) are not
  checked since the read (`checkedSinceRead`), except on the layers the plan
  deletes (`removedBy`): deleting a board takes whatever others put in it, so
  layers they created there or moved in from outside the deleted subtree
  since are a conflict (ones they removed, reordered or moved within it, and
  ones our own writes created or moved there, recorded as such by the store:
  `placedByUs`, are not). A
  write of ours supersedes what others had set on the attributes it wrote
  (`ForeignLog.supersede`): after writing over a change knowingly, the next
  write is not refused over our own value. A base the log cannot vouch for
  is refused: never read here, ahead of the file, older than the log (200
  entries / 20 000 entities), a restored version, or a revision crossed by a
  write of ours whose outcome is unknown (a lost response, a lagged replay
  that stopped: its changes would otherwise look like someone else's); the
  refusal names those entities (`since.unchecked`). A `write_markup` patch
  has its own base: it is planned against the snapshot its header names, so
  its hashes already span both windows.

Plugin data merges key by key (a `set-plugin-data` sets one key of one
namespace), so a write relies on the keys it sets, not on the whole map: its
preconditions name each key (`pluginDataAttr`, `pluginData:["shared/ns","key"]`)
on the entity that holds it (a layer, a page, a library entry, or the file:
precondition kind `file`), in both windows. The foreign log records, for a
changed `pluginData`, each key that changed, so another writer's value for a
key we set (or its removal) is a conflict, `plugin data ns.key: "old" →
"new"`, while their other keys merge with ours. Undo checks the same keys.

**Who is someone else.** Every change the replica did not send itself:
`update-file` rows with another `sessionId` (each `executeWrite` sends its
own random one and records its row as ours), and whatever a refetch finds
that our own writes did not make. Identity is the process's replica store,
never the profile or token: another MCP server or CLI run with the same
token, a CI job, a designer in the editor are all someone else (`based-on`
test "another process of ours"). Within one store, our own writes never
conflict with the next ones.

`basedOn` is one revision or a function giving each entity its own (`BaseOf`).
The MCP passes the agent's explicit `basedOn`, else, per entity, its last read
that showed it (`runtime.ts` `noteRead` / `readBase`): each `get_html` /
`get_screenshot` of a layer records every layer it showed, listed when the
read is made, at the revision it was served from; a layer's base is the last
read that showed it (or of its page), or the write of ours that created it
(`noteOwnWrite`). Where the layer is now plays no part, so moves (ours or
others') never earn a layer a read that did not show it. Tokens and library
assets take the last
`get_page_tokens`; anything else the first read of the file in the session.
`find`, `lint`, `get_page_overview` and a `get_html` answered with an outline
(over `maxChars`) never show a layer's fills, strokes or opacity and move no
base; they start the session's reads (its first read) all the same. No read
in the session: only the first window, as before.

**Atomicity.** A tool call is one plan and one `update-file` request; Penpot
applies a request's `changes` in one transaction (a change it fails on saves
none of the others: `concurrency` live suite). So a write is never cut by
the transport. The only partial write left is the precondition split
(`partitionChanges`) of a non-atomic plan: every MCP tool sends atomic plans
(`edit({atomic:false})` opts out), and `planEdit` / component / page / patch
plans are atomic by default, as are token and library plans that re-sync
layers.

## Deliberate deviations

Where the engine departs from Penpot on purpose (and why, and which test
pins it): [`penpot-deviations.md`](penpot-deviations.md). Add a row there
with every new one.

## Penpot facts the code depends on

These are not visible in any config; each is pinned by a conformance test.

- `update-file` accepts a stale `revn` (rejects one ahead of the server with
  `revn-conflict`, a different `vern` with `vern-conflict`). The response
  `revn` is the pre-save revision, and `lagged` includes our own row.
- Penpot 2.21 retired `update-file` for `update-file-v2`, which saves the
  longest valid prefix of its `commits` and answers no `lagged`. We send one
  commit, so a write is still all or nothing
  (`packages/penpot-edit/src/client/README.md`).
- One `update-file` with plain `changes` is all or nothing: a change the
  backend fails on saves none of the request (`concurrency` suite).
- The JSON body breaks several change types (uuids in `mov-objects` left as
  strings, kebab-cased `mod-obj` values, typed set ops, whole-page
  `add-page`). Writes therefore go as Transit (`penpot-model/src/wire.ts`).
- Never declare `fdata/pointer-map` or `fdata/objects-map`; `create-file`
  declares no features. Penpot ≥ 2.20 sends `fdata/objects-map` pages as
  `penpot/objects-map/v2` anyway (decoded in `penpot-model/src/transit.ts`);
  `getFile` throws on any page or shape still encoded. Writes to such files
  are the same `update-file` changes. Unsupported features come back as
  `feature-not-supported` and are negotiated per file. One penpot-tools does
  not know fires `onWarning` once; `PenpotClient.unknownFeatures(fileId)`
  lists them for the file and its team (stored or demanded) on every read.
- The backend computes `touched` sync groups for copies (when
  `ignoreTouched` is unset) but does not propagate main → copy edits, does
  not recompute a path's selrect, and recomputes a bool's content only on
  `reg-objects` (Penpot's CLJS algorithm, which penpot-geom re-implements to
  float32 precision, coincident curves flagged approximate:
  `ops/bool.conformance.ts`). `mod-obj` may change a shape's `type` (the
  editor's group ↔ bool and bool / rect / circle → path conversions).
- The backend never lays out flex/grid boards; the editor does after each
  edit and saves what it computed (opening a file re-lays nothing out,
  except around auto-size texts the WASM renderer heals), and from a stale state it lays a parent out once per update (a
  nested hug may need a second update). Grid boards get their `shapes`
  re-sorted in reverse cell order (`reorder-children`). Which of its two
  layouts runs, and how they differ: below.

- `mov-objects` indexes count the parent's list before the move, the moved
  shape included.
- Copies in other files never follow a library by themselves: the editor
  syncs a consumer only when its user accepts the "library updated" notice
  (`sync-file`: components, then colours, then typographies, one save), then
  sends `update-file-library-sync-status {fileId, libraryId}` to move the
  file's sync date. The notice compares that date with the library's and
  with each used asset's `modifiedAt`: components get theirs only from the
  editor's `touch-component` (`mod-component` with `modifiedAt`, which
  `executeWrite` sends for every main a write changes); colours and
  typographies get theirs from the backend (its clock: our replica cannot
  know it, so `executeWrite` leaves the store's copy stale after a write
  that adds or changes one, or a component record: `stampsServerDates`,
  and the next read refetches). The typography sync merges that stamp into
  every text node; a stale one makes the editor's own sync rewrite each copy
  text without `ignoreTouched`, as an override. Undoing a sync does not move
  the sync date back. `planLibrarySync` +
  `markLibrarySynced` reproduce it (`components/README.md`, Library sync;
  `library-sync.conformance.ts`).
- Penpot ≤ 2.19 has no partial saves (`rejected`) and no `get-file-tokens`;
  the client emulates both (see `packages/penpot-edit/src/client/README.md`).
- Every `update-file` is pushed to the editors that have the file open
  (`files_update.clj` `send-notifications!` → websocket, skipping only the
  sender's `session-id`; ours is random per write): the editor's
  `handle-file-change` commits it as a remote change (not on its undo stack)
  and its own later saves go on the new `revn`. Checked with a headless
  editor on a throwaway demo profile; not pinned by a test (the websocket
  needs a session cookie, a token does not open it).

## Which layout the editor runs

The editor has two layouts and two text renderers, and saves whatever the
active pair computes: the WASM ones (`render-wasm/v1`) and the CLJS layout
with the SVG/DOM text renderer. Writing positions the other one computes
makes the board jump the next time the designer touches it. Which one runs
is decided per user, in the browser (`app/main/features.cljs`
`setup-wasm-features`; Penpot 2.18 – 2.20 at least):

1. `?wasm=true|false` in the URL (per tab; nothing outside the browser can
   see it);
2. with the instance flag `render-switch` (on by default), the profile's
   renderer setting (Settings › WebGL renderer, `props.renderer`): **SVG
   unless the user chose WebGL**, whatever the team's features;
3. otherwise `render-wasm/v1`: on for everyone with the instance flag
   `feature-render-wasm` (on by default), else when the team has it (a
   frontend-only feature: never stored on files, so a file's features say
   nothing).

`executeWrite` picks the layout per write (`writeRenderer`):
`PENPOT_EDITOR_RENDERER=wasm|svg` when set (manual override), else
`PenpotWriteClient.editorRenderer(teamId)`: `PenpotClient` reads the
instance flags (`/js/config.js`), the token owner's profile and, without the
switch, the team (cached a minute; anything unreadable counts as Penpot's
defaults, i.e. SVG under the switch, and is read again next time); a client
without `editorRenderer` gets `wasm`. `LayoutPassOptions.renderer` forces it for one
write; the text measurer gets the same renderer (penpot-text `renderer`),
and the MCP measures the texts a write leaves unmeasured, and those of
markup import / patch (`penpot.renderer`), with it too, as does the CLI's
`markup apply`.
`plan.layout.renderer` is `svg` when the CLJS rules were used.

The two layouts (re-implemented side by side in `penpot-edit/src/layout`:
`flex.ts` / `grid.ts` WASM, `flex-cljs.ts` / `grid-cljs.ts` CLJS; same input,
same propagation in `reflow.ts`) differ in: paddings and margins (WASM reads
`p1..p4` / `m1..m4` as stored; CLJS a `simple` one as `[top right top right]`
and the hug the stored ones), `justify-content: center` (WASM centres in the
whole board, CLJS in the padded box), `align-self: start` (WASM falls back
to `align-items`), `align-items: stretch` (CLJS drops the cross start
margin), fill shares (from the min size, capped), when a line wraps (CLJS
tolerates 0.5 px), how a board hugs (WASM sums, CLJS takes the bounding box
of its laid-out children, with its own way of counting fill children), grid
track sizing (CLJS counts margins and a fill board's content, two-pass spans
clamped before the last track, `fr` below 1 counted as 1) and grid
alignment (CLJS `center` uses the whole vertical margins). Each file header
lists its rules; every difference has an oracle case
(`layout/conformance.test.ts` `rendererCases`), run against both editors in
CI. Text: WASM breaks words that do not fit and adds 1 px to auto-width
texts; the SVG renderer does neither. Propagation is the engine's for both
(until nothing moves); either editor can stop one update short of that
when a fill board's hugging parent grows ([deviations](penpot-deviations.md#layout)).

Penpot 2.21 changed rules of both layouts: min / max on a board that fits its
content, `%` and `0fr` tracks, a grid that fills a grid cell, `space-between`
with one track or line, `simple` paddings and margins (the first two values in
WASM too) and children pinned to both sides of a board narrower than them. A
file in its format is laid out by them (`ReflowOptions.v221`), an older one by
the old ones; `limitCases` of the oracle suite runs on both.

Gradients follow the same choice: the two renderers draw an angled linear
gradient differently on a non-square box (SVG in the unit box, WASM in
pixels), so markup import / patch store it for the user's renderer
(html-to-penpot `BuildContext.renderer`, defaulting to `textRenderer`;
markup `penpot.renderer` / `serialize.renderer`) and the reads (`get_html`,
its editable markup, the converter preview, the CLI's `markup get`) draw it
as that renderer does (converter `ConverterContext.renderer`), so a round
trip writes nothing ([deviations](penpot-deviations.md#writes)).

## Tests

- Unit: `pnpm test:unit` (every package, live suites forced off).
- Live: `pnpm test:conformance` against `PENPOT_BASE_URL` (default the
  devenv); `pnpm penpot:docker up` runs a released Penpot in Docker. On demand, CI runs
  both a pinned release and the newest one (`.github/workflows/conformance.yml`).
- End to end through the MCP: `apps/mcp/scripts/e2e-live.mts`, and the
  `verify-penpot-design` skill for LLM-authored designs.
