# Browser-faithful page imports and RTL

HTML imported onto a page lays out as Chromium draws it: content-box sizing
as written (warned once per import), inline links kept with their colour
and underline, nav items spaced by margins as separate texts, component
copies the size of their mains, form controls keeping fill / fixed sizing,
Arial mapped to a metric-compatible font, `data-viewport` screens as wide
as the viewport, and `dir=rtl`, `row-reverse` and `column-reverse` flex
boards with every item where Chromium put it.

## Sub-features

- `page-content-box` widths as the browser computes them; one warning per
  import naming the widened elements.
- `page-links` inline `<a>` runs keep `#0000ee` + underline; margin-spaced
  nav items are separate texts at Chromium's x.
- `page-components` a copy of a `data-main` / `data-variants` declared in
  the same markup is the size of its main.
- `page-forms` `width:100%`, `stretch`, `flex:1`, a stretched cross axis →
  fill; px → fixed.
- `page-fonts` Arial / Helvetica → Arimo.
- `page-viewport` a `data-viewport="390x844"` screen without a width is
  390 wide.
- `rtl-flex` 11 `justify-content` keywords × (row-reverse, rtl row, rtl
  row-reverse, column-reverse, rtl column) and wrapping reversed flows.

## How to get to it (user POV)

- "Import this landing page / this Arabic screen into Penpot": `write_markup`
  import with no target.

## Driving it with ppv

Preconditions: `ppv doctor` prints `DOCTOR OK`; `R=$($P new-run page)` and
`R=$($P new-run rtl)`.

- Import each fixture as its own call, then `$P snapshot $R after`.
- **Chromium positions.** `probes/measure.mjs <html> <viewport>` (Playwright,
  `body{margin:0}`, Inter from Google Fonts, no reset) gives every
  `[data-name]` box; `probes/stored.cjs <snapshot> <root>` the stored boxes;
  `probes/cmp.cjs` prints both relative to the root and marks Δ > 1.5 px.
  Name every element (`data-name`) uniquely.
- **RTL matrix.** One root of 55 fixed-size containers (3 items each) plus
  wrapping ones (5 × 80 px items in 260 px); then single-item containers with
  `space-between`. Render with `$P render` and look.
- `$P editor $R` after the snapshots; a re-snapshot showed no item moved.
- **On the devenv** (when the brief forbids a second Penpot): the stdio
  driver `tmp/verify/improvementes-december-05/485066a/drv.mts` (copy it into
  your evidence directory) creates files in the test team's Drafts and runs
  the MCP with a copied state file and its own journal:
  `npx tsx drv.mts new <label>`, `mcp <run> <tool> <json|file>`,
  `play <run> <steps.json>`, `snapshot <run> <label>`, `media <run>`
  (`file_media_object` rows from `penpotdev-infra-postgres-1`), `del <run>`.
  Render with `get_screenshot` (Penpot's render page, wasm renderer there);
  the editor cannot be opened (no session cookie for the token).
- **Gap with space-\*.** Add LTR rows / columns with `gap` and
  `space-evenly` / `space-around`, with and without the gap, as a baseline
  before blaming RTL.

## Gotchas

- Proof run 2026-12-08, head `485066a`, devenv, runs `20261208-105535-page`,
  `20261208-105633-rtl`: content-box (one warning), links, nav, component
  copies (variants too), forms, Arimo, viewport, RTL / reverse matrix
  (22 of 436 items and 5 of 55 LTR off Chromium, every one warned) pass.
  A copy given `style="box-sizing:border-box"` (`BtnCopy2`) is 100 wide for
  a 124-wide main, no warning. `<input style="width:100%">` is stored fill
  400 where Chromium draws 408 (content-box), not warned nor in
  `penpot-deviations.md`.
- Proof run 2026-12-08, head `c60d8ee`, devenv, runs `20261208-101144-page`,
  `20261208-101243-rtl`: content-box (warning skips form controls and
  flex-grown items, `steps/grow.html`), links, nav, components (variants
  too), form sizing, Arimo, viewport pass; RTL / reverse matrix: 22 of 436
  items off Chromium, every one warned (space-around / evenly with a gap,
  2 px; a lone item on a wrapped space-between line; wrap-reverse).
- Proof run 2026-12-08, head `9369d72`, devenv (wasm renderer), runs
  `20261208-091951-page`, `20261208-092102-rtl`: content-box, links, nav,
  component copies (variants too), form sizing, Arimo, viewport, every
  reversed / rtl keyword incl. single items with space-\* and wrapping lines
  match Chromium; the wasm render matched all 320 stored item positions.
  Fails: `space-evenly` / `space-around` with a `gap` are up to 2 px off
  Chromium in every direction (LTR too, both renderer modes), unwarned:
  Penpot spaces the items as if the gap were not part of the free space.
- Borders are not added to the box (warned "padding stored as written"):
  a 4 px border makes each hugging board 8 px shorter than Chromium and
  everything below moves up.
- Proof run 2026-12-07, head `175180d`, runs `20261207-182041-page`,
  `20261207-182219-rtl`: content-box, links, components (variants too),
  form sizing, Arimo, viewport and all 55 non-wrapping RTL / reverse
  containers match Chromium. Fails: `justify-content: space-between` with a
  single item (whole board, or one wrap line) in a row-reverse, rtl row or
  column-reverse is drawn at the left / top; Chromium puts it at the right /
  bottom; no warning (fixed at `9369d72`).
- A page import lays each artboard out as its own formatting context: a last
  child's bottom margin stays inside the board (a plain document collapses
  it through), so compare against an artboard, not a bare `<body>`.
- Bordered controls hug 2 × border smaller (warned "padding stored as
  written"), so an input stretched beside a native `<button>` is 4 px
  shorter than in Chromium and the rows below move up.
- The content-box warning also lists flex-grown items with the width flex
  gave them ("`Grow` is 358 wide for width:350.219px").
- Only the SVG renderer / CLJS layout (ppv, Penpot 2.19.5) was driven.
- Into a board (`target`), the board is the screen (`b80606c`): a
  `@media (max-width:600px)` / `50vw` snippet imported into a 375 px board
  takes the mobile CSS (column, 187.5 px box), into a 1280 px board the
  desktop CSS (640 px box). Devenv probe:
  `tmp/verify/followups-dec/b80606c/r2-*.json` through `c.sh` (see
  [tokens.md](./tokens.md) for the daemon client), checked with `dump.mts`
  and `get_screenshot`. Re-proven at `8ca77ba` (`…/8ca77ba/d-snippet.html`):
  375 px board → column, gap 12, padding 16, 24 px heading, 187.5 px box;
  1280 px → row, gap 32, padding 48, 48 px heading, 640 px box.
  `penpot://guide/layout` says it since `7c0a3f1`.
- `<picture><source media srcset>` and `<img srcset>` are not image sources
  of the upload: when the browser draws the `<source>` (a narrow board or
  `data-viewport`), the `<img src>` is not uploaded and the layer is an empty
  rect, warned "is not an image of this file … write_markup uploads data:
  … images itself".
- A `<div>` with a size and background but no children imports as a rect;
  a later import with that `target` is refused ("is a rect").
