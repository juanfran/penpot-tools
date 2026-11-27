# @penpot-tools/markup

The `write_markup` engine. HTML is a serialization of the Penpot layer tree:
the converter's own output (inline styles + `data-id`/`data-type`/`data-name`)
plus a few `data-*` attributes for what CSS cannot say. **The markup
`get_html({ editable: true })` returns is the markup `write_markup` accepts.**

- `patch` mode: edit what was read. Minimal changes, ids preserved.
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
const imp = await planMarkupImport({ file, pageId, markup: html, parentId?, position?, name? });
```

## API

| Function           | Signature                                                                                                                                                            |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `toEditableMarkup` | `(source: ReplicaFile \| { objects, file? }, rootIds: string[], opts?: EditableMarkupOptions) → Promise<string>`. `rootIds` empty or the root frame id = whole page. |
| `planMarkupPatch`  | `(input: MarkupPatchInput) → Promise<WritePlan>`; throws `MarkupError { issues: string[] }` listing **every** problem.                                               |
| `planMarkupImport` | `(input: MarkupImportInput) → Promise<WritePlan>`                                                                                                                    |
| `previewMarkup`    | `(plan, file, { pageId }) → Promise<{ html, tokensCss, approximate: true, file }>`                                                                                   |

`EditableMarkupOptions`: `pageId`, `resolveImageUrl` (default
`penpot-media:<id>`), `tokens` (default `extractTokens(objects)`, as
`get_html`), `legend` (default true), `maxPathLength` (default 400; longer
`d` → `d="…"`), `indent` (default true).

`MarkupPatchInput`: `file`, `pageId`, `target` (shape id or `'page'`),
`markup`, `prune?`, `tokens?` (values by CSS name or token name; beat the
file's), `penpot?` (`{ baseUrl, token }` for penpot-text), `measureText?` /
`measure?` (test doubles), `serialize?` (**must be the options `get_html`
used**), `fontCatalog?` (team fonts).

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
  data-type="frame"
  data-name="Card"
  data-sizing="fix auto"
  style="position:relative;width:360px;height:290px;display:flex;flex-direction:column;
            gap:16px;padding:24px;border-radius:var(--radius-m, 20px);background-color:#fdf6ec"
>
  <div
    data-id="…"
    data-type="text"
    data-name="Title"
    data-sizing="fill auto"
    data-grow="auto-height"
    style="height:26px;width:312px"
  >
    <p style="font-size:22px;font-weight:700;font-family:'Inter';line-height:1.2;color:#2b2118">
      Morning routine
    </p>
  </div>
  …
</div>
```

| Attribute                                     | Meaning                                                                                                                                                    | Patch                                                  |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `data-id`                                     | Existing layer. Omit it on new elements.                                                                                                                   | identity; unknown id = error; twice = error            |
| `data-type`                                   | `frame rect circle text group path bool image svg-raw`                                                                                                     | read-only; may be set on a new element to force a type |
| `data-name`                                   | Layer name                                                                                                                                                 | rename                                                 |
| `data-sizing="h v"`                           | `fix \| fill \| auto` per axis (`layoutItemHSizing/VSizing`). Absent = `fix fix`. Shown on children of flex/grid boards and on layout boards (auto = hug). | sizing; changes trigger re-layout                      |
| `data-grow`                                   | Text grow type `auto-width \| auto-height`; absent = `fixed`                                                                                               | grow type + re-measure                                 |
| `data-hidden`                                 | Hidden layer (never `display:none`, which would lose `display:flex`)                                                                                       | hide / show                                            |
| `data-locked`                                 | Blocked layer                                                                                                                                              | lock / unlock                                          |
| `data-typography`                             | Library typography of the whole text (`path / name`, or `id:<uuid>`)                                                                                       | apply / remove                                         |
| `data-component`, `data-main`, `data-variant` | Component instance root, main flag, variant properties                                                                                                     | read-only (components tool)                            |
| `data-tokens="slot:name, …"`                  | Applied tokens the style cannot show                                                                                                                       | edited key by key                                      |
| `var(--token, value)`                         | Applied token (`fill`, `strokeColor`, `strokeWidth`, `r1..r4`, `rowGap/columnGap`, `p1..p4`, `opacity`, `width/height`, `layoutItemMin/Max*`, text `fill`) | sets that `appliedTokens` key and writes the value     |
| `d="…"`                                       | Elided path data                                                                                                                                           | leave as is                                            |

Conventions:

- **Children of `display:flex` are in visual order.** Penpot stores
  `row`/`column` children back to front; the engine reverses (see the
  converter's "Flex child ordering").
- Texts: `<div data-type="text">` with one `<p>` per paragraph. `<span>`s
  carry only what differs from their paragraph. `<b>/<strong>/<i>/<em>/<u>/<s>`
  are accepted, `<br>` splits paragraphs.
- Geometry is CSS: `position:absolute;left;top` inside plain boards,
  `transform:translate(x, y)` for page-level layers, flex/grid placement inside
  layout boards, `transform:rotate(-Ndeg)` for a rotation of N°.

### CSS in patch mode

Only declarations whose text changed are read, so anything the converter
emits round-trips. Changed or new declarations must map to Penpot:

| CSS                                                                                                                                                                                                         | Penpot                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `background`, `background-color`, `background-image` (colours, `linear-/radial-gradient`, `url()` of an image already in the file), layered                                                                 | `fills` (bottom first); library colour refs kept when the colour did not change         |
| `border` / `border-width/-style/-color`                                                                                                                                                                     | first inner/center stroke                                                               |
| `box-shadow` (outer `0 0 0 Npx c` = outer stroke)                                                                                                                                                           | `shadow` (hidden shadows and ids kept), outer stroke                                    |
| `border-radius` (1–4 values, %, longhands)                                                                                                                                                                  | `r1..r4`                                                                                |
| `opacity`, `mix-blend-mode`, `filter/backdrop-filter: blur()`                                                                                                                                               | `opacity`, `blendMode`, `blur`                                                          |
| `overflow:hidden`                                                                                                                                                                                           | `showContent: false` (clip)                                                             |
| `display:flex` + `flex-direction/-wrap`, `align-items/-content`, `justify-content`, `gap`, `row-gap`, `column-gap`, `padding*`                                                                              | flex layout (reverse directions kept; turning a board into a grid is not supported yet) |
| `grid-template-columns/rows` (same track count)                                                                                                                                                             | grid tracks                                                                             |
| `margin*` on a flex/grid child                                                                                                                                                                              | `layoutItemMargin` (Penpot's exact equivalent, no gap conversion needed)                |
| `flex:1`, `width:100%` (flex child)                                                                                                                                                                         | `fill` sizing (when `data-sizing` is unchanged)                                         |
| `min-/max-width/height`, `z-index`, `align-self`, `position:absolute` on a flex child                                                                                                                       | `layoutItemMin*/Max*`, `layoutItemZIndex`, `layoutItemAlignSelf`, `layoutItemAbsolute`  |
| `left/top/width/height/right/bottom`, `translate()`                                                                                                                                                         | geometry, by measurement                                                                |
| `rotate()`                                                                                                                                                                                                  | `rotation` (+ transform, points)                                                        |
| text: `font-family/-size/-weight/-style`, `line-height`, `letter-spacing`, `text-align`, `text-decoration`, `text-transform`, `color`; `white-space:nowrap`; `display:flex;justify-content` on the text div | leaf / paragraph attributes, grow type, vertical align                                  |

**Errors** (the whole plan is refused, every issue listed): `margin` outside a
flex/grid parent; a new element in a plain board without
`position:absolute` (Penpot has no document flow); `%` sizes outside
flex/grid; `display` other than flex/grid/none; `float`, `transition` and any
unknown property; a background/border-radius on a text (a new element holding
only text **and** painting a box is instead split into a flex board with a text
inside, with a warning); padding/gap on a non-layout layer; editing the inside
of an `<svg>`/`<img>`; changing `data-type`, `data-component`…; adding to or
deleting from a component copy; moving into/out of a copy; grid cell
placement; unknown or duplicated `data-id`.

**Warnings**: layers missing from the markup without `prune` ("not in markup,
kept"), tokens not defined in the file, font substitutions, inert
`background-size/position`, texts not re-measured.

### CSS in import mode

Whatever html-to-penpot supports (see its CLAUDE.md): the page is laid out by
Chromium and boxes are copied. The new board is appended on top of its
siblings (no `index`) and, without `position`, placed 100px right of the
existing content (top aligned with it).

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
   penpot-text's catalog, typography detached when its attributes change).
   Then penpot-text measures size and `position-data`.
4. **Differential measurement.** Only when something layout-affecting
   changed (non-paint declarations, sizing, hidden, structure, a text whose
   size changed). Old and new documents are normalised the same way (paint
   removed, `translate()` folded into left/top, hidden → `display:none`, hug
   boards → `max-content`, non-`fill` flex children never shrink, cross-axis
   fill → stretch, leaves get a placeholder of their content size, edited
   texts their new size) and laid out by html-to-penpot's sandboxed
   `measureHtml`. For every layer, `new box − old box` is applied to its
   stored geometry with penpot-geom (resize around the centre, move, rotate),
   so Chromium-vs-Penpot differences cancel. Layers not in the documents
   (hidden, children of SVG-rendered groups) follow their nearest changed
   ancestor (translation, or the full box map for SVG groups/bools); groups
   and bools get a `reg-objects`. Moved texts get their `position-data`
   translated. New layers take their measured box relative to their parent.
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

- Grid: cell placement, track count changes and adding children to grid
  boards are refused in patch mode.
- Components: instance/swap/detach/variants are read-only here.
- Paths: inner SVG of existing paths/bools/svg-raw is not editable (replace
  the element); new `<svg>` is converted by penpot-geom (gradients
  approximated, see its README).
- Only the first stroke is visible/editable as CSS (the rest are kept).
- Images can only reference media already in the file.
- Layout is Chromium's flex/grid, not Penpot's; the differential measurement
  keeps unchanged layers exact, but new or re-flowed layers inherit any
  difference between the two engines (none seen in the conformance run).
- Without `penpot`/`measureText`, edited texts keep their size and lose their
  `position-data` (Penpot lays them out again).