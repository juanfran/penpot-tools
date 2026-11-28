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

- Last proof run (2026-11-28, MCP `64d4c02`, run `20261128-074243-layout-v2`,
  `AUDIT FAIL 48/52`; the other three failures are the `components.` lines,
  which need `components.json`): every `layer.*` layout line, rotation,
  `generic.root-on-top`, `preserve.*` and `editor.opens` passed. Buttons now
  import as hugging flex boards. `visual.card` failed at 6.07 % (worse than
  the earlier 3.09 %), for two reasons:
  - The import re-lays the card out with Penpot's flex rules, which size a
    row around the rotated badge's bounding box: `Header` is 31.11 px tall
    (28.8 in the browser, where transforms do not affect layout), so `Price`
    and `Actions` move 2.31 px down. The card stays a fixed 190 px while its
    content now needs 192.11 px, so the bottom padding shrinks to 21.9 px.
  - Auto-width texts are stored at Penpot's size, `ceil(width) + 1`
    (`Details` 47.2 → 49 px), so each hugging button is 1–2 px wider than in
    the browser (`Choose plan` 119 vs 118, `Details` 81 vs 79).
    Undoing the 2.31 px shift alone still leaves about 3 % mismatch, so the
    2 % limit is out of reach for this card while Penpot rounds texts this way.
- Earlier run (2026-11-28, MCP `9b368f2`): 3.09 %, from a 118 px button
  around an 87 px label.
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