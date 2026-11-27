/**
 * Shape selectors: the query language `find` and every `edit` op share.
 * All criteria of one selector are ANDed; `any` ORs sub-selectors.
 *
 * String patterns (`name`, path segments, component and token names):
 *   - `"Button"`      exact, case-sensitive
 *   - `"Icon/*"`      glob: `*` matches any run of characters, `?` one
 *   - `"/^btn-\d+$/i"` regular expression (JS syntax, flags allowed)
 */
import type { Uuid } from '../types.ts';

export type ShapeKind =
  | 'frame'
  | 'board'
  | 'group'
  | 'bool'
  | 'boolean'
  | 'rect'
  | 'rectangle'
  | 'circle'
  | 'ellipse'
  | 'path'
  | 'text'
  | 'image'
  | 'svg-raw'
  | 'svg';

export interface ColorQuery {
  /** Hex, `#333` or `#333333` (case-insensitive). */
  color: string;
  /** Max Euclidean RGB distance (0–441). Default 0 = exact match. */
  tolerance?: number;
}

export interface ComponentQuery {
  /** `main` = a component's main instance root, `copy` = a copy head, `any` = either. */
  kind?: 'main' | 'copy' | 'any';
  componentId?: Uuid;
  /** Component name (`Button`) or full path (`Forms / Button`), pattern. */
  name?: string;
}

export interface Selector {
  /** Layer name pattern. */
  name?: string;
  /**
   * Layer path pattern, segments separated by ` / ` with spaces (e.g.
   * `Card / Header / *`; a bare `/` stays part of a layer name).
   * `*` is any single layer name (or a glob inside a segment), `**` any number
   * of layers. Matched against the end of the shape's path; start with `/`
   * to anchor it at the page root.
   */
  path?: string;
  /** Shape type(s). Aliases: board=frame, ellipse=circle, boolean=bool, svg=svg-raw, rectangle=rect. */
  type?: ShapeKind | ShapeKind[];
  /** Text content: substring (case-insensitive) or `/regex/`. Only text shapes match. */
  text?: string;
  /** Applied token name pattern (any attribute, or only `tokenAttr`). */
  token?: string;
  /** Restrict `token` to one applied-token attribute (`fill`, `r1`, `strokeColor`…). With no `token`: has any token on it. */
  tokenAttr?: string;
  /** Fill color (shape fills; for texts also the text fills). */
  fill?: string | ColorQuery;
  /** Stroke color. */
  stroke?: string | ColorQuery;
  /** Fill or stroke color. */
  color?: string | ColorQuery;
  /** Component instances. `true` = any instance head. */
  component?: true | 'main' | 'copy' | 'any' | ComponentQuery;
  /** Has an ancestor (at any depth) with this id or matching this selector. */
  within?: Uuid | Selector;
  /** Direct parent is this id or matches this selector. */
  childOf?: Uuid | Selector;
  /** The shape's own `hidden` flag. */
  hidden?: boolean;
  /** The shape's own lock (`blocked`) flag. */
  locked?: boolean;
  /** Any of these sub-selectors (OR). */
  any?: Selector[];
  /** Keep at most this many matches (layer-panel order). */
  limit?: number;
}

const ALIASES: Record<string, string> = {
  board: 'frame',
  ellipse: 'circle',
  boolean: 'bool',
  svg: 'svg-raw',
  rectangle: 'rect',
};

export function normalizeKind(kind: string): string {
  return ALIASES[kind] ?? kind;
}

const SELECTOR_KEYS = new Set([
  'name',
  'path',
  'type',
  'text',
  'token',
  'tokenAttr',
  'fill',
  'stroke',
  'color',
  'component',
  'within',
  'childOf',
  'hidden',
  'locked',
  'any',
  'limit',
]);

const KINDS = new Set([
  'frame',
  'board',
  'group',
  'bool',
  'boolean',
  'rect',
  'rectangle',
  'circle',
  'ellipse',
  'path',
  'text',
  'image',
  'svg-raw',
  'svg',
]);

/** Readable problems with a selector (unknown keys, bad regex, bad colors). Empty = ok. */
export function checkSelector(sel: unknown, where = 'selector'): string[] {
  const errors: string[] = [];
  if (!sel || typeof sel !== 'object' || Array.isArray(sel)) {
    return [`${where}: expected an object`];
  }
  const s = sel as Record<string, unknown>;
  for (const k of Object.keys(s)) {
    if (!SELECTOR_KEYS.has(k)) {
      errors.push(`${where}: unknown key "${k}" (known: ${[...SELECTOR_KEYS].join(', ')})`);
    }
  }
  for (const k of ['name', 'path', 'text', 'token', 'tokenAttr'] as const) {
    const v = s[k];
    if (v === undefined) continue;
    if (typeof v !== 'string') errors.push(`${where}.${k}: expected a string`);
    else {
      try {
        compilePattern(v);
      } catch (e) {
        errors.push(`${where}.${k}: ${(e as Error).message}`);
      }
    }
  }
  if (s['type'] !== undefined) {
    const list = Array.isArray(s['type']) ? s['type'] : [s['type']];
    for (const t of list) {
      if (typeof t !== 'string' || !KINDS.has(t)) {
        errors.push(`${where}.type: unknown shape type ${JSON.stringify(t)}`);
      }
    }
  }
  for (const k of ['fill', 'stroke', 'color'] as const) {
    const v = s[k];
    if (v === undefined) continue;
    const hex = typeof v === 'string' ? v : (v as ColorQuery | null)?.color;
    if (typeof hex !== 'string' || !parseHex(hex)) {
      errors.push(`${where}.${k}: expected a hex color like #333 or #1a2b3c`);
    }
  }
  for (const k of ['hidden', 'locked'] as const) {
    if (s[k] !== undefined && typeof s[k] !== 'boolean') {
      errors.push(`${where}.${k}: expected true or false`);
    }
  }
  if (s['limit'] !== undefined && (typeof s['limit'] !== 'number' || s['limit'] < 1)) {
    errors.push(`${where}.limit: expected a positive number`);
  }
  for (const k of ['within', 'childOf'] as const) {
    const v = s[k];
    if (v !== undefined && typeof v !== 'string') errors.push(...checkSelector(v, `${where}.${k}`));
  }
  if (s['any'] !== undefined) {
    if (!Array.isArray(s['any'])) errors.push(`${where}.any: expected an array of selectors`);
    else
      (s['any'] as unknown[]).forEach((x, i) =>
        errors.push(...checkSelector(x, `${where}.any[${i}]`)),
      );
  }
  const c = s['component'];
  if (
    c !== undefined &&
    c !== true &&
    c !== 'main' &&
    c !== 'copy' &&
    c !== 'any' &&
    (typeof c !== 'object' || c === null)
  ) {
    errors.push(`${where}.component: expected true, "main", "copy", "any" or an object`);
  }
  return errors;
}

// ---------------------------------------------------------------------------
// Patterns
// ---------------------------------------------------------------------------

export type Pattern = (s: string) => boolean;

const patternCache = new Map<string, Pattern>();

/** Exact, glob (`*`, `?`) or `/regex/flags`. */
export function compilePattern(p: string): Pattern {
  const hit = patternCache.get(p);
  if (hit) return hit;
  let fn: Pattern;
  const re = /^\/(.*)\/([a-z]*)$/s.exec(p);
  if (re && p.length > 1) {
    let rx: RegExp;
    try {
      rx = new RegExp(re[1]!, re[2]);
    } catch (e) {
      throw new Error(`invalid regular expression ${p}: ${(e as Error).message}`);
    }
    fn = (s) => {
      rx.lastIndex = 0;
      return rx.test(s);
    };
  } else if (/[*?]/.test(p)) {
    const src = p
      .split('')
      .map((ch) =>
        ch === '*' ? '.*' : ch === '?' ? '.' : ch.replace(/[.+^${}()|[\]\\/]/g, '\\$&'),
      )
      .join('');
    const rx = new RegExp(`^${src}$`, 's');
    fn = (s) => rx.test(s);
  } else {
    fn = (s) => s === p;
  }
  patternCache.set(p, fn);
  return fn;
}

/** Text queries: substring (case-insensitive) unless written as `/regex/`. */
export function compileTextPattern(p: string): Pattern {
  if (/^\/(.*)\/([a-z]*)$/s.test(p) && p.length > 1) return compilePattern(p);
  const needle = p.toLowerCase();
  return (s) => s.toLowerCase().includes(needle);
}

/** Path pattern → matcher over the list of layer names from the page root. */
export function compilePathPattern(p: string): (names: string[]) => boolean {
  const anchored = p.trimStart().startsWith('/');
  // Only ` / ` (with spaces) separates segments: layer names often carry a
  // bare `/` (`Icon/arrow`).
  const segs = (anchored ? p.trimStart().slice(1) : p)
    .split(/\s+\/\s+/)
    .map((x) => x.trim())
    .filter((x) => x.length > 0);
  const pats = segs.map((s) => (s === '**' ? null : compilePattern(s)));
  const matchFrom = (names: string[], i: number, j: number): boolean => {
    if (j === pats.length) return i === names.length;
    const pat = pats[j];
    if (pat === null) {
      for (let k = i; k <= names.length; k++) if (matchFrom(names, k, j + 1)) return true;
      return false;
    }
    return i < names.length && pat(names[i]!) && matchFrom(names, i + 1, j + 1);
  };
  return (names) => {
    if (anchored) return matchFrom(names, 0, 0);
    for (let start = 0; start <= names.length; start++) if (matchFrom(names, start, 0)) return true;
    return false;
  };
}

// ---------------------------------------------------------------------------
// Colors
// ---------------------------------------------------------------------------

export function parseHex(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  let h = m[1]!;
  if (h.length === 3)
    h = h
      .split('')
      .map((c) => c + c)
      .join('');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

export function colorMatcher(q: string | ColorQuery): (hex: unknown) => boolean {
  const query = typeof q === 'string' ? { color: q } : q;
  const want = parseHex(query.color);
  const tol = query.tolerance ?? 0;
  return (hex) => {
    if (!want || typeof hex !== 'string') return false;
    const got = parseHex(hex);
    if (!got) return false;
    const d = Math.hypot(got[0] - want[0], got[1] - want[1], got[2] - want[2]);
    return d <= tol + 1e-9;
  };
}
