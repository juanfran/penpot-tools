/** TypeScript types for the Penpot API v2.14 */

// ============================================================
// Branded Primitive Types
// ============================================================

declare const _uuid: unique symbol;
declare const _hexColor: unique symbol;
declare const _instant: unique symbol;
declare const _tokenName: unique symbol;

/** UUID string */
export type Uuid = string & { readonly [_uuid]: never };

/** Hex color string, e.g. "#ff0000" */
export type HexColor = string & { readonly [_hexColor]: never };

/** ISO-8601 date-time string */
export type Instant = string & { readonly [_instant]: never };

/** Design token name, matches pattern: ^[a-zA-Z0-9_-][a-zA-Z0-9$_-]*(\.[a-zA-Z0-9$_-]+)*$ */
export type TokenName = string & { readonly [_tokenName]: never };

// ============================================================
// Geometry
// ============================================================

export interface GeomRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GeomPoint {
  x: number;
  y: number;
}

/** Affine 2D transformation matrix — CSS matrix(a, b, c, d, e, f) */
export interface GeomMatrix {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

// ============================================================
// Plugin Data
// ============================================================

/** Arbitrary key-value data indexed by plugin namespace */
export type PluginsData = Record<string, Record<string, string>>;

// ============================================================
// Colors & Gradients
// ============================================================

export interface GradientStop {
  color: HexColor;
  opacity: number;
  offset: number;
}

export interface Gradient {
  type: 'radial' | 'linear';
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  width: number;
  /** At least one stop required */
  stops: [GradientStop, ...GradientStop[]];
}

/** Reference to an image used as a color fill/stroke */
export interface ImageColor {
  width: number;
  height: number;
  /** MIME type */
  mtype: string;
  id: Uuid;
  name?: string;
  keepAspectRatio?: boolean;
}

export interface GridColor {
  color: HexColor;
  opacity: number;
}

/** Resolved color used for shadows and similar plain-color slots */
export interface PlainColor {
  color: HexColor;
  opacity?: number;
  /** Library color reference ID */
  refId?: Uuid;
  /** Library file reference */
  refFile?: Uuid;
}

// ============================================================
// Library Color
// ============================================================

export interface LibraryColor {
  id: Uuid;
  name: string;
  path?: string;
  opacity?: number;
  modifiedAt?: Instant;
  pluginData?: PluginsData;
  color?: HexColor;
  gradient?: Gradient;
  image?: ImageColor;
}

// ============================================================
// Fills
// ============================================================

export interface Fill {
  fillColorRefFile?: Uuid;
  fillColorRefId?: Uuid;
  fillOpacity?: number;
  fillColor?: HexColor;
  fillColorGradient?: Gradient;
  fillImage?: ImageColor;
}

// ============================================================
// Strokes
// ============================================================

export type StrokeStyle = 'solid' | 'mixed' | 'dashed' | 'dotted';
export type StrokeAlignment = 'center' | 'inner' | 'outer';
export type StrokeCap =
  | null
  | 'line-arrow'
  | 'diamond-marker'
  | 'round'
  | 'triangle-arrow'
  | 'square'
  | 'circle-marker'
  | 'square-marker';

export interface Stroke {
  strokeColorRefFile?: Uuid;
  strokeColorRefId?: Uuid;
  strokeOpacity?: number;
  strokeStyle?: StrokeStyle;
  strokeWidth?: number;
  /** Penpot ≥ 2.19 `stroke-per-side`: one width per side (`strokeWidth` = the top one). */
  strokeWidthTop?: number;
  strokeWidthRight?: number;
  strokeWidthBottom?: number;
  strokeWidthLeft?: number;
  strokeAlignment?: StrokeAlignment;
  strokeCapStart?: StrokeCap;
  strokeCapEnd?: StrokeCap;
  strokeColor?: HexColor;
  strokeColorGradient?: Gradient;
  strokeImage?: ImageColor;
}

// ============================================================
// Shadow & Blur
// ============================================================

export type ShadowStyle = 'drop-shadow' | 'inner-shadow';

export interface Shadow {
  id: Uuid | null;
  style: ShadowStyle;
  offsetX: number;
  offsetY: number;
  blur: number;
  spread: number;
  hidden: boolean;
  color: PlainColor;
}

export interface Blur {
  id?: Uuid;
  type: string;
  expand?: number;
  value?: number;
  hidden: boolean;
}

// ============================================================
// Exports
// ============================================================

export type ExportFormat = 'png' | 'pdf' | 'webp' | 'svg' | 'jpeg';

export interface ShapeExport {
  type: ExportFormat;
  scale: number;
  suffix: string;
}

// ============================================================
// Blend Mode
// ============================================================

export type BlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'lighten'
  | 'color-dodge'
  | 'color-burn'
  | 'hard-light'
  | 'soft-light'
  | 'difference'
  | 'exclusion'
  | 'hue'
  | 'saturation'
  | 'color'
  | 'luminosity';

// ============================================================
// Grids
// ============================================================

export type ColumnGridAlignment = 'center' | 'right' | 'stretch' | 'left';

export interface ColumnGridParams {
  color: GridColor;
  type?: ColumnGridAlignment;
  size?: number | null;
  margin?: number | null;
  itemLength?: number | null;
  gutter?: number | null;
}

export interface ColumnGridAttrs {
  type: 'column';
  display: boolean;
  params: ColumnGridParams;
}

export interface RowGridAttrs {
  type: 'row';
  display: boolean;
  params: ColumnGridParams;
}

export interface SquareGridParams {
  size?: number | null;
  color: GridColor;
}

export interface SquareGridAttrs {
  type: 'square';
  display: boolean;
  params: SquareGridParams;
}

export type Grid = ColumnGridAttrs | RowGridAttrs | SquareGridAttrs;

// ============================================================
// Interactions
// ============================================================

export type EventType =
  | 'click'
  | 'mouse-press'
  | 'mouse-over'
  | 'mouse-enter'
  | 'mouse-leave'
  | 'after-delay';

interface BaseInteraction {
  eventType: EventType;
  delay?: number;
}

export interface NavigateInteraction extends BaseInteraction {
  actionType: 'navigate';
  destination?: Uuid | null;
  preserveScrollPosition?: boolean;
  animation?: InteractionAnimation | null;
}

export interface OpenOverlayInteraction extends BaseInteraction {
  actionType: 'open-overlay';
  destination?: Uuid | null;
  overlayPos?: GeomPoint;
  overlayPosType?: string;
  animation?: InteractionAnimation | null;
}

export interface CloseOverlayInteraction extends BaseInteraction {
  actionType: 'close-overlay';
  destination?: Uuid | null;
  animation?: InteractionAnimation | null;
}

export interface ToggleOverlayInteraction extends BaseInteraction {
  actionType: 'toggle-overlay';
  destination?: Uuid | null;
  overlayPos?: GeomPoint;
  overlayPosType?: string;
  animation?: InteractionAnimation | null;
}

export interface PrevScreenInteraction extends BaseInteraction {
  actionType: 'prev-screen';
  animation?: InteractionAnimation | null;
}

export interface OpenUrlInteraction extends BaseInteraction {
  actionType: 'open-url';
  url: string;
}

export type Interaction =
  | NavigateInteraction
  | OpenOverlayInteraction
  | CloseOverlayInteraction
  | ToggleOverlayInteraction
  | PrevScreenInteraction
  | OpenUrlInteraction;

export interface InteractionAnimation {
  type: 'dissolve' | 'slide' | 'push';
  duration?: number;
  easing?: string;
  direction?: string;
}

// ============================================================
// Layout — Item Properties (child within a layout container)
// ============================================================

export type LayoutItemSizing = 'fill' | 'fix' | 'auto';
export type LayoutItemAlignSelf = 'start' | 'center' | 'end' | 'stretch';
export type LayoutItemMarginType = 'simple' | 'multiple';

export interface LayoutItemMargin {
  m1: number;
  m2: number;
  m3: number;
  m4: number;
}

// ============================================================
// Layout — Flex Container Properties
// ============================================================

export type FlexDirection = 'row' | 'column' | 'row-reverse' | 'column-reverse';
export type FlexAlign =
  | 'start'
  | 'center'
  | 'end'
  | 'stretch'
  | 'space-between'
  | 'space-around'
  | 'space-evenly';
export type FlexWrap = 'wrap' | 'no-wrap' | 'nowrap';
export type LayoutPaddingType = 'simple' | 'multiple';
export type LayoutType = 'flex' | 'grid';

export interface LayoutPadding {
  p1: number;
  p2: number;
  p3: number;
  p4: number;
}

// ============================================================
// Layout — Grid Container & Cell
// ============================================================

export type GridTrackType = 'fixed' | 'percent' | 'flex' | 'auto';

export interface GridTrack {
  type: GridTrackType;
  value?: number;
}

export type GridCellPosition = 'manual' | 'area' | 'auto';
export type GridCellAlign = 'start' | 'center' | 'end' | 'stretch' | 'auto';

export interface GridCell {
  id: Uuid;
  areaName?: string;
  row: number;
  rowSpan: number;
  column: number;
  columnSpan: number;
  position?: GridCellPosition;
  alignSelf?: GridCellAlign;
  justifySelf?: GridCellAlign;
  shapes: Uuid[];
}

// ============================================================
// Design Tokens — Applied Names
// ============================================================

export interface DimensionsTokenAttrs {
  /** Border radius top-left */
  r1?: TokenName;
  /** Border radius top-right */
  r2?: TokenName;
  /** Border radius bottom-right */
  r3?: TokenName;
  /** Border radius bottom-left */
  r4?: TokenName;
  fill?: TokenName;
  strokeColor?: TokenName;
  shadow?: TokenName;
  width?: TokenName;
  height?: TokenName;
  layoutItemMinW?: TokenName;
  layoutItemMaxW?: TokenName;
  layoutItemMinH?: TokenName;
  layoutItemMaxH?: TokenName;
  rowGap?: TokenName;
  columnGap?: TokenName;
  p1?: TokenName;
  p2?: TokenName;
  p3?: TokenName;
  p4?: TokenName;
  m1?: TokenName;
  m2?: TokenName;
  m3?: TokenName;
  m4?: TokenName;
  rotation?: TokenName;
  lineHeight?: TokenName;
  fontSize?: TokenName;
  letterSpacing?: TokenName;
  fontFamily?: TokenName;
  textCase?: TokenName;
  textDecoration?: TokenName;
  strokeWidth?: TokenName;
  strokeWidthTop?: TokenName;
  strokeWidthRight?: TokenName;
  strokeWidthBottom?: TokenName;
  strokeWidthLeft?: TokenName;
  fontWeight?: TokenName;
  typography?: TokenName;
  opacity?: TokenName;
  x?: TokenName;
  y?: TokenName;
}

// ============================================================
// Shape Common Properties
// ============================================================

export type ShapeType =
  | 'path'
  | 'group'
  | 'frame'
  | 'circle'
  | 'svg-raw'
  | 'image'
  | 'bool'
  | 'rect'
  | 'text';

export type ConstraintsH = 'scale' | 'center' | 'right' | 'leftright' | 'left';
export type ConstraintsV = 'bottom' | 'scale' | 'top' | 'center' | 'topbottom';
export type GrowType = 'auto-height' | 'fixed' | 'auto-width';
export type BoolType = 'exclude' | 'intersection' | 'difference' | 'union';

/** Properties that all shapes may carry, regardless of type */
export interface ShapeCommon {
  id: Uuid;
  name: string;
  type: ShapeType;
  selrect: GeomRect;
  points: GeomPoint[];
  transform: GeomMatrix;
  transformInverse: GeomMatrix;
  parentId: Uuid;
  frameId: Uuid;

  // Position & size (required by most shape types)
  x?: number;
  y?: number;
  width?: number;
  height?: number;

  // Styling
  fills?: Fill[] | null;
  strokes?: Stroke[];
  shadow?: Shadow[];
  blur?: Blur;
  /** Since Penpot 2.19; before, a `blur` of type `background-blur`. */
  backgroundBlur?: Blur;
  blendMode?: BlendMode;
  opacity?: number;
  exports?: ShapeExport[];

  // Geometry
  proportion?: number;
  proportionLock?: boolean;
  constraintsH?: ConstraintsH;
  constraintsV?: ConstraintsV;
  fixedScroll?: boolean;
  rotation?: number;
  /** Mirrored on the horizontal / vertical axis. Already baked into `transform`. */
  flipX?: boolean;
  flipY?: boolean;

  // Corner radii (rect, frame)
  r1?: number;
  r2?: number;
  r3?: number;
  r4?: number;

  // State
  blocked?: boolean;
  collapsed?: boolean;
  locked?: boolean;
  hidden?: boolean;
  maskedGroup?: boolean;

  // Component linkage
  pageId?: Uuid;
  componentId?: Uuid;
  componentFile?: Uuid;
  componentRoot?: boolean;
  mainInstance?: boolean;
  remoteSynced?: boolean;
  shapeRef?: Uuid;
  touched?: string[] | null;

  // Layout item (when inside a flex/grid container)
  layoutItemMarginType?: LayoutItemMarginType;
  layoutItemMargin?: LayoutItemMargin;
  layoutItemMaxH?: number;
  layoutItemMinH?: number;
  layoutItemMaxW?: number;
  layoutItemMinW?: number;
  layoutItemHSizing?: LayoutItemSizing;
  layoutItemVSizing?: LayoutItemSizing;
  layoutItemAlignSelf?: LayoutItemAlignSelf;
  layoutItemAbsolute?: boolean;
  layoutItemZIndex?: number;

  // Variant info
  variantId?: Uuid;
  variantName?: string;
  variantError?: string;
  isVariantContainer?: boolean;

  // Applied design tokens
  appliedTokens?: DimensionsTokenAttrs;

  /** Presentation attributes of an imported SVG. */
  svgAttrs?: { fillRule?: string; clipRule?: string };

  // Plugin data
  pluginData?: PluginsData;

  // Interactions
  interactions?: Interaction[];

  // Guides / grid overlay
  grids?: Grid[];
}

// ============================================================
// Path Shape
// ============================================================

/** One path command, the form `update-file` accepts and local replicas hold. */
export interface PathContentSegment {
  command: 'move-to' | 'line-to' | 'curve-to' | 'close-path';
  params?: { x?: number; y?: number; c1x?: number; c1y?: number; c2x?: number; c2y?: number };
}

/**
 * Path content: Penpot's read API sends an SVG-like string (`M10.0,10.0L…`);
 * locally built content (engine replica, changes) is a segment array. Read it
 * with `pathContentToD`.
 */
export type PathContent = string | readonly PathContentSegment[];

export interface PathShape extends ShapeCommon {
  type: 'path';
  /** SVG path data string */
  content: PathContent;
}

// ============================================================
// Group Shape
// ============================================================

export interface GroupShape extends ShapeCommon {
  type: 'group';
  x: number;
  y: number;
  width: number;
  height: number;
  /** Ordered list of child shape IDs */
  shapes: Uuid[];
}

// ============================================================
// Frame Shape  (also used as component / artboard)
// ============================================================

export interface FrameShape extends ShapeCommon {
  type: 'frame';
  x: number;
  y: number;
  width: number;
  height: number;
  /** Ordered list of direct child shape IDs */
  shapes: Uuid[];

  // ── Flex layout ────────────────────────────────────────────
  /** The layout as Penpot stores it. */
  layout?: LayoutType;
  layoutType?: LayoutType;
  layoutFlexDir?: FlexDirection;
  layoutAlignContent?: FlexAlign;
  layoutAlignItems?: FlexAlign;
  layoutJustifyContent?: FlexAlign;
  layoutJustifyItems?: FlexAlign;
  layoutWrapType?: FlexWrap;
  layoutPaddingType?: LayoutPaddingType;
  layoutPadding?: LayoutPadding;
  layoutRowGap?: number;
  layoutColumnGap?: number;

  // ── Grid layout ────────────────────────────────────────────
  layoutGridRows?: GridTrack[];
  layoutGridColumns?: GridTrack[];
  layoutGridCells?: Record<string, GridCell>;

  // ── Frame-specific flags ───────────────────────────────────
  hideFillOnExport?: boolean;
  showContent?: boolean;
  hideInViewer?: boolean;
  clipContent?: boolean;
}

// ============================================================
// Circle (Ellipse) Shape
// ============================================================

export interface CircleShape extends ShapeCommon {
  type: 'circle';
  x: number;
  y: number;
  width: number;
  height: number;
}

// ============================================================
// SVG-Raw Shape
// ============================================================

export interface SvgRawContentNode {
  tag: string;
  attrs?: Record<string, string | number>;
  content?: Array<SvgRawContentNode | string>;
}

export interface SvgRawShape extends ShapeCommon {
  type: 'svg-raw';
  /**
   * SVG content. May be a raw markup string, or Penpot's parsed SVG tree node
   * (`{ tag, attrs, content }`) — the form delivered by `get-page`.
   */
  content: string | SvgRawContentNode;
}

// ============================================================
// Image Shape
// ============================================================

export interface ImageShape extends ShapeCommon {
  type: 'image';
  metadata: ImageColor;
  x: number;
  y: number;
  width: number;
  height: number;
}

// ============================================================
// Boolean Shape  (union / subtract / intersect / exclude)
// ============================================================

export interface BoolShape extends ShapeCommon {
  type: 'bool';
  boolType: BoolType;
  /** Child shape IDs that form the operands */
  shapes: Uuid[];
  /** Resulting flattened path (string or segments, see {@link PathContent}) */
  content: PathContent;
}

// ============================================================
// Rect Shape
// ============================================================

export interface RectShape extends ShapeCommon {
  type: 'rect';
  x: number;
  y: number;
  width: number;
  height: number;
}

// ============================================================
// Text Shape
// ============================================================

export interface TextInlineStyle {
  fontId?: string;
  fontFamily?: string;
  fontSize?: string;
  fontStyle?: string;
  fontWeight?: string;
  lineHeight?: string;
  letterSpacing?: string;
  direction?: string;
  textDecoration?: string;
  textTransform?: string;
  textAlign?: string;
  typographyRefId?: Uuid | null;
  typographyRefFile?: Uuid | null;
}

/** Leaf text node (actual characters) */
export interface TextLeaf extends TextInlineStyle {
  text: string;
  key?: string;
  fills?: Fill[] | null;
}

/** A single paragraph */
export interface ParagraphNode extends TextInlineStyle {
  type: 'paragraph';
  key?: string;
  textDirection?: string;
  /** Penpot ≥ 2.21: a list item, its bullet hanging before the text box. Absent = none. */
  listStyleType?: 'none' | 'disc';
  fills?: Fill[] | null;
  children: [TextLeaf, ...TextLeaf[]];
}

/** A set of paragraphs */
export interface ParagraphSetNode {
  type: 'paragraph-set';
  key?: string;
  children: [ParagraphNode, ...ParagraphNode[]];
}

/** Root of the rich-text tree */
export interface TextContent {
  type: 'root';
  key?: string;
  verticalAlign?: 'top' | 'center' | 'bottom';
  children: [ParagraphSetNode, ...ParagraphSetNode[]];
}

/** Per-glyph position data (used for rendering / hit-testing) */
export interface TextPositionData extends TextInlineStyle {
  x: number;
  y: number;
  width: number;
  height: number;
  fills?: Fill[];
  rtl?: boolean;
  text?: string;
}

export interface TextShape extends ShapeCommon {
  type: 'text';
  content: TextContent | null;
  positionData?: TextPositionData[] | null;
  growType?: GrowType;
}

// ============================================================
// Shape Union
// ============================================================

export type Shape =
  | PathShape
  | GroupShape
  | FrameShape
  | CircleShape
  | SvgRawShape
  | ImageShape
  | BoolShape
  | RectShape
  | TextShape;

// ============================================================
// Page
// ============================================================

export interface PageOptions {
  background?: HexColor;
  savedVersion?: number;
  /** Ruler guides */
  guides?: PageGuide[];
}

export interface PageGuide {
  id: Uuid;
  position: number;
  type: 'horizontal' | 'vertical';
  frameId?: Uuid | null;
}

export interface Page {
  id: Uuid;
  name: string;
  /** All shapes keyed by their UUID */
  objects: Record<string, Shape>;
  options?: PageOptions;
}

// ============================================================
// Typography
// ============================================================

export interface Typography {
  id: Uuid;
  name: string;
  fontId: string;
  fontFamily: string;
  fontVariantId: string;
  fontSize: string;
  fontWeight: string;
  fontStyle: string;
  lineHeight: string;
  letterSpacing: string;
  textTransform: string;
  modifiedAt?: Instant;
  path?: string | null;
  pluginData?: PluginsData;
}

// ============================================================
// Component
// ============================================================

export interface Component {
  id: Uuid;
  name: string;
  path?: string;
  mainInstancePage?: Uuid | null;
  mainInstanceId?: Uuid | null;
  annotation?: string | null;
  deleted?: boolean;
  pluginData?: PluginsData;
}

// ============================================================
// File Media Object
// ============================================================

export interface FileMedia {
  id: Uuid;
  createdAt?: Instant;
  deletedAt?: Instant | null;
  name: string;
  width: number;
  height: number;
  mtype: string;
  mediaId: Uuid;
  fileId: Uuid;
}

// ============================================================
// File Data  (content returned by get-file)
// ============================================================

export interface FileData {
  pages: Uuid[];
  pagesIndex: Record<string, Page>;
  components?: Record<string, Component>;
  colors?: Record<string, LibraryColor>;
  typographies?: Record<string, Typography>;
  media?: Record<string, FileMedia>;
  /** Design tokens library (opaque — structure is internal) */
  tokensLib?: unknown | null;
}

// ============================================================
// Comment Thread & Comment
// ============================================================

/**
 * Shape returned by the `get-comment-threads` RPC (JSON, camelCased). A thread
 * is pinned to a canvas point — Penpot does NOT link it to a layer; `frameId`
 * is the board under the pin at creation time and is often the root
 * (`00000000-…`). `content` is the first comment's text.
 */
export interface CommentThread {
  id: Uuid;
  fileId: Uuid;
  pageId: Uuid;
  pageName?: string;
  fileName?: string;
  projectId?: Uuid;
  teamId?: Uuid;
  seqn: number;
  position: GeomPoint;
  frameId?: Uuid | null;
  createdAt: Instant;
  modifiedAt: Instant;
  isResolved: boolean;
  ownerId: Uuid;
  ownerFullname?: string;
  ownerEmail?: string;
  ownerPhotoId?: Uuid | null;
  content: string;
  countComments: number;
  countUnreadComments?: number;
  /** Profile ids mentioned in the thread. */
  mentions?: Uuid[];
  participants?: unknown;
}

/** Shape returned by the `get-comments` RPC (one entry per comment in a thread). */
export interface Comment {
  id: Uuid;
  threadId: Uuid;
  fileId?: Uuid;
  ownerId: Uuid;
  ownerFullname?: string;
  ownerEmail?: string;
  ownerPhotoId?: Uuid | null;
  createdAt: Instant;
  modifiedAt: Instant;
  /** Mentions are encoded inline as `@[Full Name](profile-uuid)`. */
  content: string;
  mentions?: Uuid[];
}
