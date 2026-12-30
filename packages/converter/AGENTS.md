# Converter architecture

Deep dive for modifying `@penpot-tools/converter`. For CLI usage, commands, and testing workflow see [`README.md`](README.md).

## Source layout

```
packages/converter/src/
  penpot.types.ts
  penpot-to-html.ts         # CLI entry point

  converter/
    index.ts                # convertPage(), convertShape(), convertPageShapes()
    decl.ts                 # `decl.<prop>(value)` — single source of truth for every CSS declaration the converter emits
    render.ts               # renderShape() — adds data-penpot-* attrs
    page.ts                 # renderPage()
    types.ts                # ConverterContext, ConvertResult, FontInfo
    tokens.ts               # extractTokens(), tokensToCss(), tokenToCssVarName()
    comments.ts             # anchorThreads() — maps Penpot comment pins onto layers (shared by MCP + viewer)

    shape-code.ts           # shapeToCode()/pageToCode(): code export (CSS classes / Tailwind) for the MCP get_html + viewer
    code-export.ts          # applyExportPasses()/dedupeIcons(): design-system passes of the code export (see "Code export")
    shapes/                 # dispatch.ts + frame/rect/circle/group/text/image/path/bool/svg-raw; vector-svg.ts (compact icons)
    visual/                 # base/fills/strokes/shadows/radius/blur/blend/position
    layout/                 # flex/grid/layout-item

    utils/
      html.ts               # tag(), escapeHtml()
      case.ts               # pascal() / camel() / kebab() / unkebab(): names in exported code
      css.ts                # px(), num()/trimFloatNoise() — float32 noise rounded to 4 decimals
      html-tree.ts          # tiny parser/serializer for the converter's own HTML (code-export passes)
      style.ts              # mergeStyles() — joins CSS strings, merges box-shadow/transform
      color.ts              # hexOpacityToCss()
      transform.ts          # matrixToCss(), isIdentityMatrix()

  intengration/             # Integration tests — typo intentional, don't rename
    integration.test.ts
    mount.ts                # browser-side DOM mount + screenshot prep
    utils.ts                # import.meta.glob loader for fixture JSON
    preview.mts             # opens a fixture in the browser (pnpm preview <name>)
    *.json                  # fixture: raw Penpot page
    *.expected.html         # fixture: current expected HTML fragment (used by preview)
    __screenshots__/        # visual-regression baselines (committed)
```

## Output rule: inline styles only

All styling is emitted as inline `style=` attributes.

- `decl.<prop>(value)` (in `decl.ts`) returns a single `prop: value;` string. **Every** CSS declaration the converter emits goes through this registry — visual / layout / shape modules build their composite output by calling it instead of writing template literals. Adding a new property means extending `decl` and using it from the relevant module; consumers (MCP, html-to-penpot's tailwind mapper, future codegen) introspect `decl` / `SUPPORTED_PROPS` to know what CSS the converter ever produces.
- `mergeStyles(...parts)` joins CSS declaration strings. It splits each part by `;`, merges multiple `box-shadow` values into one comma-separated declaration, and merges multiple `transform` values with spaces.
- `px(value)` formats a number as `"120px"`.

## ConverterContext flags

| Flag                      | Meaning                                                                                                                                                                                                                   |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `_parentIsLayout`         | Parent is flex/grid; child emits `width/height: 100%` (or injected px via `_parentLayoutItemStyles`)                                                                                                                      |
| `_parentLayoutItemStyles` | Layout-item / grid-cell styles merged onto the child directly (replaces the old wrapper div)                                                                                                                              |
| `_parentIsLayoutAutoW/H`  | Child emits explicit `width/height: Npx` instead of 100% (auto sizing, absolute items)                                                                                                                                    |
| `_forceRelative`          | Emit `position: relative` (grid children, export root)                                                                                                                                                                    |
| `_isCanvasTopLevel`       | Direct child of root frame; use `translate()` for position                                                                                                                                                                |
| `_isChildOfRoot`          | Enables `position: fixed` for `fixedScroll` shapes                                                                                                                                                                        |
| `_offsetX/_offsetY`       | Parent's page-absolute position for computing relative top/left                                                                                                                                                           |
| `_pageBackground`         | Background color for root frame                                                                                                                                                                                           |
| `_fontCollector`          | Map populated by text renderers                                                                                                                                                                                           |
| `tokens`                  | `Map<tokenName, cssColor>` for design token → CSS var substitution                                                                                                                                                        |
| `format`                  | When `false`, skip `oxfmt` formatting (required in the browser)                                                                                                                                                           |
| `compact`                 | Code export only (`shapeToCode` sets it): see "Code export" below                                                                                                                                                         |
| `renderer`                | `wasm` (default) or `svg`: angled linear gradients drawn as that Penpot renderer draws them (`gradientInPixels`; SVG reads the handles in the unit box). The MCP passes the user's editor renderer; its SVG export, `svg` |

## Shape positioning (`resolvePositionOutput` in `visual/position.ts`)

Priority (highest first):

1. `_parentIsLayout` → `width: 100%; height: 100%;` (autoW/autoH replace a dim with `Npx`; a dim is omitted if `_parentLayoutItemStyles` already declares it)
2. `_forceRelative` → `position: relative; width: Npx; height: Npx;`
3. `_isCanvasTopLevel` → `position: absolute; top: 0; left: 0; … transform: translate(x,y);`
4. default → `position: absolute; left: Npx; top: Npx; width: Npx; height: Npx;`

When `_parentLayoutItemStyles` is set (flex/grid child), the result above is `mergeStyles`'d with it so layout-item sizing/margin/align-self/z-index/grid-cell placement lands on the child's own div.

Read a shape's position and size through `shapeBox` (`utils/geometry.ts`), never `shape.x ?? 0`. Penpot sends path and bool shapes with `x`/`y`/`width`/`height` set to `null` and their geometry in `selrect`; reading the nulls as 0 placed a full-size path at minus its page position (`left: -9810px`), which also blew up screenshot bounds.

## Frame rendering (`shapes/frame.ts`)

- **Root frame** (`parentId === id`): `position: relative; width; height`. Never rendered directly.
- **Flex frame**: `display: flex` + direction/align/justify/gap/padding. Layout-item styles (`flex: 1` / `width: Npx` / margin / align-self / z-index / absolute) are passed to each child via `_parentLayoutItemStyles` and merged onto the child's own div.
- **Grid frame**: `display: grid` + `grid-template-columns/rows` + gap/padding. `grid-row-start` / `grid-column-start` are passed via `_parentLayoutItemStyles` and merged onto the child's own div.
- **Plain frame**: children rendered with absolute positioning offset by frame's `x/y`.
- `clipContent !== false` → `overflow: hidden`.

## Flex child ordering

Penpot stores flex children in Z-order (back-to-front). For `row` and `column` directions the array is reversed before rendering. For `row-reverse` and `column-reverse` the array is used as-is (Penpot already stores them in visual order), and the CSS `flex-direction` emitted is `row` / `column` (not `-reverse`).

## Flex / grid child sizing pattern

Layout-item / grid-cell styles (sizing, margin, `align-self`, `z-index`, `grid-row/column-start`, `layoutItemAbsolute`) are merged directly onto the child's own `data-id` div via `ctx._parentLayoutItemStyles`. No wrapper div is emitted.

```html
<div data-id="…" data-type="frame" style="width: 240px; height: 50px; display: flex; …">…</div>
```

`resolvePositionOutput` reads `_parentLayoutItemStyles` and skips emitting its own `width: 100%` / `height: 100%` when the layout-item styles already declare `width:` / `height:`. For `layoutItemAbsolute` items, `layoutItemSizingStyle` is skipped entirely and the child emits its own explicit px via the `autoW`/`autoH` path.

`_parentLayoutItemStyles` must be cleared (`undefined`) in every context that is NOT a flex/grid child — plain frame children, group children — to prevent inheritance.

## Stroke alignment

| Alignment          | CSS output                     |
| ------------------ | ------------------------------ |
| `inner` / `center` | `border: Npx solid color;`     |
| `outer`            | `box-shadow: 0 0 0 Npx color;` |

## Circle / ellipse

Always `border-radius: 50%;` regardless of whether width equals height.

## Design tokens

1. Call `extractTokens(objects)` to build a `Map<tokenName, cssColor>`.
2. Pass the map as `ctx.tokens`.
3. Visual functions (`fillsToOutput`, `solidStrokeToStyle`, `textLeafColorStyle`) emit `var(--token-name, <fallback>)` when a token name is provided.
4. `tokensToCss(tokens)` generates the `:root { … }` block for the page `<style>` tag.

**When adding a new renderer**, forward `shape.appliedTokens?.fill` to `fillsToOutput` and `shape.appliedTokens?.strokeColor` to stroke functions.

## Adding a new shape type

1. Create `shapes/<type>.ts` exporting `render<Type>(shape, ctx): string`.
2. Add `case '<type>':` in `shapes/dispatch.ts`.
3. Add `shapes/<type>.test.ts`.

## Adding a new CSS property

1. Add an entry in `decl.ts` with a typed value parameter. Use `Length` / `Box4` for length-shaped domains; raw `string` for values whose shape is too open to enumerate (gradients, transforms, font-family).
2. Use `decl.<newProp>(...)` from the relevant visual / layout / shape module instead of writing a template literal.
3. Cover the new entry in `decl.test.ts`.
4. `SUPPORTED_PROPS` updates automatically.

## Code export (`shape-code.ts`, `ctx.compact`)

`shapeToCode` / `pageToCode` (MCP `get_html`, viewer export) render with `compact: true` and then prune declarations. Everything here is pixel-equivalent; read-mode HTML and the editable markup (page-coordinate paths, a layer per element) are unchanged.

- **Icons**: a board / group whose visible content is only vectors (paths, bools, circles, rects, through paint-less nested groups/boards) is ONE `<svg viewBox="0 0 w h" fill="none">` in its own coordinates (`shapes/vector-svg.ts`). Anything it can't draw exactly (masks, shadow/blur/blend on a vector, image fills, marker caps, dashes, rotated rects/circles, token-coloured rects/circles, a clipping nested board its content overflows, a container with its own paint or layout, a semantic tag override) falls back to the per-layer render. A group's own fill / stroke / transform don't count (Penpot draws none of them; its children's paths already carry the rotation). Not exact, as in read mode: a path's `inner` / `outer` stroke is drawn centred (rects and circles honour it).
- **Stacked fills**: several fills are one layered `background-image` (an extra solid fill is `linear-gradient(c, c)`) in the stored order: Penpot paints the last fill first, so `fills[0]` is on top, as the first CSS layer is (`shapes/fills.cljs`; html-to-penpot and the markup patch read it back the same way).
- **Masks**: a masked group (`maskedGroup`) is always a `div` (never merged into one svg) with `overflow: hidden` in its mask's box (Penpot gives the group the mask's geometry, rotation included; children are laid out in the group's unrotated frame), plus a `clip-path` of the mask's outline in that frame when it is not a plain rectangle: `inset(0 round …)` for a rounded rect, `ellipse` for an ellipse (rotated with the group, so not rotated twice), `path()` for paths and bools of an unrotated group, `polygon` for a rotated rect / ellipse in an unrotated group; a mask with no visible paint hides everything (`inset(50%)`). The mask itself (first child) keeps its element with `visibility: hidden`, as Penpot only uses it as an alpha mask. Partial alpha (translucent, gradient, image, text masks) is not reproduced; a rotated group's path mask clips to its box.
- **Paths / bools**: `viewBox="0 0 w h"`, data shifted into the box and rounded to 2 decimals (`compactPathD`, `svgNum`); no `xmlns`, no `overflow` attribute (the inline style wins), no transparent stroke, no `stroke-width="1"`; `width` / `height` attributes only when the style doesn't already fix both in px (or the svg is a flex item that may shrink). An svg-drawn group the icon merge refuses (e.g. masked) still gets box-relative rounded numbers.
- **Straight paths** (`utils/path-box.ts` `pathSvgBox`, both modes): a horizontal / vertical line has a selrect 0.01 across, and Chromium paints nothing in a sub-pixel svg viewport, so its svg box grows on that axis. Outside a layout (or absolute) by 16px a side, shifted back. An in-flow flex / grid item (`ctx._layoutFlowItem`) is placed by its CSS box, so the box grows into its layout margins (what html-to-penpot's `keepSvgBox` stored for the svg's viewport around the line: an imported `<svg height="2">` divider reads back as that 80×2 svg, margin 0), or by 16px with the margins reduced by as much (negative) when they leave it under 1px; `frame.ts` prints the item's sizing and margins from that box (`layoutItemOfPath`), so the margin box is the layer's and the viewBox maps 1:1. Re-importing it gives the same margins; the markup patch adds the same room back to a `margin` written on it (`map.ts` `mapMargin`).
- **Text**: a `<span>` keeps only the declarations its `<p>` doesn't already give it. The code export also drops `font-weight: 400` (unless a tag rule made an ancestor a heading or a button) and the size of an auto-width text placed by its top left corner, and writes a text of one paragraph without spans as one `<p>` (`joinTextBoxes`; with CSS classes only when no other text shares the paragraph's style, which is then one rule for all). None of it moves a pixel: a text in a layout keeps its stored size, a pixel or two off the browser's.
- **JSX**: svg presentation attributes in React spelling (`strokeWidth`, `fillRule`, …).
- **Declarations** (`pruneDeclarations`, both stylings): initial / no-op values dropped (`border-radius: 0`, zero gaps, `flex-direction: row`, `flex-wrap: nowrap`, `opacity: 1`, `justify-content: flex-start` on flex, zero padding/margin on tags without UA padding/margin, `text-transform: none` on the text `<p>`, `text-transform: unset` anywhere, `column-gap` on a non-wrapping flex column / `row-gap` on a non-wrapping row), `0px` → `0`, px to ≤ 2 decimals (exponent noise like `3.19e-7px` → `0`), 4-value boxes collapsed. Tailwind uses `left-0` / `p-0` … for zeros and drops the space after commas (`rgba(71,97,142,0.05)`).

Design-system passes (`code-export.ts`, run on the compact HTML before classes / Tailwind; layers known by `data-id`):

- **Tokens**: every applied token the style shows (radius, padding, margin, gap, sizes, opacity, stroke width, shadow, text font props, typography) becomes `var(--token, value)`. `settleVars` then gives each var one `:root` value: the token's resolved value (`library.tokens`, from penpot-edit `resolveTokens`), else the value most layers store (commented as such). A layer whose stored value differs (a stale token, an override) gets its literal back, so the code draws what each layer stores and `:root` never states a wrong token value; when no layer stores the resolved value there is no var at all. A bare `var(--x)` (a colour token the page map has no value for) is in `:root` at its resolved value, else as a comment.
- **Library** (`ShapeCodeOptions.library`: colours, typographies, components of the file + its linked libraries, loaded by the MCP): a `fillColorRefId` / `strokeColorRefId` colour is `var(--color-<name>, value)` (names unique across the library and the token vars: `-2`, `-3`…); a `typographyRefId` text (or a typography token) is one `typo-<name>` class defined from the library typography / resolved token itself, applied only to a text whose font declarations all match it (defaults such as `letter-spacing: 0` / `text-transform: none` count); any other text keeps its own declarations.
- **Components**: copies get `data-component` (+ `data-variant`), mains `data-main`; kept by `stripDataAttrs`; `components` summarises them (name, variant, count, main id; the layer name when the library is not loaded).
- **Sizing**: in a flex parent, fill on the main axis is `flex: 1` + `min-<dim>: 0` (no length), across `align-self: stretch` (no length) when the parent's cross size is definite; hug drops the length only when the stored size equals the content's (`canHug`: flex, no wrap, no border, no fill / rotated children). Texts keep px (a font fallback changes their hug size).
- **Icons**: a one-colour svg paints `currentColor` (colour on the svg's `color`); identical svgs (≥ 80 chars, no ids) used twice or more are defined once: HTML `<symbol>` + `<use>`, JSX a component.
- `sizeByShapeId` (`code-sizes.ts` `partSizes`): each layer's own export read off this one build: its markup at its indent (oxfmt's 100-column wrapping modelled), the class rules, `:root` vars, `typo-*` classes and repeated icons its subtree uses (each once; an icon it draws once is in place, not a `<symbol>`), the component definitions its uses need (each once), and the reset. Within 0.83–1.11 of the real part export on five real pages; the MCP `get_html` outline bounds it and measures what the bounds leave open. `ShapeCodeOptions.formatWithin`: code longer than that even unformatted is left unformatted (`formatted: false`; oxfmt is about half a large page's build and only adds characters, 1.03–1.35× on real pages), for the MCP when the answer is an outline anyway.
- **Component references** (`ShapeCodeOptions.components: 'reference'`, `component-refs.ts`, after the icon dedupe): a component drawn twice or more (copies grouped by `componentId`; the main too when it is in the code) is one definition and every copy a use. The template is the main when drawn, else the most common copy shape; each copy is matched to it layer by layer (same kinds in place, else by layer name). What differs is a prop: a text's content (`data-text`, default the value most copies have), a layer the copy hides (`data-show`: missing, or kept `hidden` as Penpot does and drawn `display: none`; the template is the copy hiding the fewest), a layer's own declarations (`data-style-prop`: inline style; when every copy sets the same properties the most common values stay on the definition), anything else (other tag / attributes, a swapped nested copy or icon) a slot (`data-slot`, the copy's own markup in `<template data-p="…">`); declarations every copy shares stay on the definition, a copy's own root declarations become the use's class. Declarations are pruned with their whole context first (`pruneDeclarations`). A group is referenced only when the definition + uses are under 90% of the copies inline, as the code writes them (CSS: a style costs a class name plus its rule shared by the elements that have it; Tailwind its utilities). Innermost first: a definition holds uses of nested ones. HTML keeps the marks (`expandComponentRefs` expands them, `data-define` / `data-use` / `data-p-*` survive `stripDataAttrs`). Marks, `data-p-*` attributes and slot fillings all name a prop in kebab case (`data-style-prop="badge-style"`, `data-p-badge-style`, `data-p="search-icon"`). A prop is named after its layer; a name taken is qualified by the layers above it (`cardTitle`) before it is numbered; a variant property's name is never another prop's; a JS reserved word takes the kind's suffix (`newText`, `defaultValue`, `classSlot`). JSX (`componentsToJsx`) writes `function Card({ className = "", title = "…", showBadge = true, badgeStyle = {}, icon = <Icon /> })` (every prop has a default, so strict TSX infers none as required; a slot's default is its drawing and `icon={null}` empties it) and `<Card title="…" />`, a variant set one component dispatching on its properties with the most used variant as the explicit default (`function Status({ state = "Active", ...props })`). The JSX compiles (esbuild, in the tests) and type-checks as strict TSX with React's types (0 errors on Dashboard / Vela / SnowUI); repeated icons are `function Name({ className = "", ...props })` for the same reason. `componentDefs` and `ComponentUse.definedAs` / `props` index them. Parity: the screenshot suite draws `nav-sidebar` expanded against its baseline; on the live Dashboard / Vela / Nocturne / SnowUI pages every element's box and computed style match inline in css, jsx (rendered by React) and Tailwind (compiled).
- **Reset**: the CSS output starts with `*, *::before, *::after { box-sizing: border-box }` and `p { margin: 0 }` (the code assumes both; Tailwind's preflight sets them).
- **Class names** (`stylesToCssClasses`): the layer's slug, suffixed `-2`, `-3`… against every class already taken (emitted rules, `typo-*` and other design classes), so a suffixed name is never another layer's slug.
- **Colour tokens on strokes / text runs** (`colorTokenVar`, read mode too): the var only while the stored colour is the page token map's value at full opacity (as fills); else the stored colour. A token the map lacks keeps the stored colour as its fallback.
- **Var names**: `cssVarIdent` escapes what a CSS name cannot hold (`$` → `\$`); the code-export parsers read escapes. Tailwind arbitrary values escape a real `_` as `\_` (v3 and v4 read `_` as a space).
- **Tailwind theme utilities** (with `library`, as the MCP builds it): a whole value that is a design var of a Tailwind v4 theme namespace the design block defines is that theme's utility (`var(--color-accent, …)` → `bg-accent` / `text-accent` / `border-accent` / `outline-` / `fill-` / `stroke-`, `var(--radius-card, …)` → `rounded-card`), and the design block puts those vars in `@theme` (the rest stay in `:root`): the names `get_page_tokens({format:'tailwind'})` exports. Without `library` (the viewer's export, which shows no design block) the vars stay.
- **Tailwind + `var()`**: utilities Tailwind types by the value's look (`text-`, `bg-`, `font-`, `shadow-`, border / outline / stroke / fill colours) take the arbitrary-property form with a var (`[font-size:var(--x,14px)]`), else `text-[var(…)]` would be read as a colour.
- **JSX icon names**: `pascal(layer name)` (accented letters as their base letter: `Botón` → `Boton`), `Icon` when the name has no letters or digits (`✕`, `→`); `<Name>Icon` when it is a component of the code (`data-component`) or a React / global name (`React`, `Image`…); made unique (`Icon2`).

`text-align: left` stays: a host ancestor (or a `button` / heading tag rule) may centre text, and the converted fragment must not inherit it. Paint-less rects are kept on purpose: a transparent rect named `close-btn` is a hit area the developer needs to see (inside an icon they disappear with the merge).

The screenshot suite renders every fixture a second time this way (`code-export output matches the read-mode baselines`) against the same baselines. The code cases run the design-system passes too (`codeExportInline`, library built from the fixture's refs, every text joined as for Tailwind). `nav-sidebar` (component copies, library colours / typographies, a repeated icon, fill / hug) exercises every pass. Only `icon-header` has its own `icon-header-code` baseline: read mode gives each path its own `<svg>` at a fractional offset, which Chrome snaps to a whole pixel, while the icon's single svg keeps the half pixel (as Penpot's render does).

## Integration tests (visual regression)

Tests run in Vitest browser mode (Playwright + Chromium) and compare screenshots. The live `convertShape()` output is mounted via `intengration/mount.ts`, which injects tokens, loads Google Fonts, waits for `document.fonts.ready` and images, then shifts the content to origin so root-frame fixtures render fully in view. They run only in the pinned Playwright image (`pnpm test:screenshots` at the root), since text falls back to host fonts.

- Workflow for adding a test and regenerating baselines: see [`README.md`](README.md#integration-tests-visual-regression).
- `oxfmt` is imported dynamically in `converter/index.ts` because it uses `createRequire`, which would break the browser bundle. Integration tests pass `format: false` in the context.

## Debugging a real shape from the cache

When a user reports a bug on a specific `file-id` / `shape-id`, use `scripts/inspect-shape.mts` instead of writing a throwaway script. It prints the parent chain (with layout / sizing / `layoutItemAbsolute` flags highlighted), the shape data, and optionally the rendered HTML.

```bash
pnpm exec tsx scripts/inspect-shape.mts --file-id <uuid> --shape-id <uuid> [--page-id <uuid>] [--html]
```

Cache paths follow the CLI convention `cache/<file-id>-<page-id>.json` (the CLI at `penpot-to-html.ts` writes them via `cachePath(fileId, pageId)`). The script auto-detects the page file when `--page-id` is omitted. If the cache is missing, fetch it first with `pnpm penpot-to-html --file-id <uuid> --page-id <uuid> --cache`.

If you need something the script doesn't cover, extend it rather than creating a new ad-hoc tmp file — future debugging sessions should reuse the same entry point.
