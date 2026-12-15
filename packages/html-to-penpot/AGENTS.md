# html-to-penpot architecture

HTML+CSS → Penpot shapes, exactly as Penpot stores them. It is the `import`
mode of the write engine and the shape builder the markup `patch` engine
(`packages/markup`) diffs against a file. Headless Chromium lays the HTML out;
geometry comes from `penpot-geom`, text from `penpot-text`, every bundle is
checked against `penpot-model`'s schemas in tests. Penpot's source is a spec
only.

Engine rules and map: [`docs/write-engine.md`](../../docs/write-engine.md).

## API

```ts
buildShapesFromHtml(html, ctx): Promise<BuiltShapes>
  // { shapes, rootIds, rootShapeId, rootShapeName, nodeToShape, shapeToNode,
  //   warnings, measured, referencedTokens, groupIds }   — no changes
htmlToChanges(html, ctx): Promise<ChangeBundle>
  // add-obj per shape + reg-objects(roots, groups); also returns `shapes`, `rootIds`
buildTree(input) / measureTextJobs(shapes, jobs, opts)   // the sync + async halves
placeFreeSpot(objects, w, h, { parentId?, gap? })        // right of the page content
shapesToAddChanges(shapes, pageId, { rootIds, index? }) / regObjectsChange
penpotFontsCss(html, baseUrl) / PREFLIGHT_CSS             // render HTML like the measurer
```

`BuildContext` (all optional but `pageId`): `parentId`, `frameId` (defaults
to `parentId`; pass it when the parent is a group), `index` (root slot;
omitted = appended = on top), `rootName`, `rootPosition` (else placed right
of `existingObjects`, else 0,0), `existingObjects` (page objects), `wrap`
(`auto` | `never`), `preserveIds`, `penpotBaseUrl` + `penpotToken` +
`fontCatalog` + `textRenderer` (fonts and text measurement from the
instance), `renderer` (what angled linear gradients are stored for;
default `textRenderer`, else `wasm`: see Visuals), `tokens` (the file's
tokens: see Tokens), `typographies`
(the file's library typographies, `{ fileId, typographies }`), `tokensCss`,
`fontsCss`, `autoLoadFonts`, `background`, `maxWidth/Height` (the measuring
viewport), `cssParent` (page box of the plain board the top-level elements
go into: positioned ones keep their CSS coordinates in it, see Root),
`topLevel` (`page` | `hug`: how the top-level elements are laid out, see Root).

## Pipeline

1. `measure/` (sandboxed: no JS, no network but the font/media allowlist —
   `measure/sandbox.ts`), a fresh context per measurement on the
   process-wide default-flags Chromium (`@penpot-tools/chromium`, shared
   with penpot-text; font hinting stays on, so never the MCP's
   `--font-render-hinting=none` render browser). The walker reads each element's CSS transform
   (`translate`·`rotate`·`scale`·`transform` + origin), switches every
   transform off and reads `getBoundingClientRect()`: `rect` is the
   **untransformed layout box**. It also collects computed styles, the
   _authored_ width/height/min/max/flex-basis/line-height/grid templates
   (CSSOM rules by specificity + inline; `var()` substituted from the
   element's custom properties as Chromium does, so a property's name never
   decides: `var(--w-2)` holding `100%` stretches; a caller's
   `<style data-penpot-defaults>` (`DEFAULTS_ATTR`, the markup import's
   unstretched variants) counts as authored below every author rule and
   inline style, never as a token source; `data-penpot-walker` sheets are
   not authored at all), and for text elements the styled
   runs, line count and natural width. The preflight leaves `line-height`
   at the browser's `normal`; for a text whose computed line height is
   `normal` the walker records the line box Chromium used per paragraph
   (`textLineHeights`: a one-line probe with the paragraph's block font as
   strut and every run's font and text). With `penpotBaseUrl` the page uses the instance's own
   font files (`build/fonts.ts`): unknown families map to Penpot's
   substitute, unstyled text to `sourcesanspro`.
   Before the walk, `measure/form-controls.ts` replaces each form control
   (content no DOM node holds) by a `div` drawn the same, at Chromium's box
   (a relative authored width / height — `100%`, `stretch` — is kept, and
   an axis its flex / grid parent stretches is left to it, so they `fill`):
   inputs / textarea hold their value or placeholder (its colour), a select
   its option and a `▾`, a checkbox / radio is a bordered box (accent fill
   and white tick / dot when checked), submit / reset inputs their label;
   `<img data-penpot-media-*>` without `width` / `height` attributes get
   the media size (a file image never loads in the sandbox).
   Before the walk, `measure/list-markers.ts` turns each `::marker` (pseudo
   content no DOM API reports) into elements placed where Chromium draws it:
   `outside` → the item is a flex row of a fixed-width `Marker` text (moved
   to the first baseline) + a block wrapper of its content, grown into its
   start margin by the hang (symbols `⌊ascent·2/3⌋+8`px, others their width);
   an item painting a box hangs the marker out by a negative margin instead.
   `inside` → an inline run starting the item's text (letter spacing keeps
   the text where it was). One warning per import;
   `list-markers.integration.test.ts` diffs it against Chromium's own markers,
   the live conformance test against Penpot's render.
   The preflight sets `list-style: none` on `ul`/`ol`: no marker by default;
   a page import (`topLevel: 'page'`, `PAGE_PREFLIGHT_CSS`) has no reset:
   an HTML page imports as a browser shows it — `content-box` sizing,
   heading / paragraph / list margins, list bullets and indent, link colour
   and underline (only body's margin goes: body is the page board; the
   default family is a sans). Stand-ins for existing mains and copies given
   their own size stay `border-box` (Penpot sizes are border boxes); a copy
   of a main in the markup takes the main's box-sizing. Elements that
   `content-box` makes wider than their declared px width are warned once
   per import (`contentBoxWarnings`: `width:1440px; padding:0 80px` → 1600,
   add `box-sizing:border-box`).
2. `build/tree.ts` → shapes in DOM order (parents first); each parent's
   `shapes` holds the paint order. Geometry (`build/geometry.ts`): ancestor ·
   own matrices applied to the box; rotation/flip via `computeShapeGeometry`
   (rotation snapped, clockwise-positive in [0, 360): CSS `rotate(-7deg)` →
   353), scale/skew via `geometryFromMatrix` (warned). Colours lower-case.
3. `build/measure-texts.ts` (only with `penpotBaseUrl`): penpot-text measures
   every text the way Penpot does → `positionData` and the auto-width /
   auto-height size. A single Chromium line stays single (box widened by at
   most 4px / 5%). A chip text with a `textAnchor` is re-placed in its
   board's content box as the flex layout would.
   **Text fitting** (`build/text-fit.ts`): Chromium and Penpot size the same
   text differently (Linux Chromium rounds glyph advances; Penpot stores
   `ceil(w) + 1` / `ceil(h)`), so a box hugging a label would be a pixel or
   two off what Penpot computes from its children. When any content-sized
   text differs, the HTML is measured again with those sizes forced on the
   text elements (or a chip's box) by `:nth-child` path (`domPath`,
   `measureHtml({ sizeOverrides })`, hugging flex items `flex-shrink: 0` as
   in Penpot); the tree is rebuilt from the second pass's boxes with the
   first pass's grow types and the texts measured again.
4. `changes/builder.ts`: one `add-obj` per shape. Children need no `index`
   (Penpot's `add-shape` keeps a parent `shapes` list that already names
   them). Roots get one only with `ctx.index`; otherwise they are appended,
   i.e. painted on top (Penpot `(conj shapes id)`, same in penpot-edit's
   applier). `reg-objects` names the roots and groups.

## Element → shape

| HTML                                                  | Penpot                                                                                                                                                                                                                |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| element with element children                         | `frame` (`data-type="group"` → `group`: no visuals, union box)                                                                                                                                                        |
| text, `<br>`, inline `<b> <em> <a> <u> <s> <span>`…   | one `text`, one leaf per styled run                                                                                                                                                                                   |
| block of plain `<p>`s (no box, margins or attributes) | one `text`, one paragraph each                                                                                                                                                                                        |
| text leaf with box visuals (bg/border/shadow)         | flex `frame` + `"<name> text"` child (`build/chip-split.ts`)                                                                                                                                                          |
| empty leaf                                            | `rect` (`data-type`: `circle`, `frame`); empty flex/grid → board                                                                                                                                                      |
| `<img data-penpot-media-id>`                          | `rect` with `fillImage` (`data-type="image"` → `image` shape)                                                                                                                                                         |
| inline `<svg>`                                        | board with the svg box (no fill, clips like the svg) of `path`/`rect`/`circle` placed by the viewBox (penpot-geom `svgToShapeSpecs`), unnamed ones `<svg name> path` (`… path 2`); `data-type="group"` → legacy group |
| `<svg data-type="path">` (one shape)                  | that shape alone; in a flex/grid board its layout-item margins add the viewport's space around the drawing, so it lays out with the svg's box (`keepSvgBox`; an axis not fixed by `data-sizing`: the bounds, warned)  |

Inline children with `data-name`/`data-id`/`data-type` stay layers of their
own unless loose text surrounds them; `data-type="text"` forces one text.

`data-*`: `data-name` (layer name; without it a text is named after its
content — whitespace collapsed, at most 280 characters like Penpot's
`generate-shape-name` — and other layers after their `id`, `aria-label`,
first class, else the tag; `Image` for pictures; `build/names.ts`),
`data-id` (with `preserveIds`; malformed/duplicate → new id + warning),
`data-type`, `data-sizing="<h> <v>"` (fix | auto | fill), `data-hidden`,
`data-locked` / `data-penpot-blocked` → `blocked`, `data-penpot-locked` →
`locked`, `data-grow-type`, `data-typography` (below).

`data-typography="<path / name | name | id:uuid>"` with `ctx.typographies`
(`build/typography.ts`): the element and everything in it are measured with
the typography's family / size / weight / style / line height / spacing /
case forced (`!important` CSS, a nested `data-typography` wins for its
subtree), and each text at or below it gets the typography's exact values
and `typographyRefId` / `typographyRefFile` on every paragraph and leaf (what
markup patch writes). Inline font declarations it overrides are warned;
typography tokens on those texts are dropped (warned, as Penpot unapplies
them); an unknown name is warned and the text keeps its styles.

## Text

Leaves carry `resolveFont` ids (`gfont-inter` / `700italic`…), size,
weight, style, letter-spacing, `textDecoration` (underline / line-through),
`textTransform` (stored, not applied to the glyphs — like Penpot) and fills;
a `background-clip:text` gradient becomes the text fill. Paragraphs carry
`textAlign`, direction and `lineHeight`: authored → computed px / font
size (unchanged); `normal` → the used line box / the paragraph's largest
font size, per paragraph, 3 decimals (`paragraphLineHeights`; Inter 14px →
17px → 1.214). Penpot draws each line `lineHeight × size` of its largest
run, so a mixed-size line keeps Chromium's height; a wrapped line holding
only smaller runs gets proportionally less (Chromium keeps the strut).
Per-span backgrounds, sub/super, overline → warnings. An unavailable font
is one warning per import naming the texts that use the substitute (a
chip's text by its box: `<button> "Buy"`), at most 5.

Grow type (`build/text.ts` `inferGrowType`), first match wins:

1. `data-grow-type`.
2. `fixed`: the box is taller than its lines (explicit height, stretched
   item, vertical centring), or authored width + height with overflow clip.
3. `auto-width`: `white-space: nowrap | pre`, unless the line fits an
   authored `width` with room to spare (a centred label in a 144px button):
   then rule 6, a fixed-width text keeping its `text-align`. A nowrap text
   that is not auto-width in the end is warned (Penpot has no nowrap), and so
   is an authored width narrower than its nowrap line (imported auto-width).
4. `auto-height`: the text wrapped (more line boxes than paragraphs).
5. `auto-width`: the box hugs its single line.
6. `auto-height`: the box is wider than its line (authored or stretched width).

Then, once every layout sizing is final (`tree.ts`, after `fill-in-hug`),
`textGrowForSizing` (`layout/layout-item.ts`) makes the grow type agree with
it: Penpot ignores `fill` on an axis the grow type sizes from the content, so
a `flex:1; white-space:nowrap` label stored `fill` + `auto-width` shrank to
its content on the next text edit. `fill` width + `auto-width` →
`auto-height` (`fixed` with a `fill` or authored height; a `nowrap` line
wider than its stretched box keeps `auto-width` and hugs, overflowing as in
CSS); `fill` height + `auto-height` → `fixed`; `fill` height on an
`auto-width` text (its box is its line) → `auto`, unless `data-sizing` asked
for it (`fixed`). A lost `nowrap` and an overridden `data-grow-type` are
warned. Penpot's own `next-grow-type` does the same when a layout resizes a
text.

A text element that is itself a flex box maps `align-items` /
`justify-content` to `verticalAlign` / `textAlign`. Padding moves the text box
inward (and becomes `layoutItemMargin` inside a layout).

## Visuals

- Fills: every `background-image` layer (linear/radial; angles and radii
  exact for the box) then `background-color` — Penpot paints `fills[0]` on
  top. `url()`, conic, `background-size`, repeating → warnings. Gradient
  fills carry `fillOpacity: 1` (as the editor stores them). A transparent
  stop keeps its colour at opacity 0 (`rgba(105,17,212,0)`); the
  `transparent` keyword (computed `rgba(0,0,0,0)`) takes its neighbour's
  colour, two stops at its offset between two colours: browsers interpolate
  premultiplied (its colour never shows), Penpot does not (black would fade
  through grey). Same in the markup patch, which parses gradients here.
  Penpot's two renderers draw a linear gradient's handles differently on a
  non-square box (SVG in the unit box, WASM in pixels): with
  `renderer: 'svg'` the handles are stored so the SVG renderer draws the
  CSS angle (the converter's `linearToBoxUnits`; it reads them back with
  `ConverterContext.renderer`), inline `<svg>` gradients too. Radials draw
  the same in both.
- Strokes: border → `inner` (per-side widths → `strokeWidthTop/Right/Bottom/Left`,
  Penpot's `stroke-per-side`; mixed colours warned), outline → `outer`,
  `box-shadow: [inset] 0 0 0 N` → `outer` / `inner`. Other box-shadows →
  `shadow[]` (inset first or last); `text-shadow` → shadows of the text.
- `filter: blur()` → `blur` (layer-blur), `drop-shadow()` → shadow,
  `backdrop-filter: blur()` → `backgroundBlur`, other functions warned;
  `opacity`; `mix-blend-mode` → `blendMode`; `visibility:hidden` → `hidden`;
  `overflow` ≠ visible → `showContent: false`; `clip-path` / `mask` warned.
- Inline `<svg>` placement (`build/svg.ts`): the viewBox (offset origin,
  `preserveAspectRatio`) maps onto the element's CSS box exactly as
  Chromium draws it (`svg-viewbox.integration.test.ts`). Warnings name the
  svg and its viewBox: how a viewBox of another aspect fits (`fit`: scale,
  empty bands or cropped sides), and the layers drawn outside the viewport
  (`its 358×164 viewport (viewBox "…") crops 1 layer … as the browser
does`; as a `data-type="group"` / single path nothing clips, warned). A
  `slice` crop is the fit line's; the crop line names only layers drawn
  outside the viewBox too. The markup patch builds a new `<svg>` with the
  same `buildSvgShapes`.
- Inline `<svg>`: SVG `<linearGradient>`/`<radialGradient>` paints become
  `fillColorGradient`/`strokeColorGradient` (penpot-geom, see its README
  "Gradients"); `build/svg.ts` re-expresses them (`remapGradient`) when the
  element's CSS transform is baked into the children.
- Radius per corner, `%` against `min(w, h)`.
- `object-fit`: cover → `keepAspectRatio`; contain / scale-down / none →
  `fillImage.transform`.

## Tokens

`var(--color.accent)`: a dot is not valid in a CSS custom property name
(Chromium drops the whole declaration, fallback included), so references
are rewritten to the dashed CSS name first (`normalizeVarNames`), which the
file's `tokensCss` defines and the linker maps back to the dotted token.

`var(--x)` in inline styles and in matched `<style>` rules →
`appliedTokens` (`tokens/extract.ts` claims, `tokens/link.ts` linker,
`tokens/apply.ts` on the tree). When a rule of the page uses `var()`, the
walker gives each node (and each text run's elements) the `cssText` of its
matched rules in cascade order (`ruleStyles`, `TextRun.tokenSources`;
`@media` as the viewport matches, our own forced-typography / tokens sheets
excluded); `tokenClaimsOfCascade` reads rule declarations, then inline, then
`!important` ones, so inline wins per property as in CSS. A `var()` rule
that styles no layer (`:root`, `:hover` / `:focus` states, `::before`, a
`display:none` element) is one walker warning (`N var(--…) in <style> rules
not linked: …`); a rule matching nothing in the markup is not reported.
Declarations are read in order (a later literal clears an earlier token); shorthands expand
like CSS: `padding`/`margin` → `p1..p4`/`m1..m4`, `border-radius` →
`r1..r4` (TL TR BR BL), `gap` → `rowGap`/`columnGap`, `border[-side]` /
`outline` → `strokeColor` + `strokeWidthTop/Right/Bottom/Left` (a component
without fallback is classified by its token type), `border-color`,
`border[-side]-width`, a `box-shadow` ring → `strokeColor`, a whole
`box-shadow: var()` → `shadow`, `width`/`height`/min/max, `opacity`,
`rotate`. `color` and the font properties (`font-size`, `font-family`,
`font-weight`, `line-height`, `letter-spacing`, `text-transform` →
`textCase`, `text-decoration`) are inherited: they go on the texts at and
below the element, and only when every run of the text has that value.
Runs keep the inline styles between the text root and them
(`TextRun.inlineStyles`: merged `<p>`s, inline `<span>`s); a text token is
linked when every run ends up with it, else reported (`--x (color) on part
of the text is not linked…`).

`data-tokens="slot:token, …"` (what `get_html({editable:true})` prints;
`tokens/data-tokens.ts`) applies each token as Penpot's apply-token does,
after the element's CSS claims (it wins): layout and text values are forced
while measuring (`dataTokensCss`, `!important` on the element, text
properties inherited by everything inside, appended to `extraCss`; a
`typography` slot uses the catalog token's `css` declarations, which markup's
`tokenCatalogOf` derives from the resolved composite), `fill` /
`strokeColor` are written on the built shape (a text's fill is its colour;
no stroke → not linked, warned). Text slots on a box go to its texts; a
text's own ones apply to every run. A `typography` link drops the atomic
text keys. Unknown slots, unknown tokens, a type that does not fit and the
slots whose value import does not write (`shadow`, `rotation`, `x`, `y`) are
warned (`data-tokens: …`).

With `ctx.tokens` (markup `import` passes the file's tokens and Penpot's
applicability rules from penpot-edit), a name links only to a token whose
CSS name (dots as dashes, `tokenToCssVarName`) matches, of a type that fits
the attribute, on a layer that accepts it; anything else is a warning
(`--x-y is not a token in this file; the value was used without a link`),
never a dangling link. A `var()` inside a gradient / `calc()` / `font` is
reported, not linked. Without `ctx.tokens` the CSS name is the token name.

Inline `<svg>`: `var(--x, fallback)` in `fill` / `stroke` / `color` (attribute,
`style`, `<style>`) is resolved by penpot-geom (`resolveVar`) to the
catalog token's `value` (markup import: the active theme's; a token only
inactive sets hold: that set's value, `inactive`, warned once —
`inactiveSvgPaintNote`, the markup patch says the same) and linked as
`fill` / `strokeColor` on that path/rect/circle (`build/svg.ts` `tokenRefs`,
linked in `tree.ts`); not when `fill-opacity` / `stroke-opacity` makes the
paint's alpha differ from the token's (penpot-geom: kept, `translucent, not
linked`); an unknown name takes its fallback (warned); a
`stop-color` takes the value only (Penpot stops hold no token, warned).

## Layout

- Flex: `layoutFlexDir`, `layoutWrapType`, justify / align items / content,
  `layoutGap`, `layoutPadding` = **the padding as written**, also next to a
  border (`layout/flex.ts` `paddingAsWritten`, run in `tree.ts` before
  `fill-in-hug`). It is what a Penpot designer does with an inner stroke
  (strokes take no room), and the value spacing tokens / `link-matching`
  know: storing padding + border (Chromium's content offset) left 25 where
  the author wrote the 24px token value, so `tokenize` could not link it, and
  a token padding had to be special-cased. The content then sits up to the
  border width closer to the edge than in Chromium (a hugging board is that
  much smaller per side): one aggregated note per build (`padding stored as
written on N boards with a border: …`), not one per board. The markup
  patch stores padding as written and the read-back prints the stored value
  (`markup` `map.ts` `mapPadding`, `serialize.ts`), so it round-trips.
  Geometric helpers (`layoutPadding`, content boxes) still include the
  border: they place children where Chromium did.
- **Right to left** (`direction: rtl`, e.g. `<html dir="rtl">`): Penpot has
  no writing direction. An rtl `row` is stored `row-reverse` (its start is
  the right edge) and an rtl `row-reverse` `row`; an rtl column mirrors
  `align-items` / `align-self` start ↔ end (a fixed-width item of a
  stretching rtl column gets `align-self: end`). Penpot's `start` is always
  the left / top edge (reverse directions only reverse the order), so
  `justify-content` is stored by the physical edge CSS packs to
  (`physicalJustify`): `flex-start` / `normal` at the main start (right of a
  row-reverse or rtl row, bottom of a column-reverse), `start` / `end` by the
  writing direction only, `left` / `right` physical (`start` in a column).
  `space-between` with one in-flow item is `flex-start` (CSS's fallback;
  Penpot packs a lone item at its start); a wrapping reversed flow with a
  one-item line is warned (one justify for every line). `space-around` /
  `space-evenly` with a main-axis gap are warned: Penpot spaces the items
  from the free space alone and takes the gap as a minimum
  (`add-line-spacing`), CSS adds it between them (each item is off by less
  than the gap).
  A **wrapping** reversed flow (rtl row, row-reverse, column-reverse) is a
  plain `row` / `column` with its children ordered as Chromium drew them,
  line by line (`linesInVisualOrder`): Penpot's reverse would put the last
  items on the first line. A wrapping rtl column's lines stack from the left
  (warned). Texts keep `direction: rtl`. A grid's columns come out mirrored
  (warned).
- **Flex child order:** the DOM order reversed, for every direction. Penpot
  lays out the last of `shapes` first for `row`/`column`
  (`layout_data.cljc`); real files show `row-reverse` children with ascending
  x (first = leftmost), i.e. CSS `row-reverse`'s reversed DOM.
- Grid: tracks from the authored template (`repeat`, `fr`, `%`, `auto`;
  `minmax` → its max, warned); item placement re-run as Chromium runs it
  (`layout/grid-placement.ts`: integer / negative / named lines — `[name]`s
  and areas' `-start` / `-end` —, `span N` / `span name`, conflict
  handling, `order`, sparse and dense flow, row- / column-locked items, and
  Chromium's auto-placement cursor, which skips to the end of the
  earliest-ending item on a new row; placement needs only track counts and
  names, never sizes); `grid-template-areas` → `position: 'area'` cells;
  cells tile the whole grid (free slots get empty `auto` cells); implicit
  tracks from `grid-auto-rows/columns` (pattern repeated; no authored rows:
  every row is implicit, `auto` by default, so a card that gets a line grows
  its row; not the px Chromium resolved), also **before** the explicit grid
  (lines past its start: Penpot numbers them from 1). Tracks the authored
  template does not have are warned (`… has 3 columns, the items need 4`),
  and so is a track count other than the one Chromium computed (its
  computed template lists every track). Overlapping explicit
  items share the first one's cell (warned: Penpot cells cannot overlap).
  `justify-items`; per-cell align/justify-self.
  `grid-placement.integration.test.ts` diffs every item's cell against
  Chromium's layout (random grids, seeded).
- Children of flex/grid boards (`layout/layout-item.ts`): fill (grow,
  stretch — also across wrapped lines: Penpot's `fill` takes the line's
  cross size like CSS stretch —, `100%` / `stretch` on either axis) · fix
  (authored length, any other `%`, leaves, SVGs, absolute, a board its min size holds — a `min-height: 100vh` hero: Penpot
  hugs ignoring the min) · auto (hug);
  min/max (px; a `%` one on a `fill` axis is resolved against the parent's
  content box and noted; on a fixed axis the box is the clamped size, noted
  when the `%` holds it; `width:<px>; max-width:100%` clamped across a flex
  line or in a grid cell is `fill` capped at the length, as it behaves in
  CSS), margins (negative ones too), `align-self`, `position:absolute` →
  `layoutItemAbsolute`, `z-index` → `layoutItemZIndex`. Absolute / fixed
  elements keep Chromium's box. The walker records their containing block
  (`MeasuredNode.containingIndex`: positioned ancestor, or one with a
  transform / filter / contain / will-change; `null` = the import's top
  level); when it is not the DOM parent the element is warned (`absolute; its
containing block is "Top bar", not its parent "Bell": add position:relative
to "Bell" …`): Penpot has no containing blocks, the shape sits in its
  parent. When it is the parent (or, with `cssParent`, the target board for
  top-level elements), the authored insets become constraints
  (`build/constraints.ts`): `right` → `right`, `bottom` → `bottom`, both
  insets → `leftright` / `topbottom` (`center` with a fixed size and `auto`
  margins), `left:50%` pulled back by half its size (translate or margin) →
  `center`; else Penpot's default left/top. Outside layouts
  `z-index` orders `shapes`. A **negative cross-axis margin on a `fill`
  item** in a board that does not hug that axis (a list bleeding to its
  card's edges): CSS stretch widens it, Penpot's WASM flex layout does not
  (`fill` size = `min(line − margins, across_space)`, the board's content
  box), so it would only shift. It is imported `fix` at Chromium's size,
  warned (`tree.ts`, after `fill-in-hug`); penpot-edit's layout pass clamps
  like Penpot and the markup patch warns on such a margin.
- **Padded boxes** (`build/box-layout.ts`): a box with padding, background
  or border around a single child (a button `<div>` around a `<p>`, or a
  chip-split board + text) becomes a one-child flex column when the child
  sits where that layout puts it: padding → `layoutPadding`, items
  aligned where the child is (`stretch` when it spans a box that does not
  hug), the box hugging (`auto`) where CSS sized it from its content. A
  chip text becomes a tight auto-width text (auto-height when it wraps),
  aligned by `text-align` or the chip's own flex alignment.
- Flex/grid boards outside a layout or out of its flow (top level,
  absolute) hug where CSS
  sized them from their content: the height unless one (or a min-height) is
  authored, the width when CSS shrink-wraps them (inline-block/-flex,
  absolute, `fit-content`, a top-level element measured hugging: `topLevel`)
  without an authored width; else they keep their size.
- **`fill` in a hugging board** (`layout/fill-in-hug.ts`): Penpot sizes an
  `auto` board without its `fill` children (they count with their min,
  0.01), so a sibling's edit would squeeze them. CSS sizes the line from
  every child's content (max-content) and then stretches. The import keeps
  that behaviour:
  - main axis: no free space to grow into → content sizing;
  - a stretched **text** (cross axis) is imported at its content size
    (auto-width; a wrapped one keeps its width as auto-height/fix), placed by
    its `text-align` (`align-self: center | end`) — it looks the same and a
    sibling's edit cannot wrap it;
  - a stretched **board without a box** (no fill, stroke, shadow) whose
    content starts at the start → content sizing;
  - anything else (cards with a background: equal heights are the point):
    what a designer does in Penpot. Per line (wrapped lines: same cross
    start), when no non-fill item already holds the line's size, the `fill`
    item whose content is the line's size (the tallest card) gets content
    sizing (hugs, so it holds the line and grows with its content); the
    others keep `fill` and stretch to it. No `layoutItemMinW/H` is derived:
    a min frozen at the measured stretch made a card overflow as soon as a
    row was added to it. An authored min stays.
  - a grid's `auto` track (implicit rows) is sized the same way: per track
    no non-fill item holds, the item with the largest content hugs (or keeps
    its size) and the others stretch to it, so a row of stretched cards
    keeps its height instead of collapsing to 0.01.
- **Stretched boards never hug** (`resolveStretchedHug`, after
  `fill-in-hug`, parents first): a flex board left `auto` on an axis where
  Chromium drew it larger than its content (hugging children counted by
  their own content) was stretched by the browser (a block in its
  containing block, a `space-between` row spread across it): it becomes
  `fill` where it spans the content box of a flex parent that does not hug
  that axis, else `fix` at the measured size. Wrapping boards are skipped,
  and so is an axis CSS cannot stretch (`cssCanStretch`: not a block's width,
  a growing or cross-stretched flex/grid item, a `%` size; e.g. a column's
  height): there a larger box is Chromium measuring texts or a copy's
  stand-in differently from Penpot, and the board keeps hugging, so a child
  added later grows it. `width/height: fit-content` (or min/max-content) is
  never stretched across a flex line (CSS stretches only `auto`): `auto`.
  The markup import adds the editor's own rule on top (`hugAxesToFix`):
  a created board that ends up hugging around `fill` children (copies sized
  after the build) is fixed at its measured size, one note.
- **Fill shares** (`layout/fill-shares.ts`, after the sizings are final):
  Penpot grows main-axis `fill` items by equal shares from their min size
  (both layouts), CSS from their flex-basis by flex-grow, freezing the ones a
  min / max clamps. Per flex board that does not hug its main axis, the
  browser's sizes are compared with Penpot's sharing (on the browser's
  content box): when they differ, the `fill` items held at their min that
  Penpot would draw larger become `fix` at the measured size (kept only when
  it makes nothing worse; a `flex:1` sidebar with `min-width:300px` beside a
  `flex:1` main: 200 / 300, not 100 / 400), warned per board: they no
  longer stretch when the board grows (CSS grows them again past the min),
  with the size `fill` would give. An item held at its max is never fixed
  (a fixed max does not shrink with the board and starved its fill siblings
  to 0.01 on a later resize: verifier B5 F1); an item Penpot already sizes
  as the browser stays `fill`. What still differs (unequal flex-grow, a
  basis, an inactive min, a held max) keeps `fill` and is warned per board
  with both sizes.
  A wrapping board is compared line by line: the browser's lines read from
  its boxes (an item that does not continue the flow starts one), Penpot's
  broken in layout order by each child's min size (`fill`) or size, margins
  and gaps (past the main space by 0.01 WASM / 0.5 CLJS); lines that differ
  are warned with both. `data-sizing` is never changed. The markup patch
  runs the same check (`resolveBoardFillShares`, exported) on the boards it
  changes the layout of. Both sharings (`penpotFillShares`, and
  `cssFillShares`: CSS's for `flex:1` items in a given box) live in
  penpot-geom `flex-shares.ts`; penpot-edit's `lint/fill-shares.ts` uses them
  after any write that re-lays out an existing board (an `edit resize`, …),
  where no browser measured the new size.
- **`align-items: stretch` → `start`** (`layout/stretch-align.ts`, after
  the sizings are final): Penpot's CLJS layout (the SVG renderer, a
  profile's default) places a `stretch` board's items without their
  cross-start margin and hugs an item that is `fill` on its main axis as
  0.01 across (`positions.cljc`, `bounds.cljc`), so a hugging row of
  `flex:1; margin:12px` cards collapsed to 0.01 px. Both Penpot layouts draw
  `start` as `stretch` otherwise (only `fill` stretches), so a board with
  such an item (a cross-start margin; a main-axis `fill` item not `fill`
  across, in a board hugging across) is stored `start`. The editable markup
  shows `align-items:flex-start` and `align-self:stretch` on the `fill`
  items; a markup patch that gives such an item a margin does the same to
  its board (warned). `stretchAlignQuirk` is exported for it.
- **Transformed items** of flex/grid boards (rotate, flip, scale,
  translate): CSS lays them out by their untransformed box, Penpot by their
  transformed bounds. The item becomes `<name> (layout box)`: an unrotated,
  fixed, unfilled, unclipped board with the CSS box and the item's
  layout-item fields, holding the transformed shape (its own name, out of
  any layout) centred as in CSS. Absolute items and shapes outside layouts
  stay as they are.
- **Auto margins** (`build/auto-margin.ts`): Penpot has none. One auto start
  margin on the main axis (`margin-left:auto` in a row; `margin-right:auto`
  is the next item's) in a nowrap, start-justified line → the items from it
  on move into a synthetic `End group` board (fill, `justify-content: end`,
  the line's gap and alignment, min size = its content); on the first item
  → the line justifies to the end. Cross-axis auto margins → `align-self`.
  Anything else keeps the resolved px with a warning. The invented wrapper
  is announced in the warnings; its `align-items` copies the line's and it
  stretches across it, so to realign the items change `align-items` on the
  line _and_ on its End group (or move the items back and delete the group).
- Empty flex/grid boards hug where CSS sized them from their (empty)
  content, so children added later grow them; authored sizes stay fixed.
- Positions and sizes are Chromium's (after text fitting). An authored px
  size Chromium shrank is put back only for a flex item on its parent's
  main axis (Penpot does not shrink a `fix` item) without a smaller
  authored `max-*`: a `max-width` / `max-height` clamp keeps the browser's
  box.

## Root

A single top-level container or text is the root itself (name: `rootName` >
`data-name` > `New design`); several get a synthetic white board (not with `topLevel`, below).
`wrap: 'never'` makes every top-level element a root under `parentId`.

With `cssParent` (markup import into a board) the measure
page treats the top-level elements as children of that board
(`MeasureInput.container`): a static one with `left`/`top` becomes
`position:absolute` (warned: a plain board has no flow), a `fixed` one too
(warned: it would resolve against the measuring viewport; Penpot has no
viewport), and when any is
positioned (absolute/fixed, offset relative) the content's containing block
takes the board's size and the shapes keep their CSS coordinates from the
board's top-left (`MeasureOutput.origin` + `placed`, plus the nodes' own
top-left: the walker's origin also covers svg paths drawn outside their
viewport), instead of `rootPosition`. Into a flex / grid board
(`cssParent.layout`) static elements keep their place in the flow (`left` /
`top` unread) and only absolute / fixed ones count: they are measured in the
board's padding box (in-flow ones in its content box, `cssParent.padding`)
and the markup import makes them `layoutItemAbsolute` items.

`topLevel: 'page'` (markup import on a page; `measure/tops.ts`, its in-page
half `TOPS_SOURCE` is a string like the walker): every root is its own
(`wrap: 'never'`). Artboards (an authored width — px or `fit-content` —,
`data-viewport`, a component: `data-main` / `data-variants` / a copy,
inline-level, a picture, a lone text) are laid out each in a grid column of
its own (`data-viewport`, else the page width; `justify-items: start`):
no width = fit-content (hugs, `hugOutsideLayout` via `data-penpot-hug`; a
`data-viewport` screen without a width fills its column instead),
wrapping at the column. One that cannot hug (`fr` / `%` / `auto-fill` grid
columns, `%` flex children: Penpot would collapse it) or measures ~0 wide
is fixed at its max-content width (at most its column), else the column
(`data-penpot-fixed`, warned). Everything else is one flowing document
(blocks without a width: header / main / footer, sections, two texts): the
document's own `<body>` is the page board. In page mode the measuring
document is the author's: `<html>` / `<body>` keep their `class`, `style`,
`dir`, `lang` and `data-*` (`documentParts`; `<head>` styles and any in
front of `<html>` kept), so `body > header`, `<body class="dark">` and
`body { max-width; margin: 0 auto }` apply; the walker root is `<html>`
(`#penpot-inner`) and body is a node (`data-penpot-doc`), `page` wide
(`maxWidth`, else `<body data-viewport>`, else `DEFAULT_PAGE_WIDTH` 1440;
an authored width / max-width wins), named `rootName` / `<body data-name>`
/ `Page`, holding the document's positioned elements (fixed → absolute,
against it). A transparent body takes the `<html>` background (the canvas).
A body with `display: block` is laid out in `flow-root`, the members'
boxes recorded, then as a flex column: kept only if no member moved (a
member with auto margins that shrank is pinned at its measured width, or
loses the margins when it spans the box), else back to `flow-root` (a
plain board: collapsing margins, floats). A flex / grid body keeps its own
layout. The artboards move out of body to `<html>` (before or after it, in
order), keeping what they inherited from it (`INHERITED` + body's custom
properties set inline when moving changed them); rules that select them
through `body` no longer match. With no flowing member body is
`display: contents` and the walker root (artboards only). A body that
paints or lays out something (padding, background, border, shadow, flex /
grid, a size, `data-name`) is the page board even around one element;
otherwise a document of one element is that element stretched to the
page width (`data-penpot-page`). Both warn how to get separate boards.
`packTops` moves each row element (`data-penpot-row`, with its subtree) to
its slot: side by side in document order, `PLACEMENT_GAP` apart, top-aligned
at `rootPosition` (else `placeFreeSpot`); `repackRow` (index.ts) re-packs
the roots with the final tree's sizes (after text fitting), a hugging flex
root at the width Penpot's layout gives it (`laidOutSize`: padding as
written, so a bordered child hugs smaller than Chromium drew it). An artboard with
`left` / `top` not both 0 (static, absolute, fixed) is placed at those page
coordinates (`data-penpot-anchored`, warned over existing content); others
(`inset:0`, `right` / `bottom` alone) go in the row. A single top-level
`data-viewport` (else the page width) is the viewport (media queries,
`vw`); several are warned. The viewport is a screen tall (`vh`; `hug` too):
`data-viewport="1440x900"` on body or a screen, else `screenHeight`
(900 desktop, 844 at 390, 4:3 tablets), warned when the markup uses `vh`. Rects are page coordinates (`pageCoordinates`).
`topLevel: 'hug'` (markup import into a board, `maxWidth` = the board's
width: the board is the screen for media queries and `vw`): in-flow elements are
measured in a `flex-start` column of the board's content width: artboard-like
ones hug, flowing ones stretch to the width (`align-self: stretch`) in a
plain board or flex column (`cssParent.row` false), the collapsing ones are
fixed as above.

Without `topLevel`, the measuring viewport is `maxWidth` wide (`DEFAULT_VIEWPORT_WIDTH`, 2400;
`write_markup` does not expose it). A
top-level block without an authored width fills it, as CSS says, and is
kept that wide, with a warning (`"X": no width set: it took the 2400px
import viewport; set a width (or width:fit-content)`; auto-width texts size
themselves and are not warned). A smaller default would not be strictly
better: the viewport is also the limit of shrink-to-fit boxes (a
`fit-content` / absolute board with a long line wraps at it) and what `%` /
`vw` resolve against, so 1440 would silently re-wrap and resize existing
imports; the warning names the cause instead. The markup import drops it for
a root its CSS makes `fill` in a flex/grid target (`flex:1`,
`align-self:stretch`, `%`: `fillAxes`, set on the root like on a copy's
slot), which takes the board's size in the layout pass.

## Warnings

Every CSS value or element not mapped exactly is reported, grouped per
element (`"Name": a; b.`), plus walker warnings (orphan text, sandbox
blocks, `::before` / `::after` that draw something — their content, or the
size and paint of an empty box — one line naming up to five elements), occlusion and tight-flex-row warnings. Tight-flex counts Chromium's
line boxes (a stretched one-line text does not warn). Occlusion is one line
per covering layer and skips a positioned (absolute/fixed) overlay over
in-flow content (a modal); two positioned layers stacked still warn.

## Tests

- Unit: `build/*.test.ts`, `visual/*.test.ts`, `layout/*.test.ts`,
  `changes/builder.test.ts` (fixtures in `__fixtures__/`).
- Chromium: `*.integration.test.ts`; `builder.integration.test.ts` runs
  `validateChanges` on every bundle.
- Live: `PENPOT_CONFORMANCE=1 npx vitest run src/conformance.test.ts` writes
  `__fixtures__/settings-panel.ts` (+ an uploaded image) into a throwaway
  file in the test project next to an existing shape, checks the stored
  attributes, renders it with Penpot (`apps/mcp/src/render/penpot-render.ts`)
  and diffs it against Chromium (≤ 4 %). Images go to `tmp/verify/builder/`;
  the file is deleted.

## Penpot wire gotchas

- `add-obj` is singular; JSON keys camelCase; `update-file` needs `revn` + `vern`.
- `layout` (not `layoutType`), `layoutGap: { rowGap, columnGap }` (not
  `layoutRowGap`), `layoutWrapType: 'nowrap'`.
- Paths: `x/y/width/height` null; `selrect`/`points` are ours (the backend
  doesn't compute them). Groups are recomputed by `reg-objects`.
- Never `set-tokens-lib` (penpot-model refuses it).
