import type { GeomMatrix, ShapeCommon, Uuid } from '../penpot.types';
import type { GradientRenderer } from './utils/gradient-space';

/** Information about a font used in the converted output */
export interface FontInfo {
  fontId?: string;
  fontFamily: string;
  fontWeight?: string | number;
  fontStyle?: string;
}

/** Result of a convert operation */
export interface ConvertResult {
  html: string;
  fonts: FontInfo[];
}

export interface ParentTransform {
  matrix: GeomMatrix;
  cx: number;
  cy: number;
}

export interface ConverterContext {
  /** Returns a URL or data-URI for a Penpot image asset by its ID */
  resolveImageUrl(id: Uuid): string;
  /** Optional prefix for image URLs */
  baseUrl?: string;
  /** @internal When true, shape renderers skip absolute positioning (parent is flex/grid) */
  _parentIsLayout?: boolean;
  /** @internal When true alongside _parentIsLayout, the child must emit its own explicit width instead of w-full (auto h-sizing) */
  _parentIsLayoutAutoW?: boolean;
  /** @internal When true alongside _parentIsLayout, the child must emit its own explicit height instead of h-full (auto v-sizing) */
  _parentIsLayoutAutoH?: boolean;
  /** @internal Layout-item / grid-cell styles to merge onto the child (in place of a wrapper div) */
  _parentLayoutItemStyles?: string;
  /**
   * @internal The shape is an in-flow item of a flex / grid board: its CSS box
   * is its layout box (a straight path grows into its margins: `utils/path-box.ts`).
   */
  _layoutFlowItem?: boolean;
  /** @internal Page background color applied to the root frame */
  _pageBackground?: string;
  /** @internal When true, the shape uses relative positioning instead of absolute */
  _forceRelative?: boolean;
  /** @internal When true, shapes with fixedScroll use `fixed` positioning instead of `absolute` */
  _isChildOfRoot?: boolean;
  /** @internal Page-absolute X offset of the nearest positioned ancestor (for relative positioning) */
  _offsetX?: number;
  /** @internal Page-absolute Y offset of the nearest positioned ancestor (for relative positioning) */
  _offsetY?: number;
  /**
   * @internal World transform of the container the shape is rendered in
   * (`transform` about its selrect centre), set when that container emits
   * its own CSS transform. Children then emit their transform relative to it
   * and place their box in its unrotated frame (see `visual/position.ts`).
   */
  _parentTransform?: ParentTransform;
  /** @internal When true, the shape is a direct child of the root canvas frame and must use translate-based positioning */
  _isCanvasTopLevel?: boolean;
  /** @internal Collects font info during rendering; populated by text renderers */
  _fontCollector?: Map<string, FontInfo>;
  /** Design token map (tokenName → cssColor). Used to emit `var(--token)` instead of raw hex values. */
  tokens?: Map<string, string>;
  /**
   * Returns the HTML tag to use as the wrapper for a frame / rect / text shape.
   * Default behaviour (when omitted or returning `undefined`) is `'div'`.
   * Lets callers override semantics — e.g. a downstream tool resolves
   * "shape X is a button" rules and returns `'button'` for that shape.
   */
  tagOverride?: (shape: ShapeCommon) => string | undefined;
  /**
   * Read-mode HTML only: also emit `flex-wrap: wrap` when the stored child
   * positions of a `nowrap` flex frame span several rows/columns (see
   * `frameWillWrap`). Off by default so the editable markup states exactly
   * what is stored.
   */
  inferWrapFromPositions?: boolean;
  /**
   * Draw a group holding only paths/circles as one `<svg>` (default true).
   * The editable markup sets false: every layer keeps its own element and
   * `data-id`, so a path can be edited in place.
   */
  svgGroups?: boolean;
  /**
   * Code-export output (`shapeToCode` / `pageToCode` set it): vectors drawn
   * in their own box (`viewBox="0 0 w h"`, path data shifted and rounded to
   * 2 decimals), a board/group holding only vectors as ONE `<svg>` (see
   * `shapes/vector-svg.ts`), text spans carrying only what differs from
   * their paragraph. Pixel-equivalent; off by default because the editable
   * markup keeps every layer as its own element with page coordinates.
   */
  compact?: boolean;
  /**
   * The Penpot renderer the user's editor runs (default `wasm`). Angled
   * linear gradients on non-square layers are drawn differently by the two
   * (`utils/gradient-space.ts`); the CSS shows what that renderer draws.
   */
  renderer?: GradientRenderer;
  /** When true (default), format the output HTML with oxfmt */
  format?: boolean;
}
