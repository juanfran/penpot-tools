# Grid cells

Layers go into the grid cell the agent names: `edit` (`reparent` /
`reorder` with `cell`), `write_markup` import with `cell`, and a patch that
adds an element with `grid-row` / `grid-column` / `grid-area` (line numbers,
spans, negative lines, area names). Invalid cells are refused with a clear
error, and a huge row number is refused at once instead of adding rows.

## Sub-features

- `grid-edit-cell` `reparent` / `reorder` with `{row, column, rowSpan?,
  columnSpan?}` or `{area}`.
- `grid-import-cell` `write_markup` import `cell` into a grid target.
- `grid-patch-lines` new elements in a patch: `grid-row: 4; grid-column: -2`,
  `grid-area: 5 / 1 / 6 / 3`, `span` without a start line (warned).
- `grid-validation` 0, negatives, non-integers, `"NaN"`, strings, span 0,
  unknown keys refused; rows past the grid's rows + 100 (max 1000) refused.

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

## Gotchas

- Proof run 2026-12-07, head `175180d`, run `20261207-181744-grid`:
  validation (edit, import), placement, row cap, negative lines, area,
  span warning, round trip and undo pass. Fails: `reparent` with `cell` on a
  layer already in that grid ignores the cell silently (and still writes a
  `mov-objects`); a patch silently drops `grid-row: 0`, `2.5`, `abc`, `-20`
  and `span 0` and then warns "cell row 1 / column N is taken".
- Moving an existing element between cells in a patch is refused ("not
  supported in patch mode yet"); use `edit reorder` with `cell`.
- Reversed line pairs (`grid-row: -1 / -3`) are not swapped as CSS does.
