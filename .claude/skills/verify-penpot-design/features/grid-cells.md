# Grid cells

Layers go into the grid cell the agent names: `edit` (`reparent` /
`reorder` with `cell`), `write_markup` import with `cell`, and a patch that
adds an element with `grid-row` / `grid-column` / `grid-area` (line numbers,
spans, negative lines, area names). Under write-engine rule 5 what cannot be
honoured lands in the nearest valid cell with a warning; only a malformed
argument and a grid past 1000 rows / 20000 cells (a safety bound) are refused.

## Sub-features

- `grid-edit-cell` `reparent` / `reorder` with `{row, column, rowSpan?,
columnSpan?}` or `{area}`.
- `grid-import-cell` `write_markup` import `cell` into a grid target.
- `grid-patch-lines` new elements in a patch: `grid-row: 4; grid-column: -2`,
  `grid-area: 5 / 1 / 6 / 3`, `span` without a start line (auto placed with
  its span); an invalid line is dropped with a warning; changing an existing
  child's lines moves it (as `reorder` `cell`).
- `grid-import-placement` a `write_markup` import of a CSS grid places every
  item where Chromium does (spans, explicit / negative / named lines, areas,
  `order`, dense, implicit tracks before and after the explicit grid);
  tracks the template lacks are warned, never added silently.
- `grid-move-together` the cell moves of one write apply together: a patch
  swapping two items, a cycle, a spanning item moving away while others take
  its cells, and `edit` with two `reorder` `cell` ops (a swap); a free merged
  cell is split around the cell asked inside it.
- `grid-validation` `cell` 0, negatives, non-integers, `"NaN"`, strings,
  span 0, unknown keys, `{}` refused; a row or column alone, an unknown area
  or a cell on a non-grid parent written with a warning; rows past 1000 (or
  20000 cells) refused.

## How to get to it (user POV)

- "Put the avatar in the second row, third column of the gallery grid."

## Driving it with ppv

Preconditions: `ppv doctor` prints `DOCTOR OK`; `R=$($P new-run grid)`;
import a 3 × 2 grid (`grid-template-columns: repeat(3, 80px)`) with four
children and three loose boxes. `probes/cells.cjs <snapshot> Grid` prints the
cells with their shapes.

- **Validation.** `edit` `reparent` with each bad `cell`, and the same for
  `write_markup` import: `TOOL-ERROR`, `revn` unchanged. `row: 1e9`,
  `9007199254740991`, `rowSpan: 1e12` answer in ~50 ms.
- **Placement.** `reparent` with `{row:3, column:1, rowSpan:2, columnSpan:2}`
  adds rows; import with `cell {row:5, column:3}`; `reorder` with `cell`
  moves a child that is already in the grid.
- **Patch.** `ppv play`: `get_html({shapeId, editable:true})` saved, then a
  patch appending new elements before the last `</div>`
  (`["/<\\/div>\\s*$/", "<div …></div></div>"]`).
- **Round trip and undo.** An unchanged editable read sent back writes
  nothing; `undo` of a patch removes its rows.
- **On the devenv** (when the brief forbids a second Penpot): the stdio
  driver `tmp/verify/improvementes-december-05/485066a/drv.mts` (copy it into
  your evidence directory) creates files in the test team's Drafts and runs
  the MCP with a copied state file and its own journal:
  `npx tsx drv.mts new <label>`, `mcp <run> <tool> <json|file>`,
  `play <run> <steps.json>`, `snapshot <run> <label>`, `media <run>`
  (`file_media_object` rows from `penpotdev-infra-postgres-1`), `del <run>`.
  Render with `get_screenshot` (Penpot's render page, wasm renderer there);
  the editor cannot be opened (no session cookie for the token).
- **Span on a taken spot.** On a full first row: import `cell {row:1,
column:1, rowSpan:2, columnSpan:2}`, a patch `grid-row:1 / span 2;
grid-column:2 / span 2` and `grid-area:1 / 1 / span 2 / span 3`, `edit
reparent` with `{row:1, column:2, columnSpan:2}`, and `columnSpan:4` on 3
  columns (nothing fits: 1 × 1, "its span dropped"). Also import markup whose
  root carries `grid-row` / `grid-column` (ignored without warning at `958cdf2`;
  honoured at `76125bf`: `steps/grid3.json`, `grid4.json` cover rule, inline,
  longhands, `grid-area`, `span 2` alone, `1 / -1`, `cell` winning, taken,
  past the columns, unknown area, two roots, inline over rule).
- **Longhands.** Patch `grid-row-start`, `grid-row-end`, `grid-column-end`
  one by one (`0`, `span 0`, `abc`, `-20`), not only the shorthands, and a
  `cell` on a flex parent (`reparent` / import into a non-grid board).

## Gotchas

- Proof run 2026-12-16, head `df29ad4`, ppv (2.19.5), run
  `tmp/verify/designer-report/df29ad4/B/20261215-230034-slice-b` (fixtures
  `tmp/verify/designer-report/df29ad4/B/fx/grid.html`, `grid2.html`,
  `grid2-final.html`, `gridpatch-steps.json`; `../cells.cjs`, `../geom.mjs`
  vs `../pgeom.cjs` joined by `../cmpgeom.sh`): `1fr 2fr 120px` with
  `span 2`, `grid-row: span 2`, `1 / -1`, `2 / span 2`, `grid-row:span 2;
grid-column:3` import box for box as Chromium (render 0.00 %), the four
  rows the template lacks warned; a patch moving eight items at once (span
  ↔ full-row swap, a/b swap, spans moved into cells others left) and adding
  a lined, a line-less and a row-7 child equals Chromium box for box (the
  added row is `auto`: the read-back has no `grid-auto-rows`, so its empty
  child collapses, warned); round trip writes nothing; `undo` restores cells
  and boxes; `edit` with three `reorder` `cell` ops swaps a span with two
  singles.

- Proof run 2026-12-15, head `ff30c4f`, ppv (2.19.5), run
  `tmp/verify/designer-report/ff30c4f/B/20261215-215828-slice-b` (fixtures `tmp/verify/designer-report/ff30c4f/B/fx/grid.html`, `grid-patch.json`, `grid-grow.json`;
  `../cells.cjs`, `../geom.mjs` vs `../pgeom.cjs` joined by `../cmpgeom.sh`):
  `1fr 2fr 120px` with `span 2`, `grid-row: span 2`, `1 / -1`,
  `2 / span 2` and a row-locked item import box for box as Chromium, the two
  rows the template lacks warned; a patch moving six items at once (span
  swap, a span into cells another left) and adding a lined and a line-less
  child writes with no warning and equals Chromium (render 0.00 %); `undo`
  restores the cells; a patch adding `grid-row:7` and a `span 3` warns the
  added rows; `edit` two `reorder` `cell` ops swap a span with a single.

- Proof run 2026-12-15, head `284a4b8`, ppv (2.19.5), run
  `tmp/verify/designer-report/284a4b8/B/20261215-211642-slice-b` (fixtures `tmp/verify/designer-report/284a4b8/B/fx/grid.html`,
  `grid2.html`, `grid-after.html`, `biggrid.html` (300 seeded random items),
  `grid-patch-steps.json`, `biggrid-patch-steps.json`; `../cells.cjs`,
  `../geom.mjs`, `../pgeom.cjs`, `../cmpgeom.sh <browser.tsv> <stored.tsv>`):
  `1fr 2fr 120px` with spans, `1 / -1`, `2 / span 2` import box for box as
  Chromium (render 0.11 %), short `grid-template-rows` → rows added and
  warned; 300-item grid imports in ~1 s, all 301 boxes equal. A patch with a
  three-way cycle, a move out, and two new line-less children (one
  `span 2`) equals Chromium (render 0.09 %), warns the added row, round trip
  writes nothing, `undo` restores cells and geometry. On the 300-item grid
  five new line-less children fill the holes Chromium's auto-placement
  picks (the patched markup measured with `reference-base.css`). `edit`
  four `reorder` `cell` ops (swap + cross moves) in one write.

- Proof run 2026-12-15, head `9044ad3`, ppv (2.19.5), run
  `tmp/verify/designer-report/9044ad3/B/20261215-201345-grid` (fixtures `tmp/verify/designer-report/9044ad3/B/fx/grid.html`, `grid2.html`,
  `gridm.html`, `grid-patch.json`, `grid-add.json`; `../cells.cjs <snapshot>
<grid>`, `../geom.mjs <html>` vs `../pgeom.cjs <snapshot> <root>`):
  `1fr 2fr 120px` with `span 2`, `grid-row: span 2`, `1 / -1`, `5 / span 2`
  and `grid-auto-rows` import box for box as Chromium (render 0.11 %);
  template rows too short → rows added and warned; grid children with
  margins / min / max equal Chromium; a patch moving six items at once
  (span swap, a span into the cells another left, a cycle) writes with no
  warning, equals Chromium (render 0.16 %), `undo` restores the cells; round
  trip writes nothing. Gap: new children without lines in a patch take the
  cell after their markup sibling (r6c1), not CSS auto-placement (the free
  r4c1), no note (documented only in `packages/markup/README.md` Limits).

- Proof run 2026-12-15, head `8ca3e6f`, ppv (2.19.5), run
  `tmp/verify/designer-report/8ca3e6f/B/20261215-163837-slice-b` (fixtures `../fx/grid*.html`, `grid-patch.json`,
  `grid-patch2.json`, `grid-taken.json`; `../cells.cjs`, `../geom.mjs <html>
<root>` (Chromium boxes), `../pgeom.cjs <snapshot> <root>`): two
  `1fr 2fr 120px` grids with spans, `1 / -1`, row 5 past the auto rows import
  box for box as Chromium; template too short → tracks added with a warning;
  a patch moving six items at once (span swap, row cycle) writes with no
  warning and equals Chromium; a patch adding a row warns; a new grid child
  without a size is stored `fill` (stretch) and later moves and `edit resize`
  800 → 420 keep every column (render = reference 0.21 %); `edit` two-`reorder`
  swap; taken cell → next free cell, warned. Gap: `get_html` of a grid child
  omits its `min-*` / `max-*` (`frame.ts` grid branch), so the read-back
  renders differently in a browser.

- Proof run 2026-12-15, head `c1c8e65`, ppv (2.19.5), run
  `tmp/verify/designer-report/c1c8e65/B/20261215-153124-slice-b` (fixtures
  `../fx/grid*.html`, `grid-patch.json`, `grid-patch2.json`,
  `grid-add.json`; `../cells.cjs <snapshot> <grid>` prints cells,
  `../geom.cjs <html>` / `../pgeom.cjs <snapshot> <root>` the browser's and
  the stored boxes): `1fr 2fr 120px` grids with `1 / -1`, `span 2`,
  `grid-row: span 2`, `grid-row:1 / span 2`, row 4 past auto rows import
  cell for cell as Chromium; a patch moving four items at once (a span into
  cells another span leaves) writes with no warning, render = reference
  (0.00 %); a patch adding a row warns; `edit` two-`reorder` swap works.
  Fails: an element a patch adds to a grid without a width/height is stored
  `auto auto` (hug) on a rect, where CSS (and the import) stretch it
  (`fill`); its current size then acts as a minimum track size: a later
  move (`grid-patch2.json`) or `edit resize` of the grid collapses a `1fr`
  column to 0.01 px and pushes the `120px` column out
  (`render-gridpatch2.png`, `snapshot-gridresize.json`).

- Proof run 2026-12-14, head `2ef4bd4`, ppv (2.19.5), run
  `tmp/verify/designer-report/2ef4bd4/B/20261214-195201-slice-b` (fixtures in
  `../fx/grid*.html`, `grid-patch*.json`, `grid-merged.json`): two
  `1fr 2fr 120px` grids with `span 2`, `grid-row: span 2`, `1 / -1`, a
  row-locked spanning item and `grid-auto-rows` render as the browser
  (`compare` 0.13 % / 0.08 %); implicit rows and a column past the template
  are added with a warning; a patch moving six items at once (spans, swaps,
  a cycle, an item into the cell a span left) writes with no warning, cells
  cover the grid without overlap and the render equals a reference with the
  final lines (0.11 %); `edit` with two `reorder` `cell` ops swaps; a move
  into a free merged cell splits it; `undo` restores the markup exactly.
  Gap: a patch that appends items to a full grid (or puts one at
  `grid-row: 6` of 5 rows) adds rows with no warning (the import warns).

- Proof run 2026-12-14, worktree of `5ce31a1` + fix, ppv (2.19.5), runs
  `tmp/verify/designer-report/grid/20261214-183503-grid-fixed` (fixed) and
  `20261214-181702-grid-repro` (base). At base: an import of `1fr 2fr 120px`
  with `span 2`, `grid-row: span 2`, a row-locked item and `1 / -1` put
  "Wide" in a new row (the row-locked item had made an implicit 4th column
  the cursor did not count; no warning); random grids differed from
  Chromium in 35/40 (no `order`, dense approximated, lines before line 1
  clamped, cursor rules); a patch swapping two cells said "cell is taken"
  and added a row; a patch moving a layer into a cell a spanning layer had
  left (a free merged cell) said "taken". Fixed: the import's cells equal
  Chromium's (`html-to-penpot/src/grid-placement.integration.test.ts`, 160
  random grids + named cases) and Penpot's render equals the browser's
  (`compare` 0.00 % for two span grids at 600 px with `border-box`); patch
  swap, span-vacated and free-merged moves and an `edit` swap write with no
  warning, and the render after them equals a reference with the final
  lines (0.00 %).
- Chromium's auto-placement cursor is not the spec text: on a new row it
  jumps to the end of the earliest-ending item overlapping the cursor's row
  (`grid_placement.cc`), which can skip a row where a spanning item would
  fit. The import follows Chromium; a fuzz against the spec text alone
  missed a few random grids per hundred.
- Content-box sizing differs between the reference CSS (`reference-base.css`
  is `border-box`) and the import (browser default `content-box`): give the
  grid `box-sizing:border-box` before `compare`, or the sizes differ by the
  padding.
- `getComputedStyle(grid).gridTemplateColumns` lists every track Chromium
  made, implicit ones before and after the explicit grid too: the import
  compares its track count with it and warns on a mismatch.

- Proof run 2026-12-08, head `76125bf`, devenv, run `20261208-113138-grid`
  (`steps/grid3.json`, `grid4.json`): every authored placement stored as
  written; taken spot keeps its 1 × 2 span in the next free cells with a
  warning; column 9 / area "hero" / span 5 land in the next free cell with a
  warning; `grid-column:1 / -1` grows a row and spans it; plain roots fill
  free cells in order.
- Proof run 2026-12-08, head `958cdf2`, devenv, run `20261208-111840-grid`
  (`steps/grid.json`, `grid2.json`): each span kept in the first free block
  in flow order, rows grown, warning names the cell; `columnSpan:4` placed
  1 × 1 with "its span dropped"; round trip writes nothing. Import roots'
  own `grid-row` / `grid-column` are ignored silently.
- Proof run 2026-12-08, head `485066a`, devenv, run `20261208-105025-grid`
  (`steps2/grid-bad.json`, `grid-place.json`, `patch-lines.json`,
  `patch-move.json`, `span-taken.json`): malformed cells refused in < 50 ms;
  row-only, column-only, unknown area, taken cell, column past the grid, a
  cell on a flex parent (edit and import) written with a warning; row 104 on
  a 2-row grid, reorder / reparent inside the own grid, patch lines (negative,
  end-first swapped, spans with and without a start, longhands, invalid lines
  dropped with a warning), patch moves of existing children, round trip,
  undo pass; 1001 rows / 100000 refused fast. Fails: a span alone
  (`cell: {rowSpan: N}` or `grid-row: span N` with no start) searches
  linearly in N: 1e8 takes 2-3 s, 1e12 does not answer (killed after 45 s).
  A spanning cell asked on a taken spot lands 1 × 1, the warning does not
  say the span was dropped. `grid-row:14; grid-row:abc` drops both (CSS
  keeps 14).
- Proof run 2026-12-08, head `c60d8ee`, devenv, run `20261208-100904-grid`:
  edit / import validation (0, negatives, 1.5, "NaN", "2", null, Infinity,
  span 0, unknown key, `{}`, row-only, unknown area, empty area), row cap
  (1e9, 2^53, 1e308 answered in < 60 ms), placement with spans, reorder and
  reparent inside the own grid, patch lines incl. `-1 / -3` and `3 / 1`
  (swapped), `-end` longhands, round trip and undo pass. Under write-engine
  rule 5 (help, don't gatekeep) these are now findings: row-only cell,
  unknown area, `cell` on a flex parent, every invalid patch grid line
  (`grid-row: 0`, `abc`, `2.5`, `span 0`, `-20`…) and moving an existing
  element between cells in a patch are refused instead of written in their
  closest form with a warning; the 100-new-rows cap refuses a legal
  `row: 104` on a 2-row grid. A column past the grid is placed in the next
  free cell with a warning (not a refusal).
- Proof run 2026-12-08, head `9369d72`, devenv, run `20261208-091656-grid`:
  edit / import / reorder validation, row cap, placement with spans, reparent
  into the own grid, shorthand patch lines (`grid-row: 0`, `span 0`, `-20`,
  `abc`, `NaN`, `1e3`, `1 / 0`), negative lines, area, span warning, round
  trip and undo pass. Fails: `grid-row-end: 0` and `grid-column-end: span 0`
  are dropped silently (auto-placed); `cell {row:1}` without a column and
  `cell {area:"nope"}` write with a "placed in the next free cell" warning
  instead of a refusal; `cell` on a non-grid parent is ignored without a
  warning; `grid-column: -1 / -3` is not swapped ("column 4 is past the
  grid", placed elsewhere, its `grid-row` lost).
