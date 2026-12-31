/**
 * Token types and the shape attributes ("token attributes", the keys of a
 * shape's `appliedTokens`) each type can be applied to.
 *
 * Spec (read, not copied): `types/token.cljc` (`*-keys` sets,
 * `shape-type->attributes`, `tokens-by-input`) and `token-properties` in
 * `workspace/tokens/application.cljs` (default `attributes` and
 * `all-attributes` per type). Keys are camelCase, as the JSON API stores
 * them (`strokeColor`, `layoutItemMinW`, `strokeWidthTop`).
 */
import { TOKEN_TYPES } from '@penpot-tools/penpot-model';
import type { TokenType } from '@penpot-tools/penpot-model';

export type { TokenType };
export { TOKEN_TYPES };

export const RADIUS_KEYS = ['r1', 'r2', 'r3', 'r4'] as const;
export const COLOR_KEYS = ['fill', 'strokeColor'] as const;
export const SIZING_BASE_KEYS = ['width', 'height'] as const;
export const SIZING_LAYOUT_ITEM_KEYS = [
  'layoutItemMinW',
  'layoutItemMaxW',
  'layoutItemMinH',
  'layoutItemMaxH',
] as const;
export const SIZING_KEYS = [...SIZING_BASE_KEYS, ...SIZING_LAYOUT_ITEM_KEYS] as const;
export const GAP_KEYS = ['rowGap', 'columnGap'] as const;
export const PADDING_KEYS = ['p1', 'p2', 'p3', 'p4'] as const;
export const MARGIN_KEYS = ['m1', 'm2', 'm3', 'm4'] as const;
export const SPACING_KEYS = [...GAP_KEYS, ...PADDING_KEYS, ...MARGIN_KEYS] as const;
export const STROKE_WIDTH_KEYS = [
  'strokeWidthTop',
  'strokeWidthRight',
  'strokeWidthBottom',
  'strokeWidthLeft',
] as const;
export const AXIS_KEYS = ['x', 'y'] as const;
/** Atomic typography attributes (+ `typography`, the composite one). */
export const TYPOGRAPHY_ATOMIC_KEYS = [
  'fontFamily',
  'fontSize',
  'fontWeight',
  'letterSpacing',
  'lineHeight',
  'textCase',
  'textDecoration',
] as const;
export const TYPOGRAPHY_KEYS = [...TYPOGRAPHY_ATOMIC_KEYS, 'typography'] as const;
export const NUMBER_KEYS = ['lineHeight', 'rotation'] as const;

export type TokenAttr =
  | (typeof RADIUS_KEYS)[number]
  | (typeof COLOR_KEYS)[number]
  | (typeof SIZING_KEYS)[number]
  | (typeof SPACING_KEYS)[number]
  | (typeof STROKE_WIDTH_KEYS)[number]
  | (typeof AXIS_KEYS)[number]
  | (typeof TYPOGRAPHY_KEYS)[number]
  | 'rotation'
  | 'opacity'
  | 'shadow';

const DIMENSIONS_KEYS: readonly TokenAttr[] = [
  ...SPACING_KEYS,
  ...SIZING_KEYS,
  ...RADIUS_KEYS,
  ...AXIS_KEYS,
  ...STROKE_WIDTH_KEYS,
];

export interface TokenTypeInfo {
  /** Attributes the token goes on when the caller names none (Penpot's pill click). */
  defaults: readonly TokenAttr[];
  /** Every attribute the type may be applied to. Empty: the type is not appliable. */
  all: readonly TokenAttr[];
  /** DTCG `$type`. */
  dtcg: string;
}

/** `token-properties` + `token-type->dtcg-token-type`. */
export const TOKEN_TYPE_INFO: Readonly<Record<TokenType, TokenTypeInfo>> = {
  'border-radius': { defaults: RADIUS_KEYS, all: RADIUS_KEYS, dtcg: 'borderRadius' },
  shadow: { defaults: ['shadow'], all: ['shadow'], dtcg: 'shadow' },
  color: { defaults: ['fill'], all: COLOR_KEYS, dtcg: 'color' },
  'font-size': { defaults: ['fontSize'], all: ['fontSize'], dtcg: 'fontSizes' },
  'letter-spacing': { defaults: ['letterSpacing'], all: ['letterSpacing'], dtcg: 'letterSpacing' },
  'font-family': { defaults: ['fontFamily'], all: ['fontFamily'], dtcg: 'fontFamilies' },
  'text-case': { defaults: ['textCase'], all: ['textCase'], dtcg: 'textCase' },
  'font-weight': { defaults: ['fontWeight'], all: ['fontWeight'], dtcg: 'fontWeights' },
  typography: { defaults: ['typography'], all: ['typography'], dtcg: 'typography' },
  'text-decoration': {
    defaults: ['textDecoration'],
    all: ['textDecoration'],
    dtcg: 'textDecoration',
  },
  'stroke-width': { defaults: STROKE_WIDTH_KEYS, all: STROKE_WIDTH_KEYS, dtcg: 'borderWidth' },
  sizing: { defaults: SIZING_BASE_KEYS, all: SIZING_KEYS, dtcg: 'sizing' },
  dimensions: { defaults: SIZING_BASE_KEYS, all: DIMENSIONS_KEYS, dtcg: 'dimension' },
  opacity: { defaults: ['opacity'], all: ['opacity'], dtcg: 'opacity' },
  number: { defaults: ['rotation'], all: NUMBER_KEYS, dtcg: 'number' },
  rotation: { defaults: ['rotation'], all: ['rotation'], dtcg: 'rotation' },
  spacing: { defaults: GAP_KEYS, all: SPACING_KEYS, dtcg: 'spacing' },
  boolean: { defaults: [], all: [], dtcg: 'boolean' },
  string: { defaults: [], all: [], dtcg: 'string' },
  other: { defaults: [], all: [], dtcg: 'other' },
};

export function isTokenType(t: unknown): t is TokenType {
  return typeof t === 'string' && (TOKEN_TYPES as readonly string[]).includes(t);
}

/** DTCG / Tokens Studio `$type` → Penpot type (`dtcg-token-type->token-type`, with its legacy aliases). */
export const DTCG_TO_TOKEN_TYPE: Readonly<Record<string, TokenType>> = (() => {
  const m: Record<string, TokenType> = {};
  for (const [t, info] of Object.entries(TOKEN_TYPE_INFO)) m[info.dtcg] = t as TokenType;
  Object.assign(m, {
    fontWeight: 'font-weight',
    fontSize: 'font-size',
    fontFamily: 'font-family',
    boxShadow: 'shadow',
    // Penpot's own names are accepted too.
    ...Object.fromEntries((TOKEN_TYPES as readonly string[]).map((t) => [t, t])),
  });
  return m;
})();

/** Token attributes Penpot keeps inside the text content of text shapes. */
export const ATTRS_IN_TEXT_CONTENT: ReadonlySet<string> = new Set<string>([
  ...TYPOGRAPHY_KEYS,
  'fill',
]);

// ---------------------------------------------------------------------------
// Which attributes a shape accepts (`shape-type->attributes`)
// ---------------------------------------------------------------------------

const GENERIC: readonly TokenAttr[] = [
  ...COLOR_KEYS,
  ...STROKE_WIDTH_KEYS,
  'rotation',
  ...SIZING_KEYS,
  'opacity',
  'shadow',
  ...AXIS_KEYS,
];
const RECT: readonly TokenAttr[] = [...GENERIC, ...RADIUS_KEYS];
const FRAME_WITH_LAYOUT: readonly TokenAttr[] = [...RECT, ...GAP_KEYS, ...PADDING_KEYS];
const TEXT: readonly TokenAttr[] = [...GENERIC, ...TYPOGRAPHY_KEYS, ...NUMBER_KEYS];

/**
 * Attributes a shape of `type` accepts. `hasLayout`: the shape is a flex/grid
 * board. Margins (`m1..m4`) are not here: they depend on the parent (see
 * {@link appliableAttrs}). Groups accept no tokens.
 */
export function shapeTypeAttributes(type: string | undefined, hasLayout: boolean): Set<TokenAttr> {
  switch (type) {
    case 'bool':
    case 'circle':
    case 'path':
    case 'svg-raw':
      return new Set(GENERIC);
    case 'rect':
    case 'image':
      return new Set(RECT);
    case 'frame':
      return new Set(hasLayout ? FRAME_WITH_LAYOUT : RECT);
    case 'text':
      return new Set(TEXT);
    default:
      return new Set();
  }
}

/**
 * Attributes of `attrs` that can go on this shape. Mirrors the filter in
 * Penpot's `apply-token`: margins need a flex/grid parent, the rest
 * {@link shapeTypeAttributes}.
 */
export function appliableAttrs(
  attrs: readonly TokenAttr[],
  shape: { type?: string; layout?: unknown },
  parentHasLayout: boolean,
): TokenAttr[] {
  const allowed = shapeTypeAttributes(shape.type, !!shape.layout);
  return attrs.filter((a) =>
    (MARGIN_KEYS as readonly string[]).includes(a) ? parentHasLayout : allowed.has(a),
  );
}

// ---------------------------------------------------------------------------
// Attribute names given by callers
// ---------------------------------------------------------------------------

/** Every token attribute key Penpot knows (`all-keys` in `types/token.cljc`), camelCase. */
export const TOKEN_ATTR_KEYS: readonly TokenAttr[] = [
  ...AXIS_KEYS,
  ...RADIUS_KEYS,
  ...COLOR_KEYS,
  ...SIZING_KEYS,
  ...SPACING_KEYS,
  ...STROKE_WIDTH_KEYS,
  'rotation',
  'opacity',
  'shadow',
  ...TYPOGRAPHY_KEYS,
];

const ALL_ATTRS: ReadonlySet<string> = new Set(TOKEN_ATTR_KEYS);

/** Group names a caller may use instead of listing the keys. */
const ATTR_ALIASES: Readonly<Record<string, readonly TokenAttr[]>> = {
  radius: RADIUS_KEYS,
  borderRadius: RADIUS_KEYS,
  stroke: ['strokeColor'],
  strokeWidth: STROKE_WIDTH_KEYS,
  gap: GAP_KEYS,
  padding: PADDING_KEYS,
  margin: MARGIN_KEYS,
  size: SIZING_BASE_KEYS,
  textTransform: ['textCase'],
  minWidth: ['layoutItemMinW'],
  maxWidth: ['layoutItemMaxW'],
  minHeight: ['layoutItemMinH'],
  maxHeight: ['layoutItemMaxH'],
  paddingTop: ['p1'],
  paddingRight: ['p2'],
  paddingBottom: ['p3'],
  paddingLeft: ['p4'],
  marginTop: ['m1'],
  marginRight: ['m2'],
  marginBottom: ['m3'],
  marginLeft: ['m4'],
  radiusTopLeft: ['r1'],
  radiusTopRight: ['r2'],
  radiusBottomRight: ['r3'],
  radiusBottomLeft: ['r4'],
};

export function camelCase(s: string): string {
  return s.replace(/[-_]+([a-z0-9])/gi, (_, c: string) => c.toUpperCase());
}

export function kebabCase(s: string): string {
  return s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
}

/**
 * Normalise caller attribute names (camelCase, kebab-case or an alias such as
 * `padding`) to token attributes. Unknown names are returned in `unknown`.
 */
export function normalizeAttrs(names: readonly string[]): {
  attrs: TokenAttr[];
  unknown: string[];
} {
  const attrs: TokenAttr[] = [];
  const unknown: string[] = [];
  for (const raw of names) {
    const n = camelCase(String(raw).trim());
    const alias = ATTR_ALIASES[n];
    const add = (a: TokenAttr) => {
      if (!attrs.includes(a)) attrs.push(a);
    };
    if (alias) alias.forEach(add);
    else if (ALL_ATTRS.has(n)) add(n as TokenAttr);
    else unknown.push(String(raw));
  }
  return { attrs, unknown };
}

export function isTokenAttr(k: string): k is TokenAttr {
  return ALL_ATTRS.has(k);
}
