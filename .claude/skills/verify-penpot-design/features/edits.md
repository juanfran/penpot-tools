# Editing an existing design

When the LLM changes part of a design that is already in Penpot, only that part
changes: layers keep their ids (so comments, prototype links and component
links stay attached), tokens applied earlier stay applied, and new tokens are
added rather than swapped in for the old ones.

## Sub-features

- `edit-apply-token` adds a token link without dropping the others.
- `edit-text` changes a label and keeps the layer id.
- `edit-replace` rewrites a subtree from HTML and keeps the ids of layers that
  are still there.
- `edit-reflow` lets a content-sized button follow its new label (it hugs
  the text, as in the design).
- `edit-no-loss` loses no shape, set, token or applied token outside the edit.

## How to get to it (user POV)

- "Give the primary button an accent border token": `tokens` with an `apply`
  op (`attributes: ["strokeColor"]`).
- "Change the button label to Start now": `edit` with a `set` op (`props.text`).
- "Redo the Details button in accent colour, label Compare plans":
  `get_html({editable:true})` on `Details`, then `write_markup` (patch) with
  the edited markup.

## Driving it with ppv

Two step lists drive the same edits and use the same spec:
`edit-button/steps.json` (`tokens` apply on both buttons, `edit` `set` text on
both labels) and `edit-button/patch-steps.json` (`tokens` + `edit` on `Choose
plan`; `Details` through `get_html` → `write_markup` patch, carried with
`save` / `$saved`). `edit-button/design.html` is the card after the edits.

Preconditions:

- `ppv doctor` prints `DOCTOR OK`.
- A run with the pricing card built: `R=$($P new-run edits)` (or
  `edits-patch`), then `$P play $R $F/pricing-card/steps.json`.

- **Record the before state.** Run `$P snapshot $R before-edit`.
- **Apply the edits.** Run `$P play $R $F/edit-button/steps.json` or
  `$P play $R $F/edit-button/patch-steps.json`. Prints `PLAY OK`.
- **Record the after state.** Run `$P snapshot $R after-edit`.
- **Render both.** Run `$P render $R "Pricing card" card`,
  `$P reference $R $F/edit-button/design.html` and
  `$P compare $R reference.png render-card.png card`.
- **Open the editor.** Run `$P editor $R`. Prints `EDITOR PASS`.
- **Audit.** Run `$P audit $R $F/edit-button/spec.json after-edit`. Every
  `preserve.*`, `layer.*` and `tokens.applied.*` line and `visual.card` read
  `PASS`.

## Gotchas

- Last proof runs (2026-11-28, MCP `9882f0f`): `steps.json` (run
  `20261128-091000-edits-steps-v3`) and `patch-steps.json` (run
  `20261128-091019-edits-patch-steps-v3`) both `AUDIT PASS 28/28`. Ids kept,
  both labels changed and stayed `auto-width`, `color.accent` added without
  dropping other links, nothing else changed, the buttons follow their
  labels, and Penpot's render matches the edited design (`visual.card`
  2.84 %); `EDITOR PASS`.
- At MCP `64d4c02` the same runs failed only `visual.card` (7.16 %, the
  rotated-badge row shift).
- The import now links `Details`' border to `color.primary`, so the edit
  replaces that link on purpose: the spec lists `Details.strokeColor` in
  `preserve.allowAppliedChanges`.
- Earlier run (2026-11-28, MCP `9b368f2`) failed: `edit` `set` text turned
  the labels `fixed`, and the buttons (plain boards then) did not resize.
- Previous proof run (2026-11-24, MCP `00088f6`, old tools): `apply_token`
  dropped the button's `fill` and `r1..r4` links and
  `update_selection_from_html` recreated `Details` with new ids. Both are
  fixed in the new tools.
- `edit-button/spec.json` turns off `generic.rootOnTop`, because this
  journey is about edits, not placement.
- `${shape:Details}` resolves when the step runs. After a step that recreates
  a layer, later steps see the new id.
- The patch step's `replace` uses a regex for the border
  (`/border:1px solid [^;"]+/`), so it still matches when the import starts
  linking the stroke to a token.
- `data-tokens` edited in a patch writes the token's value too (2026-12-08,
  `b80606c`, devenv): relinked `r1`/`p1`/`rowGap` and a new `fill` on a text
  re-resolve and re-lay out; see the devenv probe in [tokens.md](./tokens.md)
  for the recipe; since `ef882a7` a patch validates entries as import does.
- Undo of page writes, proof run 2026-12-16, `70a7281` (evidence
  `tmp/verify/designer-report/70a7281/final`, run
  `20261216-000600-undo-slice`): undo of `pages create` after layers were
  imported, moved in (`move-to-page`), or a guide / background / rename was
  added is refused ("page … has N layer(s) added since … kept"); an
  untouched created or duplicated page is deleted. Undo of `duplicate` after
  a layer on the copy was edited keeps the page and its layers but still
  sends the inverse `mov-page`: the kept page moves to the end, and the
  answer does not say so (low). Plain edit, markup patch and delete undo
  leave the page identical to before (`pagediff.mjs <a> <b> <pageId>`: 0
  diffs); a foreign `update-file` (`other-writer.mjs`) on one layer of a
  three-layer write makes undo refuse only that layer, old → new.
- Proof run 2026-12-16, `c95ec9d` (evidence
  `tmp/verify/designer-report/c95ec9d/final3`, runs `*-s1-pages`,
  `*-s1b-pages`, `*-s4-regress`, `*-s5-dupmain`; scenarios
  `probes/s1-pages.mjs`, `s1b-pages.mjs`, `s4-regress.mjs`, `s5-dupmain.mjs`,
  one MCP session each through `probes/lib.mjs`; page diff
  `probes/util.mjs` `diffPage`; editor + Penpot `debug.validate()` per page
  `probes/ev-file.mjs <run> [fileId] [label]`). PASS: undo of a page
  `duplicate` (index 1) or `create` after a layer edit (`set`, `move`,
  markup patch, `delete`), a layer added, a board guide, a free guide, a
  copied guide updated / removed, a background or a rename is refused as a
  whole ("not undone (refused, nothing written)"): the page keeps every
  layer, guide, background and its index (`diffPage` 0); the original
  page's guide with the same id is untouched. Untouched, only moved in the
  list, or after the later writes were undone first, the page is deleted
  whole. Plain edit / patch / delete undo: 0 diffs; undo `dryRun` leaves revn
  and journal alone. Low: only "layers added" is said in plain words; other
  kept pages are explained as `not undoing del-page (depends on <page>
(precondition failed))`.
- `pages` takes no top-level `pageId` (Zod refuses it): put it on each op.
  Address layers on a duplicated page with its `pageId` (ids are shared).

## Align, distribute and fixed scroll (ppv probe)

Entry points: `edit` `align {to}`, `distribute {axis}`, `set
{props:{fixedScroll}}`. Driven with `ppv mcp` (run `20261216-112543-p1` in
`tmp/verify/juan-token-management-fix/150ed71/`, board `AlignBoard` with
absolute `A1`–`A4`); positions read from `snapshot-*.json` with a one-line
`node -e`.

Gotchas:

- Several layers align to their bounding box, one to its parent board
  (A4 `right` → parent's right edge); distribute keeps the outermost and
  spaces the rest evenly (fractional x kept); fewer than 3 layers refused.
- Flex / grid items stay where the layout puts them (warned); in a mixed
  selection the free layers still move to the box that includes them.
- `fixedScroll` true / false stores the attribute; a top-level layer is
  warned (no effect outside a board); a string is refused; the editable
  markup does not show it.
- Proof run 2026-12-16, `150ed71`: PASS.

Independent verifier run (2026-12-17, `0928159`, run
`tmp/verify/juan-token-management-fix/0928159/20261217-111252-p2`): align left / vcenter (box of the layers),
distribute (equal gaps, outer kept), one layer to its parent, an absolute
layer in a flex board aligned, flex items left in place (warned), a page-
level layer alone refused, 2 layers for distribute refused, dryRun by
selector, undo: PASS; `EDITOR PASS`. `fixedScroll` (run
`20261217-110943-p1`): stored, the same call again writes nothing, not
shown by `get_html`.

Independent verifier run (2026-12-17, `1331faa`, run
`tmp/verify/juan-token-management-fix/1331faa/20261217-124926-p1`): distribute
horizontal (A2 to 926: equal 95 px gaps), align bottom (box of the three),
one layer vcenter to its parent board, flex items left in place (warned), an
absolute item aligned right inside its flex board, a page-level layer alone and
2-layer distribute refused: PASS. `fixedScroll` stored, again = nothing to
write, top-level warned, string refused, editable round trip writes nothing:
PASS.

Independent verifier run (2026-12-17, `ae3adb2`, run
`tmp/verify/juan-token-management-fix/ae3adb2/20261217-173922-align`): align
left (box of three), distribute vertical on equal gaps = nothing to write,
distribute horizontal (B 100 → 190: equal 130 px gaps), one layer hcenter /
bottom to its parent board, flex items left in place (warned), 2-layer
distribute refused; `fixedScroll` stored, a top-level board warned, a string
refused; `EDITOR PASS`.

Independent verifier run (2026-12-20, `0801e51`, run
`tmp/verify/juan-token-management-fix/0801e51/20261220-093603-align`,
`fx/align-seed.json` + `fx/align-steps.json` played with `ppv play`): align
left (B, C to x 10), one layer hcenter / bottom to its 600×400 parent
(280,360), distribute vertical on equal gaps writes nothing, flex items left
in place (warned), align top across a flex item and a free layer moves only
the free one, 2-layer distribute and `to:"middle"` refused with the valid
values; `fixedScroll` stored, a top-level board warned, a string refused:
PASS.

Independent verifier run (2026-12-20, `1c1349e`, run `20261220-123751-align`,
`fx/align-seed.json` + `fx/align-steps.json`): align left / hcenter+bottom,
equal-gap distribute = nothing to write, flex items left in place (warned),
2-layer distribute and `to:"middle"` refused, `fixedScroll` stored (warned on
a top-level board, a string refused); `EDITOR PASS`. Same results as `0801e51`.

Independent verifier run (2026-12-20, `e7c369b`, run `20261220-141452-align`):
same results as `1c1349e` (shape names through `${shape:<name>}`);
`EDITOR PASS`; lint `checks:["integrity"]` clean with the "not checked" note,
and a second actor's broken `shapeRef` (`corrupt.mts`) reported as
`ref-shape-not-found` (run `20261220-141324-p1`).
