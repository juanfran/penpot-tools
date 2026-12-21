# Fills, gradients, strokes and path caps

What an agent paints lands as Penpot paints it: gradient stops keep their
colour when they fade to transparent (no grey veil), gradient fills are stored
at `fillOpacity: 1`, stacked backgrounds keep CSS order (`fills[0]` on top),
every stroke of a layer can be imported and patched, and a path's caps come
from `stroke-linecap` / `marker-start` / `marker-end` or `data-strokes`.

## Sub-features

- `fill-transparent-stop` `rgba(r,g,b,0)` stops keep r,g,b; the `transparent`
  keyword (CSS gradients) takes its neighbour's colour at opacity 0; SVG
  `stop-color="transparent"` stays black (the browser draws SVG gradients
  unpremultiplied too, so the render matches).
- `fill-gradient-opacity` gradient fills from import and patch carry
  `fillOpacity: 1`; `edit set fills` stores what the agent sends.
- `fill-stacked` `background: <gradient>, <gradient>, <colour>` → `fills[0]`
  is the first CSS layer, the colour last; read back and patched the same way.
- `stroke-multi` `data-strokes="outer 3px solid #f00, center 2px dashed …"`
  for every stroke after the first (import and patch: add, edit, remove);
  `outline` / `box-shadow` rings on import; `outline` in a patch is skipped
  with a warning that points at `data-strokes`; gradients in `data-strokes`.
- `stroke-caps` `stroke-linecap` round/square, `marker-end` triangle →
  `triangle-arrow`; `cap-start:` / `cap-end:` in `data-strokes`; an unknown cap
  is refused with the list of valid ones.
- `svg-wrappers` a plain `<svg>` imports as a clipping board named after its
  `data-name` with its paths inside (named `path`, `circle`…);
  `<svg data-type="path">` imports as a bare path; a rotated flex item gets a
  `"<name> (layout box)"` board.

## How to get to it (user POV)

- "Fade this purple banner to transparent", "give the card a red outline on
  top of its border", "draw an arrow between these two boxes".

## Driving it with ppv

Preconditions: `ppv doctor` prints `DOCTOR OK`; `R=$($P new-run fills)`.
Fixtures used in the proof run are in
`tmp/verify/designer-report/2ef4bd4/B/fx/` (`fills.html`, `strokes.html`,
`svg.html`, `svggrad.html`, `dropped.html`, `fills-patch.json`,
`strokes-patch.json`, `roundtrip.json`).

- **Import.** `node -e` wraps an HTML file as `{"mode":"import","markup":…}`;
  `$P mcp $R write_markup <json>`; `$P snapshot $R <label>` and print
  `fills` / `strokes` of the named layers from `snapshot-<label>.json`
  (`data.pagesIndex[*].objects`).
- **Render.** `$P render $R "<root>" <label>`, `$P reference $R <html>`,
  look at both: a grey veil on a fade is the failure to look for.
- **Patch.** `ppv play` with a step list: `get_html({shapeId, editable:true})`
  saved, then `write_markup` patch with `replace` pairs on the saved text.
- **Round trip.** An unchanged editable read sent back answers "nothing to
  write" for both the fills and the strokes boards.
- **Colour spellings in a patch gradient** (dry run each): `transparent`,
  `#rrggbbaa`, `hsla()`, `rgba(…,0.5)`, `rgba(…,.5)`, `rgb(r g b / 50%)`.

## Gotchas

- Proof run 2026-12-16, head `df29ad4`, ppv (2.19.5), run
  `tmp/verify/designer-report/df29ad4/B/20261215-230034-slice-b` (fixtures
  `tmp/verify/designer-report/df29ad4/B/fx/`: `fills.html`, `fills-after.html`,
  `strokes.html`, `svg.html`, `dropped.html`; step lists `rt-steps.json`,
  `patch-steps.json`, `svgpatch-steps.json`, `svgdup-steps.json`,
  `strokes2-steps.json`, `dropped-steps.json`, `dropped2-steps.json`;
  `../copy.cjs` + `../bb.cjs` turn an editable read into an import):
  transparent stops keep their colour on import (rgba, keyword, radial,
  hsla, SVG `stop-opacity`) and patch (`transparent`, `#rrggbbaa`,
  `hsl(… / 0)`, `rgb(… / 0)`), every gradient fill `fillOpacity: 1` (`edit
set fills` without it too; `fillOpacity: null` refused with "expected
  number"), stacked fills in CSS order; render = reference 0.00 % import and
  patch. Strokes: border + outline + ring + `data-strokes`; a patch adds,
  edits, removes entries, a gradient stroke, an outline after the border,
  changes the border keeping the rest; caps from `stroke-linecap` /
  `marker-end` / `cap-end:` in import and patch, a new `<svg
data-type="path">` with a marker in a patch. SVG: the editable read-back
  re-imported (with `*{box-sizing:border-box}`) gives the same boxes and
  paints, straight lines included; read-back forms pasted as new elements in
  a patch keep their size; edits inside them patch the path; round trips
  write nothing. Dropped CSS warned in import and patch (`<style>` in a patch
  refused). The editable read-back imported as is (no border-box) grows by
  the padding, warned as content-box.

- Proof run 2026-12-15, head `ff30c4f`, ppv (2.19.5), run
  `tmp/verify/designer-report/ff30c4f/B/20261215-215828-slice-b` (fixtures `tmp/verify/designer-report/ff30c4f/B/fx/`: `fills.html`, `fills-after.html`,
  `strokes.html`, `svg.html`, `dropped.html`; patches built with
  `../patch.cjs <get_html.md> <out.json> old new …`, `../show.cjs` prints
  paints): transparent stops keep their colour on import (rgba, keyword,
  45deg, radial, hsla) and patch (`transparent`, `#rrggbbaa`, `hsl(… / 0)`,
  `rgb(… / 0)`), every gradient fill `fillOpacity: 1` (`edit set fills`
  without it too), stacked fills in CSS order; render = reference 0.53 % on
  import and patch (only the third-hue transparent mid stop differs). Strokes:
  border + outline + ring + `data-strokes` on import; a patch adds two strokes
  (one gradient), edits and removes entries, adds an outline to a ring; caps
  from `stroke-linecap` + `marker-end` and `cap-start:`/`cap-end:`; a new
  `<svg data-type="path">` with caps in a patch writes a bare path whose
  margins hold the svg box. SVG: board + `<name> path`, bare path, group,
  "(layout box)"; `set` on the svg board warns with the path id; a path
  selector missing the "(layout box)" gets did-you-mean. Dropped CSS warned in
  import and patch. Fail: a straight bare path in a flex board (a divider, an
  arrow) is read back as `height:0.01px` with a 32.01-tall `viewBox`: the
  browser draws nothing and importing the read-back (`fx/strokes-copy.html`,
  `fx/svg-copy.html`) collapses the path to a 0.01 × 0.01 point
  (`render-copy.png`, `render-svgcopy.png`).

- Proof run 2026-12-15, head `284a4b8`, ppv (2.19.5), run
  `tmp/verify/designer-report/284a4b8/B/20261215-211642-slice-b` (fixtures `tmp/verify/designer-report/284a4b8/B/fx/`: `fills.html`,
  `fills-after.html`, `strokes.html`, `svg.html`, `dropped.html`; step lists
  `strokes-steps.json`, `caps-steps.json`, `dropped-patch-steps.json`,
  `newsvg-steps.json`; `../show.cjs`, `../patch.cjs`): transparent stops keep
  their colour on import (rgba, keyword, 45deg, radial, hsla, `#rrggbbaa`) and
  patch (`#rrggbbaa`, keyword mid-stop split in two, `hsl(… / 0)`), every
  gradient fill `fillOpacity: 1` (`edit set fills` without it too), stacked
  fills in CSS order; render = reference 0.56 % import / 0.00 % patch. Strokes:
  border + outline + ring + `data-strokes`; a patch adds a third stroke, edits,
  removes, adds a gradient stroke and an outline (outer stroke); caps from
  `stroke-linecap` + `marker-end` and `cap-start:`/`cap-end:`; `cap-end:arrowz`
  refused with the list. SVG: `{path:"SVGs / Tilted"}` misses → did-you-mean
  with the "(layout box)"; `set fills` on an svg board warns with the path id.
  Dropped CSS warned in import and patch; `<style>` in a patch refused. Gaps:
  a new `<svg data-type="path">` in a patch is refused ("new path layers cannot
  be created from markup") though a plain `<svg>` with the same path and caps
  writes; a transparent middle stop of a third hue (`#ef4444, rgba(234,179,8,0)
50%, #22c55e`) shows a yellow tint the browser (premultiplied) does not draw.

- Proof run 2026-12-15, head `9044ad3`, ppv (2.19.5), runs
  `tmp/verify/designer-report/9044ad3/B/20261215-200803-fills`, `…-200916-strokes`, `…-201023-svg`,
  `…-201521-dropped` (fixtures in `tmp/verify/designer-report/9044ad3/B/fx/`: `fills.html`, `strokes.html`,
  `svg.html`, `dropped.html`; patches built with `../patch.cjs <get_html.md>
<out.json> old new …`, paints printed with `../show.cjs <snapshot> <names>
fills,strokes`): transparent stops keep their colour on import (rgba,
  keyword, radial, hsla) and patch (`#rrggbbaa`, `rgb(… / 0%)`, keyword,
  `.6`), every gradient fill `fillOpacity: 1` (`edit set fills` without it
  too), stacked fills in CSS order; render = reference 0.00 % for import and
  patch (import: 45deg on 352×80). Strokes: border + outline + ring +
  `data-strokes` on import; a patch edits, adds (gradient stroke), removes
  extra strokes; caps from `stroke-linecap` / `marker-start` / `marker-end`
  and `cap-end:` in `data-strokes`; `cap-end:arrowz` refused with the list;
  `outline` in a patch warned towards `data-strokes` (but says "no Penpot
  equivalent" although the import maps it). SVG: plain `<svg>` = board +
  `<name> path`, `data-type="path"` bare path holding the svg's box in a flex
  button (render 0.26 %), `set` on the svg board warns with the path's id;
  `{path:"Row / Tilted"}` misses the rotated item behind its "(layout box)"
  (refused with did-you-mean). Every dropped CSS warned in import and patch
  (`<style>` in a patch refused).

- Proof run 2026-12-15, head `8ca3e6f`, ppv (2.19.5), run
  `tmp/verify/designer-report/8ca3e6f/B/20261215-163837-slice-b` (fixtures in `../fx/`: `fills.html`, `fills-patch.json`,
  `strokes.html`, `strokes-patch.json`, `svg.html`, `svgbtn.html`,
  `dropped.html`, `dropped-patch*.json`; `../show.cjs <snapshot> <root>
fills,strokes` prints paints): import and patch keep transparent stops'
  colour (rgba, keyword, radial, hsla, `.5`, `#rrggbbaa`, `hsl(… / 0)`),
  every gradient fill at `fillOpacity: 1` (`edit set fills` without it too),
  stacked fills in CSS order; render = reference 0.00 % for import and patch,
  `45deg` / `135deg` on 352×80 included (SVG renderer). Strokes: outline /
  ring / `data-strokes` on import; a patch adds, edits, removes extra strokes
  and a gradient stroke; caps from `stroke-linecap` + `marker-end`, unknown
  cap refused with the list; `outline` in a patch warned towards
  `data-strokes`. Every dropped CSS (conic, `::before/::after`, `clip-path`,
  `mask`, span background, `background-size`) warned in import and patch
  (`<style>` in a patch is refused). Gaps: `<svg data-type="path">` in a flex
  row loses the svg's box silently (`svgbtn.html`: button 109.67×32 vs the
  browser's 118×36); a new `<span>` with a background in a patch also gets a
  false `<span> "" … created as a board` warning.

- Proof run 2026-12-15, head `c1c8e65`, ppv (2.19.5), run
  `tmp/verify/designer-report/c1c8e65/B/20261215-153124-slice-b` (fixtures in
  `../fx/`: `fills.html`, `angle.html`, `fills-patch.json`, `strokes.html`,
  `strokes-patch.json`, `svg.html`, `svggrad.html`, `dropped.html`,
  `dropped-patch*.json`, `outline-patch.json`): transparent stops keep their
  colour on import (rgba, keyword, radial, hsla, SVG `stop-opacity` and
  `rgba()` `stop-color`) and in a patch (`.5`, `rgb(r g b / 50%)`, `#rrggbbaa`,
  `hsl(… / .8)`, `0.25turn`), every gradient fill at `fillOpacity: 1`
  (`edit set fills` without it too), stacked fills in CSS order; three
  strokes patched / one removed / a gradient stroke, caps from
  `stroke-linecap` + markers, unknown cap refused; round trips and undo
  exact; `set` on an svg board warns. Fails: an angled `linear-gradient`
  (45deg, 135deg, `to top right`) on a non-square box renders at the wrong
  angle in 2.19.5's SVG renderer (`angle.html`: `render-angles.png` vs
  `reference-angles.png`; Penpot's SVG `linearGradient` uses
  objectBoundingBox units, the import computes the points in px space, which
  only the wasm renderer follows); a patch refuses `conic-gradient` (the
  import drops it with a warning); a patch drops a `<span>` background
  without a warning (the import warns).

- Proof run 2026-12-14, head `2ef4bd4`, ppv (2.19.5), run
  `tmp/verify/designer-report/2ef4bd4/B/20261214-195201-slice-b`: transparent
  stops keep their colour (import, patch, keyword, radial), render equals the
  browser; stacked fills in CSS order in import, read-back and a 3-layer
  patch; three strokes patched, one removed, path caps square + arrow, a
  gradient stroke from `data-strokes`; round trips write nothing; editor
  opens and moves nothing. Fails: in a patch gradient, `rgba(255,0,0,.5)`
  (leading-dot alpha) is refused as "needs at least two colour stops", and
  `rgb(255 0 0 / 50%)` becomes stop opacity 50 (refused by the schema);
  solid `background: rgb(255 0 0 / 50%)` and import are fine. `edit set
fills` with a gradient and no `fillOpacity` stores none (renders fine on
  the SVG renderer). `edit set strokes`/`fills` on an svg wrapper board
  (the layer carrying the svg's `data-name`) writes to the board without a
  warning. `::before` / `::after` content is dropped without the warning
  `penpot://supported-css` promises.
- The reference render in `ppv reference` is `border-box`; the import keeps
  the browser default `content-box` (warned): give fixtures
  `box-sizing:border-box` before comparing sizes.
- SVG class styles (`<style>.a{stroke:…;fill:none}` + `<svg class="a">`,
  `.c path{…}`, a class on a `<circle>`): stored and rendered as the inline
  `style` equivalent (stroke, no fill, width scaled by the viewBox). Proof
  run 2026-12-16, `150ed71`, run `20261216-113323-svgclass`: PASS.
- Independent verifier run (2026-12-17, `0928159`, run
  `tmp/verify/juan-token-management-fix/0928159/20261217-111527-svgclass`): class on the `<svg>`, classes on its
  path / rect, `<style>` inside the `<svg>`: stroke kept, no fill, render
  matches the inline version, `EDITOR PASS`. `.q path{stroke-width:3}`
  is applied (stored width 6 at 2x) although the answer warns it was
  ignored (low).
- Independent verifier run (2026-12-17, `1331faa`, run
  `tmp/verify/juan-token-management-fix/1331faa/20261217-125659-svgclass`,
  `fx/svg-args.json`): stroke kept, no fill, width scaled; `.q path{stroke-width:3}`
  applied with no "unsupported selector" warning; render and `EDITOR PASS`: PASS.
- Independent verifier run (2026-12-17, `ae3adb2`, run
  `tmp/verify/juan-token-management-fix/ae3adb2/20261217-174047-svgclass`,
  `fx/svg2.json`: a page `<style>` with `.a{stroke:#8f9da3;fill:none}`, a
  descendant `.ic path.c` and `svg .d` rule): stroke kept, no fill, width
  scaled, the rect filled, same as the inline version, no warning; render and
  `EDITOR PASS`: PASS.
- Independent verifier run (2026-12-20, `0801e51`, run
  `tmp/verify/juan-token-management-fix/0801e51/20261220-093647-svgclass`,
  `fx/svg-args.json` and `fx/svg2.json`): class-styled `<svg>` and inner
  paths keep their stroke with no fill, `.b` / `svg .d` rects filled, same as
  the inline version, no warning; `render-icons.png`, `render-wrap.png`,
  `EDITOR PASS`: PASS.

Independent verifier run (2026-12-20, `1c1349e`, run `20261220-124017-svgclass`,
`fx/svg-args.json`): class-styled `<svg>` and inner `path` take no fill and the
`#8f9da3` stroke (scaled to 4), `.b` rect filled `#e11d48`, same as inline, no
warning; render-icons.png shows outlines.

Independent verifier run (2026-12-20, `e7c369b`, run `20261220-141612-svgclass`):
class-styled `<svg>` and inner paths import with no fill, stroke `#8f9da3`,
`.b` rect filled, same as inline, no warning; render checked.
