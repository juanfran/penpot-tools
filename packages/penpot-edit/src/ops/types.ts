import type { GridCellPlace } from './tree.ts';
/**
 * Input of `planEdit`: a batch of structural and property edits on one page.
 * See README.md next to this file for the semantics of each op.
 */
import type { FontCatalog } from '@penpot-tools/penpot-text';
import type { Selector } from '../find/selector.ts';
import type { ReplicaFile, Uuid } from '../types.ts';
import type { ExportInput, InteractionInput } from './prototype.ts';

/**
 * Which shapes an op applies to: `ids` (one or many) or a `selector`
 * (evaluated on the page as the previous ops left it). An id may also be
 * `$N` (every shape created by op #N of the batch, 0-based) or `$N.k`
 * (the k-th one).
 */
export interface Target {
  ids?: Uuid | string | Array<Uuid | string>;
  selector?: Selector;
}

/** Fixed point of a resize, in the shape's own (rotated) axes. */
export type Anchor =
  | 'top-left'
  | 'top'
  | 'top-right'
  | 'left'
  | 'center'
  | 'right'
  | 'bottom-left'
  | 'bottom'
  | 'bottom-right';

/** Penpot's align buttons (`align.cljc`): several layers to their bounds, one to its parent. */
export interface AlignOp extends Target {
  op: 'align';
  to: 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom';
}

/** Penpot's distribute (`distribute-space`): equal space between 3+ layers. */
export interface DistributeOp extends Target {
  op: 'distribute';
  axis: 'horizontal' | 'vertical';
}

export interface MoveOp extends Target {
  op: 'move';
  /** Relative move. */
  dx?: number;
  dy?: number;
  /** Absolute position of the selrect's top-left (either or both). */
  x?: number;
  y?: number;
  /** Frame of reference for `x`/`y`: the parent board (default, like Penpot's X/Y fields) or the page. */
  relativeTo?: 'parent' | 'page';
}

export interface ResizeOp extends Target {
  op: 'resize';
  width?: number;
  height?: number;
  /** Default `top-left` (Penpot's measures panel). */
  anchor?: Anchor;
  /** Keep the aspect ratio when only one of width/height is given (default: the shape's `proportionLock`). */
  keepAspect?: boolean;
  /**
   * Scale the content (Penpot's K resize): the whole subtree scales
   * proportionally, constraints ignored, stroke widths, radii, shadows,
   * font sizes, gaps and paddings with it. Default false (children follow
   * their constraints).
   */
  scale?: boolean;
}

export interface RotateOp extends Target {
  op: 'rotate';
  /** Rotate by this many degrees (clockwise). */
  by?: number;
  /** Rotate to this absolute angle. */
  to?: number;
}

/**
 * Penpot's flip (Shift+H / Shift+V): the targets mirrored together across
 * the centre of the box around them, children with them. `horizontal`
 * mirrors left↔right (toggles `flipX`), `vertical` top↔bottom (`flipY`).
 */
export interface FlipOp extends Target {
  op: 'flip';
  axis: 'horizontal' | 'vertical';
}

/** Where a shape lands in its parent's layer list. */
export interface Placement {
  /**
   * Position among the parent's children: 0 = backmost (bottom of the layer
   * panel), larger = in front; negative counts from the front (-1 = topmost).
   * In a flex parent it is the visual order instead: 0 = first item of the
   * row/column, -1 = last (default: last).
   */
  index?: number;
  /** Right above (in front of) this sibling; in a flex parent, right before it. */
  above?: Uuid | string;
  /** Right below (behind) this sibling; in a flex parent, right after it. */
  below?: Uuid | string;
  /**
   * In a grid parent: the cell, 1-based `{row, column, rowSpan?, columnSpan?}`
   * (the spanned cells must be free) or `{area}` (default: the next free cell).
   */
  cell?: GridCellPlace;
}

export interface ReparentOp extends Target, Placement {
  op: 'reparent';
  /** New parent: a board, group or the page root (`root`). */
  parent: Uuid | string | 'root';
  /** Place at this position relative to the new parent (default: keep where it is on the page). */
  x?: number;
  y?: number;
}

export interface ReorderOp extends Target, Placement {
  op: 'reorder';
  to?: 'front' | 'back' | 'forward' | 'backward';
}

export interface DeleteOp extends Target {
  op: 'delete';
  /** Also delete main component instances (their components are soft-deleted, restorable). */
  force?: boolean;
}

/** `index` / `above` / `below` / `cell`: where the (first) copy goes; default right after the original. */
export interface DuplicateOp extends Target, Placement {
  op: 'duplicate';
  /** Offset of each copy from the previous one. Default: boards at the root level go 50px to the right of the original (Penpot), everything else stays in place. */
  dx?: number;
  dy?: number;
  /** Place of the first copy, as in `move`; further copies step by the same distance. */
  x?: number;
  y?: number;
  relativeTo?: 'parent' | 'page';
  /** Same place as the original (overrides the default board offset). */
  inPlace?: boolean;
  /** How many copies (default 1). */
  count?: number;
  /** Name template for the copies: `{name}`, `{index}` (1..count). Default: same name. */
  name?: string;
}

export interface RenameOp extends Target {
  op: 'rename';
  /**
   * New name or template: `{name}` current name, `{text}` text content (of
   * the shape, or of its first text descendant), `{index}` 1-based position
   * among the op's targets (layer-panel order), `{type}`.
   */
  name: string;
}

export interface FlagOp extends Target {
  op: 'hide' | 'show' | 'lock' | 'unlock';
}

export interface GroupOp extends Target {
  op: 'group';
  name?: string;
}

export interface UngroupOp extends Target {
  op: 'ungroup';
}

export interface WrapInBoardOp extends Target {
  op: 'wrap-in-board';
  name?: string;
  /** Turn the new board into a flex/grid container (props as in `set`). */
  layout?: 'flex' | 'grid';
  props?: SetProps;
}

/**
 * Boolean of the targets: several siblings → a new bool around them (back
 * to front = bottom first); one group → it becomes a bool; one bool → its
 * type changes.
 */
export interface BooleanOp extends Target {
  op: 'boolean';
  type: 'union' | 'difference' | 'intersection' | 'exclude';
  /** Name of a new bool (default the type: `Union`, `Difference`…). */
  name?: string;
}

/** Mask: one group → masked (its bottom layer is the mask); several siblings → grouped and masked by the bottom one. */
export interface MaskOp extends Target {
  op: 'mask';
  /** Name of the new group (default `Mask`). */
  name?: string;
}

export interface UnmaskOp extends Target {
  op: 'unmask';
}

/** Booleans, rectangles and ellipses → paths with the same outline; rotated paths get the rotation baked in. */
export interface FlattenOp extends Target {
  op: 'flatten';
}

/** Append an interaction to each target (fields: {@link InteractionInput}). */
export interface AddInteractionOp extends Target, InteractionInput {
  op: 'add-interaction';
}

/** Change fields of the interaction at `index` (0 = first) of each target. */
export interface UpdateInteractionOp extends Target, InteractionInput {
  op: 'update-interaction';
  index: number;
}

/** Remove the interaction at `index`, the ones leading to `destination`, or (neither) all. */
export interface RemoveInteractionOp extends Target {
  op: 'remove-interaction';
  index?: number;
  destination?: Uuid | string;
}

/** A prototype flow starting at each target board (default name `Flow N`). */
export interface AddFlowOp extends Target {
  op: 'add-flow';
  name?: string;
}

/** Rename / remove the flow that starts at the target board. */
export interface RenameFlowOp extends Target {
  op: 'rename-flow';
  name: string;
}

export interface RemoveFlowOp extends Target {
  op: 'remove-flow';
}

/** Add an export preset first in each target's list (as the editor's "+"). */
export interface AddExportOp extends Target, ExportInput {
  op: 'add-export';
}

/** Remove the export preset at `index`, or (no index) all of them. */
export interface RemoveExportOp extends Target {
  op: 'remove-export';
  index?: number;
}

/**
 * Typed subset of shape attributes `set` accepts. Values are validated with
 * penpot-model's shape schemas; the CSS names `set-aliases.ts` maps (padding,
 * gap, border-radius, background…) are translated, other keys rejected.
 */
export interface SetProps {
  name?: string;
  hidden?: boolean;
  blocked?: boolean;
  fills?: unknown[];
  strokes?: unknown[];
  /** A colour: recolours the strokes it has (none: one of 1px inside; a group: those inside). `1px solid #ddd` is a `border`. */
  stroke?: string | null;
  /** Penpot `shadow` (alias `shadows`). */
  shadow?: unknown;
  shadows?: unknown[];
  /** px, `"blur(8px)"` or Penpot's `{type, value}`; `null` removes it. */
  blur?: unknown;
  backgroundBlur?: unknown;
  opacity?: number;
  blendMode?: string;
  /** px, as the `resize` op. */
  width?: number | string;
  height?: number | string;
  /** All four corners, or [top-left, top-right, bottom-right, bottom-left]. */
  radius?: number | [number, number, number, number];
  r1?: number;
  r2?: number;
  r3?: number;
  r4?: number;
  constraintsH?: string;
  constraintsV?: string;
  /** Penpot's "Fix when scrolling": stays put while its board scrolls in view mode. */
  fixedScroll?: boolean;
  /** Replace a text's content, keeping the style of its first run. `\n` starts a paragraph. */
  text?: string;
  /** A text's colour (its fill). */
  color?: string;
  // text style, written into every paragraph and run of a text's content
  /** Family name or Penpot font id (`Inter`, `gfont-inter`); the variant closest to the weight/style. */
  fontFamily?: string;
  fontSize?: number | string;
  /** 100…900, `normal` or `bold`. */
  fontWeight?: number | string;
  fontStyle?: 'normal' | 'italic';
  /** Multiplier of the font size (Penpot's line height). */
  lineHeight?: number | string;
  /** px. */
  letterSpacing?: number | string;
  textTransform?: 'none' | 'uppercase' | 'lowercase' | 'capitalize';
  textDecoration?: 'none' | 'underline' | 'line-through';
  textAlign?: 'left' | 'center' | 'right' | 'justify';
  textDirection?: 'ltr' | 'rtl';
  /** A bullet on every paragraph (Penpot ≥ 2.21). */
  listStyleType?: 'none' | 'disc';
  verticalAlign?: 'top' | 'center' | 'bottom';
  /** Texts: how the box follows the content. */
  growType?: 'auto-width' | 'auto-height' | 'fixed';
  /** Merged key by key into the shape's applied tokens; `null` removes a key. */
  appliedTokens?: Record<string, string | null>;
  // layout container (boards)
  layout?: 'flex' | 'grid' | null;
  layoutFlexDir?: string;
  layoutGap?: { rowGap?: number; columnGap?: number };
  /** One side of the gap; the other stays. */
  rowGap?: number | string;
  columnGap?: number | string;
  layoutGapType?: string;
  layoutWrapType?: string;
  layoutPadding?: { p1: number; p2: number; p3: number; p4: number };
  layoutPaddingType?: string;
  layoutJustifyContent?: string;
  layoutJustifyItems?: string;
  layoutAlignContent?: string;
  layoutAlignItems?: string;
  layoutGridDir?: string;
  layoutGridRows?: unknown[];
  layoutGridColumns?: unknown[];
  // layout item (children of flex/grid boards)
  layoutItemHSizing?: 'fill' | 'fix' | 'auto';
  layoutItemVSizing?: 'fill' | 'fix' | 'auto';
  layoutItemMinW?: number | null;
  layoutItemMaxW?: number | null;
  layoutItemMinH?: number | null;
  layoutItemMaxH?: number | null;
  layoutItemAlignSelf?: string | null;
  layoutItemAbsolute?: boolean;
  layoutItemZIndex?: number | null;
  layoutItemMargin?: { m1?: number; m2?: number; m3?: number; m4?: number };
  layoutItemMarginType?: string;
  proportionLock?: boolean;
  /** Boards: show what overflows them (CSS `overflow: visible`). */
  showContent?: boolean;
  /** Boards: leave their fill out of exports. */
  hideFillOnExport?: boolean;
  /** Export presets, replacing the list (each `{type, scale?, suffix?}`). */
  exports?: ExportInput[];
  /** Boards: left out of view mode's board list (Penpot's "Show in view mode" off). */
  hideInViewer?: boolean;
  /** Mirror the layer (and its children) across its own centre on its own x / y axis to match. */
  flipX?: boolean;
  flipY?: boolean;
  /**
   * Boards: the whole list of layout grids (`[]` / `null` = none): Penpot's
   * `{type, display, params}` or `{type: 'column' | 'row' | 'square', size?,
   * gutter?, margin?, itemLength?, align?, color?, opacity?, display?}`.
   */
  grids?: unknown[] | null;
  /** `{namespace: {key: "value" | null}}`, merged key by key (`null` removes a key). */
  pluginData?: Record<string, Record<string, string | null>>;
}

export interface SetOp extends Target {
  op: 'set';
  props: SetProps;
}

/**
 * Measure every text in the targets' subtrees again (fixed ones too: fresh
 * position-data; auto-sized ones: their content size) and re-lay out their
 * flex / grid boards. Needs the write's text measurer; nothing else changes.
 */
export interface RemeasureOp extends Target {
  op: 'remeasure';
}

/**
 * Where a replace looks: the page (no target), the subtrees of `ids` or of
 * what `selector` matches, or with `allPages` every page (whole, or what the
 * selector matches on each).
 */
export interface ReplaceTarget extends Target {
  allPages?: boolean;
}

/**
 * A colour for another wherever it paints: fills, strokes, shadows, text runs
 * and gradient stops (Penpot's "Selected colors"). A paint keeps its opacity
 * unless `to` has its own.
 */
export interface ReplaceColorOp extends ReplaceTarget {
  op: 'replace-color';
  /** CSS colour (its opacity is not compared). */
  from: string;
  to: string;
  /** Also colours this close to `from` (RGB distance, 0–441). Default 0. */
  tolerance?: number;
  /**
   * Also where a token or library colour gives it: written by value and
   * unlinked. Default false: left, and named in a warning.
   */
  linked?: boolean;
}

/**
 * A piece of text for another in every text (Penpot's "Find and replace"),
 * the style of each run kept. Any case unless `matchCase`.
 */
export interface ReplaceTextOp extends ReplaceTarget {
  op: 'replace-text';
  /** Text, or `/regex/flags`. */
  find: string;
  /** `\n` starts a paragraph; with a regex, `$1` is its first group. */
  replace: string;
  matchCase?: boolean;
  wholeWord?: boolean;
}

/** Where `move-to-page` / `copy-to-page` / `copy-to-file` put the layers on the target page. */
export interface TransferFields extends Placement {
  /** A board or group of the target page, or `root` (default: the page root, on top). */
  parent?: Uuid | string;
  /** Position relative to `parent` (the page at the root). Default: the same page coordinates. */
  x?: number;
  y?: number;
}

/**
 * Move the layers to another page of the file, ids kept (mains stay the
 * mains of their components). Interactions of the page's other layers that
 * led to a moved board are removed; flows and guides of moved boards move.
 */
export interface MoveToPageOp extends Target, TransferFields {
  op: 'move-to-page';
  /** The target page: id or exact name. */
  page: string;
}

/** Copy the layers to another page of the file, as Penpot's copy + paste (new ids). */
export interface CopyToPageOp extends Target, TransferFields {
  op: 'copy-to-page';
  /** The target page: id or exact name. */
  page: string;
}

/**
 * Copy the layers into another file, as Penpot's copy + paste between files
 * (alone in its call; `PlanEditOptions.copyTarget` is that file).
 */
export interface CopyToFileOp extends Target, TransferFields {
  op: 'copy-to-file';
  /** The target file id. */
  file: string;
  /** Its page: id or exact name (default: its first page). */
  page?: string;
}

export type EditOp =
  | MoveToPageOp
  | CopyToPageOp
  | CopyToFileOp
  | MoveOp
  | AlignOp
  | DistributeOp
  | ResizeOp
  | RotateOp
  | FlipOp
  | ReparentOp
  | ReorderOp
  | DeleteOp
  | DuplicateOp
  | RenameOp
  | FlagOp
  | GroupOp
  | UngroupOp
  | WrapInBoardOp
  | BooleanOp
  | MaskOp
  | UnmaskOp
  | FlattenOp
  | AddInteractionOp
  | UpdateInteractionOp
  | RemoveInteractionOp
  | AddFlowOp
  | RenameFlowOp
  | RemoveFlowOp
  | AddExportOp
  | RemoveExportOp
  | SetOp
  | ReplaceColorOp
  | ReplaceTextOp
  | RemeasureOp;

export type EditOpKind = EditOp['op'];

export interface PlanEditInput {
  pageId: Uuid;
  ops: EditOp[];
  /**
   * All-or-nothing when a precondition fails at send time (default true).
   * `false`: write the ops on the layers nobody else changed and skip the
   * rest (refused anyway when that would break the layer tree).
   */
  atomic?: boolean;
}

export interface PlanEditOptions {
  /** Id generator for new shapes (tests). */
  newId?: () => Uuid;
  /** Fonts `set` resolves `fontFamily` / `fontWeight` against (default: Penpot's builtin + Google fonts). */
  fontCatalog?: FontCatalog;
  /**
   * The file a `copy-to-file` op writes: the plan is a write of that file.
   * `libraries`: ids of the libraries linked to it; `fontCatalog`: its
   * team's fonts (custom fonts of another team are remapped by family).
   */
  copyTarget?: { file: ReplicaFile; libraries: readonly string[]; fontCatalog?: FontCatalog };
}

/** What one op did, for the caller (`created` feeds `$N` references). */
export interface OpResult {
  op: EditOpKind;
  targets: Uuid[];
  created: Uuid[];
  /** replace-color / replace-text: what was replaced and where. */
  note?: string;
  /** replace-color / replace-text: the pages with a layer changed. */
  pages?: Uuid[];
  /** replace-color / replace-text: copy layers left to follow their changed main. */
  followed?: number;
  /** move-to-page / copy-to-page / copy-to-file: the page the layers landed on. */
  page?: Uuid;
}
