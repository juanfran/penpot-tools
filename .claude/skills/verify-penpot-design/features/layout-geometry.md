# Layout and geometry

The design keeps its structure and looks the same in Penpot: flex containers
become boards with flex layout, gaps and padding survive, rotated elements are
rotated, the new board sits on top of what was already on the page, and
Penpot's own render matches the HTML the LLM wrote.

## Sub-features

- `layout-flex` maps `display:flex`, direction, gap, padding, justify and
  align to Penpot flex layout.
- `layout-size` keeps widths and heights (box-sizing border-box, as the MCP
  promises).
- `geometry-rotation` stores rotation with a matching transform, in Penpot's
  clockwise degrees (`rotate(-8deg)` → 352°).
- `geometry-stacking` puts the new board above existing content.
- `visual-match` makes Penpot's render match the reference render.
- `editor-opens` lets the editor open the file with no error.

## How to get to it (user POV)

- Ask the agent to "build this card in Penpot": it calls `write_markup`
  (import).

## Driving it with ppv

Preconditions:

- `ppv doctor` prints `DOCTOR OK`.
- A fresh run: `R=$($P new-run layout)`.

- **Seed a board underneath.** Run `$P play $R $F/pricing-card/seed.json` and
  `$P snapshot $R before`. Board `Legacy note` exists at (0,0); the spec's
  `preserve` checks need this snapshot.
- **Build the design.** Run `$P play $R $F/pricing-card/steps.json`, then
  `$P snapshot $R after`.
- **Render it with Penpot.** Run `$P render $R "Pricing card" card`. Writes
  `render-card.png` from Penpot's `render.html`.
- **Render the intent.** Run
  `$P reference $R $F/pricing-card/design.html`. Writes `reference.png`.
- **Compare.** Run `$P compare $R reference.png render-card.png card`. Prints
  `COMPARE PASS` and writes `compare-card-diff.png`.
- **Open the editor.** Run `$P editor $R`. Prints `EDITOR PASS`.
- **Audit.** Run `$P audit $R $F/pricing-card/spec.json after`. The
  `layer.*.layout*`, `generic.rotation-transform`, `layer.Popular
badge.rotation`, `generic.root-on-top`, `visual.card` and `editor.opens`
  lines read `PASS`.

## Gotchas

- Proof run 2026-12-16, head `df29ad4`, ppv (2.19.5), run
  `tmp/verify/designer-report/df29ad4/B/20261215-230034-slice-b` (fixtures
  `tmp/verify/designer-report/df29ad4/B/fx/flex.html`, `flex2.html`,
  `flex2-patched.html`, `flex3.html`, `cards.html`,
  `wrap-readback440.html`, `flexpatch-steps.json`; `../geom.mjs` vs
  `../pgeom.cjs` joined by `../cmpgeom.sh`): margins + min/max in rows,
  hugging and fixed columns, `margin-left:auto`, `margin-top:auto`, negative
  margin, equal-min wrap cards import as Chromium; `flex:1` share gaps in a
  column warned with both sizes; a patch changing margins / min / max and
  adding a margin child lands as Chromium; `edit resize` 640 → 440 / 900
  warns each row whose fill layers now differ, with the sizes Chromium gives
  the read-back markup (checked) and resize ops. Gaps: a wrap row of `flex:1
1 140px` items with mixed min / max (`W3` `max-width:150px`, no min) is
  stored on one line with `W3` 10 px wide where Chromium wraps and draws it
  150 (warned with both sizes and lines); `flex:1;height:40px` in a hugging
  column stores 40 tall where Chromium draws 0, no warning.

- Proof run 2026-12-15, head `ff30c4f`, ppv (2.19.5), run
  `tmp/verify/designer-report/ff30c4f/B/20261215-215828-slice-b` (fixtures `tmp/verify/designer-report/ff30c4f/B/fx/flex.html`, `flex2.html`, `flex-patch.json`;
  `NOBASE=1 ../geom.mjs` vs `../pgeom.cjs` joined by `../cmpgeom.sh`):
  margins + min/max in rows, a centred row, a hug column, a wrap row and
  block flow import box for box as Chromium (the wrap `flex:1` pair with
  unequal mins warned with both sizes); `edit resize` 300 (`R1 b` 0.01 as in
  Chromium, warned) and 900 match; a patch adding margin + min/max children
  to a row and a column and changing margins lands as Chromium. Gap still
  open: at 440 `R1 a` / `R1 b` (`flex:1;min-width:120px` /
  `flex:1;max-width:90px`) store 190 / 70 vs Chromium 170 / 90 with no
  warning.

- Proof run 2026-12-15, head `284a4b8`, ppv (2.19.5), run
  `tmp/verify/designer-report/284a4b8/B/20261215-211642-slice-b` (fixtures `tmp/verify/designer-report/284a4b8/B/fx/flex.html`,
  `flex{300,440,900}.html`, `flex-after.html`, `flex-patch-steps.json`,
  `flex-divider-steps.json`; `NOBASE=1 ../geom.mjs <html>` vs `../pgeom.cjs`
  joined by `../cmpgeom.sh`): margins + min/max in rows, columns and a wrap
  row import box for box as Chromium except a `flex:1`/`flex:2` pair with
  a min (warned with both sizes). `edit resize` 300: the items Chromium
  shrinks to 0 are 0.01, warned and `lint` errors; 900: frozen mins (warned
  at import) and `width:50%` (documented `fix`) differ. Gap: at 440 `R1 a`
  / `R1 b` (`flex:1;min-width:120px` / `flex:1;max-width:90px`) store
  188 / 68 vs Chromium 166 / 90 with no warning (Penpot shares from the
  min; the import warned only rows divergent at its width). A patch adding
  a margin + min/max child to a read-back column (`align-items:flex-start`)
  without a width stores 0.01 wide (warned, as the read-back CSS draws it).

- Proof run 2026-12-15, head `9044ad3`, ppv (2.19.5), run
  `tmp/verify/designer-report/9044ad3/B/20261215-201123-flex` (fixtures `tmp/verify/designer-report/9044ad3/B/fx/flex.html`, `flex-patch.json`,
  `frz.html`; `../geom.mjs <html>` vs `../pgeom.cjs <snapshot> <root>`):
  margins + min / max in rows, columns, a wrap row with unequal min-widths
  and a `%` max import box for box as Chromium (render 0.00 %); a patch adding
  children with margin + min-height / min / max lands as Chromium, and the
  `flex:1` pair with unequal mins Penpot shares differently is warned with
  both sizes. Gap: an `edit resize` of the root 600 → 440 left `M2`
  (`flex:1`) at 0.01 px wide, with no warning and `lint` clean, because the
  patch had stored its `flex:1; max-width:90px` sibling `fix` at 90 (the
  browser shrinks it to its min 50); growing a row keeps items frozen at
  their min (`frz.html` at 900: 300 / 484 vs Chromium 392 / 392).

- Proof run 2026-12-15, head `8ca3e6f`, ppv (2.19.5), run
  `tmp/verify/designer-report/8ca3e6f/B/20261215-163837-slice-b` (fixtures `../fx/layout.html`, `layout2.html`,
  `layout2-patch.json`, `flexshare.html`, `fs-*.html`, `fs-patch.json`,
  `ft-patch.json`, `cards.html`; `../geom.mjs` vs `../pgeom.cjs`): margins +
  min/max on flex and grid children (empty div with min-height, `margin:auto`
  centring, stretch, max-height clip, `flex:1` in a hug column) import and
  patch box for box as Chromium, nothing collapses; nowrap `flex:1` rows the
  browser clamps at a min are stored `fix` (or warned). Fails: a
  `flex-wrap:wrap` row is skipped by `fill-shares.ts` (no fix, no warning):
  `flex:1` items with unequal min-widths store 253/163/163 where Chromium
  draws 240/170/170; a patch that adds or changes `min-width` on `flex:1`
  items gets no fill-share fix or warning (FS Row2: 226/426 vs 326/326, the
  import warns for the same CSS).

- Proof run 2026-12-15, head `c1c8e65`, ppv (2.19.5), run
  `tmp/verify/designer-report/c1c8e65/B/20261215-153124-slice-b` (fixtures
  `../fx/flex*.html`, `block.html`; `../geom.cjs` / `../pgeom.cjs` print
  browser and stored boxes side by side): margins in rows, columns and
  hugging boards, `flex:1` with min/max, `margin-left:auto`, `margin:0 auto`
  with `max-width`, `min-width` on a hugging button and the `flex:1` +
  `min-width` split (warned) all store the browser's geometry, also after an
  `edit resize`. Fails: a fixed length clamped by a max is stored at the
  declared length with no warning: `width:600px;max-width:100%` (a flex
  item: 600 wide, only a "sticks out" layout warning; block flow: 600 wide
  centred off the board), `height:200px;max-height:60px` (200 tall, block
  flow overlapping the next box), `width:400px;max-width:50%`; `%` maxes
  are not stored at all (`layoutItemMaxW` absent).

- Proof run 2026-12-14, head `2ef4bd4`, ppv (2.19.5), run
  `tmp/verify/designer-report/2ef4bd4/B/20261214-195201-slice-b` (fixtures
  `../fx/flex*.html`, `automargin.html`): margins under stretch (fixed and
  hugging rows), `flex:1` with margins in fixed and hugging columns,
  `max-height` on a grown item, wrapped chips with min/max and margins,
  `margin: 0 auto`, `margin-top:auto` / `margin-left:auto` (warned "End
  group") all store the browser's geometry, keep it after an `edit resize`
  relayout and when the editor opens. Fails: `flex:1` siblings where one has
  `min-width` (`500px` row, `min-width:300px`) store 100 / 400 instead of the
  browser's 200 / 300, with no warning: Penpot's `distribute-space` shares
  the free space from each item's min, the browser from the flex basis.

- Last proof run (2026-11-28, MCP `9882f0f`, run `20261128-090911-layout-v3`,
  `AUDIT FAIL 49/52`; the three failures are the `components.` lines, which
  need `components.json`): every layout line, rotation, `generic.root-on-top`,
  `preserve.*`, `editor.opens` and `visual.card` (2.50 %, limit 4 %) passed.
  `Header` is 29 px tall again (28.8 in Chromium): the rotated badge sits in
  an unrotated board named `Popular badge (layout box)`, so Penpot's flex
  sizes the row by the box, not by the rotated bounding box. The card hugs
  its content (190 px). The remaining mismatch is glyph edges and buttons
  1–2 px wider than Chromium's (texts at `ceil(width) + 1`).
- Earlier runs (2026-11-28): 6.07 % at `64d4c02` (the rotated badge made
  `Header` 31.11 px tall and pushed the rows down 2.31 px; fixed-height card
  overflowed), 3.09 % at `9b368f2` (a 118 px button around an 87 px label).
- The import adds one layer the HTML does not have: the `(layout box)` board
  around each rotated flex item. `generic.layer-names` accepts it.
- `ppv compare` passes at ≤ 4 % by default. A shifted row or a wrong size
  goes above it; glyph edges and Penpot's text rounding stay under it.
- The spec names stored keys: Penpot keeps flex as `layout: "flex"` and gaps
  as `layoutGap: {rowGap, columnGap}` (there is no `layoutType`).
- Penpot's rotation is clockwise on screen (`common/geom/matrix.cljc`
  `rotate-matrix`), the same as CSS, so CSS `rotate(-8deg)` is 352°.
- `ppv reference` uses `scripts/reference-base.css`. Without the preflight
  (border-box), a 320 px card with 24 px padding measures 368 px and the
  compare fails for the wrong reason.
- Compare only the root you rendered; `ppv render` crops to that layer.
- Opening the editor can resize texts whose size drifted, so run
  `ppv snapshot` before `ppv editor`.
