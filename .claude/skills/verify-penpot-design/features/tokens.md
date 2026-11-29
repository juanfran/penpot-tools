# Design tokens

When an LLM writes a design with `var(--token, fallback)` values and asks for a
token set, the Penpot file ends up with real tokens: the sets and themes exist,
every styled property points at its token by its Penpot name, the shape holds
the token's value, and tokens or sets that were already in the file are still
there.

## Sub-features

- `tokens-create` creates the requested sets and tokens with the right type
  and value, including `border-radius`.
- `tokens-themes` creates the requested themes.
- `tokens-apply` links fills, strokes, radius, padding and gaps to tokens by
  their dotted Penpot name (`color.primary`, not `color-primary`).
- `tokens-resolve` stores the token's value on the shape, not only the link.
- `tokens-preserve` keeps every set, theme and token that existed before.

## How to get to it (user POV)

- Ask the agent to "create these tokens and build the card with them": the
  agent calls `tokens` (`create-set`), then `write_markup` (import) with
  `var(--…)` values.
- Ask the agent to "apply token X to this layer": the agent calls `tokens`
  with an `apply` op (or `var(--x, value)` in a `write_markup` patch).

## Driving it with ppv

Preconditions:

- `ppv doctor` prints `DOCTOR OK`.
- A fresh run: `R=$($P new-run tokens)`.

- **Seed an earlier set.** Run `$P play $R $F/pricing-card/seed.json`. Prints
  `PLAY OK`; set `legacy` with `legacy.accent` now exists.
- **Record the before state.** Run `$P snapshot $R before`. Prints
  `SNAPSHOT before`.
- **Create tokens and the design.** Run `$P play $R $F/pricing-card/steps.json`.
  Prints `TOOL-OK` for `tokens`, `library` and `write_markup`.
- **Record the after state.** Run `$P snapshot $R after`.
- **See it.** Run `$P render $R "Pricing card" card` and `$P editor $R`
  (after the snapshot). The card shows the token colours; `EDITOR PASS`.
- **Audit.** Run
  `$P audit $R $F/pricing-card/spec.json after tokens.,preserve.token`. Every
  line reads `PASS` and the command prints `AUDIT PASS`; `audit-after.md`
  holds the table.

## Gotchas

- Last proof run (2026-11-28, MCP `9882f0f`, run `20261128-090856-tokens-v3`):
  `AUDIT PASS 18/18`. The import links every `var(--x-y)` to the file's
  token `x.y` (`color.surface`, `radius.card`, `spacing.lg`), the `border`
  shorthand links `strokeColor`, and Penpot's render matches the reference
  (`COMPARE PASS` 2.50 %), `EDITOR PASS`. The import warns when it cannot
  link a token (the `/month` run of `Price` has its own colour, so
  `--color-on-surface` is not linked on that text).
- Same result at MCP `64d4c02`.
- Earlier run (2026-11-28, MCP `9b368f2`) failed every import link: dashed
  CSS names (`color-surface`) with no warning, and no link from the
  `border` shorthand.
- `tokens.theme.Dark` comes from the `create-theme` op in
  `pricing-card/steps.json`; `core` is created with `active: true`, because a
  second set is inactive by default (Penpot behaviour; the MCP warns).
- Active sets live in `data.tokensStatus` (set ids). `tokensLib.$metadata`
  `activeSets` in `get-file` is the legacy copy and can list fewer sets.
- `tokens.resolved.*` can pass while `tokens.applied.*` fails: the colour
  came from the CSS fallback, not from the token.
- `tokensLib` in `get-file` JSON is DTCG: set names at the top level, nested
  groups, `$value`/`$type` leaves (`borderRadius`, not `border-radius`; the
  audit compares both spellings as one), `$themes`, `$metadata`.
