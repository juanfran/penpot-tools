# Tokens and library (`src/tokens`, `src/library`)

Planners that edit a file's design tokens and local library, and apply them
to shapes, the way the Penpot editor does. Every planner returns a
`TokenWritePlan` (a `WritePlan` plus `textsToMeasure`) to send with
`executeWrite`. Nothing here uses `set-tokens-lib`: the library is edited
with `set-token`, `set-token-set`, `set-token-theme`, `set-tokens-status`
and `move-token-set`, and `appliedTokens` is edited key by key.

Penpot's source is the spec (read, never copied): `common/types/token.cljc`,
`common/types/tokens_lib.cljc`, `common/files/tokens.cljc`,
`frontend/.../data/style_dictionary.cljs`, `tokenscript.cljs`,
`workspace/tokens/application.cljs`, `propagation.cljs`, `remapping.cljs`,
`library_edit.cljs`, `workspace/colors.cljs`, `workspace/texts.cljs`.

## API

```ts
resolveTokens(file, { scope?: 'active' | 'all', forceSetId?, editSetId?, extra?, baseFontSize? })
  → Map<name, { name, type, value, resolved, errors, warnings, references, id, setId, setName }>
resolveTokenList(tokens, { baseFontSize? })            // same, on a plain list
resolveValue(file, type, value, opts?)                 // one draft value

planApplyToken(file, op | op[], { catalog? })          // op: { pageId?, shapeIds? | selector?, token, attributes?, expandGroups? }
planUnapplyToken(file, op | op[])                      // op: { pageId?, shapeIds? | selector?, token?, attributes? }
planPropagateTokens(file, { pageIds?, catalog? })      // re-write every applied token's value
planTokens(file, op | op[], { propagate? = true, catalog?, linkedLibraries? })
effectiveTokensLib(file) / tokensSourceId(file) / rememberTokenSource(file, lib)  // source.ts
withCopyTokens(file, plan, rootIds)                   // a new copy takes this file's token values
planLibrary(file, op | op[], { catalog? })
planLinkMatching(file, { pageId?, shapeIds? | selector?, kinds?, library? = true }, { catalog? })
  → TokenWritePlan & { link: { linked, skipped, summary } }
measureTextChanges(file, plan, { baseUrl, token?, renderer? }) → Promise<plan>  // fills positionData
readDtcg(json, { format?, setName? })                  // DTCG / Tokens Studio document → sets/tokens/themes
```

Several ops in one call run in order on a scratch copy, so they compose
(two applies on one shape keep both tokens; a token created in op 2 can be
applied in op 3 of another planner call on the result).

### `planTokens` ops

| op                                                                                | changes                                                               | notes                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create-token {set?, name, type, value, description?}`                            | `set-token`                                                           | name regex + no `a` / `a.b` collision; type Penpot or DTCG; value checked by resolving it (missing refs → warning, cycles / self refs / invalid → error). No set and no sets in the file → new active `Global` set (Penpot `create-token-with-set`).                                                                                                     |
| `update-token {set?, name, value?, type?, description?, newName?}`                | `set-token` (full attrs)                                              | `set` required when the name is in several sets.                                                                                                                                                                                                                                                                                                         |
| `rename-token {set?, name, newName, remap? = true}`                               | `set-token` + `mod-obj appliedTokens` + `set-token`                   | remap like Penpot: applications on shapes keep their attributes, `{old}` → `{new}` in every token of every set.                                                                                                                                                                                                                                          |
| `delete-token {set?, name, unapply?}`                                             | `set-token attrs:null`                                                | Penpot keeps the applications (warning); `unapply: true` removes them.                                                                                                                                                                                                                                                                                   |
| `create-set {name, description?, tokens?, active?}`                               | `set-token-set` (no tokens) + `set-token` per token                   | `a/b` names make groups. The first set of a library is activated and enabled in the hidden theme.                                                                                                                                                                                                                                                        |
| `rename-set {set, newName}`                                                       | `move-token-set` (keeps its place)                                    | themes follow the new name.                                                                                                                                                                                                                                                                                                                              |
| `update-set {set, description}`                                                   | `set-token-set` with its tokens                                       | needs the Transit wire (token-name keys).                                                                                                                                                                                                                                                                                                                |
| `delete-set {set}` / `delete-set-group {path}`                                    | `set-token-set attrs:null`                                            |                                                                                                                                                                                                                                                                                                                                                          |
| `move-set {set, before? \| beforeGroup?}`                                         | `move-token-set` (reorder in its group)                               |                                                                                                                                                                                                                                                                                                                                                          |
| `rename-set-group {path, newName}`                                                | `move-token-set` per set (keeps the group's place)                    |                                                                                                                                                                                                                                                                                                                                                          |
| `create-theme {group?, name, sets?, description?, active?}`                       | `set-token-theme`                                                     | sent with an `externalId` (a new uuid, as the editor's `make-token-theme`; also each theme `import-dtcg` creates, unless its `id` gives one): Penpot fills a missing one itself, and the undo journal must hold the theme as stored.                                                                                                                     |
| `update-theme {theme, name?, group?, sets?, addSets?, removeSets?, description?}` | `set-token-theme` (+ `set-tokens-status` re-sync)                     | Penpot `generate-update-token-theme`.                                                                                                                                                                                                                                                                                                                    |
| `delete-theme {theme}`                                                            | `set-token-theme attrs:null`                                          |                                                                                                                                                                                                                                                                                                                                                          |
| `activate-theme` / `deactivate-theme {theme}`                                     | `set-tokens-status`                                                   | activating deactivates the other themes of its group; active sets = union of the active themes' sets.                                                                                                                                                                                                                                                    |
| `activate-set` / `deactivate-set {set}`                                           | `set-tokens-status`                                                   | toggling a set by hand deactivates every theme (Penpot `set-set-active`), with a warning.                                                                                                                                                                                                                                                                |
| `set-source {library}`                                                            | `set-tokens-source` + `set-tokens-status` (+ `set-own-tokens-status`) | the file uses a linked library's tokens (`library` = id or name in `linkedLibraries`), or its own again (`null`): see [Tokens source](#tokens-source).                                                                                                                                                                                                   |
| `import-dtcg {json, format?, setName?, activate?}`                                | the ops above                                                         | merges into the library (sets by name, tokens by name, themes by group/name); `$metadata.activeThemes` / `activeSets` applied unless `activate: false`. Without `$metadata`, `activate: true` switches every imported set on as the editor's set toggle (`set-set-active`: themes off, the sets on stay on, warned); unset leaves them off and says how. |

After ops that can change resolved values (token edits, activation, deletes,
imports) the applied tokens are propagated: their resolved values are
written into the shapes again (Penpot `propagate-workspace-tokens`). Pass
`propagate: false` to skip it. A plan that changes the library and re-syncs
layers is `atomic`: if a layer changed since the read, nothing is written
(never a token saying one value while some of its layers show another).

`withTokenResync(file, plan)` (`resync.ts`) appends the same propagation to
any plan that changes the token library outside `planTokens`; the journal's
`planUndo` uses it, so undoing a token update also re-applies the restored
value to the layers whose own undo was refused.

A write that is only token-library changes plus what derives from them
(propagated values, layout reflow: `isDerivedTokenWrite`, no structure or
`appliedTokens` edit) is undone at the token level when any of its layers
changed since (a later reflow, typically): the library inverse alone, then
every token-bound layer re-resolved from the current file and re-laid out.
Later edits of those layers are kept instead of refusing the undo layer by
layer; `executeUndo` returns `tokenLevel`, one line saying what was done.

A token the library no longer has (deleted, or its import undone) that
layers still link is warned once per token by the propagation, with those
layers and the ready `tokens {op:"unapply", token, ids}` that unlinks them
(`missingTokenWarning`); "not in any active set" is only said of a token an
inactive set holds. The re-sync keeps those warnings even when it changes no
layer (an undone import). `tokenLibraryDiff(pre, post)` (`describe.ts`)
lists what a write did to the library (sets, tokens, themes, active themes /
sets, before → after): the MCP's `undo` prints it (`token library
(reverted)` / `(would be reverted)` on a dry run), since those changes are
not layers and the layer diff shows nothing.

Refs: a set by id or full name (`mode/dark`), a theme by id or
`group/name` (`/name` or `name` without group; a bare `name` also finds the
one theme of that name in any group). An unknown or ambiguous theme is
refused with the `group/name` of every theme.

Active themes / sets live in `data.tokensStatus` (ids, `set-tokens-status`).
A file without it is read through the legacy `activeThemes` paths of the
library (Penpot `make-tokens-status-from-lib`).

### Tokens source

Spec: `get-effective-tokens-source`, `tokens-provider?`, `editable-tokens?`,
`detach-tokens-source` (`common/files/tokens.cljc`),
`generate-set-tokens-source` (`common/logic/tokens.cljc`), the editor's
`set-tokens-source` (`workspace/tokens/library_edit.cljs`) and
`lookup-tokens-lib` / `lookup-tokens-status` (`data/helpers.cljs`); the same
in 2.19.5 and develop.

- `data.tokensSource` names a linked library whose token library the file
  uses instead of its own (which stays, unused); the active themes / sets
  stay the file's (`data.tokensStatus`, holding the library's ids). The
  library's token library is not in the file: `ReplicaStore.get` attaches it
  to the replica (`ReplicaFile.tokenSources`, derived, never sent; a source
  that cannot be read is recorded with its error and resolves nothing), and
  every reader goes through `effectiveTokensLib(file)` (`source.ts`):
  resolve, status, apply / propagate, lint, suggest, transfer, library sync,
  the MCP's get_page_tokens, export and get_html. Planners that change the
  library itself (`apply/tokens.ts`, `inverse.ts`, preconditions) keep using
  `file.tokens`, the file's own.
- `set-source` (Penpot `generate-set-tokens-source`): to a library, the
  file gets the library's status and its own goes aside
  (`set-own-tokens-status`, synced with its own library); library → library
  keeps what is aside; back to the file (`null`), the status aside comes back
  (synced) and is removed. The target library must be linked
  (`linkedLibraries`), have tokens of its own (`hasOwnTokens`, Penpot
  `empty-lib?`) and not take them from another library (Penpot
  `tokens-provider?`), and its token library must be known to the file
  (`rememberTokenSource`, which the MCP's `tokens` tool and `executeUndo` do).
  The switch is guarded by a `file` precondition on `tokensSource`,
  `tokensStatus` and `ownTokensStatus` (both windows: the foreign log records
  those as attributes of the file entity). Values propagate to every page.
  Applied tokens the new source lacks are warned with the layers they cover.
- While a library is the source, only `activate-*` / `deactivate-*` and
  `set-source` run; any other op is refused (Penpot `check-editable-tokens!`)
  with where to edit instead.
- `withCopyTokens` re-resolves the tokens of a new copy against the file
  (instantiate, swap, switch-variant, and markup `data-component` through
  them), as the editor's `propagate-workspace-tokens {:root-ids}`.

### `planLibrary` ops

| op                                                                                                                           | changes                        | notes                                                                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `add-color {name, path?, color, opacity?}`                                                                                   | `add-color`                    | any CSS colour; its alpha is the opacity.                                                                                                                        |
| `update-color {color, name?, path?, value?, opacity?, sync? = true}`                                                         | `mod-color` + `mod-obj`        | sync rewrites every fill / stroke / text fill / shadow with that `refId`.                                                                                        |
| `rename-color {color, name, path?}`                                                                                          | `mod-color`                    |                                                                                                                                                                  |
| `delete-color {color}`                                                                                                       | `del-color`                    | shapes keep their values and dangling refs (warning).                                                                                                            |
| `apply-color {color, to? = fill \| stroke, index? = 0, pageId?, shapeIds? \| selector?}`                                     | `mod-obj`                      | fill/stroke N = colour + `fillColorRefId/File` (texts: every paragraph and leaf). Unapplies the `fill` / `strokeColor` token (Penpot `generate-unapply-tokens`). |
| `add-typography {name, path?, fontFamily?, fontWeight?, fontStyle?, fontSize?, lineHeight?, letterSpacing?, textTransform?}` | `add-typography`               | font ids from penpot-text's catalog; defaults are Penpot's `default-typography`.                                                                                 |
| `update-typography {typography, …, sync? = true}` / `rename-typography`                                                      | `mod-typography` (+ `mod-obj`) | sync rewrites the text nodes with that `typographyRefId`.                                                                                                        |
| `delete-typography {typography}`                                                                                             | `del-typography`               |                                                                                                                                                                  |
| `apply-typography {typography, pageId?, shapeIds? \| selector?}`                                                             | `mod-obj content`              | paragraphs and leaves get the typography's attributes + `typographyRefId/File`; every typography token is unapplied.                                             |

A colour / typography is referenced by id, name or `path / name`.

### `planLinkMatching` (`link-matching.ts`)

Binds hand-set values that already equal a token, with lint's own matching
(`lint/untokenized.ts` `valueSites` + `buildTokenIndexes` + `matchToken`):
a value is linked when exactly one token holds it under every theme the user
can switch to and it is the whole attribute (one text colour, one radius
value…; mixed paddings, gaps and radii are one value per side group, each
linked to its own token); a typography token must also match the text's style, line height,
letter spacing, case and decoration. Without a token, a library colour of
exactly that colour/opacity, or a library typography every run has (family,
size, weight, style, line height, letter spacing, case; tried before a
font-size token), is linked (`apply-color` / `linkTypographyInto`, which
keeps `positionData`). Skipped and listed: `ambiguous` (several tokens or
assets), `theme-specific`, `mixed`, `differs`, `translucent` (a paint with
opacity whose opaque colour is a token: Penpot's colour token sets the
opacity to its own, so the link would make it opaque). Component copies,
invisible layers (hidden, opacity 0) and bound values are never touched. `summary`: `linked 23 values:
{color.action} ×12, typography "Text / Body" ×3; 2 ambiguous …: "Card" fill
#ffffff ({color.surface}, {color.white})`.

## Token type → shape attributes

`appliedTokens` keys are camelCase. Defaults are what Penpot uses when no
attribute is given (clicking the token pill).

| type                         | default keys                                                 | allowed keys                                     | written on the shape                                                                                                                                                                                                                                                                                          |
| ---------------------------- | ------------------------------------------------------------ | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `color`                      | `fill`                                                       | `fill`, `strokeColor`                            | `fill`: `fills[0] = {fillColor, fillOpacity}`; texts: `fills[0]` of every paragraph and leaf (shape-level `fills` dropped, `positionData` fills patched). `strokeColor`: `strokes[0]` colour + opacity, a new stroke is solid / inner / 1px.                                                                  |
| `border-radius`              | `r1 r2 r3 r4`                                                | same                                             | `r1..r4 = max(0, v)` (rect, board, image).                                                                                                                                                                                                                                                                    |
| `sizing`                     | `width height`                                               | + `layoutItemMinW/MaxW/MinH/MaxH`                | resize (proportion lock honoured; text `growType` updated like Penpot; board children follow their constraints) / `layoutItem*` = `max(0, v)`.                                                                                                                                                                |
| `dimensions`                 | `width height`                                               | sizing + spacing + radius + stroke width + `x y` | as each key; `x`/`y` are relative to the parent board, children move along.                                                                                                                                                                                                                                   |
| `spacing`                    | layout boards: `rowGap columnGap`; layout children: `m1..m4` | `rowGap columnGap p1..p4 m1..m4`                 | `layoutGap` / `layoutPadding` (other sides kept, missing ones 0) on flex/grid boards; `layoutItemMargin` on their children.                                                                                                                                                                                   |
| `stroke-width`               | `strokeWidthTop/Right/Bottom/Left`                           | same                                             | `strokes[0]` per-side widths, `strokeWidth` = top (Penpot `materialize-stroke-side-widths`). Default / `strokeWidth` alias on a stroke drawn on some sides only (CSS `border-bottom`): only the drawn sides (warned; a width token on an undrawn side is dropped); sides listed by name are applied as given. |
| `opacity`                    | `opacity`                                                    | same                                             | `opacity` (0..1).                                                                                                                                                                                                                                                                                             |
| `rotation`                   | `rotation`                                                   | same                                             | absolute rotation around the centre (children turn with it).                                                                                                                                                                                                                                                  |
| `number`                     | `rotation`                                                   | `rotation`, `lineHeight`                         | as rotation / line height.                                                                                                                                                                                                                                                                                    |
| `shadow`                     | `shadow`                                                     | same                                             | `shadow` list `{style drop/inner, offsetX, offsetY, blur, spread, hidden:false, color:{color, opacity}}`.                                                                                                                                                                                                     |
| `font-size`                  | `fontSize`                                                   | same                                             | text content: `fontSize` (string).                                                                                                                                                                                                                                                                            |
| `font-family`                | `fontFamily`                                                 | same                                             | `fontId`, `fontFamily`, `fontVariantId` (closest to the node's weight/style), `fontWeight`, `fontStyle`.                                                                                                                                                                                                      |
| `font-weight`                | `fontWeight`                                                 | same                                             | `fontVariantId`, `fontWeight`, `fontStyle` from the node's font.                                                                                                                                                                                                                                              |
| `letter-spacing`             | `letterSpacing`                                              | same                                             | `letterSpacing`.                                                                                                                                                                                                                                                                                              |
| `text-case`                  | `textCase`                                                   | same                                             | `textTransform`.                                                                                                                                                                                                                                                                                              |
| `text-decoration`            | `textDecoration`                                             | same                                             | `textDecoration` (`strike-through` → `line-through`).                                                                                                                                                                                                                                                         |
| `typography`                 | `typography`                                                 | same                                             | every sub-value above + `lineHeight`; removes the atomic typography keys from `appliedTokens` (and applying an atomic one removes `typography`).                                                                                                                                                              |
| `boolean`, `string`, `other` | —                                                            | —                                                | not appliable.                                                                                                                                                                                                                                                                                                |

Shape types: groups take no tokens (targets expand to their children);
radius needs rect / board / image; gaps and padding a flex/grid board;
margins a flex/grid parent; typography keys a text. Attributes a shape
cannot take are dropped for that shape with a warning.

Text content writes go into every paragraph and leaf and drop the library
typography reference of the nodes that change. When glyphs move (font,
size, spacing, line height, case) `positionData` is removed and the text is
listed in `plan.textsToMeasure`; `measureTextChanges` measures it with
penpot-text and adds the new `positionData` (and the size of auto-width /
auto-height texts). Without it Penpot's workspace rebuilds it on open.

Value writes are sent with `ignoreTouched` and the `appliedTokens` edit
without it, as Penpot does (so component copies record the token override).

## Resolver rules

- Scope: tokens of the active sets, in library order; a name defined in
  several sets takes the last one. `scope: 'all'` uses every set (Penpot's
  token form), `forceSetId` adds an inactive set with the lowest
  precedence, `editSetId` moves a set last. References resolve against the
  merged map.
- References: `{a.b}`, nested to any depth, inside strings, maps and
  lists. A cycle is an error on every token in it:
  `circular reference: a → b → c → a`. A missing name:
  `missing reference {x}`; a token that references a broken one:
  `references {x}, which does not resolve: …`.
- Math (after substitution): `+ - * /`, `^`, unary minus, parentheses,
  `min max round floor ceil abs sqrt pow roundTo`. Results keep 4 decimals.
- Units: a unitless operand takes the other's unit; `px` with `px`;
  `rem` with `px` converts with the file's base font size
  (`data.options.baseFontSize`, default 16); other mixes are errors.
  px types (`sizing spacing dimensions border-radius stroke-width font-size
letter-spacing`) accept unitless, `px`, `rem`; `opacity` unitless or `%`
  (0..1); `rotation` unitless or `deg`; `number` unitless only; a typography
  `lineHeight` is unitless, `%` (/100) or px/rem (÷ font size). Several
  space-separated values are an error.
- Colours: what tinycolor (Penpot) accepts: `#rgb[a]`, `#rrggbb[aa]`,
  `rgb[a]()`, `hsl[a]()`, `hsv[a]()`, named colours, `transparent`, and
  `rgba(#hex, a)`; a hex without `#` is rejected. Resolved as `#rrggbb`, or
  `rgba(r, g, b, a)` when translucent.
- `font-weight`: `100..950` or Penpot's aliases (`bold`, `semibold`, …),
  optional `italic`. `text-case`: `none uppercase lowercase capitalize`.
  `text-decoration`: `none underline strike-through`. `font-family`: a list
  or a comma-separated string, quotes stripped.
- Composites: `typography` maps (`fontFamily fontSize fontWeight lineHeight
letterSpacing textCase textDecoration paragraphSpacing`, camel, kebab or
  DTCG names) and `shadow` lists (`offsetX offsetY blur spread color
inset`) resolve each field with its own type; a whole-value reference to
  another composite of the same type is allowed, a composite inside an
  expression is not.

### Where we differ from Penpot on purpose

- `rem` resolves (Penpot's default Style Dictionary resolver rejects it;
  its tokenscript resolver uses a fixed 16px). `deg` is accepted for
  rotation (tokenscript does, Style Dictionary does not).
- `%` is only accepted where it means something (opacity, line height);
  Style Dictionary would apply `50%` as `50` on a size.
- A broken token is refused instead of writing only its name; a token
  that lives only in an inactive set is written with a warning.
- `font-family` takes the first family of the list Penpot has (Penpot takes
  the first one and writes a missing-font id when it is unknown); with none
  known the text keeps its font and we warn. Changing the family always
  re-picks the variant for the node's weight.
- Attributes a shape cannot take are not written into its `appliedTokens`
  (Penpot writes them anyway). Groups are expanded at any depth.
