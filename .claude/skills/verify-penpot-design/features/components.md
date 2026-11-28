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
  `$P play $R $F/pricing-card/components.json`. It makes `Choose plan` and
  `Details` `Button` mains where they are, combines them as variants with a
  `Type` property (`Primary`, `Secondary`), moves the variant set out of the
  card (below it on the page) and sets `Actions` back to hug, then
  instantiates a copy of each variant straight into `Actions` (index 0 and 1)
  and names the copies `Choose plan` and `Details`. Prints `PLAY OK`.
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

- Last proof run (2026-11-28, MCP `64d4c02`, run
  `20261128-074717-components-v4`): `AUDIT PASS 5/5` for `components.`; the
  full spec passes 52/53 (only `visual.card`, see layout-geometry.md).
  `$N` references hit the variant they name, the copies are laid out in the
  `Actions` row (Penpot's render and the editor agree), and the variant set
  moves with `edit` `reparent`.
- Moving the variant set out leaves `Actions` empty for a moment; the MCP
  then turns it from hug to fixed at the set's height (97 px) and warns
  "switched from auto to fixed sizing (its children fill it)". Without the
  `set layoutItemVSizing: auto` op the row stays 97 px tall and overflows the
  card. The engine ports Penpot's `change-v-sizing?`, whose `every?` is true
  over no children, so Penpot likely does the same; the warning's reason is
  wrong when no child is left.
- Earlier run (2026-11-28, MCP `9b368f2`) failed: `$1` resolved to the first
  variant, copies placed into a flex board were not laid out, and a variant
  set could not be moved.
- `write_markup` import ignores `data-component` / `data-variant` (no
  warning); the `components` calls do that work.
- `get-file` lists deleted components with `deleted: true`; the audit skips
  them.
- A main component placed inside the card would pass `defined` but fail
  `instance` for that layer: the audit requires a copy (`mainInstance` unset).
- The copies' children keep the mains' names (`Choose plan label`), so those
  names are no longer unique on the page after this journey: address them
  with a selector (`path`, `within`), not `${shape:…}`.