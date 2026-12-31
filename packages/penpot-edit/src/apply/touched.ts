/**
 * Component-copy override bookkeeping ("touched groups").
 *
 * When an attribute of a shape inside a component copy changes, Penpot marks
 * the *sync group* the attribute belongs to in the shape's `touched` set. The
 * next library sync leaves touched groups alone; untouched ones are reverted
 * to the main. Spec: `sync-attrs` in Penpot's `types/component.cljc` and
 * `set-shape-attr` in `types/container.cljc`, re-expressed here as data.
 */
import { changedGroups, TOKEN_TEXT_GROUPS } from './text-overrides.ts';
import { deepEqual, inComponentCopy, type ShapeRecord } from './util.ts';

type Group = string;
type GroupByType = Partial<Record<string, Group>>;

/**
 * Attribute (camelCase, as on the JSON wire) → touched group. An object value
 * means the group depends on the shape type.
 */
export const SYNC_ATTRS: Readonly<Record<string, Group | GroupByType>> = {
  name: 'name-group',
  fills: 'fill-group',
  hideFillOnExport: 'fill-group',
  content: { path: 'geometry-group', text: 'content-group' },
  positionData: 'content-group',
  hidden: 'visibility-group',
  blocked: 'modifiable-group',
  growType: 'text-font-group',
  fontFamily: 'text-font-group',
  fontSize: 'text-font-group',
  fontStyle: 'text-font-group',
  fontWeight: 'text-font-group',
  letterSpacing: 'text-display-group',
  lineHeight: 'text-display-group',
  textAlign: 'text-display-group',
  strokes: 'stroke-group',
  // Deprecated in Penpot but still part of the table.
  strokeWidth: 'stroke-group',
  fillColor: 'fill-group',
  fillOpacity: 'fill-group',

  r1: 'radius-group',
  r2: 'radius-group',
  r3: 'radius-group',
  r4: 'radius-group',
  type: 'geometry-group',
  selrect: 'geometry-group',
  points: 'geometry-group',
  locked: 'geometry-group',
  proportion: 'geometry-group',
  proportionLock: 'geometry-group',
  x: 'geometry-group',
  y: 'geometry-group',
  width: 'geometry-group',
  height: 'geometry-group',
  rotation: 'geometry-group',
  transform: 'geometry-group',
  transformInverse: 'geometry-group',
  opacity: 'layer-effects-group',
  blendMode: 'layer-effects-group',
  shadow: 'shadow-group',
  blur: 'blur-group',
  backgroundBlur: 'blur-group',
  maskedGroup: 'mask-group',
  constraintsH: 'constraints-group',
  constraintsV: 'constraints-group',
  fixedScroll: 'constraints-group',
  boolType: 'content-group',
  boolContent: 'content-group',
  exports: 'exports-group',
  grids: 'grids-group',

  showContent: 'show-content',

  layout: 'layout-container',

  layoutAlignContent: 'layout-align-content',
  layoutAlignItems: 'layout-align-items',
  layoutFlexDir: 'layout-flex-dir',
  layoutGap: 'layout-gap',
  layoutGapType: 'layout-gap',
  layoutJustifyContent: 'layout-justify-content',
  layoutJustifyItems: 'layout-justify-items',
  layoutWrapType: 'layout-wrap-type',
  layoutPaddingType: 'layout-padding',
  layoutPadding: 'layout-padding',

  layoutGridDir: 'layout-grid-dir',
  layoutGridRows: 'layout-grid-rows',
  layoutGridColumns: 'layout-grid-columns',
  layoutGridCells: 'layout-grid-cells',

  layoutItemMargin: 'layout-item-margin',
  layoutItemMarginType: 'layout-item-margin',
  layoutItemHSizing: 'layout-item-h-sizing',
  layoutItemVSizing: 'layout-item-v-sizing',
  layoutItemMaxH: 'layout-item-max-h',
  layoutItemMinH: 'layout-item-min-h',
  layoutItemMaxW: 'layout-item-max-w',
  layoutItemMinW: 'layout-item-min-w',
  layoutItemAbsolute: 'layout-item-absolute',
  layoutItemZIndex: 'layout-item-z-index',
  layoutItemAlignSelf: 'layout-item-align-self',
};

/** `SYNC_ATTRS` of Penpot 2.21: the flips sync, the deprecated attributes do not. */
const SYNC_ATTRS_221: Readonly<Record<string, Group | GroupByType>> = (() => {
  const { strokeWidth: _w, fillColor: _c, fillOpacity: _o, ...rest } = SYNC_ATTRS;
  return {
    ...rest,
    flipX: 'flip-group',
    flipY: 'flip-group',
    contentScale: 'geometry-group',
  };
})();

/** The table of a file: `v221` = `isPenpot221File`. */
export function syncAttrs(v221: boolean): typeof SYNC_ATTRS {
  return v221 ? SYNC_ATTRS_221 : SYNC_ATTRS;
}

/** Penpot `resolve-sync-group`. */
export function resolveSyncGroup(
  shapeType: string | undefined,
  attr: string,
  table: typeof SYNC_ATTRS = SYNC_ATTRS,
): Group | undefined {
  const g = table[attr];
  if (g === undefined) return undefined;
  if (typeof g === 'string') return g;
  return shapeType ? g[shapeType] : undefined;
}

// ---------------------------------------------------------------------------
// Applied tokens → touched groups
// ---------------------------------------------------------------------------

/** Every token attribute key Penpot knows (`all-keys` in `types/token.cljc`), camelCase. */
export const TOKEN_ATTR_KEYS: readonly string[] = [
  'x',
  'y',
  'r1',
  'r2',
  'r3',
  'r4',
  'fill',
  'strokeColor',
  'width',
  'height',
  'layoutItemMinW',
  'layoutItemMaxW',
  'layoutItemMinH',
  'layoutItemMaxH',
  'rowGap',
  'columnGap',
  'p1',
  'p2',
  'p3',
  'p4',
  'm1',
  'm2',
  'm3',
  'm4',
  'strokeWidthTop',
  'strokeWidthRight',
  'strokeWidthBottom',
  'strokeWidthLeft',
  'lineHeight',
  'rotation',
  'opacity',
  'shadow',
  'fontFamily',
  'fontSize',
  'fontWeight',
  'letterSpacing',
  'textCase',
  'textDecoration',
  'typography',
];

/** Token attrs that, on text shapes, live inside the content nodes. */
const TOKEN_ATTRS_IN_TEXT_CONTENT = new Set([
  'fontFamily',
  'fontSize',
  'fontWeight',
  'letterSpacing',
  'lineHeight',
  'textCase',
  'textDecoration',
  'typography',
  'fill',
]);

/** Penpot `token-attr->shape-attr`. */
export function tokenAttrToShapeAttr(tokenAttr: string): string {
  switch (tokenAttr) {
    case 'fill':
      return 'fills';
    case 'strokeColor':
    case 'strokeWidth':
    case 'strokeWidthTop':
    case 'strokeWidthRight':
    case 'strokeWidthBottom':
    case 'strokeWidthLeft':
      return 'strokes';
    default:
      return tokenAttr;
  }
}

/** Penpot `get-token-groups`: groups touched by applying/unapplying tokens. */
export function tokenGroups(shape: ShapeRecord, newApplied: unknown, v221 = false): Set<Group> {
  const oldA = (shape.appliedTokens ?? {}) as Record<string, unknown>;
  const newA = (newApplied ?? {}) as Record<string, unknown>;
  const changed = TOKEN_ATTR_KEYS.filter((k) => !deepEqual(oldA[k], newA[k]));
  const groups = new Set<Group>();
  for (const k of changed) {
    if (v221 && shape.type === 'text' && k in TOKEN_TEXT_GROUPS) {
      for (const g of [...TOKEN_TEXT_GROUPS[k]!, 'content-group']) groups.add(g);
      continue;
    }
    const g = resolveSyncGroup(shape.type, tokenAttrToShapeAttr(k));
    if (g) groups.add(g);
  }
  if (
    !v221 &&
    shape.type === 'text' &&
    groups.size > 0 &&
    changed.some((k) => TOKEN_ATTRS_IN_TEXT_CONTENT.has(k))
  ) {
    groups.add('content-group');
    groups.add('text-content-attribute');
  }
  return groups;
}

// ---------------------------------------------------------------------------
// Value comparison (Penpot `close-attrs?`)
// ---------------------------------------------------------------------------

const FLOAT_PRECISION = 0.001;

function closeNum(a: unknown, b: unknown, precision: number): boolean {
  return typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < precision;
}

function closePoints(a: unknown, b: unknown, precision: number): boolean {
  // Penpot zips the two lists (extra elements are ignored), then compares x/y.
  const aa = Array.isArray(a) ? a : [];
  const bb = Array.isArray(b) ? b : [];
  const n = Math.min(aa.length, bb.length);
  for (let i = 0; i < n; i++) {
    const p = aa[i] as Record<string, unknown>;
    const q = bb[i] as Record<string, unknown>;
    if (!closeNum(p?.['x'], q?.['x'], precision) || !closeNum(p?.['y'], q?.['y'], precision))
      return false;
  }
  return true;
}

export function closeAttrs(
  attr: string,
  a: unknown,
  b: unknown,
  precision = FLOAT_PRECISION,
): boolean {
  if (typeof a === 'number' && typeof b === 'number') return closeNum(a, b, precision);
  if (attr === 'selrect') {
    const p = (a ?? {}) as Record<string, unknown>;
    const q = (b ?? {}) as Record<string, unknown>;
    return ['x', 'y', 'x1', 'y1', 'x2', 'y2', 'width', 'height'].every((k) =>
      closeNum(p[k], q[k], precision),
    );
  }
  if (attr === 'points' || attr === 'positionData') return closePoints(a, b, precision);
  return deepEqual(a ?? null, b ?? null);
}

// ---------------------------------------------------------------------------
// Text content diff (Penpot `get-diff-type`)
// ---------------------------------------------------------------------------

/** Text-node attrs that count as an "attribute" change (`text-node-attrs`). */
const TEXT_NODE_ATTRS = new Set([
  'typographyRefId',
  'typographyRefFile',
  'fontId',
  'fontFamily',
  'fontVariantId',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'lineHeight',
  'letterSpacing',
  'textDecoration',
  'textTransform',
  'fills',
]);

const DEFAULT_TEXT_ATTRS: Record<string, string> = {
  fontId: 'sourcesanspro',
  fontFamily: 'sourcesanspro',
  fontVariantId: 'regular',
  fontSize: '14',
  fontWeight: '400',
  fontStyle: 'normal',
  lineHeight: '1.2',
  letterSpacing: '0',
  textTransform: 'none',
  textAlign: 'left',
  textDecoration: 'none',
  textDirection: 'ltr',
};

function isEmptyish(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === 'string' || Array.isArray(v)) return v.length === 0;
  if (typeof v === 'object') return Object.keys(v as object).length === 0;
  return false;
}

/** Penpot `compare-text-attr`: true when the two values differ. */
function textAttrDiffers(key: string, v1: unknown, v2: unknown): boolean {
  if (!TEXT_NODE_ATTRS.has(key)) return false;
  const def = DEFAULT_TEXT_ATTRS[key];
  const norm = (v: unknown) => {
    const s = typeof v === 'number' ? String(v) : v;
    return isEmptyish(s) || s === def ? null : s;
  };
  const a = norm(v1);
  const b = norm(v2);
  if (deepEqual(a, b)) return false;
  if (typeof a === 'string' && typeof b === 'string') {
    const n1 = Number(a);
    const n2 = Number(b);
    if (a.trim() !== '' && b.trim() !== '' && Number.isFinite(n1) && Number.isFinite(n2)) {
      return Math.abs(n1 - n2) > FLOAT_PRECISION;
    }
  }
  return true;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function compareTextContent(a: unknown, b: unknown): Set<string> {
  if (deepEqual(a, b)) return new Set();
  if (isPlainObject(a) !== isPlainObject(b)) return new Set(['text-content-structure']);
  if (!isPlainObject(a) || !isPlainObject(b)) return new Set(['text-content-structure']);
  const acc = new Set<string>();
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  keys.delete('key');
  for (const k of keys) {
    const v1 = a[k];
    const v2 = b[k];
    if (k === 'children') {
      const c1 = Array.isArray(v1) ? v1 : [];
      const c2 = Array.isArray(v2) ? v2 : [];
      if (c1.length !== c2.length) return new Set(['text-content-structure']);
      for (let i = 0; i < c1.length; i++)
        for (const d of compareTextContent(c1[i], c2[i])) acc.add(d);
    } else if (k === 'text') {
      if (v1 !== v2) acc.add('text-content-text');
    } else if (textAttrDiffers(k, v1, v2)) {
      acc.add('text-content-attribute');
    }
  }
  return acc;
}

/** Penpot `get-diff-type` for text `content`. */
export function textContentDiffType(a: unknown, b: unknown): Set<string> {
  return compareTextContent(a, b);
}

// ---------------------------------------------------------------------------
// set-shape-attr
// ---------------------------------------------------------------------------

export interface SetAttrOptions {
  ignoreTouched?: boolean;
  ignoreGeometry?: boolean;
  /** The file is in the 2.21 format (`isPenpot221File`): its groups. */
  v221?: boolean;
}

/**
 * Penpot `set-shape-attr`, mutating `shape` in place: assign (or remove when
 * `val` is null/undefined) the attribute, and on component copies add the
 * attribute's sync group (plus token / text-diff groups) to `touched`,
 * dropping `remoteSynced`.
 */
export function setShapeAttr(
  shape: ShapeRecord,
  attr: string,
  val: unknown,
  opts: SetAttrOptions = {},
): void {
  const type = shape.type;
  const v221 = opts.v221 === true;
  const group = resolveSyncGroup(type, attr, syncAttrs(v221));
  const prev = shape[attr];
  const ignore = opts.ignoreTouched === true || attr === 'positionData';
  const isGeometry =
    (group === 'geometry-group' ||
      group === 'flip-group' ||
      (group === 'content-group' && type === 'path')) &&
    attr !== 'width' &&
    attr !== 'height';
  const equal = isGeometry ? closeAttrs(attr, val, prev, 1) : closeAttrs(attr, val, prev);

  const groups = attr === 'appliedTokens' ? tokenGroups(shape, val, v221) : new Set<string>();
  if (group && !equal && v221 && type === 'text' && attr === 'content') {
    if (inComponentCopy(shape) && !ignore)
      for (const g of changedGroups(prev, val)) groups.add(g).add(group);
  } else if (group && !equal) {
    groups.add(group);
    // taken out of its layout's flow, it keeps the place the layout gave it
    if (v221 && attr === 'layoutItemAbsolute' && val === true) groups.add('geometry-group');
    if (type === 'text' && attr === 'content') {
      for (const d of textContentDiffType(prev, val)) groups.add(d);
    }
  }

  if (
    inComponentCopy(shape) &&
    groups.size > 0 &&
    !ignore &&
    !(opts.ignoreGeometry === true && isGeometry)
  ) {
    const touched = Array.isArray(shape.touched) ? [...shape.touched] : [];
    for (const g of groups) if (!touched.includes(g)) touched.push(g);
    shape.touched = touched;
    delete shape.remoteSynced;
  }

  if (val === null || val === undefined) delete shape[attr];
  else shape[attr] = val;
}
