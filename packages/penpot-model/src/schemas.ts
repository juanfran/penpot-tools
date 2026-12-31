/**
 * Zod schemas for the JSON wire form of Penpot shapes and `update-file`
 * changes (camelCase keys, keywords as strings, uuids as strings).
 *
 * Re-expressed by hand from Penpot's malli schemas — `types/shape.cljc`,
 * `types/shape/layout.cljc`, `types/shape/text.cljc`, `types/fills.cljc`,
 * `types/color.cljc`, `types/token.cljc`, `types/tokens_lib.cljc`,
 * `files/changes.cljc` — so a mistake of ours shows up here with a readable
 * message instead of as a 400 from the backend. Nothing is generated from
 * or copied out of Penpot.
 *
 * Differences with Penpot on purpose:
 *   - Penpot's shape map is open; ours refuses an attribute no schema
 *     declares (a typo would otherwise be stored and do nothing — rule 3,
 *     no silent loss), unless stored Penpot data carries it. Files from
 *     older Penpot versions keep attributes the schema no longer declares
 *     (`fillColor`, `strokeStyle`, `rx` on boards, `segments`,
 *     `app.main.data.workspace.selection/index`…), and the editor's copies
 *     keep them: so do ours. Every file read notes the undeclared attributes
 *     its shapes carry ({@link noteStoredShapeAttrs}); those names pass, as
 *     do {@link LEGACY_SHAPE_ATTRS}, and travel with their old wire types
 *     ({@link LEGACY_ATTR_TYPES}). Values of undeclared attributes are not
 *     checked.
 *   - `set-tokens-lib` is rejected: it replaces the whole token library.
 *   - `del-component` with `skipUndelete` is rejected over JSON (see
 *     changes.ts).
 */
import { z } from 'zod';
import type { Change } from './changes.ts';

// ---------------------------------------------------------------------------
// Wire annotations: how a value is typed on Penpot's side. Read by wire.ts
// to encode a change for Transit (keywords, uuids, records, sets). Kept on
// the same schemas the validator uses so the two cannot drift apart.
// ---------------------------------------------------------------------------

export type WireAnnotation =
  /** String → `~u` uuid. */
  | { kind: 'uuid' }
  /** String → `~:` keyword (enums Penpot stores as keywords). */
  | { kind: 'keyword' }
  /** ISO string / ms / Date → `~m` instant. */
  | { kind: 'instant' }
  /** Map → tagged record (`rect`, `matrix`, `point`, `shape`, `penpot/token`). */
  | { kind: 'record'; tag: string; defaults?: () => Record<string, unknown> }
  /** Array → `~#set`. */
  | { kind: 'set' }
  /** Object map with typed keys (default keyword keys). */
  | {
      kind: 'map';
      /** `keyword` kebab-cases camelCase keys (attribute names); `keyword-verbatim` keeps data keys (plugin namespaces). */
      keys: 'keyword' | 'keyword-verbatim' | 'uuid' | 'string';
      ordered?: boolean;
    }
  /** Path / bool content → `~#penpot/path-data` bytes. */
  | { kind: 'path-content' }
  /** A full shape: per-type schema, tagged `shape`. */
  | { kind: 'shape' }
  /** Optional for us, required-but-nullable for Penpot: sent as nil when absent. */
  | { kind: 'nil-if-absent' };

const WIRE = new WeakMap<z.ZodType, WireAnnotation>();

/** Annotate `schema` (the exact instance: `.refine()`/`.min()` return new ones). */
function wire<T extends z.ZodType>(schema: T, ann: WireAnnotation): T {
  WIRE.set(schema, ann);
  return schema;
}

/** Wire annotation of a schema instance, if any. */
export function wireAnnotation(schema: z.ZodType): WireAnnotation | undefined {
  return WIRE.get(schema);
}

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------

const MAX_SAFE = 2147483647;
const MIN_SAFE = -2147483648;

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}){1,2}$/;
/** Token names: `color.primary`, `space-2`… (no leading `$`, no trailing dot). */
export const TOKEN_NAME_RE = /^[a-zA-Z0-9_-][a-zA-Z0-9$_-]*(\.[a-zA-Z0-9$_-]+)*$/;

const uuid = wire(z.string().regex(UUID_RE, { message: 'expected a uuid' }), { kind: 'uuid' });
const safeNumber = z
  .number({ message: 'expected a number' })
  .min(MIN_SAFE, { message: `expected a number >= ${MIN_SAFE}` })
  .max(MAX_SAFE, { message: `expected a number <= ${MAX_SAFE}` });
const nonNegative = safeNumber.min(0, { message: 'expected a number >= 0' });
const positive = safeNumber.gt(0, { message: 'expected a number > 0' });
const safeInt = safeNumber.int({ message: 'expected an integer' });
const unit = z.number().min(0, { message: 'expected a number in [0, 1]' }).max(1, {
  message: 'expected a number in [0, 1]',
});
const hexColor = z.string().regex(HEX_COLOR_RE, { message: 'expected a hex color like #RRGGBB' });
/** Penpot `::sm/text`: a non-blank string. */
const text = z
  .string()
  .refine((s) => s.trim().length > 0, { message: 'expected a non-blank string' });
const instant = wire(z.union([z.string(), z.number(), z.date()]), { kind: 'instant' });
/** Enum stored as a keyword by Penpot. */
const oneOf = <const T extends readonly [string, ...string[]]>(values: T) =>
  wire(z.enum(values), { kind: 'keyword' });
/** Literal stored as a keyword by Penpot. */
const kwLiteral = <const T extends string>(value: T) => wire(z.literal(value), { kind: 'keyword' });
/** A string Penpot stores as a keyword (free-form, e.g. a plugin namespace). */
const kwString = () => wire(z.string().min(1), { kind: 'keyword' });
const kwSet = (item: z.ZodType) => wire(z.array(item), { kind: 'set' });

// ---------------------------------------------------------------------------
// Enums (exported so planners can reuse them)
// ---------------------------------------------------------------------------

export const SHAPE_TYPES = [
  'frame',
  'group',
  'bool',
  'rect',
  'path',
  'text',
  'circle',
  'svg-raw',
  'image',
] as const;
export type ShapeType = (typeof SHAPE_TYPES)[number];

export const BLEND_MODES = [
  'normal',
  'darken',
  'multiply',
  'color-burn',
  'lighten',
  'screen',
  'color-dodge',
  'overlay',
  'soft-light',
  'hard-light',
  'difference',
  'exclusion',
  'hue',
  'saturation',
  'color',
  'luminosity',
] as const;
export const CONSTRAINTS_H = ['left', 'right', 'leftright', 'center', 'scale'] as const;
export const CONSTRAINTS_V = ['top', 'bottom', 'topbottom', 'center', 'scale'] as const;
export const BOOL_TYPES = ['union', 'difference', 'exclude', 'intersection'] as const;
export const GROW_TYPES = ['auto-width', 'auto-height', 'fixed'] as const;
export const STROKE_STYLES = ['solid', 'dotted', 'dashed', 'mixed'] as const;
export const STROKE_ALIGNMENTS = ['center', 'inner', 'outer'] as const;
export const STROKE_CAPS = [
  'round',
  'square',
  'line-arrow',
  'triangle-arrow',
  'square-marker',
  'circle-marker',
  'diamond-marker',
] as const;
export const SHADOW_STYLES = ['drop-shadow', 'inner-shadow'] as const;
export const EXPORT_TYPES = ['png', 'jpeg', 'webp', 'svg', 'pdf'] as const;

export const EVENT_TYPES = [
  'click',
  'mouse-press',
  'mouse-over',
  'mouse-enter',
  'mouse-leave',
  'after-delay',
] as const;
export const ACTION_TYPES = [
  'navigate',
  'open-overlay',
  'toggle-overlay',
  'close-overlay',
  'prev-screen',
  'open-url',
] as const;
export const OVERLAY_POSITIONS = [
  'manual',
  'center',
  'top-left',
  'top-right',
  'top-center',
  'bottom-left',
  'bottom-right',
  'bottom-center',
] as const;
export const ANIMATION_TYPES = ['dissolve', 'slide', 'push'] as const;
export const EASINGS = ['linear', 'ease', 'ease-in', 'ease-out', 'ease-in-out'] as const;
export const DIRECTIONS = ['right', 'left', 'up', 'down'] as const;

export const LAYOUT_TYPES = ['flex', 'grid'] as const;
export const FLEX_DIRECTIONS = ['row', 'row-reverse', 'column', 'column-reverse'] as const;
export const GRID_DIRECTIONS = ['row', 'column'] as const;
export const GAP_TYPES = ['simple', 'multiple'] as const;
export const WRAP_TYPES = ['wrap', 'nowrap'] as const;
export const PADDING_TYPES = ['simple', 'multiple'] as const;
export const JUSTIFY_CONTENT = [
  'start',
  'center',
  'end',
  'space-between',
  'space-around',
  'space-evenly',
  'stretch',
] as const;
export const ALIGN_CONTENT = JUSTIFY_CONTENT;
export const ALIGN_ITEMS = ['start', 'end', 'center', 'stretch'] as const;
export const JUSTIFY_ITEMS = ALIGN_ITEMS;
export const GRID_TRACK_TYPES = ['percent', 'flex', 'auto', 'fixed'] as const;
export const GRID_POSITION_TYPES = ['auto', 'manual', 'area'] as const;
export const GRID_CELL_ALIGN = ['auto', 'start', 'center', 'end', 'stretch'] as const;
export const ITEM_MARGIN_TYPES = ['simple', 'multiple'] as const;
export const ITEM_SIZING = ['fill', 'fix', 'auto'] as const;
export const ITEM_ALIGN_SELF = ['start', 'end', 'center', 'stretch'] as const;

export const TOKEN_TYPES = [
  'boolean',
  'border-radius',
  'color',
  'dimensions',
  'font-family',
  'font-size',
  'font-weight',
  'letter-spacing',
  'number',
  'opacity',
  'other',
  'rotation',
  'shadow',
  'sizing',
  'spacing',
  'string',
  'stroke-width',
  'text-case',
  'text-decoration',
  'typography',
] as const;

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

export const pointSchema = wire(z.looseObject({ x: safeNumber, y: safeNumber }), {
  kind: 'record',
  tag: 'point',
});
export const matrixSchema = wire(
  z.looseObject({
    a: safeNumber,
    b: safeNumber,
    c: safeNumber,
    d: safeNumber,
    e: safeNumber,
    f: safeNumber,
  }),
  { kind: 'record', tag: 'matrix' },
);
export const rectSchema = wire(
  z.looseObject({
    x: safeNumber,
    y: safeNumber,
    width: safeNumber,
    height: safeNumber,
    x1: safeNumber,
    y1: safeNumber,
    x2: safeNumber,
    y2: safeNumber,
  }),
  { kind: 'record', tag: 'rect' },
);
const points = z.array(pointSchema).length(4, { message: 'expected exactly 4 points' });

// ---------------------------------------------------------------------------
// Colors, fills, strokes, shadows, blur
// ---------------------------------------------------------------------------

export const imageSchema = z.strictObject({
  width: safeInt.min(0),
  height: safeInt.min(0),
  mtype: text,
  id: uuid,
  name: text.optional(),
  keepAspectRatio: z.boolean().optional(),
  transform: z
    .strictObject({
      x: safeNumber.optional(),
      y: safeNumber.optional(),
      width: safeNumber.optional(),
      height: safeNumber.optional(),
    })
    .optional(),
});

export const gradientSchema = z.strictObject({
  type: oneOf(['linear', 'radial']),
  startX: safeNumber,
  startY: safeNumber,
  endX: safeNumber,
  endY: safeNumber,
  width: safeNumber,
  stops: z
    .array(z.looseObject({ color: hexColor, opacity: unit.optional(), offset: unit }))
    .min(1, { message: 'expected at least one gradient stop' }),
});

function exactlyOne(keys: readonly string[]) {
  return (v: Record<string, unknown>) => keys.filter((k) => v[k] !== undefined).length === 1;
}

export const fillSchema = z
  .strictObject({
    fillColorRefFile: uuid.optional(),
    fillColorRefId: uuid.optional(),
    fillOpacity: unit.optional(),
    fillColor: hexColor.optional(),
    fillColorGradient: gradientSchema.optional(),
    fillImage: imageSchema.optional(),
  })
  .refine(exactlyOne(['fillColor', 'fillColorGradient', 'fillImage']), {
    message: 'a fill needs exactly one of fillColor, fillColorGradient, fillImage',
  });
export const fillsSchema = z.array(fillSchema);

export const strokeSchema = z
  .strictObject({
    strokeColorRefFile: uuid.optional(),
    strokeColorRefId: uuid.optional(),
    strokeOpacity: safeNumber.optional(),
    strokeStyle: oneOf(STROKE_STYLES).optional(),
    strokeWidth: nonNegative.optional(),
    strokeWidthTop: nonNegative.optional(),
    strokeWidthRight: nonNegative.optional(),
    strokeWidthBottom: nonNegative.optional(),
    strokeWidthLeft: nonNegative.optional(),
    strokeDash: safeNumber.optional(),
    strokeGap: safeNumber.optional(),
    strokeAlignment: oneOf(STROKE_ALIGNMENTS).optional(),
    strokeCapStart: oneOf(STROKE_CAPS).nullable().optional(),
    strokeCapEnd: oneOf(STROKE_CAPS).nullable().optional(),
    strokeColor: hexColor.optional(),
    strokeColorGradient: gradientSchema.optional(),
    strokeImage: imageSchema.optional(),
    hidden: z.boolean().optional(),
  })
  .refine(exactlyOne(['strokeColor', 'strokeColorGradient', 'strokeImage']), {
    message: 'a stroke needs exactly one of strokeColor, strokeColorGradient, strokeImage',
  });

export const shadowSchema = z.looseObject({
  id: uuid.nullable(),
  style: oneOf(SHADOW_STYLES),
  offsetX: safeNumber,
  offsetY: safeNumber,
  blur: nonNegative,
  spread: safeNumber,
  hidden: z.boolean(),
  color: z.strictObject({
    color: hexColor,
    opacity: unit.optional(),
    refId: uuid.optional(),
    refFile: uuid.optional(),
  }),
});

export const blurSchema = z.looseObject({
  id: uuid,
  type: kwLiteral('layer-blur'),
  value: nonNegative,
  hidden: z.boolean(),
});
export const backgroundBlurSchema = z.looseObject({
  id: uuid,
  type: kwLiteral('background-blur'),
  value: nonNegative,
  hidden: z.boolean(),
});

const gridColor = z.looseObject({ color: hexColor, opacity: safeNumber });
export const gridSchema = z.discriminatedUnion('type', [
  z.looseObject({
    type: kwLiteral('square'),
    display: z.boolean(),
    params: z.looseObject({ size: safeNumber.nullable().optional(), color: gridColor }),
  }),
  ...(['column', 'row'] as const).map((t) =>
    z.looseObject({
      type: kwLiteral(t),
      display: z.boolean(),
      params: z.looseObject({
        color: gridColor,
        type: oneOf(['stretch', 'left', 'center', 'right']).optional(),
        size: safeNumber.min(1).nullable().optional(),
        margin: safeNumber.nullable().optional(),
        itemLength: safeNumber.nullable().optional(),
        gutter: safeNumber.nullable().optional(),
      }),
    }),
  ),
]);

export const exportSchema = z.looseObject({
  type: oneOf(EXPORT_TYPES),
  scale: positive,
  suffix: z.string(),
});

const animationSchema = z.looseObject({
  animationType: oneOf(ANIMATION_TYPES),
  duration: safeInt,
  easing: oneOf(EASINGS),
  way: oneOf(['in', 'out']).optional(),
  direction: oneOf(DIRECTIONS).optional(),
  offsetEffect: z.boolean().optional(),
});

export const interactionSchema = z.looseObject({
  destination: uuid.nullable().optional(),
  positionRelativeTo: uuid.nullable().optional(),
  overlayPosition: pointSchema.optional(),
  overlayPosType: oneOf(OVERLAY_POSITIONS).optional(),
  animation: animationSchema.optional(),
  preserveScroll: z.boolean().optional(),
  closeClickOutside: z.boolean().optional(),
  backgroundOverlay: z.boolean().optional(),
  url: z.string().optional(),
  delay: safeNumber.optional(),
  eventType: oneOf(EVENT_TYPES),
  actionType: oneOf(ACTION_TYPES),
});

/** Map of token slot (`fill`, `r1`, `rowGap`…) → token name. */
export const appliedTokensSchema = wire(
  z.record(
    z.string(),
    z.string().regex(TOKEN_NAME_RE, {
      message: 'expected a token name like color.primary',
    }),
  ),
  { kind: 'map', keys: 'keyword' },
);

/** Namespace (keyword, kept as written: `my-plugin`) → key (string) → value (string). */
export const pluginDataSchema = wire(
  z.record(z.string(), wire(z.record(z.string(), z.string()), { kind: 'map', keys: 'string' })),
  { kind: 'map', keys: 'keyword-verbatim' },
);

// ---------------------------------------------------------------------------
// Text content
// ---------------------------------------------------------------------------

const textStyleAttrs = {
  fills: fillsSchema.nullable().optional(),
  fontFamily: text.optional(),
  fontSize: text.optional(),
  fontStyle: text.optional(),
  fontWeight: text.optional(),
  direction: text.optional(),
  textDecoration: text.optional(),
  textTransform: text.optional(),
  typographyRefId: uuid.nullable().optional(),
  typographyRefFile: uuid.nullable().optional(),
  /**
   * Penpot's library sync merges the typography record (but its id and
   * name) into the node, `modified-at` included: an instant, kept as one.
   */
  modifiedAt: instant.optional(),
  key: z.string().optional(),
};

export const textLeafSchema = z.looseObject({ text: z.string(), ...textStyleAttrs });
export const paragraphSchema = z.looseObject({
  type: z.literal('paragraph'),
  ...textStyleAttrs,
  children: z.array(textLeafSchema).min(1, { message: 'a paragraph needs at least one text leaf' }),
});
export const paragraphSetSchema = z.looseObject({
  type: z.literal('paragraph-set'),
  key: z.string().optional(),
  children: z
    .array(paragraphSchema)
    .min(1, { message: 'a paragraph-set needs at least one paragraph' }),
});
/** `root → paragraph-set → paragraph → leaf`. */
export const textContentSchema = z.looseObject({
  type: z.literal('root'),
  key: z.string().optional(),
  children: z.array(paragraphSetSchema).min(1, { message: 'text root needs one paragraph-set' }),
});

export const positionDataSchema = z.array(
  z.looseObject({
    x: safeNumber,
    y: safeNumber,
    width: safeNumber,
    height: safeNumber,
    fills: fillsSchema,
    fontFamily: text.optional(),
    fontSize: text.optional(),
    fontStyle: text.optional(),
    fontWeight: text.optional(),
    rtl: z.boolean().optional(),
    text: z.string().optional(),
    textDecoration: text.optional(),
    textTransform: text.optional(),
  }),
);

// ---------------------------------------------------------------------------
// Path content: the JSON API takes an SVG-like string or plain segments
// ---------------------------------------------------------------------------

const pathSegment = z.discriminatedUnion('command', [
  z.looseObject({
    command: z.literal('move-to'),
    params: z.looseObject({ x: safeNumber, y: safeNumber }),
  }),
  z.looseObject({
    command: z.literal('line-to'),
    params: z.looseObject({ x: safeNumber, y: safeNumber }),
  }),
  z.looseObject({
    command: z.literal('curve-to'),
    params: z.looseObject({
      x: safeNumber,
      y: safeNumber,
      c1x: safeNumber.optional(),
      c1y: safeNumber.optional(),
      c2x: safeNumber.optional(),
      c2y: safeNumber.optional(),
    }),
  }),
  z.looseObject({ command: z.literal('close-path') }),
]);
export const pathContentSchema = wire(
  z.union([z.string(), z.array(pathSegment)], {
    message: 'expected path content as an SVG path string or an array of segments',
  }),
  { kind: 'path-content' },
);

const svgRawContent = z.union([z.string(), z.looseObject({ tag: kwString() })]);

// ---------------------------------------------------------------------------
// Shape attributes
// ---------------------------------------------------------------------------

const layoutGap = z.strictObject({
  rowGap: nonNegative.optional(),
  columnGap: nonNegative.optional(),
});
const layoutPadding = z.strictObject({
  p1: nonNegative,
  p2: nonNegative,
  p3: nonNegative,
  p4: nonNegative,
});
const gridTrack = z.looseObject({
  type: oneOf(GRID_TRACK_TYPES),
  value: nonNegative.nullable().optional(),
});
const gridCell = z.looseObject({
  id: uuid,
  areaName: z.string().optional(),
  row: safeInt,
  rowSpan: safeInt,
  column: safeInt,
  columnSpan: safeInt,
  position: oneOf(GRID_POSITION_TYPES).optional(),
  alignSelf: oneOf(GRID_CELL_ALIGN).optional(),
  justifySelf: oneOf(GRID_CELL_ALIGN).optional(),
  shapes: z.array(uuid),
});

/** Base attributes every shape must carry. */
const baseAttrs = {
  id: uuid,
  name: z.string(),
  type: oneOf(SHAPE_TYPES),
  selrect: rectSchema,
  points,
  transform: matrixSchema,
  transformInverse: matrixSchema,
  parentId: uuid,
  frameId: uuid,
};

const geomAttrs = { x: safeNumber, y: safeNumber, width: safeNumber, height: safeNumber };
const nilableGeomAttrs = {
  x: safeNumber.nullable(),
  y: safeNumber.nullable(),
  width: safeNumber.nullable(),
  height: safeNumber.nullable(),
};

const genericAttrs = {
  pageId: uuid.optional(),
  componentId: uuid.optional(),
  componentFile: uuid.optional(),
  componentRoot: z.boolean().optional(),
  mainInstance: z.boolean().optional(),
  remoteSynced: z.boolean().optional(),
  shapeRef: uuid.optional(),
  touched: kwSet(kwString()).nullable().optional(),
  blocked: z.boolean().optional(),
  collapsed: z.boolean().optional(),
  locked: z.boolean().optional(),
  hidden: z.boolean().optional(),
  maskedGroup: z.boolean().optional(),
  fills: fillsSchema.optional(),
  proportion: safeNumber.optional(),
  proportionLock: z.boolean().optional(),
  constraintsH: oneOf(CONSTRAINTS_H).optional(),
  constraintsV: oneOf(CONSTRAINTS_V).optional(),
  fixedScroll: z.boolean().optional(),
  r1: nonNegative.optional(),
  r2: nonNegative.optional(),
  r3: nonNegative.optional(),
  r4: nonNegative.optional(),
  opacity: safeNumber.optional(),
  grids: z.array(gridSchema).optional(),
  exports: z.array(exportSchema).optional(),
  strokes: z.array(strokeSchema).optional(),
  blendMode: oneOf(BLEND_MODES).optional(),
  interactions: z.array(interactionSchema).optional(),
  shadow: z.array(shadowSchema).optional(),
  blur: blurSchema.optional(),
  backgroundBlur: backgroundBlurSchema.optional(),
  growType: oneOf(GROW_TYPES).optional(),
  appliedTokens: appliedTokensSchema.optional(),
  pluginData: pluginDataSchema.optional(),
  rotation: safeNumber.nullable().optional(),
  flipX: z.boolean().nullable().optional(),
  flipY: z.boolean().nullable().optional(),
  hideInViewer: z.boolean().optional(),
  svgAttrs: z.record(z.string(), z.unknown()).optional(),
  svgDefs: z.record(z.string(), z.unknown()).optional(),
  svgTransform: z.record(z.string(), z.unknown()).optional(),
  svgViewbox: z.record(z.string(), z.unknown()).optional(),
};

const layoutChildAttrs = {
  layoutItemMarginType: oneOf(ITEM_MARGIN_TYPES).optional(),
  layoutItemMargin: z
    .strictObject({
      m1: safeNumber.optional(),
      m2: safeNumber.optional(),
      m3: safeNumber.optional(),
      m4: safeNumber.optional(),
    })
    .optional(),
  layoutItemMaxH: nonNegative.optional(),
  layoutItemMinH: nonNegative.optional(),
  layoutItemMaxW: nonNegative.optional(),
  layoutItemMinW: nonNegative.optional(),
  layoutItemHSizing: oneOf(ITEM_SIZING).optional(),
  layoutItemVSizing: oneOf(ITEM_SIZING).optional(),
  layoutItemAlignSelf: oneOf(ITEM_ALIGN_SELF).optional(),
  layoutItemAbsolute: z.boolean().optional(),
  layoutItemZIndex: safeNumber.optional(),
};

const layoutAttrs = {
  layout: oneOf(LAYOUT_TYPES).optional(),
  layoutFlexDir: oneOf(FLEX_DIRECTIONS).optional(),
  layoutGap: layoutGap.optional(),
  layoutGapType: oneOf(GAP_TYPES).optional(),
  layoutWrapType: oneOf(WRAP_TYPES).optional(),
  layoutPaddingType: oneOf(PADDING_TYPES).optional(),
  layoutPadding: layoutPadding.optional(),
  layoutJustifyContent: oneOf(JUSTIFY_CONTENT).optional(),
  layoutJustifyItems: oneOf(JUSTIFY_ITEMS).optional(),
  layoutAlignContent: oneOf(ALIGN_CONTENT).optional(),
  layoutAlignItems: oneOf(ALIGN_ITEMS).optional(),
  layoutGridDir: oneOf(GRID_DIRECTIONS).optional(),
  layoutGridRows: z.array(gridTrack).optional(),
  layoutGridColumns: z.array(gridTrack).optional(),
  layoutGridCells: wire(z.record(z.string(), gridCell), { kind: 'map', keys: 'uuid' }).optional(),
};

const variantAttrs = {
  variantId: uuid.optional(),
  variantName: z.string().optional(),
  variantError: z.string().optional(),
  isVariantContainer: z.boolean().optional(),
};

const childIds = z.array(uuid);
const frameAttrs = {
  shapes: childIds,
  hideFillOnExport: z.boolean().optional(),
  showContent: z.boolean().optional(),
  useForThumbnail: z.boolean().optional(),
};
const radiiAttrs = { rx: safeNumber.optional(), ry: safeNumber.optional() };

const imageMetadata = z.looseObject({
  width: safeInt,
  height: safeInt,
  mtype: z.string().nullable().optional(),
  id: uuid,
});

/**
 * Attributes real files carry that Penpot's schema no longer declares
 * (older versions wrote them), accepted on any write. Other undeclared
 * attributes pass when stored data carries them ({@link isStoredShapeAttr}).
 */
export const LEGACY_SHAPE_ATTRS = new Set([
  'componentPropertyReferences',
  'fillStyleId',
  'strokeStyleId',
  'isOrphan',
]);

/**
 * Wire types of shape attributes older Penpot versions stored and current
 * schemas no longer declare (Penpot 1.x kept one fill and one stroke on the
 * shape itself). Used by the wire encoder only, so a copy sends them back as
 * Penpot stored them (uuids, keywords, point records); a value that
 * does not fit is sent as it was read. Never used to validate.
 */
export const LEGACY_ATTR_TYPES: Readonly<Record<string, z.ZodType>> = {
  fillColorRefId: uuid,
  fillColorRefFile: uuid,
  fillColorGradient: gradientSchema,
  strokeColorRefId: uuid,
  strokeColorRefFile: uuid,
  strokeColorGradient: gradientSchema,
  strokeStyle: kwString(),
  strokeAlignment: kwString(),
  strokeCapStart: kwString(),
  strokeCapEnd: kwString(),
  /** Path points before `content` (migrated into it, left on the shape). */
  segments: z.array(pointSchema),
};

const common = { ...layoutChildAttrs, ...genericAttrs, ...baseAttrs };

/** Per-type shape schemas (open maps, unknown keys checked separately). */
export const shapeSchemas: Record<ShapeType, z.ZodObject> = {
  frame: z.looseObject({ ...common, ...geomAttrs, ...layoutAttrs, ...frameAttrs, ...variantAttrs }),
  group: z.looseObject({ ...common, ...geomAttrs, shapes: childIds }),
  bool: z.looseObject({
    ...common,
    ...nilableGeomAttrs,
    shapes: childIds,
    boolType: oneOf(BOOL_TYPES),
    content: pathContentSchema,
  }),
  rect: z.looseObject({ ...common, ...geomAttrs, ...radiiAttrs }),
  circle: z.looseObject({ ...common, ...geomAttrs, ...radiiAttrs }),
  image: z.looseObject({ ...common, ...geomAttrs, metadata: imageMetadata }),
  'svg-raw': z.looseObject({
    ...common,
    ...geomAttrs,
    shapes: childIds.optional(),
    content: svgRawContent.optional(),
  }),
  path: z.looseObject({ ...common, ...nilableGeomAttrs, content: pathContentSchema }),
  text: z.looseObject({
    ...common,
    ...geomAttrs,
    positionData: positionDataSchema.nullable().optional(),
    content: textContentSchema.nullable().optional(),
  }),
};

/**
 * A shape of any type, for the wire encoder: dispatches on `type` to the
 * per-type schema and tags the result `shape`. Validation of the full shape
 * is done by {@link validateShape}.
 */
export const anyShapeSchema = wire(z.looseObject({ type: oneOf(SHAPE_TYPES) }), {
  kind: 'shape',
});

/** Every attribute any shape type declares, with its schema (for `mod-obj`). */
const contentByType: Partial<Record<ShapeType, z.ZodType>> = {
  text: textContentSchema.nullable(),
  path: pathContentSchema,
  bool: pathContentSchema,
  'svg-raw': svgRawContent,
};

function unwrapOptional(s: z.ZodType): z.ZodType {
  return s instanceof z.ZodOptional ? (s.unwrap() as z.ZodType) : s;
}

export const shapeAttrSchemas: Record<string, z.ZodType> = (() => {
  const out: Record<string, z.ZodType> = {};
  for (const type of SHAPE_TYPES) {
    for (const [k, s] of Object.entries(shapeSchemas[type].shape)) {
      if (k === 'content') continue;
      out[k] ??= unwrapOptional(s as z.ZodType);
    }
  }
  out['content'] = z.union([textContentSchema.nullable(), pathContentSchema, svgRawContent]);
  return out;
})();

export function attrSchemaFor(attr: string, type: ShapeType | undefined): z.ZodType | undefined {
  if (attr === 'content' && type) return contentByType[type] ?? z.undefined();
  if (type && attr in shapeSchemas[type].shape) {
    return unwrapOptional(shapeSchemas[type].shape[attr] as z.ZodType);
  }
  return shapeAttrSchemas[attr];
}

// ---------------------------------------------------------------------------
// Library items and tokens
// ---------------------------------------------------------------------------

export const libraryColorSchema = z
  .strictObject({
    id: uuid,
    name: text,
    path: z.string().optional(),
    opacity: unit.optional(),
    modifiedAt: instant.optional(),
    pluginData: pluginDataSchema.optional(),
    color: hexColor.optional(),
    gradient: gradientSchema.optional(),
    image: imageSchema.optional(),
  })
  .refine(exactlyOne(['color', 'gradient', 'image']), {
    message: 'a library color needs exactly one of color, gradient, image',
  });

export const typographySchema = z.looseObject({
  id: uuid,
  name: z.string(),
  fontId: z.string(),
  fontFamily: z.string(),
  fontVariantId: z.string(),
  fontSize: z.string(),
  fontWeight: z.string(),
  fontStyle: z.string(),
  lineHeight: z.string(),
  letterSpacing: z.string(),
  textTransform: z.string(),
  modifiedAt: instant.optional(),
  path: z.string().nullable().optional(),
  pluginData: pluginDataSchema.optional(),
});

export const tokenAttrsSchema = z.looseObject({
  id: uuid,
  name: z.string().regex(TOKEN_NAME_RE, { message: 'expected a token name like color.primary' }),
  type: oneOf(TOKEN_TYPES),
  value: z
    .unknown()
    .refine((v) => v !== undefined && v !== null, { message: 'token value is required' }),
  description: z.string().optional(),
  modifiedAt: instant.optional(),
});

/** Set names are `/`-separated paths without empty segments or surrounding spaces. */
const tokenSetName = z
  .string()
  .refine((s) => s.length > 0 && s.split('/').every((p) => p.length > 0 && p === p.trim()), {
    message: 'expected a set name like Brand/Light (no empty or padded segments)',
  });

/** A token inside a set's `tokens` map: Penpot wants full `Token` records there. */
const tokenRecordSchema = wire(z.looseObject({ ...tokenAttrsSchema.shape }), {
  kind: 'record',
  tag: 'penpot/token',
  defaults: () => ({ description: '', modifiedAt: new Date() }),
});

export const tokenSetAttrsSchema = z.looseObject({
  id: uuid,
  name: tokenSetName,
  description: z.string().optional(),
  modifiedAt: instant.optional(),
  /** Token name → token, in order (an `ordered-map` on Penpot's side). */
  tokens: wire(z.record(z.string(), tokenRecordSchema), {
    kind: 'map',
    keys: 'string',
    ordered: true,
  }).optional(),
});

export const tokenThemeAttrsSchema = z.looseObject({
  id: uuid,
  name: z.string(),
  group: z.string().optional(),
  description: z.string().optional(),
  isSource: z.boolean().optional(),
  externalId: z.string().optional(),
  modifiedAt: instant.optional(),
  sets: wire(z.array(z.string()), { kind: 'set' }).optional(),
});

const variantProperty = z.strictObject({ name: z.string().max(60), value: z.string().max(60) });

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

const containerRef = { pageId: uuid.optional(), componentId: uuid.optional() };

const operationSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('assign'),
    /** Attributes to set (camelCase keys); Penpot decodes them with its shape schema. */
    value: z.record(z.string(), z.unknown()),
    ignoreTouched: z.boolean().optional(),
    ignoreGeometry: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('set'),
    attr: z.string().min(1),
    val: z.unknown(),
    ignoreTouched: z.boolean().optional(),
    ignoreGeometry: z.boolean().optional(),
  }),
  z.strictObject({ type: z.literal('set-touched'), touched: kwSet(kwString()).nullable() }),
  z.strictObject({
    type: z.literal('set-remote-synced'),
    remoteSynced: z.boolean().nullable().optional(),
  }),
]);

const uuidSet = kwSet(uuid);

const guideSchema = z.looseObject({
  id: uuid,
  axis: oneOf(['x', 'y']),
  position: safeNumber,
  frameId: uuid.nullable().optional(),
  color: hexColor.nullable().optional(),
});
const flowSchema = z.looseObject({ id: uuid, name: z.string(), startingFrame: uuid });
const defaultGridParams = z.looseObject({
  color: gridColor,
  type: oneOf(['stretch', 'left', 'center', 'right']).optional(),
});

/** A full page (add-page `page`): Penpot does not decode it, so it travels fully typed. */
export const pageSchema = z.looseObject({
  id: uuid,
  name: z.string(),
  index: safeInt.optional(),
  objects: wire(z.record(z.string(), anyShapeSchema), { kind: 'map', keys: 'uuid' }),
  flows: wire(z.record(z.string(), flowSchema), { kind: 'map', keys: 'uuid' }).optional(),
  guides: wire(z.record(z.string(), guideSchema), { kind: 'map', keys: 'uuid' }).optional(),
  defaultGrids: z
    .looseObject({
      square: defaultGridParams.optional(),
      column: defaultGridParams.optional(),
      row: defaultGridParams.optional(),
    })
    .optional(),
  pluginData: pluginDataSchema.optional(),
  background: hexColor.optional(),
  backgroundToken: z.string().nullable().optional(),
  pixelGridColor: hexColor.optional(),
  pixelGridOpacity: safeNumber.optional(),
});
const strPath = z.array(z.string());

/** Envelope schemas per change type (shape payloads are checked separately). */
export const changeSchemas: Record<string, z.ZodType> = {
  'add-obj': z.strictObject({
    type: z.literal('add-obj'),
    id: uuid,
    obj: anyShapeSchema,
    frameId: uuid,
    parentId: uuid.nullable().optional(),
    index: safeInt.nullable().optional(),
    ignoreTouched: z.boolean().optional(),
    ...containerRef,
  }),
  'mod-obj': z.strictObject({
    type: z.literal('mod-obj'),
    id: uuid,
    operations: z.array(operationSchema),
    ...containerRef,
  }),
  'del-obj': z.strictObject({
    type: z.literal('del-obj'),
    id: uuid,
    ignoreTouched: z.boolean().optional(),
    ...containerRef,
  }),
  'fix-obj': z.strictObject({
    type: z.literal('fix-obj'),
    id: uuid,
    fix: kwString().optional(),
    ...containerRef,
  }),
  'mov-objects': z.strictObject({
    type: z.literal('mov-objects'),
    parentId: uuid,
    shapes: z.array(uuid).min(1, { message: 'expected at least one shape to move' }),
    index: safeInt.nullable().optional(),
    afterShape: uuid.nullable().optional(),
    ignoreTouched: z.boolean().optional(),
    allowAlteringCopies: z.boolean().optional(),
    ...containerRef,
  }),
  'reorder-children': z.strictObject({
    type: z.literal('reorder-children'),
    parentId: uuid,
    shapes: z.array(uuid),
    ignoreTouched: z.boolean().optional(),
    allowAlteringCopies: z.boolean().optional(),
    ...containerRef,
  }),
  'reg-objects': z.strictObject({
    type: z.literal('reg-objects'),
    shapes: z.array(uuid),
    ...containerRef,
  }),
  'add-page': z.strictObject({
    type: z.literal('add-page'),
    id: uuid.optional(),
    name: z.string().optional(),
    page: pageSchema.optional(),
  }),
  'mod-page': z.strictObject({
    type: z.literal('mod-page'),
    id: uuid,
    name: z.string().optional(),
    background: hexColor.nullable().optional(),
    backgroundToken: z.string().regex(TOKEN_NAME_RE).nullable().optional(),
    pixelGridColor: hexColor.nullable().optional(),
    pixelGridOpacity: safeNumber.nullable().optional(),
  }),
  'del-page': z.strictObject({ type: z.literal('del-page'), id: uuid }),
  'mov-page': z.strictObject({ type: z.literal('mov-page'), id: uuid, index: safeInt }),
  'set-guide': z.strictObject({
    type: z.literal('set-guide'),
    pageId: uuid,
    id: uuid,
    params: guideSchema.nullable(),
  }),
  'set-flow': z.strictObject({
    type: z.literal('set-flow'),
    pageId: uuid,
    id: uuid,
    params: flowSchema.nullable(),
  }),
  'set-default-grid': z.strictObject({
    type: z.literal('set-default-grid'),
    pageId: uuid,
    gridType: oneOf(['square', 'column', 'row']),
    params: defaultGridParams.nullable(),
  }),
  'set-plugin-data': z
    .strictObject({
      type: z.literal('set-plugin-data'),
      objectType: oneOf(['file', 'page', 'shape', 'color', 'typography', 'component']),
      objectId: uuid.optional(),
      pageId: uuid.optional(),
      namespace: kwString(),
      key: z.string(),
      value: z.string().nullable(),
    })
    .refine((c) => c.objectType !== 'shape' || c.pageId !== undefined, {
      message: 'set-plugin-data on a shape needs pageId',
      path: ['pageId'],
    }),
  'add-color': z.strictObject({ type: z.literal('add-color'), color: libraryColorSchema }),
  'mod-color': z.strictObject({ type: z.literal('mod-color'), color: libraryColorSchema }),
  'del-color': z.strictObject({ type: z.literal('del-color'), id: uuid }),
  ...Object.fromEntries(
    (['add-media', 'mod-media'] as const).map((t) => [
      t,
      z.strictObject({
        type: z.literal(t),
        object: z.looseObject({
          id: uuid,
          name: z.string(),
          width: safeInt,
          height: safeInt,
          mtype: z.string(),
          mediaId: uuid,
        }),
      }),
    ]),
  ),
  'del-media': z.strictObject({ type: z.literal('del-media'), id: uuid }),
  // Penpot's malli maps are open and `ctkl/add-component` / `mod-component`
  // read more keys than the schema lists (`annotation`, and for mod-component
  // `main-instance-*`, `objects`, `modified-at`); they travel as given.
  'add-component': z.strictObject({
    type: z.literal('add-component'),
    id: uuid,
    name: z.string(),
    path: z.string(),
    mainInstanceId: uuid,
    mainInstancePage: uuid,
    annotation: z.string().nullable().optional(),
    variantId: uuid.optional(),
    variantProperties: z.array(variantProperty).optional(),
  }),
  /**
   * Penpot `mod-component` REMOVES `annotation`, `variantId` and
   * `variantProperties` when the change does not carry them (absent or nil),
   * so planners always send the values to keep. `objects`: absent = keep the
   * stored shapes of a deleted component, null = drop them, a map = replace.
   */
  'mod-component': z.strictObject({
    type: z.literal('mod-component'),
    id: uuid,
    name: z.string().optional(),
    path: z.string().optional(),
    mainInstanceId: uuid.optional(),
    mainInstancePage: uuid.optional(),
    annotation: z.string().nullable().optional(),
    variantId: uuid.nullable().optional(),
    variantProperties: z.array(variantProperty).nullable().optional(),
    objects: wire(z.record(z.string(), anyShapeSchema), { kind: 'map', keys: 'uuid' })
      .nullable()
      .optional(),
    modifiedAt: instant.optional(),
  }),
  'del-component': z.strictObject({
    type: z.literal('del-component'),
    id: uuid,
    delta: pointSchema.optional(),
    /** Penpot's `:skip-undelete?`; only expressible over Transit (see validateChanges). */
    skipUndelete: z.boolean().optional(),
  }),
  'restore-component': z.strictObject({
    type: z.literal('restore-component'),
    id: uuid,
    pageId: uuid,
  }),
  'purge-component': z.strictObject({ type: z.literal('purge-component'), id: uuid }),
  'add-typography': z.strictObject({
    type: z.literal('add-typography'),
    typography: typographySchema,
  }),
  'mod-typography': z.strictObject({
    type: z.literal('mod-typography'),
    typography: typographySchema,
  }),
  'del-typography': z.strictObject({ type: z.literal('del-typography'), id: uuid }),
  'set-token': z
    .strictObject({
      type: z.literal('set-token'),
      setId: uuid,
      tokenId: uuid,
      attrs: tokenAttrsSchema.nullable(),
    })
    .refine((c) => c.attrs === null || c.attrs.id === c.tokenId, {
      message: 'attrs.id must equal tokenId',
      path: ['attrs', 'id'],
    }),
  'set-token-set': z
    .strictObject({
      type: z.literal('set-token-set'),
      id: uuid,
      attrs: tokenSetAttrsSchema.nullable(),
    })
    .refine((c) => c.attrs === null || c.attrs.id === c.id, {
      message: 'attrs.id must equal id',
      path: ['attrs', 'id'],
    }),
  'set-token-theme': z
    .strictObject({
      type: z.literal('set-token-theme'),
      id: uuid,
      attrs: tokenThemeAttrsSchema.nullable(),
    })
    .refine((c) => c.attrs === null || c.attrs.id === c.id, {
      message: 'attrs.id must equal id',
      path: ['attrs', 'id'],
    }),
  'set-tokens-status': z.strictObject({
    type: z.literal('set-tokens-status'),
    themeIds: uuidSet,
    setIds: uuidSet,
  }),
  'set-own-tokens-status': z.strictObject({
    type: z.literal('set-own-tokens-status'),
    themeIds: uuidSet.nullable(),
    setIds: uuidSet.nullable(),
  }),
  'rename-token-set-group': z.strictObject({
    type: z.literal('rename-token-set-group'),
    setGroupPath: strPath,
    setGroupFname: z.string(),
  }),
  ...Object.fromEntries(
    (['move-token-set', 'move-token-set-group'] as const).map((t) => [
      t,
      z.strictObject({
        type: z.literal(t),
        fromPath: strPath,
        toPath: strPath,
        /** Absent = nil (the wire encoder sends the key, Penpot requires it). */
        beforePath: wire(strPath.nullable().optional(), { kind: 'nil-if-absent' }),
        beforeGroup: wire(z.boolean().nullable().optional(), { kind: 'nil-if-absent' }),
      }),
    ]),
  ),
  'set-base-font-size': z.strictObject({
    type: z.literal('set-base-font-size'),
    baseFontSize: z.string(),
  }),
  'set-tokens-source': z.strictObject({
    type: z.literal('set-tokens-source'),
    fileId: uuid,
    libraryId: uuid.nullable(),
  }),
};

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export interface ValidateOptions {
  /**
   * Type of an existing shape, so `mod-obj` attrs are checked against the
   * right shape type (`content` depends on it). Shapes added earlier in the
   * same batch are known automatically.
   */
  shapeType?: (id: string) => ShapeType | undefined;
  /** Name of an existing shape, used in messages. */
  shapeName?: (id: string) => string | undefined;
  /**
   * Accept every attribute no schema declares (default false: they are
   * errors, except those stored data carries, see {@link isStoredShapeAttr}).
   */
  allowUnknownAttrs?: boolean;
  /**
   * Wire the changes will travel on (default `transit`). Over `json` a few
   * things cannot be expressed and are reported (e.g. `del-component`
   * `skipUndelete`, whose Penpot key is `:skip-undelete?`).
   */
  wire?: 'transit' | 'json';
}

export type ValidationResult = { ok: true } | { ok: false; errors: string[] };

function fmtPath(path: ReadonlyArray<PropertyKey>): string {
  let out = '';
  for (const p of path) {
    if (typeof p === 'number') out += `[${p}]`;
    else out += out ? `.${String(p)}` : String(p);
  }
  return out;
}

function show(v: unknown): string {
  if (typeof v === 'string') return JSON.stringify(v);
  if (v === undefined) return 'nothing';
  try {
    const s = JSON.stringify(v);
    return s === undefined ? String(v) : s.length > 60 ? s.slice(0, 57) + '…' : s;
  } catch {
    return String(v);
  }
}

/** One readable line per zod issue (`fills[0].fillColor: expected a hex color…`). */
export function formatIssues(error: z.ZodError, prefix: ReadonlyArray<PropertyKey> = []): string[] {
  return describeIssues(error, prefix).map(({ path, msg }) => (path ? `${path}: ${msg}` : msg));
}

function describeIssues(
  error: z.ZodError,
  prefix: ReadonlyArray<PropertyKey> = [],
): Array<{ path: string; msg: string }> {
  const out: Array<{ path: string; msg: string }> = [];
  for (const issue of error.issues) {
    const path = fmtPath([...prefix, ...issue.path]);
    let msg: string;
    switch (issue.code) {
      case 'invalid_value':
        msg =
          issue.values.length === 1
            ? `expected ${show(issue.values[0])}`
            : `expected one of ${issue.values.map(String).join('|')}`;
        if ('input' in issue) msg += `, got ${show(issue.input)}`;
        break;
      case 'invalid_type':
        msg = issue.message.startsWith('expected ') ? issue.message : `expected ${issue.expected}`;
        msg += `, got ${'input' in issue ? show(issue.input) : 'nothing'}`;
        break;
      case 'unrecognized_keys':
        msg = `unknown key${issue.keys.length > 1 ? 's' : ''} ${issue.keys.join(', ')}`;
        break;
      case 'invalid_union': {
        const inner = issue.errors.flat().map((i) => i.message);
        msg = issue.message + (inner.length ? ` (${[...new Set(inner)].join('; ')})` : '');
        break;
      }
      default:
        msg = issue.message;
    }
    out.push({ path, msg });
  }
  return out;
}

export interface ShapeCheck {
  ok: boolean;
  errors: string[];
}

/** Validate a full shape object (as sent in `add-obj`). */
export function validateShape(
  obj: unknown,
  opts: Pick<ValidateOptions, 'allowUnknownAttrs'> = {},
): ShapeCheck {
  if (obj === null || typeof obj !== 'object')
    return { ok: false, errors: ['expected a shape object'] };
  const type = (obj as { type?: unknown }).type;
  if (typeof type !== 'string' || !(SHAPE_TYPES as readonly string[]).includes(type)) {
    return {
      ok: false,
      errors: [`type: expected one of ${SHAPE_TYPES.join('|')}, got ${show(type)}`],
    };
  }
  const schema = shapeSchemas[type as ShapeType];
  const errors: string[] = [];
  const res = schema.safeParse(obj, { reportInput: true });
  if (!res.success) errors.push(...formatIssues(res.error));
  if (!opts.allowUnknownAttrs) {
    for (const k of Object.keys(obj)) {
      if (!(k in schema.shape) && !acceptedUndeclared(k)) {
        errors.push(`${k}: unknown attribute for a ${type} shape`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

// ---------------------------------------------------------------------------
// Undeclared attributes stored data carries
// ---------------------------------------------------------------------------

/** Names of undeclared shape attributes seen on stored shapes (process-wide). */
const STORED_UNDECLARED = new Set<string>();
/** File data already scanned (a replica's data is read once per fetch). */
let SCANNED = new WeakSet<object>();

/** Attributes of `shape` that no schema of its type declares. */
export function undeclaredShapeAttrs(shape: unknown): string[] {
  if (shape === null || typeof shape !== 'object') return [];
  const type = (shape as { type?: unknown }).type;
  const schema =
    typeof type === 'string' && (SHAPE_TYPES as readonly string[]).includes(type)
      ? shapeSchemas[type as ShapeType]
      : undefined;
  if (!schema) return [];
  return Object.keys(shape).filter((k) => !(k in schema.shape) && !LEGACY_SHAPE_ATTRS.has(k));
}

interface StoredFileData {
  pagesIndex?: Record<string, { objects?: Record<string, unknown> } | undefined>;
  components?: Record<string, { objects?: Record<string, unknown> | null } | undefined>;
}

/**
 * Note the undeclared attributes the shapes of a file read from Penpot
 * carry (its pages and its components' stored shapes), so copies of them
 * validate: Penpot's shape map is open and old files keep attributes the
 * schema no longer declares. Called on every file read; cheap to call again
 * on the same data.
 */
export function noteStoredShapeAttrs(data: unknown): void {
  if (data === null || typeof data !== 'object' || SCANNED.has(data)) return;
  SCANNED.add(data);
  const d = data as StoredFileData;
  const scan = (objects: Record<string, unknown> | null | undefined) => {
    if (!objects || typeof objects !== 'object') return;
    for (const s of Object.values(objects))
      for (const k of undeclaredShapeAttrs(s)) STORED_UNDECLARED.add(k);
  };
  for (const p of Object.values(d.pagesIndex ?? {})) scan(p?.objects);
  for (const c of Object.values(d.components ?? {})) scan(c?.objects);
}

/**
 * Note the undeclared attributes of changes that put back what Penpot had
 * stored: an undo's inverse (`add-obj` of a deleted layer, `add-page` of a
 * deleted page, `mod-obj` setting
 * an attribute back), read from the journal by a process that may never have
 * read a file carrying them.
 */
export function noteStoredChanges(changes: ReadonlyArray<unknown>): void {
  for (const c of changes) {
    if (c === null || typeof c !== 'object') continue;
    const r = c as { type?: unknown; obj?: unknown; operations?: unknown };
    if (r.type === 'add-obj') {
      for (const k of undeclaredShapeAttrs(r.obj)) STORED_UNDECLARED.add(k);
    } else if (r.type === 'add-page') {
      // a deleted page put back whole (its layers in `page.objects`)
      const objects = (c as { page?: { objects?: unknown } }).page?.objects;
      if (objects && typeof objects === 'object')
        for (const o of Object.values(objects as Record<string, unknown>))
          for (const k of undeclaredShapeAttrs(o)) STORED_UNDECLARED.add(k);
    } else if (r.type === 'mod-obj' && Array.isArray(r.operations)) {
      for (const op of r.operations as Array<{ type?: unknown; attr?: unknown }>) {
        if (op?.type === 'set' && typeof op.attr === 'string' && !isDeclaredSomewhere(op.attr))
          STORED_UNDECLARED.add(op.attr);
      }
    }
  }
}

function isDeclaredSomewhere(attr: string): boolean {
  return LEGACY_SHAPE_ATTRS.has(attr) || Object.values(shapeSchemas).some((s) => attr in s.shape);
}

/** Forget every noted attribute (tests: a fresh process). */
export function forgetStoredShapeAttrs(): void {
  STORED_UNDECLARED.clear();
  SCANNED = new WeakSet<object>();
}

/** Whether a shape read from Penpot carried this undeclared attribute. */
export function isStoredShapeAttr(attr: string): boolean {
  return STORED_UNDECLARED.has(attr);
}

function acceptedUndeclared(attr: string): boolean {
  return LEGACY_SHAPE_ATTRS.has(attr) || STORED_UNDECLARED.has(attr);
}

function describe(
  change: Record<string, unknown>,
  names: Map<string, string>,
  opts: ValidateOptions,
): string {
  const type = String(change['type']);
  const obj = change['obj'] as { name?: unknown } | undefined;
  const id = typeof change['id'] === 'string' ? change['id'] : undefined;
  let name: string | undefined;
  if (obj && typeof obj.name === 'string') name = obj.name;
  else if (id) name = names.get(id) ?? opts.shapeName?.(id);
  if (
    !name &&
    change['attrs'] &&
    typeof (change['attrs'] as { name?: unknown }).name === 'string'
  ) {
    name = (change['attrs'] as { name: string }).name;
  }
  if (!name && change['name'] && typeof change['name'] === 'string') name = change['name'];
  return name ? `${type} '${name}'` : id ? `${type} ${id}` : type;
}

/**
 * Shape type changes `mod-obj` may make: the editor's own conversions
 * (group ↔ bool, bool / rect / circle → path) and their undo.
 */
const TYPE_CHANGES: Partial<Record<string, readonly string[]>> = {
  group: ['bool'],
  bool: ['group', 'path'],
  rect: ['path'],
  circle: ['path'],
  path: ['bool', 'rect', 'circle'],
};

/**
 * Validate a batch of changes before sending it. Messages are prefixed with
 * the change index (0-based) and a short description, e.g.
 * `change #3 (mod-obj 'Card'): attr layoutFlexDir: expected one of row|row-reverse|column|column-reverse, got "rows"`.
 */
export function validateChanges(
  changes: readonly unknown[],
  opts: ValidateOptions = {},
): ValidationResult {
  const errors: string[] = [];
  const addedTypes = new Map<string, ShapeType>();
  const names = new Map<string, string>();

  changes.forEach((raw, i) => {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      errors.push(`change #${i}: expected an object, got ${show(raw)}`);
      return;
    }
    const change = raw as Record<string, unknown>;
    const type = change['type'];
    const label = `change #${i} (${describe(change, names, opts)})`;
    if (type === 'set-tokens-lib') {
      errors.push(
        `${label}: set-tokens-lib replaces the whole token library; use set-token / set-token-set / set-token-theme`,
      );
      return;
    }
    const schema = typeof type === 'string' ? changeSchemas[type] : undefined;
    if (!schema) {
      errors.push(`change #${i}: unknown change type ${show(type)}`);
      return;
    }
    const res = schema.safeParse(change, { reportInput: true });
    if (!res.success) for (const m of formatIssues(res.error)) errors.push(`${label}: ${m}`);

    if (type === 'add-obj') {
      const obj = change['obj'] as Record<string, unknown> | undefined;
      if (obj && typeof obj === 'object') {
        const shape = validateShape(obj, opts);
        for (const m of shape.errors) errors.push(`${label}: obj.${m}`);
        if (obj['id'] !== change['id']) errors.push(`${label}: obj.id must equal id`);
        if (change['frameId'] !== undefined && obj['frameId'] !== change['frameId']) {
          errors.push(`${label}: obj.frameId must equal frameId`);
        }
        if (typeof obj['id'] === 'string' && typeof obj['type'] === 'string') {
          addedTypes.set(obj['id'], obj['type'] as ShapeType);
          if (typeof obj['name'] === 'string') names.set(obj['id'], obj['name']);
        }
      }
      if (change['pageId'] === undefined && change['componentId'] === undefined) {
        errors.push(`${label}: needs pageId (or componentId)`);
      }
    }

    if (type === 'mod-obj' && Array.isArray(change['operations'])) {
      const id = String(change['id']);
      let shapeType = addedTypes.get(id) ?? opts.shapeType?.(id);
      const checkAttr = (where: string, attr: string, val: unknown) => {
        if (attr === 'type') {
          // the editor's own type changes: group ↔ bool, bool / rect /
          // circle → path (`group->bool`, `bool->group`, `convert-to-path`)
          const to = String(val);
          // an unknown source type could be anything: refused
          const ok = !!shapeType && TYPE_CHANGES[shapeType]?.includes(to);
          if (!ok) {
            errors.push(
              `${label}: ${where}: attr type cannot be changed${shapeType ? ` from ${shapeType}` : ''} to ${show(val)}`,
            );
            return;
          }
          shapeType = to as ShapeType;
          addedTypes.set(id, shapeType);
          return;
        }
        if (attr === 'id') {
          errors.push(`${label}: ${where}: attr ${attr} cannot be changed`);
          return;
        }
        const s = attrSchemaFor(attr, shapeType);
        if (!s) {
          if (!opts.allowUnknownAttrs && !acceptedUndeclared(attr)) {
            errors.push(
              `${label}: attr ${attr}: unknown shape attribute${shapeType ? ` for a ${shapeType}` : ''}`,
            );
          }
          return;
        }
        // `null` removes the attribute: always allowed, except on
        // required base attributes.
        if (val === null || val === undefined) {
          if (attr in baseAttrs) errors.push(`${label}: attr ${attr}: cannot be removed`);
          return;
        }
        const r = s.safeParse(val, { reportInput: true });
        if (!r.success) {
          for (const { path, msg } of describeIssues(r.error)) {
            const sub = path ? (path.startsWith('[') ? path : '.' + path) : '';
            errors.push(`${label}: attr ${attr}${sub}: ${msg}`);
          }
        }
      };
      (change['operations'] as Array<Record<string, unknown>>).forEach((op, j) => {
        if (op?.['type'] === 'set' && typeof op['attr'] === 'string') {
          checkAttr(`operations[${j}]`, op['attr'], op['val']);
        } else if (op?.['type'] === 'assign' && op['value'] && typeof op['value'] === 'object') {
          for (const [attr, val] of Object.entries(op['value'] as Record<string, unknown>)) {
            checkAttr(`operations[${j}].value`, attr, val);
          }
        }
      });
      if (change['pageId'] === undefined && change['componentId'] === undefined) {
        errors.push(`${label}: needs pageId (or componentId)`);
      }
    }

    if (type === 'add-page' && change['page'] && typeof change['page'] === 'object') {
      const objects = (change['page'] as { objects?: unknown }).objects;
      if (objects && typeof objects === 'object') {
        for (const [oid, obj] of Object.entries(objects as Record<string, unknown>)) {
          for (const m of validateShape(obj, opts).errors)
            errors.push(`${label}: page.objects.${oid}.${m}`);
        }
      }
      if (change['id'] !== undefined || change['name'] !== undefined) {
        errors.push(`${label}: send either page, or id + name, not both`);
      }
    }

    if (
      type === 'del-component' &&
      change['skipUndelete'] !== undefined &&
      (opts.wire ?? 'transit') === 'json'
    ) {
      errors.push(
        `${label}: skipUndelete cannot be sent over JSON (Penpot reads :skip-undelete?, JSON gives :skip-undelete); send it over Transit`,
      );
    }

    if (type === 'mod-component' && (opts.wire ?? 'transit') === 'json') {
      for (const k of ['mainInstanceId', 'mainInstancePage', 'objects']) {
        if (change[k] !== undefined && change[k] !== null) {
          errors.push(
            `${label}: ${k} cannot be sent over JSON (outside Penpot's mod-component schema, it would be stored untyped); send it over Transit`,
          );
        }
      }
    }

    for (const key of ['del-obj', 'mov-objects', 'reorder-children', 'reg-objects', 'fix-obj']) {
      if (type === key && change['pageId'] === undefined && change['componentId'] === undefined) {
        errors.push(`${label}: needs pageId (or componentId)`);
      }
    }
  });

  return errors.length ? { ok: false, errors } : { ok: true };
}

/** Throwing variant of {@link validateChanges}. */
export class InvalidChangesError extends Error {
  readonly errors: string[];
  constructor(errors: string[]) {
    super(`Invalid changes (not sent):\n  - ${errors.join('\n  - ')}`);
    this.name = 'InvalidChangesError';
    this.errors = errors;
  }
}

export function assertValidChanges(
  changes: readonly Change[] | readonly unknown[],
  opts?: ValidateOptions,
): void {
  const r = validateChanges(changes, opts);
  if (!r.ok) throw new InvalidChangesError(r.errors);
}
