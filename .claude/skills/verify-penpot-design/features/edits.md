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

- Last proof runs (2026-11-28, MCP `9b368f2`):
  - `steps.json` (run `20261128-000038-edits`, `AUDIT FAIL 25/28`): ids kept,
    both texts changed, `color.accent` added on both strokes without dropping
    the `radius-button` / `fill` links, nothing else changed. Failed:
    `layer.*.growType` (both labels went from `auto-width` to `fixed` after
    `edit` `set` text, although the MCP warned "its box is resized by Penpot
    when the page is opened") and `visual.card` 5.42 %: `Compare plans`
    (105 px) overflows the 79 px `Details` button and `Choose plan` stays
    118 px around `Start now`, in Penpot's render and in the editor.
  - `patch-steps.json` (run `20261128-000124-edits-patch`, `AUDIT FAIL
26/28`): the patch kept the ids of `Details` and `Details label`, linked
    `--color-accent` to `color.accent`, and kept the label `auto-width`.
    Failed: `layer.Choose plan label.growType` (the `edit` step, as above) and
    `visual.card` 5.42 %: the patch widened the label but not the button.
  - The buttons cannot follow their labels either way: `write_markup` import
    stores the padded buttons as plain boards (no flex layout, absolute
    label) with `layoutItemHSizing: "auto"`, and no write recomputes a
    parent's size.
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