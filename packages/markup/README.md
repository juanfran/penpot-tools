# @penpot-tools/markup

The `write_markup` engine. HTML is a serialization of the Penpot layer tree:
the converter's own output (inline styles + `data-id`/`data-type`/`data-name`)
plus a few `data-*` attributes for what CSS cannot say. **The markup
`get_html({ editable: true })` returns is the markup `write_markup` accepts.**

- `patch` mode: edit what was read, sending all of it or only the elements that
  change (`src/fragment.ts`). Minimal changes, ids preserved.
- `import` mode: plain web HTML → new layers (html-to-penpot's builder).

```ts
import {
  toEditableMarkup,
  planMarkupPatch,
  planMarkupImport,
  previewMarkup,
  MarkupError,
} from '@penpot-tools/markup';
import { executeWrite } from '@penpot-tools/penpot-edit';

// read (get_html editable): a shape subtree, or [] for the whole page
const markup = await toEditableMarkup(file, [shapeId], { pageId });

// write (write_markup, patch)
const plan = await planMarkupPatch({
  file, pageId, target: shapeId /* or 'page' */, markup: edited,
  prune: false,                       // delete layers missing from the markup?
  penpot: { baseUrl, token },         // text measurement (penpot-text)
});
const res = await executeWrite({ client, store, fileId: file.id, plan, dryRun });
// dry run preview when Penpot's renderer is not available (approximate)
const { html, tokensCss } = await previewMarkup(plan, file, { pageId });

// import mode
const imp = await planMarkupImport({ file, pageId, markup: html, parentId?, position?, name?, index?, above?, below?, libraries? });
```

## API

| Function           | Signature                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `toEditableMarkup` | `(source: ReplicaFile \| { objects, file? }, rootIds: string[], opts?: EditableMarkupOptions) → Promise<string>`. `rootIds` empty or the root frame id = whole page.                                                                                                                                                                                                                                                                                                                                                                                   |
| `planMarkupPatch`  | `(input: MarkupPatchInput) → Promise<WritePlan>`; throws `MarkupError { issues: string[] }` listing **every** problem.                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `planMarkupImport` | `(input: MarkupImportInput) → Promise<MarkupImportPlan>` (`landed`: where each root went). Page: artboards (a width, `data-viewport`, components) side by side, a flowing document (blocks without a width) as one page board, on top. Into a board: one child per top-level element, document order — last items of a flex board, cells of a grid (`cell`, else the element's own `grid-row` / `grid-column` / `grid-area` as a patch reads them, else the next free one), on top elsewhere; `index`/`above`/`below` as penpot-edit `placementIndex`. |
| `describeLanded`   | `(file, pageId, rootIds, parentId?) → string[]`: the `landed` lines (place + parent-relative bounds) read from any state of the file, e.g. the written one after the layout pass.                                                                                                                                                                                                                                                                                                                                                                      |
| `previewMarkup`    | `(plan, file, { pageId }) → Promise<{ html, tokensCss, approximate: true, file }>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

`EditableMarkupOptions`: `pageId`, `resolveImageUrl` (default
`penpot-media:<id>`), `tokens` (default `extractTokens(objects)`, as
`get_html`), `legend` (default true), `maxPathLength` (default 400; longer
`d` → `d="…"`, which a patch reads as the stored data), `indent` (default true),
`renderer` (`wasm` default | `svg`: angled linear gradients read as that
Penpot renderer draws them).

`MarkupPatchInput`: `file`, `pageId`, `target` (shape id or `'page'`),
`markup`, `prune?`, `tokens?` (values by CSS name or token name; beat the
file's), `penpot?` (`{ baseUrl, token, renderer? }` for penpot-text; `renderer`
also stores gradients for it), `measureText?` /
`measure?` / `measureNormalLineHeights?` (test doubles), `serialize?`
(**must be the options `get_html` used**), `fontCatalog?` (team fonts),
`libraries?` (linked library replicas, for `data-component`).

The plan is `atomic` (all or nothing on a failed precondition), carries
`preconditions` for every attribute it writes (plus `shapes` of every parent
whose children change, `*` for deletions), `inverse` and `diff` (from
penpot-edit's `simulate` / `diffOf`), `warnings`, and `rootIds` (target +
new top-level layers).

## The dialect

```html
<!-- penpot markup: … legend … -->
<div
  data-id="b396…"
  data-name="Card"
  data-sizing="fix auto"
  style="position:relative;width:360px;height:290px;display:flex;flex-direction:column;
            gap:16px;padding:24px;border-radius:var(--radius-m, 20px);background-color:#fdf6ec;
            font-family:Inter;color:#2b2118"
>
  <div
    data-id="…"
    data-type="text"
    data-name="Title"
    data-sizing="fill auto"
    data-grow="auto-height"
    style="align-self:stretch"
  >
    <p style="font-size:22px;font-weight:700;font-family:Inter;line-height:1.2;color:#2b2118">
      Morning routine
    </p>
  </div>
  …
</div>
```

| Attribute                        | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Patch                                                                                                                                                                                |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `data-id`                        | Existing layer. Omit it on new elements.                                                                                                                                                                                                                                                                                                                                                                                                                                                           | identity; unknown id = error; twice = error                                                                                                                                          |
| `data-type`                      | `rect circle text group path bool image svg-raw`; absent on an existing layer = `frame` (board)                                                                                                                                                                                                                                                                                                                                                                                                    | read-only; may be set on a new element to force a type                                                                                                                               |
| `data-name`                      | Layer name                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | rename                                                                                                                                                                               |
| `data-sizing="h v"`              | `fix \| fill \| auto` per axis (`layoutItemHSizing/VSizing`). Absent = `fix fix` (`auto auto` on an auto-width text). Shown on children of flex/grid boards and on layout boards (auto = hug).                                                                                                                                                                                                                                                                                                     | sizing; changes trigger re-layout                                                                                                                                                    |
| `data-grow`                      | Text grow type `auto-width \| auto-height`; absent = `fixed`                                                                                                                                                                                                                                                                                                                                                                                                                                       | grow type + re-measure                                                                                                                                                               |
| `data-hidden`                    | Hidden layer (never `display:none`, which would lose `display:flex`)                                                                                                                                                                                                                                                                                                                                                                                                                               | hide / show                                                                                                                                                                          |
| `data-locked`                    | Blocked layer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | lock / unlock                                                                                                                                                                        |
| `data-typography`                | Library typography of the whole text (`path / name`, or `id:<uuid>`); on import also on a box, for the texts inside                                                                                                                                                                                                                                                                                                                                                                                | apply / remove                                                                                                                                                                       |
| `data-component`, `data-variant` | Copy root (component `path / name`), variant properties                                                                                                                                                                                                                                                                                                                                                                                                                                            | new element = new copy; on a copy: swap / switch (see Component copies)                                                                                                              |
| `data-main`, `data-variants`     | Main (`data-main="Path / Name"`; empty on a set's variants, which carry `data-variant`), variant set board (`data-variants="Set"`)                                                                                                                                                                                                                                                                                                                                                                 | import: declares components (see Components declared in markup); patch: read-only                                                                                                    |
| `data-bool`                      | A boolean's operation (`union \| difference \| intersection \| exclude`); its children are drawn as its `<path>`, not listed                                                                                                                                                                                                                                                                                                                                                                       | changes the operation (content follows); new bools: `edit` `{op:"boolean"}`                                                                                                          |
| `data-mask`                      | A masked group: its first child is the mask (drawn `visibility:hidden`, the group clipped to its outline)                                                                                                                                                                                                                                                                                                                                                                                          | added / removed = mask / unmask                                                                                                                                                      |
| `data-tokens="slot:name, …"`     | Applied tokens the style cannot show                                                                                                                                                                                                                                                                                                                                                                                                                                                               | edited key by key; a slot set writes the token's value too                                                                                                                           |
| `data-strokes="…"`               | The strokes after the first (CSS shows the first: `border`, a `box-shadow` ring, a path's `stroke`), in Penpot order: `outer 6px solid rgba(0, 0, 255, 0.5), center 2px dashed #22c55e`. An entry is `<inner\|center\|outer> <width> <solid\|dashed\|dotted\|mixed\|none> <colour \| linear-/radial-gradient()>` in any order, plus `cap-start:` / `cap-end:` (`round square line-arrow triangle-arrow square-marker circle-marker diamond-marker`); an image stroke prints `image` (`strokes.ts`) | an unchanged entry keeps its stroke as stored (library colour, per-side widths); a changed or new one is what it says; a removed one is removed. Import and new elements take it too |
| `var(--token, value)`            | Applied token (`fill`, `strokeColor`, `strokeWidth`, `r1..r4`, `rowGap/columnGap`, `p1..p4`, `opacity`, `width/height`, `layoutItemMin/Max*`, text `fill`)                                                                                                                                                                                                                                                                                                                                         | sets that `appliedTokens` key and writes the value                                                                                                                                   |
| `d="…"`                          | Elided path data                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | leave as is, or write a full `d` (in place)                                                                                                                                          |

Conventions:

- **Children of `display:flex` are in visual order.** Penpot stores
  `row`/`column` children back to front; the engine reverses (see the
  converter's "Flex child ordering").
- **Omitted declarations are CSS defaults**, and the patch reads them back as
  such: on flex boards `flex-direction:row`, `align-items:stretch`,
  `justify-content:flex-start`, `flex-wrap:nowrap`; zero `padding`/`gap`/
  `margin`; on paragraphs `text-align:left`, `font-weight:400`,
  `font-style:normal`, `letter-spacing:0`. Boxes use the CSS shorthand
  (`8px 12px`), plain font families have no quotes. This keeps the markup of
  a full screen about 15% shorter (every patch re-reads and re-sends it).
- Borders: one stroke. Uniform widths are `border:…`; Penpot's per-side
  widths (`strokeWidthTop/Right/Bottom/Left`) are one `border-<side>` per
  drawn side. The patch reads `border`, `border-width/style/color` (1–4
  values) and `border-<side>[-width|-style|-color]`; a stroke is removed only
  when the border declarations are removed (or every side is `none`).
  Padding is stored and read as written, next to a border too: Penpot's
  inner stroke takes no room (the import stores the authored padding).
- Texts: `<div data-type="text">` with one `<p>` per paragraph. `<span>`s
  carry only what differs from their paragraph. `<b>/<strong>/<i>/<em>/<u>/<s>`
  are accepted, `<br>` splits paragraphs.
- **Sizes the layout decides are not pinned in px.** Inside a flex/grid
  board, `fill` is `flex:1` on the main axis and `align-self:stretch` across
  (no length); `auto` (hug) has no length on the main axis and `fit-content`
  across. Text grow types count as hugging: auto-width texts have no
  width/height, auto-height texts no height. Fixed sizes, absolutely
  positioned children and children of plain boards keep px. So a longer
  title widens the column that hugs it, exactly as in a browser. A new text,
  or one whose sizing / grow type the patch changes, gets the grow type its
  sizing allows, as import (html-to-penpot `textGrowForSizing`: `fill` width
  - auto-width → auto-height, `fill` height → fixed; an overridden
    `data-grow` and a lost `nowrap` are warned).
- **Inherited text style.** Each top-level element carries the dominant
  `font-family` and `color` of its texts (by characters). On boards (any
  non-text layer) these and the other inheritable text properties are
  inheritance-only: a new text without its own value inherits them like CSS,
  and nothing is ever stored on the board (changing them only warns).
- Geometry is CSS: `position:absolute;left;top` inside plain boards
  (a new element without it is placed where the CSS flow puts it, as import;
  a new `position:fixed` there is placed as `absolute`, warned: Penpot has no
  viewport),
  `transform:translate(x, y)` for page-level layers, flex/grid placement inside
  layout boards, `transform:matrix(a, b, c, d, 0, 0)` for rotation and flips
  (`rotate(Ndeg)` = N° clockwise, `scaleX(-1)`); children of a rotated board
  carry none: they are laid out in its unrotated frame, measured there, and
  their moves mapped through the board's transform. Changing a matrix turns
  the layer and its subtree around its centre.

### CSS in patch mode

Only declarations whose text changed are read, so anything the converter
emits round-trips. Changed or new declarations must map to Penpot:

| CSS                                                                                                                                                                                                                                                                            | Penpot                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `background`, `background-color`, `background-image` (colours, `linear-/radial-gradient` — every stop colour read as the browser reads it: hex 3/4/6/8, names, `rgb()`/`hsl()` legacy or space syntax, alpha `.5` / `50%` —, `url()` of an image already in the file), layered | `fills` in CSS order (the first layer `fills[0]`, painted on top by Penpot; the colour last); library colour refs kept when the colour did not change                                                                                                                                                                                       |
| `border` / `border-width/-style/-color`                                                                                                                                                                                                                                        | first inner/center stroke (the others: `data-strokes`)                                                                                                                                                                                                                                                                                      |
| `box-shadow` (outer `0 0 0 Npx c` = outer stroke)                                                                                                                                                                                                                              | `shadow` (hidden shadows and ids kept), outer stroke                                                                                                                                                                                                                                                                                        |
| `border-radius` (1–4 values, %, longhands)                                                                                                                                                                                                                                     | `r1..r4`                                                                                                                                                                                                                                                                                                                                    |
| `opacity`, `mix-blend-mode`, `filter/backdrop-filter: blur()`                                                                                                                                                                                                                  | `opacity`, `blendMode`, `blur`, `backgroundBlur`                                                                                                                                                                                                                                                                                            |
| `overflow:hidden`                                                                                                                                                                                                                                                              | `showContent: false` (clip)                                                                                                                                                                                                                                                                                                                 |
| `display:flex` + `flex-direction/-wrap`, `align-items/-content`, `justify-content`, `gap`, `row-gap`, `column-gap`, `padding*`                                                                                                                                                 | flex layout (reverse directions kept; turning a board into a grid is not supported yet)                                                                                                                                                                                                                                                     |
| `grid-template-columns/rows` (count changes add/remove tracks at the end, as Penpot's track edits; children of cut cells re-placed, warned)                                                                                                                                    | grid tracks + cells                                                                                                                                                                                                                                                                                                                         |
| `margin*` on a flex/grid child                                                                                                                                                                                                                                                 | `layoutItemMargin` (negative too; on a layer left `fill` warned: Penpot's fill stays inside a fixed board's padding; a cross-start margin in a `stretch` board stores the board `start`, warned: Penpot's SVG-renderer layout drops it under `stretch`)                                                                                     |
| `flex:1`, `width:100%` (flex child)                                                                                                                                                                                                                                            | `fill` sizing (when `data-sizing` is unchanged)                                                                                                                                                                                                                                                                                             |
| A new child of a grid board without a size (or `auto`)                                                                                                                                                                                                                         | `fill` on the axes its cell stretches (`justify-self` / `align-self`, else the grid's `justify-items` / `align-items`: `stretch` / `normal`), as the import; never `auto` on a layer with no content (a rect)                                                                                                                               |
| A px `width` / `height` changed on a hugging layer (`data-sizing` `auto` on that axis, unchanged; a copy too), or a px `flex-basis` (`flex: 0 0 260px`) on a flex parent's main axis                                                                                           | `fix` sizing at that length, as resizing it in the editor                                                                                                                                                                                                                                                                                   |
| `min-/max-width/height`, `z-index`, `align-self`, `position:absolute` on a flex child (a min / max outside a flex / grid board: not stored, warned; the layer keeps the browser's clamped box)                                                                                 | `layoutItemMin*/Max*` (px; a new layer's `%` is resolved as the import does: on a `fill` axis against the parent's content box, noted; `width:<px>; max-width:100%` clamped across the line is `fill` capped at the length; an existing layer's `%` is not stored, warned), `layoutItemZIndex`, `layoutItemAlignSelf`, `layoutItemAbsolute` |
| `left/top/width/height/right/bottom`, `inset`, `translate()`                                                                                                                                                                                                                   | geometry, by measurement                                                                                                                                                                                                                                                                                                                    |
| `rotate()`                                                                                                                                                                                                                                                                     | `rotation` (+ transform, points)                                                                                                                                                                                                                                                                                                            |
| text: `font-family/-size/-weight/-style`, `line-height`, `letter-spacing`, `text-align`, `direction`, `text-decoration`, `text-transform`, `color`; `white-space:nowrap`; `display:flex;justify-content` on the text div                                                       | leaf / paragraph attributes, grow type, vertical align                                                                                                                                                                                                                                                                                      |

Lengths take the forms the import resolves: px, unitless, `rem` (16px root)
and `calc()` of those (offsets also `%`, measured by Chromium). A `var()` is
read per value of a shorthand (`padding:var(--a, 12px) var(--b, 20px)` binds
`p1`/`p3` and `p2`/`p4`, as the import's claims); a `var()` inside a larger
value (`calc(var(--s) * 2)`) is used for its value and warned, not linked.
`width`/`height` `var()`s bind the size tokens. `__tests__/import-patch-parity.test.ts`
runs the same declarations through both modes.

**Errors** (the whole plan is refused, every issue listed): `margin` outside a
flex/grid parent; `%` sizes outside
flex/grid; `display` other than flex/grid/none; a background/border-radius on a text (a new element holding
only text **and** painting a box is instead split into a flex board with a text
inside, with a warning); padding/gap on a non-layout layer; editing the inside
of an `<img>` or a non-path `<svg>` (a path's `<svg>` must hold one `<path>`); changing `data-type`, `data-component`…; adding to or
deleting from a component copy; moving into/out of a copy; adding to a grid
the same patch creates; unknown or duplicated `data-id`.

**Warnings**: layers missing from the markup without `prune` ("not in markup,
kept"), tokens not defined in the file, font substitutions, inert
`background-size/position/repeat` (not when removed, nor at the values the
read-back prints or that draw as Penpot does; on a gradient: it fills the
whole shape), a background layer Penpot cannot draw (`conic-gradient()`…:
dropped, the other layers written; `repeating-*-gradient`: drawn once), a
`url()` that could not be fetched (that layer dropped, the layer keeps its
colour), a style inside a text that Penpot texts have no equivalent for (a
`<span>` / paragraph background, `vertical-align`, a box property: dropped),
texts not re-measured, a property with no Penpot
equivalent (`float`, `transition`…: skipped, also in the measurement; the
rest is written).

Angled linear gradients are stored for the renderer the user's editor runs
(`penpot.renderer` / `serialize.renderer`, the MCP's `writeRenderer`) and
read back as it draws them (`EditableMarkupOptions.renderer`), so the CSS
angle is what the user sees and a round trip writes nothing.

### CSS in import mode

Whatever html-to-penpot supports (see its CLAUDE.md): the page is laid out by
Chromium and boxes are copied. `planMarkupImport` passes the file's tokens and
library typographies, so `var(--token)` and `data-typography` link like in
patch mode (an unknown typography is warned and the text keeps its styles).
The new layers are appended on top of their siblings (no `index`). A
`parentId` that is not a board or a group (a rect, a path…) is refused:
Penpot draws no children there.

**On the page** (html-to-penpot `topLevel: 'page'`, `measure/tops.ts`),
top-level elements that are clearly artboards are boards of their own, side
by side, 100px apart, top-aligned, from `position` (else 100px right of the
existing content): an authored width, `data-viewport`, a component
(`data-main`, `data-variants`, a copy), inline-level, a picture, a lone
text. They hug their content (no width: fit-content, wrapping at their
column: `data-viewport`, else the page width); one that cannot hug (`fr` /
`%` grid columns, `%` flex children) or measures ~0 wide is fixed at its
max-content width (at most its column), else its column, warned. Anything
else is one flowing document (a block without a width: `header` / `main` /
`footer`, sections, two texts): the page's own `<body>` (its class, style
and data attributes and `body` rules apply) is ONE page board holding those
elements (and the document's positioned ones), named `name`, `<body
data-name>`, else `Page`, as wide as the page (`<body data-viewport>`, else
1440), a flex column when that lays them out exactly as the CSS flow (a
`margin: 0 auto` container keeps its width), else a plain board; a flex /
grid body keeps its layout. A document of one element is that element at
the page width, unless body paints or lays it out. `vh` is a screen's
height (900; `data-viewport="1440x900"`; warned). Both are warned with how to get separate boards. No CSS reset: the page
is laid out as a browser shows it (content-box sizing, heading / paragraph
/ list margins, bullets, link styles); write `*{box-sizing:border-box}` for
border-box sizes (an element content-box makes wider than its px width is
warned, once per import). A copy of a main declared in the markup takes the main's
box-sizing (same size); a size given to a copy, or a stand-in for an
existing main, is a border box. A single top-level `data-viewport` is also the
measuring viewport (media queries, `vw`). An artboard with `left` / `top`
(not both 0) is placed at those page coordinates (warned when over existing
content); `inset:0` or `right` / `bottom` alone go in the row. The row is
re-packed with the final sizes (after text fitting).
Into a board (`topLevel: 'hug'`), in-flow elements are measured within the
board's content width: artboard-like ones hug, flowing blocks take the width
in a plain board or a flex column (a divider spans it), `fr` grids and empty
boxes never collapse.

Into a board **without layout** (no `position` given), a top-level element
that is positioned (`position:absolute|fixed`, `relative` with offsets, or
`left`/`top` on a static one, which is measured as absolute and warned: a
plain board has no flow) keeps its CSS coordinates in the board: the board
is the containing block, so `left/top/right/bottom` and `%` resolve against
its box (html-to-penpot `cssParent`). Then every top-level element of that
import is placed that way; without any positioned one they go to the free
spot as before.

Into a **flex / grid** board, an `absolute` / `fixed` top-level element is
placed the same way (measured in the board's padding box) and becomes a
`layoutItemAbsolute` item (`z-index` → `layoutItemZIndex`, in-flow roots
too). Its slot comes after the in-flow roots (paint order: the browser paints
a positioned element above in-flow ones); a slot (`index` / `above` /
`below`) that draws it behind in-flow siblings is warned. A grid gives it no
cell.

No created board hugs around `fill` children: roots filling an axis the
target flex board hugs fix the target (penpot-edit `fixFlexSizing`, warned,
as `edit`), and a created board left hugging around fill children (copies
at `width:100%` sized after the build) is fixed at its measured size
(`hugAxesToFix`, one note).

`tokenizeHint(file, pageId, plan, { catalog })`: one line for an import
written without `tokenize` (`write_markup` prints it): how many literal
values of the new layers equal tokens (or library styles), by kind, from
link-matching on the planned result; undefined when none.

`landed` ends each line with the root's bounds relative to its parent
(`· at x,y w×h`; page coordinates on the page). In a flex/grid board they
are the planned ones: the layout pass moves the roots on write, so
`describeLanded(writtenFile, pageId, rootIds, parentId)` gives the final
bounds (`write_markup` reports those).

### Component copies (`instances.ts`, both modes)

An element with `data-component="<name | path / name | id>"` (and
optionally `data-variant="Prop=Value, …"`, resolved by penpot-edit
`resolveComponentRef`: local file first, then the `libraries` given) becomes
a copy of that component, where the element sits:

```html
<div style="display:flex;gap:8px">
  <div data-component="Day cell" data-variant="State=Today" style="flex:1">
    <span data-name="Day">Mon</span>
    <span data-name="Count" style="color:var(--color-accent)">3</span>
    <div data-name="Dot" data-hidden></div>
    <div data-name="Badge" data-component="Star"></div>
  </div>
  <div data-component="Button">Save</div>
</div>
```

1. `extractInstances` replaces each instance element (in import mode every
   one, in patch mode those without `data-id`) by an empty slot carrying its
   placement CSS (position, left/top, margins, flex, align-self, grid
   placement, width/height, min/max). On an axis nothing sizes the slot gets
   the main's size (and `flex-shrink:0`), so the layout reserves the copy's
   box. A reference that does not resolve is warned and the element stays
   plain markup.
2. The import builder (or the patch planner) builds the slot as one new
   layer. `planInstanceSlots` then replaces the slot's `add-obj` with
   `planInstantiate` (same id, parent and index — grid cells keep it — at
   the slot's position), and plans on the copy with the components planners:
   - root, one `planOverride`: layout-item sizing from the CSS (`flex:1`,
     `align-self:stretch`, `%` = fill; px width/height = fix and resize, and
     so is a px `flex-basis` (longhand or `flex: 0 0 260px`, inline or a
     class) on a flex parent's main axis, as html-to-penpot sizes a board;
     a `%` basis is warned; nothing = the copy's own; outside a layout
     parent a px size on a copy whose main hugs makes that axis fix, else
     the hug shrinks it back; a min / max there is warned),
     margins, absolute, z-index, align-self,
     min/max, `data-name` (rename), `data-hidden`, paint, and its box
     (`boxAttrs`, also on boards inside the copy): `padding*`, `gap` /
     `row-gap` / `column-gap`, `flex-direction`, `flex-wrap`,
     `align-items` / `-content`, `justify-content` / `-items`, `overflow`
     are overrides (touched `layout-padding`, `layout-gap`, … groups, so a
     sync keeps them); only what is written changes (`padding-left` alone
     keeps the other sides). `display:flex` adds a layout to a copy without
     one; any other layout change (`display:grid` on a flex copy, `block`
     on one with a layout, `none`) and layout properties on a board without
     layout are warned. Text styles go to the copy's text when text is
     written on the element. Any other CSS on the root (`cursor`,
     `aspect-ratio`, `order`…) is warned: nothing on a copy is dropped
     silently;
   - children with `data-name` (a layer name or `A / B` path of the main, as
     `mapOverrides`; nested `data-name`s form the path): text (the patch
     planner's `editTextContent` on paragraphs that inherit the stored
     styles, so an unstyled text keeps the main's typography), `data-hidden`,
     paint (`background`, `border`, `box-shadow`, `opacity`… mapped like a
     patch, `var(--token)` sets `appliedTokens`), text `color`; other CSS is
     warned. Colour-only declarations change only the colour of what the main
     has (`map.ts` `mapColorOnly`): `border-color` (or per-side `-color`)
     alone recolours the first inner/center stroke, keeping width, style,
     alignment and caps (read as CSS, `border-style: none` would drop it);
     `background-color` alone the bottom solid fill (gradients and images
     kept; none → one added); `color` on a path/bool recolours both (an
     icon's `currentColor`). Any override that leaves fewer visible fills or
     strokes than the main had is warned. Text directly on the instance
     element goes to the copy's only text layer;
   - a child with `data-component` / `data-variant` naming a nested copy:
     `planSwap` (nested overrides follow inside it).
     Unknown or ambiguous layer names are warned. Everything is one plan (the
     layout pass and component sync run once); `plan.instances` reports
     `"Label" ×N (Component / Variant)` and the override count.
3. Patch, existing copies: `data-component` / `data-variant` are printed on
   every copy root, nested copies included. Unchanged = nothing. A changed `data-variant` is one
   `planSwitchVariant` with every changed property (never a hop through
   intermediate variants); a changed `data-component` is a
   `planSwap` keeping overrides. Either refuses edits inside that copy in the
   same patch (its layers are replaced); an edit to the copy root the new
   component differs in is dropped by the switch, warned as such
   (`your edit to fills was dropped`). `data-variant` values are parsed by
   penpot-edit's `formulaToProperties` (`Size=` = the blank value). Texts, names, `data-hidden` and
   paint edited inside a copy are plain `mod-obj`s without `ignoreTouched`,
   i.e. overrides (the backend marks `touched`), as `planOverride` does.

### Components declared in markup (`declare.ts`, import)

`data-main="Path / Name"` makes the element a component main;
`data-variants="Set"` makes a board a variant set whose children are its
variants, each `data-main` (empty: it takes the set's name) +
`data-variant="Prop=Value, …"`. Copies of them may follow in the same markup.

1. `extractDeclarations` checks what Penpot would refuse to open (anything
   but variants inside a set, a main inside a main or a copy, a set inside a
   component, a variant without values, a main without a name: `MarkupError`;
   comments, whitespace and `<style>`/`<meta>`/`<link>`/`<title>`/`<template>`
   are not members — a `<style>` among the variants still styles them),
   marks the elements and gives each main its component id. `declaredFile`
   adds stand-ins of the new components so `extractInstances` resolves copies
   of them; such a copy is measured as a clone of its main element (its box
   and content, the copy's placement CSS; a variant's copy gets
   `fit-content` on an axis nothing sizes, so its parent does not stretch it
   and it keeps its main's hug), after the copies inside that main. Stand-in
   default sizes (that `fit-content`, an existing main's size) go in one
   `<style data-penpot-walker>` rule per slot under `:where()`: any author
   CSS (a class) beats them, and the walker does not read them as authored.
   A width / height a copy's CSS sets (a class too, `var()` resolved) sizes
   it as html-to-penpot sizes any layer (`lengthSizing`): a length or a
   partial `%` / `calc()` is its measured size (`fix` in a layout), `100%` /
   `stretch` fills a layout parent (`authoredCopySize`).
2. The builder lays everything out as HTML; only the root of a clone is kept
   (the slot). Each variant of a set is measured at the size it has on its
   own, as when imported alone into the set (`unstretchedVariants`): one
   `:where()` rule per variant gives `width` / `height: fit-content` on each
   axis its inline CSS does not size or fill, in a `<style
data-penpot-defaults>` html-to-penpot reads as authored CSS below any
   author rule (`DEFAULTS_ATTR`). So the set's `align-items` stretch reaches
   neither the variant nor, through it, its texts and boards (a small chip
   was as tall as the large one, its label a fixed box at the top), and the
   builder sees a hugging box. A variant takes no `fill` from the layout
   around it (`mainsKeepTheirSize`), only from its own CSS (computed:
   `flex:1`, `align-self:stretch`, `%`, `data-sizing`, a class too; a
   class's `align-self:stretch` loses to the default in the browser, so the
   variant is set `fill` and the layout pass stretches it): Penpot drops
   `fill` / `fix` from a copy root (keeps `auto`), so its copies were left
   fixed at Chromium's size while the main hugged at Penpot's (37 vs 35px).
   Other mains keep what the browser drew (a card main in a column is as
   wide as the column, and so are its copies).
3. `declarationSteps`, run by `planInstanceSlots` between the copies (a main
   after the copies inside it, a main holding copies of another new component
   after that one): a plain main is `planCreateComponent`; a set is
   `planCreateComponent` per variant then penpot-edit `planDefineVariantSet`
   on the board as laid out (its layout and paint kept; Penpot's property
   rules, warned). Import into an existing set (`parentId` = a variant
   container) adds the top-level variants to it. `plan.components` reports
   `component "Icon / Wave" <id> (main <id>)` and
   `variant set <id> · Button: Kind=Primary|Ghost · Kind=Primary (component <id>, main <id>); …`.

Read back prints `data-main="Name"` on plain mains, `data-variants` on the
set and `data-main` + `data-variant` on its variants, so an unchanged round
trip writes nothing. Patch does not declare: a new `data-main` /
`data-variants` element is refused, pointing to import.

## How a patch is planned

1. **Baseline.** The current target is rendered with the same serializer
   (`editableNodes`) and parsed; the LLM's markup is parsed with the same
   tolerant parser. Both become trees of layer elements (text runs, SVG and
   image content are content, not layers).
2. **Diff in CSS space.** Per `data-id`, declarations are compared with
   formatting-insensitive normalisation (`0px`=`0`, quotes, case, spaces).
   Only the property _groups_ touched by a changed declaration are mapped
   (`fills` from all `background*`, …), and every mapped attribute equal to
   the stored one is dropped. Exports, interactions, constraints, plugin data,
   component links, `touched`… are never read nor written.
3. **Texts.** Old and new paragraphs/runs are compared (whitespace
   collapsed). A changed text edits a copy of the stored `content`: unchanged
   runs keep their leaves verbatim (the converter merges adjacent unstyled
   leaves; the planner maps them back by text), changed runs clone their
   original leaf and change only the edited attributes (fonts re-resolved with
   penpot-text's catalog; a library typography is detached, warned, when
   any of its values is set — font, size, weight, style, `line-height`,
   letter spacing, case — as Penpot does).
   `line-height: normal` (written, left out on a new text, or a removed
   declaration) means what it means on import: penpot-text
   `measureNormalLineHeights` gives the ratio (without an instance it stays
   1.2, warned when written). Unchanged declarations are never re-read, so
   untouched texts never change line height.
   Then penpot-text measures size and `position-data`.
4. **Differential measurement.** Only when something layout-affecting
   changed (non-paint declarations, sizing, hidden, structure, a text whose
   size changed). Both documents are normalised the same way (paint removed,
   `translate()` folded into left/top, hidden → `display:none`, non-`fill`
   flex children never shrink, cross-axis fill → stretch, leaves get a
   placeholder of their content size) and laid out by html-to-penpot's
   sandboxed `measureHtml`. Hugging boards keep their stored size in the old
   document (it reproduces the stored layout) and re-hug (`max-content`) in
   the new one only where something inside changed. Texts whose width the
   layout decides (fill/hug inside a flex/grid board) are first given their
   natural one-line-per-paragraph width from penpot-text, then laid out
   again at the width the layout gave them; when that changes their height
   (a line wraps) the new document is measured once more. For every layer,
   `new box − old box` is applied to its stored geometry with penpot-geom
   (resize around the centre, move, rotate). Layers not in the documents
   (hidden, children of SVG-rendered groups) follow their nearest changed
   ancestor; groups and bools get a `reg-objects`. Texts the layout resized
   get their `position-data` laid out again at the new box; moved texts get
   it translated. New layers take their measured box relative to their parent.
5. **Structure.** Final child order per container = markup order (reversed
   for flex) with kept layers re-inserted after their previous sibling. The
   children on a longest increasing subsequence stay; the rest move with
   `mov-objects` (consecutive ones batched), new layers are `add-obj` at an
   explicit index, both with Penpot's `insert-at-index` semantics. Deletions
   (`prune` only, topmost layer only, after moves) are `del-obj`.
6. **Assemble.** Structure changes, then one `mod-obj` per touched layer
   (attributes + geometry, `appliedTokens` merged key by key), then deletes,
   then `reg-objects`. Preconditions, inverse and diff come from penpot-edit.

Unchanged markup plans zero changes by construction (same serializer, same
parser); editing one text in a button is one `mod-obj` (unless its new size
moves something, which is then correct).

## Tests

- `npx vitest run`: dialect parsing, CSS helpers, every mapping, prune
  semantics, errors, tokens, preconditions (concurrent edit refused through
  `executeWrite` + `FakePenpotClient`), inverse, preview, import; on **every**
  converter fixture (26 real pages): zero-change round trip (indented and
  compact), one text edit = one `mod-obj`, one colour edit = one `mod-obj`;
  reorder/add/prune on a flex fixture. Layout runs in real Chromium.
- `PENPOT_CONFORMANCE=1 npx vitest run src/conformance.test.ts`: against the
  devenv. Creates a file in the test project, imports an original design,
  then text edit (1 mod-obj), colour (1 mod-obj), hug sizing, a file token
  applied through `var()`, a new row, a reorder, a prune, page-mode move + new
  board; after each step re-reads from Penpot, checks stored attributes and a
  zero-change round trip, renders with Penpot (`apps/mcp` `renderWithPenpot`)
  into `tmp/verify/markup/*.png` (+ `log.txt`), deletes the file (`KEEP=1` to
  keep it).

## Limits

- Grid: a new child of a grid board without a full cell (no lines, a span,
  a row or a column alone) takes the cell CSS auto-placement gives it in
  the patched markup (html-to-penpot `placeGridItems`: definite items
  first, then sparse in the grid's flow from its start, so an earlier hole
  is filled as the browser fills it; areas are the named lines), else the
  next free cell (a new row
  when the grid is full; rows a placement adds, new child or moved one, are
  warned as the import warns them: `grid-template-rows has 1 row, the items
need 2: 1 row (auto) added after them (…)`), or the one its `grid-row` / `grid-column` /
  `grid-area` name (lines, negative ones from the last track, `a / span n`,
  a pair given end first swapped and an end line alone as CSS does;
  spans merge free cells; the cell becomes manual; a span without a start
  line goes where it fits; a row or column alone, the first free cell on
  it). A declaration CSS would drop (0, 2.5, a name, `span 0`, a negative
  line before the first) is dropped with a warning, the others apply; a
  taken cell falls back to the next free one (a span to the next free cells
  it fits), warned. Rows past 1000 or
  20000 cells per grid are refused (a safety bound). Changing an existing
  child's `grid-row` / `grid-column` / `grid-area` moves it there (as edit
  reorder `cell`); every move of one patch applies together: the moved
  children's cells are freed first, then each is placed (a row and a column
  or an area first, then a row or a column alone, then a span alone), so a
  swap or a child taking the cell another one leaves never collides. A free
  merged cell (one a spanning child left) is split into 1 × 1 cells around
  the cell asked inside it; a cell a child that stays holds is taken
  (warned). A track count change adds/removes tracks at the end (Penpot's
  add/remove track via penpot-edit `resizeGridTracks`); children whose cell
  was cut go to the free cells in reading order, with rows (or columns, when
  only rows changed) added for them, warned; a child the same patch deletes
  (`prune`) or moves out of the grid is not re-placed.
- Components: copies, overrides, swaps and variant switches as above;
  creating components, detaching and resetting go through the components
  tool. Copies are not added to grid boards in patch mode.
- Paths: every path layer is its own `<svg data-type="path">` (groups of
  paths are never folded into one `<svg>` here): its `d`, first fill and
  first stroke (gradients in `<defs>`, page space) are edited in place by
  `path-edit.ts` — read back with penpot-geom's SVG reader, only fields that
  differ from the base markup written, tokens of changed slots unbound
  (warned). The `viewBox` maps onto the svg's box as the browser draws the
  markup: its `preserveAspectRatio`, else `xMidYMid meet` (a viewBox of
  another aspect is scaled uniformly and centred, the fit warned;
  `preserveAspectRatio="none"` stretches). New path data is stored unrotated
  (rotation 0, warned). A straight (horizontal / vertical) path in a
  flex / grid board reads back in a box grown into its layout margins (the
  converter's `pathSvgBox`: an imported `<svg height="2">` divider comes back
  as that svg, margin 0; a line with no margin is padded 16px a side with
  negative margins), so the viewBox maps 1:1 and the browser draws it; a
  `margin` written on it is that svg box's, stored plus the room around the
  line, as import's `keepSvgBox` does. Under a rotated or flipped ancestor only solid
  fill / stroke edits are written: a new `d`, a move or a gradient is refused
  (the markup's drawing is not in the stored frame).
  `var(--token, fallback)` in `fill` / `stroke` / `color` (attribute,
  `style`, `<style>`) draws the token's value and binds `fill` /
  `strokeColor` — a token only inactive sets hold draws that set's value
  (one warning, as import); not when `fill-opacity` / `stroke-opacity` makes
  the paint translucent (Penpot's colour token sets the opacity: kept, not
  linked, warned); an unknown token takes its fallback (warned); gradient
  stops take the value only (warned). Same in import (html-to-penpot). Inner SVG of bools/svg-raw is not editable (replace the
  element); a new `<svg>` is built by html-to-penpot's `buildSvgShapes`, as
  in import: a board with the svg's box (clipping unless `overflow:visible`)
  holding its paths, with the same fit and crop warnings (gradients
  approximated, see penpot-geom's README).
- Only the first stroke is CSS; the others are `data-strokes` entries (one width each: an entry you change loses per-side widths).
- Images can only reference media already in the file.
- Layout is Chromium's flex/grid, not Penpot's; the differential measurement
  keeps unchanged layers exact, but new or re-flowed layers inherit any
  difference between the two engines (none seen in the conformance run).
  One known difference is handled as import does: `fill` items share a line
  from their min size in Penpot, from their flex-basis in CSS. On every flex
  board whose layout the patch changes (new / moved / deleted children, a
  child's or the board's layout-affecting CSS), html-to-penpot's
  `resolveBoardFillShares` compares the new document's boxes with Penpot's
  sharing of the patched attributes (per line when wrapping): the items the
  browser holds at their min that Penpot would grow past it are stored `fix`
  at that size (resized to it when the stored layout had them elsewhere),
  warned (`"Side" is stored at a fixed width of 300px … It no longer
stretches …`); one held at its max stays `fill` with its max (a fixed one
  starved its fill siblings to 0.01 on a later resize); what still differs
  is warned with both sizes (`"Row": Penpot shares the space of its fill
layers…`). A `data-sizing` the patch writes is never changed. In the
  measured documents a `fill` leaf's size placeholder is no min-content
  (`min-width:0` on its fill axes unless one is written), so it shrinks as
  its CSS says. A write that re-lays out an existing board later (an
  `edit resize`, another patch) is checked by penpot-edit's
  `lint/fill-shares.ts` against CSS flexbox in the same box.
- Without `penpot`/`measureText`, edited texts keep their size and lose their
  `position-data` (Penpot lays them out again).
- A hugging board grows with a text that got longer, but an unchanged text
  that is stretched keeps holding the board at its stored width: a board does
  not shrink when its widest text got shorter.
