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
