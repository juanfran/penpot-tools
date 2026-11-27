# Design lint (`penpot-edit/src/lint`)

Read-only checks on one page of a `ReplicaFile` (plan P2.22). Meant as the
automatic check after a write (MCP `lint`, CLI `penpot-tools lint`).

```ts
lintDesign(file, { pageId, rootIds?, checks? }) → { issues, checked }
lintDesignAsync(file, { pageId, rootIds?, checks?, measure? }) → { issues, checked, measured }
// measure: penpot-text options ({ baseUrl, token? }) or (inputs) => Promise<MeasuredText[]>
```

`LintIssue = { check, severity: 'error'|'warning'|'info', shapeId, name, path, message, fix?, attr?, relatedId? }`.
Issues are sorted by severity, then layer order. `checked` = shapes in scope.
Hidden layers are skipped (except by `unnamed-layer`).

| check                | severity                                                                                   | rule                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `untokenized-value`  | `warning` with `fix` = token name when one resolves to exactly the value; `info` otherwise | Only when the file has tokens, and only for kinds the file has tokens of. Fill (single fill), stroke colour / width, radius, flex/grid gap (the axis that is used) and padding, text typography (or font size without typography tokens) and colour. Not flagged: 0 values, transparent fills, library colour / typography refs, shapes inside component copies. Literal tokens are preferred over aliases. |
| `text-overflow`      | `warning` overflow, `error` clipped                                                        | A `fixed` text whose glyphs (`positionData`, whitespace-only runs ignored; `lintDesignAsync` measures texts without it) exceed its box by more than max(2px, ¼ line) vertically or 2px horizontally. Any text whose glyphs are cut by, or lie outside, an ancestor board that clips (`showContent` false).                                                                                                  |
| `unintended-overlap` | `warning` / `info`                                                                         | Siblings of the page root or of a board without layout. A shape fully covered by a later opaque rect/board/image → `warning`. Partial overlap (> 2px each way and ≥ 10% of the smaller one) of two non-board siblings when neither contains the other → `warning` if a text is involved, else `info`. Top-level boards overlapping → `warning`. Rotated shapes and group internals are skipped.             |
| `contrast`           | `error` < 3:1, `warning` below AA                                                          | WCAG 2.x ratio of each text colour against what is painted under the text box: earlier siblings that cover it, the parent's fill, up the tree, translucent layers blended, page background last. AA: 4.5:1, 3:1 for ≥ 24px or ≥ 18.66px bold. Gradient / image under the text or as its fill → `info` (not checked).                                                                                        |
| `unnamed-layer`      | `info`, `fix` = name from the text                                                         | Tool default names (`Rectangle`, `Board 3`, `Rect-1`, `Group (2)`, `div`, `p`, `h2`…). Semantic names (`Button`, `Header`) are fine. Children of groups/bools (icon internals) and of component copies are skipped.                                                                                                                                                                                         |

Examples (from the tests):

```
error    contrast           Card / Hint      contrast 2.32:1 < 4.5:1 (#aaaaaa on #ffffff, 14px)
error    text-overflow      Card / Gone      text outside board "Card" that clips it: invisible
warning  text-overflow      Body             text overflows its box: 40px of text in a 20px tall box  → growType: auto-height (or height ≥ 40)
warning  unintended-overlap Card / Price chip hidden under "Photo" (fully covered by an opaque layer above)
warning  untokenized-value  Box              fill #3366ff not tokenized: use {color.brand} (or color.ink)  → color.brand
info     unnamed-layer      Board            default name "Board"  → Sign in board
```

Tests: `lint.test.ts` (every check), `fixtures.test.ts` (all converter
fixtures: no contrast / overlap issues; the only `text-overflow` hits are
real — file cards of `path-image-fill` laid out outside the board that
clips them; `unnamed-layer` only on real default names).