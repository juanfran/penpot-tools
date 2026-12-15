# Layers from old files (legacy attributes)

Files and libraries made with old Penpot versions (2020 era) keep shape
attributes the current schema no longer declares (`fillColor`, `strokeStyle`,
`rx`/`ry` on boards, `segments` on paths, `fillColorRefId`,
`app.main.data.workspace.selection/index`…). Penpot's shape map is open, so
the editor copies them. A designer expects the MCP to duplicate such layers,
instantiate / swap / reset components of such a library, duplicate their
page, copy them to another page or file and undo a delete of them, with
every copy keeping the attributes exactly as stored (same Transit types).

## Sub-features

- `legacy-duplicate`: `edit` duplicate (dry run and real) of an old board.
- `legacy-instantiate`: `components` instantiate from a linked old library.
- `legacy-swap-reset`: `components` swap to another old component, override
  then reset.
- `legacy-page-duplicate`: `pages` duplicate of a page holding them.
- `legacy-copy`: `edit` copy-to-page / copy-to-file (refs to libraries the
  target does not link are dropped with a warning).
- `legacy-undo`: `undo` of a delete of such layers, in the same MCP process
  and in a fresh one (or the CLI).

## How to get to it (user POV)

- "Duplicate the header boards of the Coffee app file", "use Primary - Hover
  from the old DS library here", "swap this button to Secondary".

## Driving it with ppv

Preconditions: `DOCTOR OK`; `export PENPOT_JOURNAL_DIR=$PPV_DIR/journal`
before any `ppv mcp` (ppv does not set it: writes otherwise land in the
user's journal).

- `R=$($P new-run legacy)`; `pages create-file` a library file L in the run's
  project; `write_markup` import a board (rect, text, svg path) in L twice
  ("Primary - Hover", "Secondary") and once in the run file F ("Coffee card").
- Stamp old attributes with a raw `update-file` (`validate:false`, `mod-obj`
  `set` of the keys above, keywords with `kw()`, uuids with `uuid()`,
  `segments` as `point` records). This is the only direct API write: it
  stands in for a 2020 file, which ppv cannot produce otherwise. The proof
  run's probe is `seed-legacy.mts`; `seed-null.mts` adds a raw `add-obj` with
  null-valued old keys.
- `components create` both boards in L, `library publish` L, `library link`
  it to F.
- Drive every sub-feature through `ppv mcp` with `fileId`.
- Proof: a raw Transit `get-file` (`typed-dump.mts`: per shape, each old key
  `stringify`d) compared copy vs source; `$P render`; `$P editor`.
- Fresh-process undo: delete through one `ppv mcp` call, `undo` through the
  next (each `ppv mcp` call is a new MCP process), on a file where no other
  layer carries the keys (copy-to-file into a new file first).

Proof run 2026-12-14, `2ef4bd4`, run `20261214-195601-legacy` (evidence in
`tmp/verify/designer-report/2ef4bd4/A/`): all copies (45 layers on 2 pages)
keep the old keys with the stored types; render and editor pass; undo in a
fresh process (MCP and CLI) is refused with `obj.fillColor: unknown
attribute`, while the same undo in the deleting process works.

Proof run 2026-12-15, `c1c8e65`, run `20261215-153219-legacy` (evidence in
`tmp/verify/designer-report/c1c8e65/A/`, probes in `probes/`: `stamp.mts`
stamps old keys with hand-written Transit, `dump.mts` dumps them typed with
transit-js, `addnull.mts` adds null-valued keys): duplicate, instantiate and
swap into files with no old layers ("Clean consumer", "Swap target"), reset,
page duplicate and a get_html patch round trip pass, copies typed as the
source; fresh-process undo of layer deletes, swap, reset, override and
instantiate passes. Fresh-process undo of a **page delete** (and so a redo
that re-adds a page) is refused, MCP and CLI: `add-page` objects are not
noted (`noteStoredChanges` reads `add-obj` / `mod-obj` only).

Proof run 2026-12-15, `8ca3e6f`, run `20261215-163851-legacy` (evidence in
`tmp/verify/designer-report/8ca3e6f/A/`, typed dumps `dump-*.txt`, probes
`probes/` as above plus `ids.mts`): old keys stamped on the library mains
_before_ `components create` (that works too); instantiate (dry run and
real), swap, override + reset into "Clean consumer", duplicate, page
duplicate, rename and a get_html patch (unchanged → nothing written; edited
→ written) all keep the keys typed as the source; render of the duplicate
equals the source (0 %), editor passes. Fresh-process undo of reset,
override, swap and instantiate; strict layer-delete undo; strict **page
delete** undo now passes (P2 byte-identical, typed), and so does its redo
plus a CLI `undo` of that redo. Null-valued old keys (`addnull.mts`):
duplicate, delete, fresh-process undo keep `nil`.

Proof run 2026-12-15, `9044ad3`, run `20261215-200806-legacy` (evidence in
`tmp/verify/designer-report/9044ad3/A/`, typed dumps `dump-*.txt`, probes
`probes/` as above plus `cmp.sh` (copy rows vs source rows, typed) and
`shape.mts`): old keys stamped on library L and run file F before
`components create`; undo of a `create` that wrapped two boards (fresh
process, on L) passes; instantiate (dry run + real), swap, override + reset
into "Clean consumer" keep the keys typed as the source; duplicate (dry run

- real), page duplicate, get_html patch (unchanged → nothing; edited →
  written) on F; copy-to-file into "Undo target" keeps them except the
  `fill-color-ref-*` refs to the unlinked library (dropped, warned). On
  "Undo target" (no other old layers): layer-delete undo, page-delete undo,
  its redo and a CLI undo of that redo, each in a fresh process, byte-equal
  typed. Null-valued keys survive copy-to-file, duplicate, delete + undo.
  `edit set {fillColor}` is still refused (props whitelist). Render of the
  duplicate vs source and editor pass.

Proof run 2026-12-15, `284a4b8`, run `20261215-211645-legacy` (evidence in
`tmp/verify/designer-report/284a4b8/A/`, probes `probes/` as for `9044ad3`
plus `raw.mts` (one shape as JSON), `stamp-exotic.mts` / `dump2.mts`
(undeclared keys outside the known list: keyword, uuid, set) and
`fillx.mts`): instantiate (dry run + real), swap, override + reset into
"Clean consumer", and the fresh-process undo of each plus a redo of the
instantiate undo: copies typed as the source, undo byte-equal. Duplicate
(dry run + real) and page duplicate on the stamped run file; render of the
duplicate equals the source (0 %), editor passes. "Undo target": strict
page-delete undo, its redo, a strict layer-delete undo (each a fresh MCP
process) and a CLI undo of the redo, byte-equal typed. Null-valued keys:
duplicate, delete + fresh undo keep `nil`. Dry runs leave the journal alone.
Undeclared keys outside `LEGACY_ATTR_TYPES` lose their Transit type on a
copy (keyword → string, uuid → string, set → array).

Proof run 2026-12-15, `ff30c4f`, run `20261215-220310-legacy` (evidence in
`tmp/verify/designer-report/ff30c4f/A/`, probes `probes/` as for `284a4b8`;
typed dumps `dump-*.txt`): old keys (and keyword / uuid / set keys outside
the known list, and null-valued keys) stamped on "Old DS" and the run file;
instantiate (dry run: journal and revn unchanged; real), a second instance,
swap, override + reset into "Clean consumer", each a fresh `ppv mcp`
process: copies typed as the source except the out-of-list keys (string /
array, documented). Fresh-process undo out of order (swap first, then the
first instantiate) and its redo, then reverse order (reset, override,
instantiate, swap redo, second instantiate): file back to empty, copy rows
equal to right after instantiate. Duplicate (dry run + real), page
duplicate, rename, get_html patch (unchanged → nothing; edited → written)
on F; render of the duplicate vs source 0 %, editor passes. "Undo target":
layer-delete undo then page-delete undo (older first), redo of the page
undo, CLI undo of that redo: rows and ids equal, typed.

Proof run 2026-12-16, `df29ad4`, run `20261215-225959-legacy` (evidence in
`tmp/verify/designer-report/df29ad4/A/`, probes `probes/` as for `ff30c4f`;
typed dumps `dump-*.txt`): instantiate (dry run: revn and journal
unchanged; real), swap, override + reset into "Clean consumer", copies
typed as the source; fresh-process undo oldest-first refused whole
(nothing written), then reverse order, a swap undo + redo + undo chain and
the instantiate undo leave the file empty. Undo of an instantiate after a
later `edit set` on the copy's root is now refused whole (no empty copy).
Duplicate (dry run + real) and page duplicate on F, render of the
duplicate vs source 0 %, editor passes. "Undo target": layer-delete undo,
strict page-delete undo, its redo and a CLI undo of that redo, byte-equal
typed. Undoing a `components create` that wrapped two
boards (fresh process) restores the stamped rows.

- Undo of a **page duplicate** (or a page `create`) after a later write put
  or changed layers on that page deletes the whole page with them: for the
  duplicate the answer says "partly undone" and lists the edited layer as
  kept, but `del-page` still runs; for `create` it says "undone" with no
  warning. Undo of that undo brings the page back with the later edit.
  Not legacy-specific (`plain` page in "Clean consumer", calls 54-57).

- Undo of an `instantiate` after a later write changed only the copy's root
  (an `edit set` rename / opacity, or a `reset`, which rewrites the root's
  `layoutItemHSizing` / `VSizing`) was "partly undone" (an empty component
  copy) up to `ff30c4f`; from `df29ad4` it is refused whole.

## Gotchas

- Test instantiate / swap / undo on a file where no other layer carries the
  old keys and no linked library is read: any shape read with them makes the
  names pass and hides the failure.
- Strict page-delete undo: `pages create` + `edit copy-to-page` the old board
  there, delete it on the first page, `pages delete` the new page, then
  `undo` in the next `ppv mcp` call.

- Accepted names are noted process-wide from every file read, so a test in
  one process (vitest) hides a fresh-process failure.
- `undo` without `fileId` looks in the session file, not the write's file.
- `ppv mcp` runs one process per call: `upload_media` ids are not usable by a
  later `ppv mcp write_markup` (use a `file://` src instead).
- Penpot itself refuses nil-valued keys inside `fills` / `strokes` entries
  (`fill-color-ref-file nil` → `params-validation`), so stored files cannot
  carry them; `fillx.mts` shows the refusal.
- The MCP's answer to an undo of a page delete names only the file (no
  restored page in the answer); the CLI prints `+ page <name>`.
