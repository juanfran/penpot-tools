import type { Shape, Uuid } from '@penpot-tools/converter/types';
import type { Change } from '@penpot-tools/penpot-model';
import type { FontCatalog } from '@penpot-tools/penpot-text';
import type { TokenCatalog } from './tokens/link';
import type { TypographyCatalog } from './build/typography';

export type { CatalogToken, TokenCatalog } from './tokens/link';

/**
 * Subset of CSSStyleDeclaration that the builder reads. The headless walker
 * picks these explicitly so the over-the-wire payload is bounded — `getComputedStyle`
 * returns hundreds of properties most of which we never touch.
 */
export interface PickedComputedStyle {
  display: string;
  position: string;
  transform: string;
  opacity: string;
  mixBlendMode: string;
  filter: string;
  backgroundColor: string;
  backgroundImage: string;
  borderTopWidth: string;
  borderRightWidth: string;
  borderBottomWidth: string;
  borderLeftWidth: string;
  borderTopColor: string;
  borderTopStyle: string;
  borderTopLeftRadius: string;
  borderTopRightRadius: string;
  borderBottomRightRadius: string;
  borderBottomLeftRadius: string;
  boxShadow: string;
  flexDirection: string;
  justifyContent: string;
  alignItems: string;
  rowGap: string;
  columnGap: string;
  paddingTop: string;
  paddingRight: string;
  paddingBottom: string;
  paddingLeft: string;
  gridTemplateColumns: string;
  gridTemplateRows: string;
  gridRowStart: string;
  gridColumnStart: string;
  /**
   * `grid-auto-flow` (`row` / `column` / `row dense` / `column dense`). The
   * spec default is `row`. We need this because `getComputedStyle` returns
   * `'auto'` for `grid-row-start` / `grid-column-start` of auto-placed grid
   * items — never the resolved cell — so the build step computes placement
   * itself by walking children in DOM order with this flow direction.
   */
  gridAutoFlow: string;
  fontFamily: string;
  fontSize: string;
  fontWeight: string;
  fontStyle: string;
  lineHeight: string;
  letterSpacing: string;
  color: string;
  textAlign: string;
  /**
   * `text-transform` (uppercase / lowercase / capitalize / none). The browser
   * applies the transform AT RENDER TIME — `Element.textContent` always
   * returns the authored characters. We read this so the build step can
   * pre-apply the transform to the stored text (Penpot's read converter
   * doesn't honour `textTransform` either).
   */
  textTransform: string;
  flexGrow: string;
  flexShrink: string;
  flexBasis: string;
  width: string;
  height: string;

  // ── Added for the write engine. Optional so hand-built fixtures stay small;
  //    the walker always fills them. ──────────────────────────────────────
  backdropFilter?: string;
  visibility?: string;
  whiteSpace?: string;
  overflowX?: string;
  overflowY?: string;
  textDecorationLine?: string;
  textOverflow?: string;
  textShadow?: string;
  direction?: string;
  verticalAlign?: string;
  flexWrap?: string;
  alignContent?: string;
  alignSelf?: string;
  justifyItems?: string;
  justifySelf?: string;
  gridRowEnd?: string;
  gridColumnEnd?: string;
  /** CSS `order` (grid / flex item order). */
  order?: string;
  gridTemplateAreas?: string;
  gridAutoRows?: string;
  gridAutoColumns?: string;
  zIndex?: string;
  minWidth?: string;
  maxWidth?: string;
  minHeight?: string;
  maxHeight?: string;
  marginTop?: string;
  marginRight?: string;
  marginBottom?: string;
  marginLeft?: string;
  objectFit?: string;
  objectPosition?: string;
  backgroundSize?: string;
  backgroundPosition?: string;
  backgroundRepeat?: string;
  backgroundClip?: string;
  borderRightColor?: string;
  borderBottomColor?: string;
  borderLeftColor?: string;
  borderRightStyle?: string;
  borderBottomStyle?: string;
  borderLeftStyle?: string;
  outlineWidth?: string;
  outlineStyle?: string;
  outlineColor?: string;
  outlineOffset?: string;
  clipPath?: string;
  maskImage?: string;
  boxSizing?: string;
}

/** One styled run of a text element (an inline `<span>`, `<b>`, `<a>`… or a bare text node). */
export interface TextRunStyle {
  fontFamily: string;
  fontSize: string;
  fontWeight: string;
  fontStyle: string;
  color: string;
  letterSpacing: string;
  textTransform: string;
  /** Union of `text-decoration-line` from the run's element up to the text root. */
  textDecoration: string;
  /** Background of an inline ancestor below the text root (not representable). */
  inlineBackground?: string;
  /** `vertical-align` of an inline ancestor (`sub` / `super` are not representable). */
  inlineVerticalAlign?: string;
}

export interface TextRun {
  /** `'\n'` alone is a paragraph break (`<br>` or a paragraph boundary). */
  text: string;
  style: TextRunStyle;
  /**
   * `style` attributes of the elements between the text root and the run
   * (a merged `<p>`, an inline `<span>`…), outermost first; only their
   * `var()` tokens are read (`tokens/apply.ts`).
   */
  inlineStyles?: string[];
  /**
   * The same elements with their matched `<style>` rules too (only when a
   * rule of the page uses `var()`): `rules` are the rules' declarations in
   * cascade order (lowest first), `inline` the `style` attribute.
   */
  tokenSources?: TokenStyleSource[];
}

/** An element's declarations that can carry tokens: matched rules (cascade order) + inline style. */
export interface TokenStyleSource {
  inline: string;
  rules?: string[];
}

/** Affine matrix, CSS order: x' = a·x + c·y + e, y' = b·x + d·y + f. */
export interface CssMatrix {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export type SemanticTag =
  | 'div'
  | 'span'
  | 'header'
  | 'footer'
  | 'main'
  | 'section'
  | 'article'
  | 'aside'
  | 'nav'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'h4'
  | 'h5'
  | 'h6'
  | 'p'
  | 'a'
  | 'button'
  | 'label'
  | 'input'
  | 'img'
  | 'svg'
  | 'ul'
  | 'ol'
  | 'li'
  | 'form'
  | string;

export interface MeasuredRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Snapshot of a single DOM element collected by the in-page walker. Each node
 * carries enough information for the builder to emit a Penpot Shape without
 * re-querying the DOM.
 */
export interface MeasuredNode {
  /** Index in the document-order pre-order walk; used as primary key. */
  index: number;
  parentIndex: number | null;
  childIndices: number[];

  semanticTag: SemanticTag;
  /**
   * Layout (border) box with every CSS transform disabled, shifted so the
   * content's top-left sits at (0, 0). Transforms are in `transform` and are
   * applied on top of this box by the builder (penpot-geom).
   */
  rect: MeasuredRect;
  /**
   * The element's own CSS transform (`translate` · `rotate` · `scale` ·
   * `transform`), absent when it has none. Applied around `transformOrigin`.
   */
  transform?: CssMatrix;
  /** `transform-origin` in px relative to the border box's top-left. */
  transformOrigin?: { x: number; y: number };
  /** True when the element had a 3D transform (only its 2D part is kept). */
  transform3d?: boolean;
  /**
   * Authored (specified) values for the properties whose computed value hides
   * intent (width/height/min/max, grid templates, line-height…): inline style
   * wins over the best-matching stylesheet rule. Only set keys are present;
   * the walker always fills it (absent only in hand-built fixtures).
   */
  authored?: Record<string, string>;
  /**
   * Untransformed dimensions (`offsetWidth`/`offsetHeight`). When the element
   * has a CSS `transform`, `rect` is the axis-aligned bounding box of the
   * rendered (rotated/scaled) shape — `offsetWidth/Height` give the element's
   * natural size before the transform was applied.
   */
  offsetWidth: number;
  offsetHeight: number;
  computedStyle: PickedComputedStyle;

  /**
   * Text of a text element (only text, `<br>` and inline elements inside, or
   * paragraphs collapsed into one text). `\n` separates paragraphs.
   */
  textContent?: string;
  /** Styled runs of `textContent` (absent in hand-built fixtures: the element style applies). */
  textRuns?: TextRun[];
  /** Number of line boxes Chromium laid the text out in. */
  textLines?: number;
  /** Width of the widest line box (the text's natural width when it does not wrap). */
  textWidth?: number;
  /**
   * Line box height (px) Chromium used for each paragraph, set only when the
   * text's computed `line-height` is `normal` (it has no number of its own).
   */
  textLineHeights?: number[];

  /**
   * `position: absolute | fixed` only: `index` of the element Chromium placed
   * it against (its containing block), `null` for the import's top level (the
   * page, or the board imported into). Absent otherwise.
   */
  containingIndex?: number | null;

  /** `data-*` attributes preserved verbatim. */
  dataAttrs: Record<string, string>;

  /** Name sources for layers without `data-name`: `id`, `aria-label`, first class. */
  nameHints?: { id?: string; ariaLabel?: string; className?: string };

  /**
   * Raw `style` attribute string (verbatim, before browser resolution). Used to
   * detect `var(--token-name, fallback)` references — these are erased in the
   * computed style after the browser resolves them, so we have to scan the
   * authored values to surface token applications.
   */
  inlineStyle?: string;

  /**
   * Declarations (`cssText`) of the `<style>` rules matching the element, in
   * cascade order (specificity, then source order; lowest first). Present
   * only when some rule of the page uses `var()`: their tokens are linked
   * like inline ones (`tokens/apply.ts`; inline wins per property).
   */
  ruleStyles?: string[];

  /** Legacy: the `data-penpot-id` attribute (only honoured with `preserveIds`). */
  preserveId?: string;

  /** Image source for `<img>` elements. */
  imageSrc?: string;
  /** Penpot media id from `data-penpot-media-id` (uploaded via upload_media). */
  imageMediaId?: string;
  /** Optional MIME hint from `data-penpot-media-type`. */
  imageMediaType?: string;
  imageNaturalWidth?: number;
  imageNaturalHeight?: number;

  /** Inline `<svg>` outer HTML, preserved as-is for svg-raw shapes. */
  svgOuter?: string;

  /**
   * Vertical alignment override for the text content tree.
   *
   * Set by `chip-split` when the synthesized text child sits inside a flex
   * parent that uses `align-items: center / flex-end` (or `justify-content`
   * with `flex-direction: column`). CSS `text-align` only covers the
   * horizontal axis; vertical centring inside a fixed-size text shape needs
   * Penpot's `TextContent.verticalAlign`. Without this, an icon-button glyph
   * sits at the top-left of its 44×44 frame instead of the centre.
   */
  textVerticalAlign?: 'top' | 'center' | 'bottom';

  /**
   * Marker for the text child synthesized by `splitChipPatterns`. The
   * synthesized child fills the parent chip's inner content box, so its
   * height is naturally a multiple of the line-height (44px avatar → 44px
   * text shape, well above the wrap threshold). Without this marker the
   * tight-flex detector would warn on every chip / pill / avatar.
   */
  _chipSplitChild?: boolean;

  /**
   * Element child indices from `#penpot-inner` down to this element (the
   * walker fills it; `:nth-child` path for the second, text-fitting pass).
   */
  domPath?: number[];

  /**
   * Set by `build/box-layout.ts` on a padded box with a single child that is
   * stored as a flex board reproducing the CSS box (its `computedStyle` then
   * reads as that flex container). `hugH`/`hugV`: the box takes its content
   * size on that axis (Penpot "fit content").
   */
  boxLayout?: { hugH: boolean; hugV: boolean };

  /**
   * Where a synthesized chip text sits inside its board's content box, per
   * axis (0 start, 0.5 centre, 1 end): after penpot-text sizes it, the text
   * is placed there, as the board's flex layout would.
   */
  textAnchor?: { x: number; y: number; box: MeasuredRect };

  /** Grow type decided by the first pass (text fitting); not authored (`data-grow-type` is). */
  pinnedGrowType?: 'auto-width' | 'auto-height' | 'fixed';
}

/** A page object as `get-file` returns it; only what placement needs. */
export interface ExistingObject {
  id: Uuid;
  type?: string;
  parentId?: Uuid;
  frameId?: Uuid;
  selrect?: { x: number; y: number; width: number; height: number };
  points?: ReadonlyArray<{ x: number; y: number }>;
  x?: number | null;
  y?: number | null;
  width?: number | null;
  height?: number | null;
  shapes?: Uuid[];
}

/**
 * Context for `htmlToChanges` / `buildShapesFromHtml`. `pageId` is the only
 * field a caller normally has to set.
 */
export interface BuildContext {
  pageId: Uuid;
  /** Parent under which the new top-level shape(s) are attached. Defaults to the page root. */
  parentId?: Uuid;
  /**
   * `frameId` of the new top-level shape(s): the nearest board containing
   * `parentId`. Defaults to `parentId` (right when the parent is a board or
   * the page root; pass it when the parent is a group).
   */
  frameId?: Uuid;
  /**
   * Position of the root(s) in the parent's `shapes`. Omitted (default) =
   * appended, i.e. painted ON TOP of every existing sibling.
   */
  index?: number;
  /** Name applied to the top-level board created by `create_design_from_html`. */
  rootName?: string;
  /**
   * Page-absolute position of the content's top-left corner. When omitted,
   * the board goes to a free spot to the right of `existingObjects` (see
   * `placeFreeSpot`), or (0, 0) when they are not given.
   */
  rootPosition?: { x: number; y: number };
  /**
   * Page box of the board without layout the top-level elements become
   * children of (markup import into a plain board). When one of them is
   * positioned (`position:absolute|fixed`, offset `relative`, or `left`/`top`
   * on a static one: measured as absolute, warned), the content keeps its CSS
   * coordinates in that box (`left`/`top`/`right`/`bottom`/`%` against it)
   * instead of going to `rootPosition`.
   *
   * `layout` (a flex / grid board): the elements are its layout items, so a
   * static one keeps its place in the flow (`left`/`top` are not read); only
   * absolute / fixed ones count as positioned, and they are placed in the
   * board's padding box (CSS's containing block), the in-flow ones measured
   * in its content box (`padding`).
   */
  cssParent?: {
    x: number;
    y: number;
    width: number;
    height: number;
    layout?: 'flex' | 'grid';
    /** A flex board's direction is a row (its items are not stretched across its width). */
    row?: boolean;
    padding?: { top: number; right: number; bottom: number; left: number };
  };
  /**
   * Objects of the target page (`page.objects`). Used to place the new board
   * where it neither covers nor is covered by existing content.
   */
  existingObjects?: Record<string, ExistingObject>;
  /**
   * `auto` (default): one top-level element becomes the root itself,
   * several get a synthetic "New design" board. `never`: every top-level
   * element is a root of its own (what the markup `patch` engine wants).
   */
  wrap?: 'auto' | 'never';
  /**
   * How the top-level elements are laid out (the markup import sets it; default
   * the CSS block flow of the measuring viewport):
   * - `page` (implies `wrap: 'never'`): top-level artboards (an authored
   *   width, `data-viewport`, a component, inline-level, a picture, a lone
   *   text) are roots of their own, hugging their content, side by side
   *   100px apart, top-aligned, from `rootPosition` (else the free spot right
   *   of `existingObjects`); `left` / `top` (not both 0) place one at those
   *   page coordinates. The others flow as one document: ONE page board,
   *   the document's own `<body>` (`rootName`, else `<body data-name>`,
   *   else `Page`) holding them, as wide as the page: `maxWidth`, else
   *   `<body data-viewport>`, else 1440; `vh` is a screen's height.
   *   A document of a single element is that element at the page width.
   *   `measure/tops.ts` has the details.
   * - `hug`: in-flow top-level elements are measured in the board imported
   *   into (`cssParent`'s content width; else the viewport): artboards hug
   *   their content, flowing blocks take the width in a plain board or flex
   *   column.
   */
  topLevel?: 'page' | 'hug';
  /**
   * The file's images by media id (size and type): a CSS
   * `background-image: url(penpot-media:<id>)` of one of them becomes an
   * image fill.
   */
  media?: Readonly<Record<string, MediaSize>>;
  /**
   * Use `data-id="<uuid>"` (or legacy `data-penpot-id`) as the shape id.
   * Malformed or duplicated ids get a fresh id and a warning.
   */
  preserveIds?: boolean;
  /**
   * Penpot instance (e.g. `http://localhost:3450`). When set: the HTML is
   * measured with the instance's own font files, and every text gets
   * `positionData` and its auto-grow size from penpot-text's measurer, so
   * texts are complete without anyone opening the file.
   */
  penpotBaseUrl?: string;
  /** Token for team (custom) fonts served under `/assets`. */
  penpotToken?: string;
  /** Font catalog (default: Penpot builtin + Google fonts; add team fonts with `catalogWithTeamFonts`). */
  fontCatalog?: FontCatalog;
  /** Which Penpot renderer text measurement agrees with. Default `wasm`. */
  textRenderer?: 'wasm' | 'svg';
  /**
   * The renderer the user's editor runs, for what its two renderers draw
   * differently: an angled `linear-gradient` on a non-square box is stored
   * for it (converter `gradient-space.ts`). Default `textRenderer`, else `wasm`.
   */
  renderer?: 'wasm' | 'svg';
  /** Optional :root { ... } CSS injected before measuring (token resolution). */
  tokensCss?: string;
  /**
   * The target file's tokens. With it, `var(--x)` links only to a token whose
   * CSS name (dots as dashes) is `x` and whose type fits the attribute;
   * anything else is used by value with a warning. Without it, `x` itself is
   * the token name (no check).
   */
  tokens?: TokenCatalog;
  /**
   * The target file's library typographies. With it, `data-typography="<path /
   * name>"` (or `id:<uuid>`) lays the element out with that typography and
   * links its texts to it (`typographyRefId`); unknown names are warned.
   */
  typographies?: TypographyCatalog;
  /** Optional @font-face CSS injected before measuring. */
  fontsCss?: string;
  /**
   * When `fontsCss` is omitted and there is no `penpotBaseUrl`, scan the HTML
   * for `font-family` declarations and auto-fetch matching `@font-face` rules
   * from Google Fonts. Default true. `false` keeps measurement offline.
   */
  autoLoadFonts?: boolean;
  /** Background of the headless document; only matters for measuring. */
  background?: string;
  /**
   * Width of the headless viewport (default 2400): what a top-level block
   * without a width takes (warned), and the shrink-to-fit / `%` / `vw` limit.
   */
  maxWidth?: number;
  maxHeight?: number;
}

/** What `buildShapesFromHtml` returns: shapes, no changes. */
export interface BuiltShapes {
  /** Every shape, parents before children (document order). */
  shapes: Shape[];
  /** Top-level shapes (children of `ctx.parentId`), in paint order (last = on top). */
  rootIds: Uuid[];
  /** The single root (`rootIds[0]`); kept for `wrap: 'auto'` callers. */
  rootShapeId: Uuid;
  /** Resolved name of the root: caller's `rootName` > top element's `data-name` > `New design`. */
  rootShapeName: string;
  /** Walker node index → shape id (the element's own shape). */
  nodeToShape: Map<number, Uuid>;
  /** Shape id → walker node index of the element it came from (absent for synthetic shapes). */
  shapeToNode: Map<Uuid, number>;
  warnings: string[];
  /** The walker output the shapes were built from (indices match `nodeToShape`). */
  measured: MeasuredNode[];
  /** Distinct token names referenced via `var(--...)`. */
  referencedTokens: string[];
  /** Group shapes (send them in a `reg-objects` so Penpot recomputes their bounds). */
  groupIds: Uuid[];
}

export interface ChangeBundle {
  /** Penpot file changes to send to update-file. */
  changes: Change[];
  /** Top-level shape created (board/frame). */
  rootShapeId: Uuid;
  /** All top-level shapes created (one unless `wrap: 'never'`). */
  rootIds: Uuid[];
  /**
   * Resolved name applied to the root shape: caller's `rootName` if provided,
   * otherwise the top element's `data-name`, otherwise a sensible default.
   */
  rootShapeName: string;
  /** Every shape created by this bundle, in document order. */
  createdShapeIds: Uuid[];
  /** The shapes behind the `add-obj` changes. */
  shapes: Shape[];
  /** Warnings about CSS we couldn't translate (LLM should fix). */
  warnings: string[];
  /** Distinct token names referenced via `var(--...)`. */
  referencedTokens: string[];
}

export type CreatedShape = Shape;

/** An uploaded image's size and type (`BuildContext.media`). */
export interface MediaSize {
  width: number;
  height: number;
  mtype: string;
}
