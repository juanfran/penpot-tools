/**
 * Shape selectors: the query language `find` and every `edit` op share.
 * All criteria of one selector are ANDed; `any` ORs sub-selectors.
 *
 * String patterns (`name`, path segments, component and token names):
 *   - `"Button"`      exact, case-sensitive
 *   - `"Icon/*"`      glob: `*` matches any run of characters, `?` one
 *   - `"/^btn-\d+$/i"` regular expression (JS syntax, flags allowed)
 */
import { familyKey } from '@penpot-tools/penpot-text';
import type { Uuid } from '../types.ts';

const KINDS = [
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
] as const;
export type ShapeKind = (typeof KINDS)[number];

export interface ColorQuery {
  /** Hex, `#333` or `#333333` (case-insensitive). */
  color: string;
  /** Max Euclidean RGB distance (0–441). Default 0 = exact match. */
  tolerance?: number;
}

/** A text size in px: exact (`16`, `"16px"`) or a range. */
export type SizeQuery = number | string | { min?: number; max?: number };

export interface ComponentQuery {
  /** `main` = a component's main instance root, `copy` = a copy head, `any` = either. */
  kind?: 'main' | 'copy' | 'any';
  componentId?: Uuid;
  /** Component name (`Button`) or full path (`Forms / Button`), pattern. */
  name?: string;
}

/** Largest `selector.limit` (as find's own `limit`). */
const MAX_SELECTOR_LIMIT = 500;

export interface Selector {
  /** This layer (exact id). Mostly useful inside `any`. */
  id?: Uuid;
  /** One of these layers (exact ids). */
  ids?: Uuid[];
  /**
   * Pattern over the whole layer name, or a list of them (any matches):
   * `Forecast` does not match `Nav / Forecast` (use `path` or a glob for parts).
   */
  name?: string | string[];
  /**
   * Layer path pattern, segments separated by ` / ` with spaces (e.g.
   * `Card / Header / *`; a bare `/` stays part of a layer name).
   * `*` is any single layer name (or a glob inside a segment), `**` any number
   * of layers. Matched against the end of the shape's path; start with `/`
   * to anchor it at the page root. A layer named with ` / ` (`Cards / Desk
   * card`) matches as one segment or as one segment per part.
   */
  path?: string;
  /** Shape type(s). Aliases: board=frame, ellipse=circle, boolean=bool, svg=svg-raw, rectangle=rect. */
  type?: ShapeKind | ShapeKind[];
  /** Text content, case-insensitive: a substring, a glob of the whole text (`*`) or `/regex/`. Only text shapes match. */
  text?: string;
  /** Font of a text (any run): family or font id, any case; a name, glob (`Source*`) or `/regex/`. */
  font?: string;
  /** Size of a text in px (any run; with `font`, the same run). */
  fontSize?: SizeQuery;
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
  /**
   * Component instances. `true` = any instance head. `false` = plain layers:
   * not a main or copy head and not inside a copy (layers inside a main match).
   */
  component?: boolean | 'main' | 'copy' | 'any' | ComponentQuery;
  /** Has an ancestor (at any depth) with this id or matching this selector. */
  within?: Uuid | Selector;
  /** Has a descendant (at any depth) matching this selector. */
  has?: Selector;
  /** Direct parent is this id or matches this selector. */
  childOf?: Uuid | Selector;
  /** The shape's own `hidden` flag. */
  hidden?: boolean;
  /** The shape's own lock (`blocked`) flag. */
  locked?: boolean;
  /** Any of these sub-selectors (OR). */
  any?: Selector[];
  /**
   * Only the first N matches (layer-panel order), at most
   * {@link MAX_SELECTOR_LIMIT}: what an op targets, the set `find` pages
   * through with its own `limit` / `offset`. Top level only: refused in a
   * sub-selector (`any`, `within`, `childOf`, `has`), where it would cap
   * nothing.
   */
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
  'id',
  'ids',
  'name',
  'path',
  'type',
  'text',
  'font',
  'fontSize',
  'token',
  'tokenAttr',
  'fill',
  'stroke',
  'color',
  'component',
  'within',
  'childOf',
  'has',
  'hidden',
  'locked',
  'any',
  'limit',
]);

/**
 * Readable problems with a selector (unknown keys, bad regex, bad colors).
 * Empty = ok. `nested`: a sub-selector (no `limit`).
 */
export function checkSelector(sel: unknown, where = 'selector', nested = false): string[] {
  const errors: string[] = [];
  if (!sel || typeof sel !== 'object' || Array.isArray(sel)) {
    return [`${where}: expected an object`];
  }
  const s = sel as Record<string, unknown>;
  for (const k of Object.keys(s)) {
    if (k === 'offset') {
      errors.push(
        `${where}.offset: not a selector key; pass offset next to the selector (find({ selector, limit, offset }))`,
      );
    } else if (!SELECTOR_KEYS.has(k)) {
      errors.push(`${where}: unknown key "${k}" (known: ${[...SELECTOR_KEYS].join(', ')})`);
    }
  }
  for (const k of ['name', 'path', 'text', 'font', 'token', 'tokenAttr'] as const) {
    const v = s[k];
    if (v === undefined) continue;
    const list = k === 'name' && Array.isArray(v) ? (v as unknown[]) : [v];
    if (k === 'name' && Array.isArray(v) && v.length === 0)
      errors.push(`${where}.name: expected a name or a non-empty list of names`);
    for (const x of list) {
      if (typeof x !== 'string')
        errors.push(
          `${where}.${k}: expected a string${k === 'name' ? ' or a list of strings' : ''}`,
        );
      else {
        try {
          compilePattern(x);
        } catch (e) {
          errors.push(`${where}.${k}: ${(e as Error).message}`);
        }
      }
    }
  }
  if (s['type'] !== undefined) {
    const list = Array.isArray(s['type']) ? s['type'] : [s['type']];
    for (const t of list) {
      if (typeof t !== 'string' || !(KINDS as readonly string[]).includes(t)) {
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
  if (s['fontSize'] !== undefined && !sizeMatcher(s['fontSize']))
    errors.push(`${where}.fontSize: expected px (16) or a range ({min: 12, max: 16})`);
  if (s['id'] !== undefined && (typeof s['id'] !== 'string' || !s['id']))
    errors.push(`${where}.id: expected a layer id`);
  if (
    s['ids'] !== undefined &&
    (!Array.isArray(s['ids']) ||
      s['ids'].length === 0 ||
      s['ids'].some((x) => typeof x !== 'string' || !x))
  )
    errors.push(`${where}.ids: expected a non-empty list of layer ids`);
  for (const k of ['hidden', 'locked'] as const) {
    if (s[k] !== undefined && typeof s[k] !== 'boolean') {
      errors.push(`${where}.${k}: expected true or false`);
    }
  }
  if (s['limit'] !== undefined) {
    if (nested)
      errors.push(
        `${where}.limit: limit caps the whole selector's matches; put it at the top level, not in a sub-selector`,
      );
    else if (typeof s['limit'] !== 'number' || !Number.isInteger(s['limit']) || s['limit'] < 1)
      errors.push(`${where}.limit: expected a positive whole number`);
    else if (s['limit'] > MAX_SELECTOR_LIMIT)
      errors.push(
        `${where}.limit: at most ${MAX_SELECTOR_LIMIT} (omit it to match every layer; find pages with limit/offset)`,
      );
  }
  for (const k of ['within', 'childOf'] as const) {
    const v = s[k];
    if (v !== undefined && typeof v !== 'string')
      errors.push(...checkSelector(v, `${where}.${k}`, true));
  }
  if (s['has'] !== undefined) {
    if (typeof s['has'] === 'string')
      errors.push(`${where}.has: expected a selector (use within/childOf for ids)`);
    else errors.push(...checkSelector(s['has'], `${where}.has`, true));
  }
  if (s['any'] !== undefined) {
    if (!Array.isArray(s['any'])) errors.push(`${where}.any: expected an array of selectors`);
    else
      (s['any'] as unknown[]).forEach((x, i) =>
        errors.push(...checkSelector(x, `${where}.any[${i}]`, true)),
      );
  }
  const c = s['component'];
  if (
    c !== undefined &&
    typeof c !== 'boolean' &&
    c !== 'main' &&
    c !== 'copy' &&
    c !== 'any' &&
    (typeof c !== 'object' || c === null)
  ) {
    errors.push(`${where}.component: expected true, false, "main", "copy", "any" or an object`);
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
  if (re) {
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

/** A name pattern or a list of them: matches when any does. */
export function compileNamePattern(p: string | readonly string[]): Pattern {
  if (typeof p === 'string') return compilePattern(p);
  const ps = p.map(compilePattern);
  return (s) => ps.some((f) => f(s));
}

/**
 * Text queries, case-insensitive: a substring, or with `*` the whole text
 * (`*buy*`, `Buy*`; a literal `*` still matches as a substring). `/regex/`
 * as written.
 */
export function compileTextPattern(p: string): Pattern {
  if (/^\/(.*)\/([a-z]*)$/s.test(p)) return compilePattern(p);
  const needle = p.toLowerCase();
  const glob = needle.includes('*')
    ? new RegExp(`^${needle.split('*').map(escapeRegExp).join('.*')}$`, 's')
    : undefined;
  return (s) => {
    const t = s.toLowerCase();
    return t.includes(needle) || !!glob?.test(t);
  };
}

/**
 * Font queries, case-insensitive, against the names one font goes by (family,
 * id, display name): `inter`, `Source*`, `/regex/` as written.
 */
export function compileFontPattern(p: string): (names: readonly string[]) => boolean {
  if (/^\/(.*)\/([a-z]*)$/s.test(p)) return (names) => names.some(compilePattern(p));
  const fits = compilePattern(familyKey(p));
  return (names) => names.some((n) => fits(familyKey(n)));
}

/** A {@link SizeQuery} as a test, or undefined when it is not one. */
export function sizeMatcher(q: unknown): ((size: number) => boolean) | undefined {
  if (q && typeof q === 'object') {
    const { min, max, ...rest } = q as { min?: unknown; max?: unknown };
    const bounds = [min, max].filter((x) => x !== undefined);
    if (Object.keys(rest).length || !bounds.length) return undefined;
    if (bounds.some((x) => typeof x !== 'number' || !Number.isFinite(x))) return undefined;
    const [lo, hi] = [(min as number) ?? -Infinity, (max as number) ?? Infinity];
    return (n) => n >= lo - 0.001 && n <= hi + 0.001;
  }
  const want = typeof q === 'string' ? Number(q.trim().replace(/px$/, '') || NaN) : q;
  if (typeof want !== 'number' || !Number.isFinite(want)) return undefined;
  return (n) => Math.abs(n - want) < 0.001;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/**
 * `sel` with every `$N` / `$N.k` it names as a layer (`id`, `ids`, `within`,
 * `childOf`, at any depth) replaced by what `resolve` gives for it.
 */
export function resolveSelectorRefs(sel: Selector, resolve: (ref: string) => Uuid[]): Selector {
  const isRef = (v: unknown): v is string => typeof v === 'string' && v.startsWith('$');
  const out: Selector = { ...sel };
  if (isRef(out.id)) {
    const found = resolve(out.id);
    delete out.id;
    out.ids = out.ids ? out.ids.filter((x) => found.includes(x)) : found;
  } else if (Array.isArray(out.ids))
    out.ids = out.ids.flatMap((x) => (isRef(x) ? resolve(x) : [x]));
  const deep = <T>(v: T): T | Selector =>
    v && typeof v === 'object' ? resolveSelectorRefs(v as Selector, resolve) : v;
  for (const k of ['within', 'childOf'] as const) {
    const v = out[k];
    if (v !== undefined) out[k] = isRef(v) ? { ids: resolve(v) } : deep(v);
  }
  if (out.has) out.has = deep(out.has);
  if (Array.isArray(out.any)) out.any = out.any.map(deep);
  return out;
}

/** ` / ` (with spaces) separates path segments; a bare `/` is part of a name. */
export const SEG_SEP = /\s+\/\s+/;

/**
 * Path pattern → matcher over the list of layer names from the page root.
 * Layer names may themselves contain ` / ` (component mains and copies are
 * named with their path, `Cards / Desk card`): a run of pattern segments can
 * match the parts of one such name, and the first layer of an unanchored
 * match may be entered at any of its ` / ` parts (`Desk card / Title`).
 */
export function compilePathPattern(p: string): (names: string[]) => boolean {
  const anchored = p.trimStart().startsWith('/');
  const segs = (anchored ? p.trimStart().slice(1) : p)
    .split(SEG_SEP)
    .map((x) => x.trim())
    .filter((x) => x.length > 0);
  const pats = segs.map((s) => (s === '**' ? null : compilePattern(s)));
  return (names) => {
    const parts = names.map((n) => n.split(SEG_SEP));
    const memo = new Map<number, boolean>();
    // Layers i.. against segments j..; `off` > 0 enters layer i at its part `off`.
    const from = (i: number, j: number, off = 0): boolean => {
      const key = (i * (pats.length + 1) + j) * 64 + off;
      const hit = memo.get(key);
      if (hit !== undefined) return hit;
      let r = false;
      if (j === pats.length) r = i === names.length && off === 0;
      else if (pats[j] === null) {
        for (let k = i; k <= names.length && !r; k++) r = from(k, j + 1);
      } else if (i < names.length) {
        const ps = parts[i]!;
        const whole = off === 0 ? names[i]! : ps.slice(off).join(' / ');
        // one segment for the (rest of the) name…
        r = pats[j]!(whole) && from(i + 1, j + 1);
        // …or one segment per ` / ` part of it
        const n = ps.length - off;
        if (!r && n > 1 && j + n <= pats.length) {
          let all = true;
          for (let t = 0; t < n && all; t++)
            all = pats[j + t] !== null && pats[j + t]!(ps[off + t]!);
          r = all && from(i + 1, j + n);
        }
      }
      memo.set(key, r);
      return r;
    };
    if (anchored) return from(0, 0);
    for (let i = 0; i <= names.length; i++) {
      if (from(i, 0)) return true;
      const n = i < names.length ? Math.min(parts[i]!.length, 64) : 0;
      for (let off = 1; off < n; off++) if (from(i, 0, off)) return true;
    }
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
