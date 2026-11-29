# Edit ops, selectors and page ops

Pure planners: `(file: ReplicaFile, input) → WritePlan` (changes, inverse,
preconditions, diff, warnings). Nothing is sent; pass the plan to
`executeWrite`. Every plan is validated with `validateChanges` and simulated
(inverse, data-loss hazards, tree integrity) before it is returned; bad input
throws `PlanError` (`.errors`: readable lines prefixed with `op #N (kind)`).

- `ops/` — `planEdit(file, { pageId, ops, atomic? }, { newId? }) → EditPlan` (a
  `WritePlan` plus `results[i] = { op, targets, created }`).
- `find/` — `findShapes(file, { pageId?, selector, limit? }) → { matches, total, truncated }`.
- `pages/` — `planPages(file, ops) → PagesPlan` (`pages[i]` = page each op
  acted on), `createFileInProject(client, projectId, name)`,
  `renameFile(client, fileId, name)`.

Spec references are files in the Penpot repo, read and re-implemented.

## Targets

Every edit op takes `ids` (one id or a list) **or** `selector`. Ops run in
order on a working copy; a selector sees what earlier ops did. `$N` is every
shape op #N created (or targeted, if it created none), `$N.k` the k-th one:
`{ op: 'duplicate', ids: X, count: 3 }, { op: 'set', ids: '$0.2', props: … }`.
A selector that matches nothing, or an unknown id, is an error (with up to 3
layers of a close name: `did you mean: <id> "<path>"`).

## Selector

All keys are ANDed. Results come in layer-panel order (front layer first,
parents before children).

| key                       | matches                                                                                                                                                                                                        |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`                    | the whole layer name: exact (case-sensitive; `Forecast` ≠ `Nav / Forecast`), glob `Icon/*`, or `/regex/flags`                                                                                                  |
| `path`                    | `Card / Header / *`: segments split on `/` (spaces), `*` one layer, `**` any; suffix match, leading `/` anchors at the page root; a name with `/` (`Cards / Desk card`) matches as one segment or one per part |
| `type`                    | `board`/`frame`, `group`, `bool`, `rect`, `ellipse`/`circle`, `path`, `text`, `image`, `svg-raw` (one or a list)                                                                                               |
| `text`                    | text content, substring (case-insensitive) or `/regex/`                                                                                                                                                        |
| `token`, `tokenAttr`      | applied token name pattern, optionally only on one attribute (`fill`, `r1`…)                                                                                                                                   |
| `fill`, `stroke`, `color` | hex (`#333`), or `{ color, tolerance }` (RGB distance); `fill` includes the text fills                                                                                                                         |
| `component`               | `true` / `'main'` / `'copy'` / `{ kind, componentId, name }` (name or `Path / Name`); `false` = not a main/copy head and not inside a copy (layers inside a main match)                                        |
| `has`                     | a descendant (any depth) matches this nested selector                                                                                                                                                          |
| `within`, `childOf`       | ancestor / direct parent: an id or a nested selector                                                                                                                                                           |
| `hidden`, `locked`        | the shape's own flag                                                                                                                                                                                           |
| `any`                     | list of selectors, ORed                                                                                                                                                                                        |
| `limit`                   | at most N matches                                                                                                                                                                                              |

## Edit ops

| op                | input                                                                                                             | semantics                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `move`            | `dx/dy` or `x/y` (`relativeTo: 'parent' \| 'page'`, default parent board, like Penpot's X/Y)                      | Translates the shape **and every descendant** (Penpot stores absolute geometry): selrect, points, path content, text position-data. Rotation/transform unchanged. Groups/bools get `reg-objects`. A non-absolute child of a **flex** board is not moved: the move becomes a reorder in the flow (where the moved centre falls), with a warning. In a **grid** cell: nothing, with a warning. A parent and its child in one op move once.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `resize`          | `width`, `height`, `anchor` (9 points, default `top-left`), `keepAspect` (default: `proportionLock`), `scale`     | `scale: true` = Penpot's scale-content (K) resize: the whole subtree scales by one factor around the anchor, constraints ignored, with stroke widths, radii, shadows, blurs, font sizes / letter spacing, gaps, paddings, fixed grid tracks, item margins and min/max (`scale-content.ts`); texts keep their grow type and get their position-data scaled; token bindings of scaled attrs are removed and typographies unlinked (warned); two sizes in another ratio are refused. Otherwise: in the shape's own (rotated) axes (`resizeShape`). Board children follow their `constraintsH/V` (default left/top; shapes inside groups default to scale), recursively; flex/grid children are kept relative to the top-left, then `executeWrite`'s layout pass re-lays the board out as the editor does. Groups/bools scale their children. Paths rescale their content. Texts that change size lose their position-data (Penpot recomputes it on open) and auto-grow becomes `fixed`. Fill/auto layout sizing becomes `fix`. |
| `rotate`          | `by` (delta) or `to` (absolute), degrees clockwise                                                                | Around the shape's centre; a board/group turns its whole subtree around that same centre.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `reparent`        | `parent` (id, `$N` or `'root'`), `index` \| `above` \| `below`, optional `x/y` relative to the new parent         | `mov-objects`; page position kept unless `x/y`. As `generate-relocate`: constraints reset to the new parent's defaults; out of a layout → layout-item data and layout-item tokens removed; boards nested in a board get `hideInViewer`; a locked parent locks them; `componentRoot` dropped inside an instance / set on heads leaving one; masks that leave a masked group unmask it; groups left empty are deleted (warned); grid parents get a free auto cell; auto-sized flex parents whose children fill switch to `fix`. Refused: into itself, into a non-container, into/out of a component copy, variant sets. Into a flex/grid: becomes a layout item (warned: position applied by Penpot).                                                                                                                                                                                                                                                                                                                         |
| `reorder`         | `to: 'front' \| 'back' \| 'forward' \| 'backward'` or `index` \| `above` \| `below`                               | Within the parent (`vertical-order-selected`). Several shapes keep their relative order. In a flex board layer order is flow order (front layer first).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `delete`          | `force`                                                                                                           | Whole subtree (`generate-delete-shapes`). **Main component instances are refused** unless `force` (then the component is soft-deleted first, restorable). Shapes inside a copy are hidden instead (Penpot). Groups left empty are deleted (warned). A deleted mask unmasks its group; interactions leading to deleted boards are removed; grid cells freed. Flows/guides pointing at deleted boards are reported, not removed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `duplicate`       | `dx/dy`, `inPlace`, `count` (1–100), `name` template (`{name}`, `{index}`)                                        | Deep clone with new ids; parentId/frameId/shapes, grid cells and in-subtree interactions remapped; copies keep `shapeRef`; a **main instance duplicates as a copy** of its component (`shapeRef` → main shapes), never a second main. Default offset: boards that are not instances go `width + 50` right, other shapes stay in place (`calc-duplicate-delta`). Each copy lands right above the previous one. Flows/guides are not duplicated (warned).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `rename`          | `name` template: `{name}`, `{text}` (own text or first text descendant), `{index}` (1-based, see below), `{type}` |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `hide` / `show`   |                                                                                                                   | The shape only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `lock` / `unlock` |                                                                                                                   | The shape and its descendants (`update-shape-flags`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `group`           | `name` (default `Group`)                                                                                          | Siblings only. Group geometry from the children's points; placed where the topmost child was (`prepare-create-group`); children get scale constraints and lose layout-item data; in a grid the group takes the topmost child's cell.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `ungroup`         |                                                                                                                   | Groups, bools and boards: children go to the parent at the group's index, the group is deleted (`remove-group-changes` / `remove-frame-changes`; a board with layout strips its children's layout-item data). Component instances and copies are refused.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `wrap-in-board`   | `name` (default `Board`), `layout: 'flex' \| 'grid'`, `props` (as `set`)                                          | "Selection to board": a board around the siblings at the topmost one's index; nested boards get no fill, `hideInViewer` and `showContent`; a single layout child passes its layout-item props to the board.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `set`             | `props`                                                                                                           | See below. One `mod-obj` per shape with only what changes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `remeasure`       |                                                                                                                   | Every text in the targets' subtrees is measured again by `executeWrite` (fixed ones too: fresh position-data; auto-sized ones: their content size) and their flex/grid boards re-laid out (`WritePlan.remeasure`). A cheap fallback for stale text geometry; nothing to write when it was fresh; warned and skipped without a text measurer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

`atomic` (refuse the whole plan when any precondition fails at send time)
defaults to true when the batch has a tree op (reparent, reorder, delete,
duplicate, group, ungroup, wrap-in-board).

`rename` `{index}`: with a `selector`, targets are numbered in reading order
(`readingOrder` in `props.ts`): per container, a flex board's visual order
(`shapes` reversed, whatever the direction), a grid's cells by row then
column, anything else in lines top-to-bottom, left-to-right; an ancestor
before its descendants. An explicit `ids` list keeps the given order.

Messages name ops `op #N`, 0-based like `$N` (as do the tokens, library,
pages and components planners).

### `set` props

Unknown keys are an error (the message lists the accepted ones); values are
checked with penpot-model's shape attribute schemas. Props that do not apply
to a shape (radius on a text, layout on a rect, `text` on a board) are skipped
with a warning, so a selector can mix types.

- `name`, `hidden`, `blocked`, `opacity`, `blendMode`, `proportionLock`
- `fills`, `strokes`, `shadow` (alias `shadows`), `blur`
- `radius` (number or `[r1, r2, r3, r4]`), `r1`…`r4` — rects, boards, images
- `constraintsH`, `constraintsV`
- `text`: replaces a text's content keeping the first run's and paragraph's
  style; `\n` starts a paragraph; position-data is cleared (Penpot recomputes).
- On texts, `fills` and the text style (`fontFamily`, `fontSize`,
  `fontWeight`, `fontStyle`, `lineHeight`, `letterSpacing`) go into every
  paragraph and run of the content, as the editor's `change-fill` /
  `update-attrs` do (pinned by `text.conformance.ts` against the editor):
  shape-level fills are dropped, the position-data fills are patched in
  place; font changes drop the library typography reference and clear the
  position-data (the MCP re-measures the text before sending, keeping its
  grow type — `GeometryEdit.resize(…, { fitText: true })`). Families and
  weights resolve through penpot-text's catalog (`PlanEditOptions.fontCatalog`
  for team fonts).
- `appliedTokens`: merged key by key (`null` removes a key); names only — the
  shape keeps its values until resolved by the tokens tool (warned).
- Layout container (boards): `layout` (`flex` | `grid` | `null` to remove —
  children lose their layout-item data), `layoutFlexDir`, `layoutGap`,
  `layoutGapType`, `layoutWrapType`, `layoutPadding`, `layoutPaddingType`,
  `layoutJustifyContent`, `layoutJustifyItems`, `layoutAlignContent`,
  `layoutAlignItems`, `layoutGridDir`, `layoutGridRows`, `layoutGridColumns`.
  Turning a layout on fills Penpot's defaults (`initial-flex-layout` /
  `initial-grid-layout`). A new grid track count moves the cells as
  Penpot's add/remove track (`resizeGridTracks`, `layout/grid-cells.ts`):
  tracks change at the end; children of cut cells go to free cells, with
  tracks added on the other axis for them (warned).
- Layout item: `layoutItemHSizing`, `layoutItemVSizing`, `layoutItemMinW/MaxW/MinH/MaxH`,
  `layoutItemAlignSelf`, `layoutItemAbsolute`, `layoutItemZIndex`,
  `layoutItemMargin`, `layoutItemMarginType` (warned when the parent has no layout).
  Penpot's layout ignores `layoutItemAlignSelf: stretch` (and `layoutAlignItems:
stretch`, warned): on a flex child it also sets the cross-axis sizing to
  `fill` unless `props` sets that sizing (warned either way); in a grid it is
  warned (alignment is the cell's).

Setting by value an attribute that has a token applied (`fills` ↔ `fill`,
`strokes`, `r1`…, `opacity`, `layoutGap`, `layoutPadding`, margins, min/max,
font props ↔ their token and `typography`) unapplies that token, as Penpot
does on a manual change.

### Component copies

Geometry ops on a copy send `ignoreGeometry` for shapes whose position
relative to the copy root does not change (Penpot `check-delta`), so moving a
whole copy is not an override; moving a child inside it is (touched
`geometry-group`). Structure changes inside copies are refused.

## Page ops (`planPages`)

| op               | input                                                                                     | semantics                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create`         | `name` (default first free `Page N`), `index`, `id`                                       | `add-page` (+ `mov-page`).                                                                                                                                                                                                                                                                                                                                                                                                    |
| `rename`         | `pageId`, `name`                                                                          | `mod-page`.                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `set-background` | `pageId`, `color` (hex or `null`)                                                         | `mod-page`.                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `move`           | `pageId`, `index` (0 = first, −1 = last)                                                  | `mov-page` (index adjusted for Penpot's insert-at-index).                                                                                                                                                                                                                                                                                                                                                                     |
| `duplicate`      | `pageId`, `name` (default `Name (copy)`, `(copy) 2`…), `index` (default after the source) | As Penpot's `duplicate-page`: shape ids are kept (they are per page); main instances that are not variants become copies of their component (same ids, `shapeRef` → the main, `componentRoot`); variant mains get new ids and new components (`add-component`) so variant sets stay valid. Background copied; flows, guides and default grids are not (warned). Sent as `add-page` + one `add-obj` per shape (parents first). |
| `delete`         | `pageId`, `force`                                                                         | The last page is refused. A page holding main components is refused unless `force` (components soft-deleted first, as `delete-page-components`).                                                                                                                                                                                                                                                                              |

## Tests

- Unit (in-memory, every op applied then inverted back to the original,
  inverse validated and hazard-free): `ops/*.test.ts`, `find/find.test.ts`,
  `pages/pages.test.ts`; `ops/execute.test.ts` goes through `executeWrite` /
  `executeUndo` with `FakePenpotClient`.
- Live: `PENPOT_CONFORMANCE=1 npx vitest run src/ops/conformance.test.ts` seeds
  a throwaway file, runs a batch with every op, compares the stored file with
  the local result, undoes it and checks the file is back; then duplicate of a
  main, forced delete and page ops. Deletes the file.

## Not done / limits

- Planners do not lay boards out: `executeWrite` runs the layout pass
  (`src/layout/`) after every plan, which re-lays out the flex/grid boards
  the changes affect (and their hugging ancestors) as the Penpot editor does.
- Flows, guides and default grids are reported, not edited by these ops
  (the engine can apply and invert `set-guide` / `set-flow` /
  `set-default-grid` / `set-plugin-data`; no op emits them yet).
- Variant sets: moving, duplicating or deleting variant mains is refused here
  (components tool).
- Undo of a forced delete of a main (or of a page with mains) re-adds the
  shapes and sends `restore-component {id, pageId}`, as Penpot's undo does.
