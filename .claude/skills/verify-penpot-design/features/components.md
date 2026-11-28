# Components and variants

When a design repeats a UI element (buttons, badges, list rows), the Penpot
result has one main component, with variants where the design has states or
types, and the repeated elements are copies of it, not loose shapes. A designer
can then change the main and every copy follows.

## Sub-features

- `components-define` creates the main component with the intended name.
- `components-variants` groups the variants (`Type=Primary`,
  `Type=Secondary`) under one component.
- `components-instances` makes each repeated element a copy of that
  component, not a main and not a plain frame.
- `components-overrides` keeps per-copy text (`Choose plan`, `Details`) as
  overrides on the copy.

## How to get to it (user POV)

- Ask the agent to "build this card and make the buttons a Button component
  with Primary and Secondary variants". The design marks intent with
  `data-component="Button"` and `data-variant="Type=…"`.

## Driving it with ppv

Preconditions:

- `ppv doctor` prints `DOCTOR OK`.
- A fresh run: `R=$($P new-run components)`.

- **Seed and record the before state.** Run `$P play $R $F/pricing-card/seed.json`
  and `$P snapshot $R before`. Set `legacy` and board `Legacy note` exist; the
  `pricing-card` spec's `preserve` checks need this snapshot.
- **Build the design.** Run `$P play $R $F/pricing-card/steps.json`. Prints
  `PLAY OK`.
- **Make the buttons components.** Run
  `$P play $R $F/pricing-card/components.json`. It moves `Choose plan` and
  `Details` out of the card, makes each a `Button` main, combines them as
  variants with a `Type` property (`Primary`, `Secondary`), then places a copy
  of each variant back into `Actions` and names the copies `Choose plan` and
  `Details`. Prints `PLAY OK`.
- **Record the result.** Run `$P snapshot $R after`.
- **See it.** Run `$P render $R "Pricing card" card`; both buttons sit inside
  the card's `Actions` row.
- **Audit.** Run `$P audit $R $F/pricing-card/spec.json after components.`.
  `components.defined.Button`, `components.variants.Button`,
  `components.instance.Choose plan` (`Type=Primary`) and
  `components.instance.Details` (`Type=Secondary`) read `PASS`.
- **Open the editor.** Run `$P editor $R`; `editor.png` shows the layers.
  Copies show the component icon in the layer panel.

## Gotchas

- Last proof run (2026-11-28, MCP `9b368f2`, run
  `20261127-235938-components`, `AUDIT FAIL 3/5`): `components.defined.Button`
  and `components.variants.Button` passed; both `components.instance.*`
  failed (`no shape named "Choose plan"`). Two MCP bugs:
  - `component: "$1"` (and the literal component id) in
    `set-variant-property` changed the set's first variant, so the values
    became `Secondary` and `Value 2`. The instantiate call was then refused:
    `no variant Type=Primary in "Button" (Type: Secondary|Value 2)`.
  - Driven by hand with the values addressed by `variant`
    (`{"component": "Button", "variant": "Type=Value 2", …}`, run
    `20261128-000002-components-by-hand`), all four `components.*` lines
    passed, but the copies were stored at (1048, -30), outside the card:
    `instantiate` into a flex board does not lay the copy out (the MCP warns
    "reflow its siblings with the layout engine"; no tool does that). Penpot's
    render and the editor both show the buttons outside the card;
    `visual.card` 44.72 %.
- `components.json` moves the buttons out of the card before creating the
  components because `combine-as-variants` puts the variant set where the
  mains are, and `edit` refuses to move a variant set ("moving it is a
  components operation"); `components` has no move op.
- `write_markup` import ignores `data-component` / `data-variant` (no
  warning); the `components` calls do that work.
- `get-file` lists deleted components with `deleted: true`; the audit skips
  them.
- A main component placed inside the card would pass `defined` but fail
  `instance` for that layer: the audit requires a copy (`mainInstance` unset).
- The copies' children keep the mains' names (`Choose plan label`), so those
  names are no longer unique on the page after this journey: address them
  with a selector (`path`, `within`), not `${shape:…}`.