/**
 * Our own token resolver: references, math, units, colours and the
 * composite types, through the active themes / sets the way Penpot resolves
 * them before applying a token (`resolve-tokens` in `style_dictionary.cljs`
 * and `tokenscript.cljs`, `get-tokens-in-active-sets` in
 * `common/files/tokens.cljc`). Rules are listed in `tokens/README.md`.
 *
 * Output values are what Penpot calls `resolved-value`: ready to be written
 * into shape attributes (numbers in px, colours as hex, composites as maps).
 */
import type { ReplicaFile, TokenModel, TokensLibModel, Uuid } from '../types.ts';
import { camelCase } from './attributes.ts';
import { colorToString, parseTokenColor } from './color.ts';
import { evaluate, formatQuantity, MathError, type Quantity } from './math.ts';
import { activeSets, effectiveStatus } from './status.ts';
import { effectiveTokensLib } from './source.ts';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface ResolvedTypography {
  fontFamily?: string[];
  /** px. */
  fontSize?: number;
  /** `400`, `700 italic`… (already normalised from aliases such as `bold`). */
  fontWeight?: string;
  /** px. */
  letterSpacing?: number;
  /** Ratio of the font size (Penpot stores no px line height). */
  lineHeight?: number;
  textCase?: string;
  textDecoration?: string;
  paragraphSpacing?: number;
}

export interface ResolvedShadow {
  offsetX: number;
  offsetY: number;
  blur: number;
  spread: number;
  /** `#rrggbb`, or `rgba(…)` when translucent. */
  color: string;
  inset: boolean;
}

export type ResolvedValue = number | string | string[] | ResolvedTypography | ResolvedShadow[];

export interface ResolvedToken {
  name: string;
  type: string;
  /** The stored (unresolved) value. */
  value: unknown;
  /** Undefined when `errors` is not empty. */
  resolved: ResolvedValue | undefined;
  errors: string[];
  warnings: string[];
  /** Names referenced directly by the value. */
  references: string[];
  id?: Uuid;
  setId?: Uuid;
  setName?: string;
}

export interface InputToken {
  name: string;
  type: string;
  value: unknown;
  id?: Uuid;
  setId?: Uuid;
  setName?: string;
}

export interface ResolveOptions {
  /**
   * `active` (default): tokens of the active sets, as Penpot resolves them to
   * apply a token. `all`: every set in library order (what Penpot's token form
   * resolves against while editing).
   */
  scope?: 'active' | 'all';
  /** Also include this set when it is not active, with the lowest precedence (Penpot `*-force`). */
  forceSetId?: Uuid;
  /** Move this set last so its tokens win (Penpot `get-token-sets-for-edit`). */
  editSetId?: Uuid;
  /** Tokens added on top of everything (drafts being validated). */
  extra?: readonly InputToken[];
  /** px per `rem`. Default: the file's base font size, else 16. */
  baseFontSize?: number;
}

export class TokenResolveError extends Error {
  constructor(
    message: string,
    readonly kind:
      | 'missing-reference'
      | 'circular-reference'
      | 'invalid-value'
      | 'broken-reference',
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

/** Tokens of `file` in resolution order (see {@link ResolveOptions}). */
export function tokensInScope(file: ReplicaFile, opts: ResolveOptions = {}): InputToken[] {
  const lib: TokensLibModel = effectiveTokensLib(file) ?? {
    sets: [],
    themes: [],
    activeThemes: [],
  };
  let sets = opts.scope === 'all' ? [...lib.sets] : activeSets(lib, effectiveStatus(file));
  if (opts.forceSetId && !sets.some((s) => s.id === opts.forceSetId)) {
    const forced = lib.sets.find((s) => s.id === opts.forceSetId);
    if (forced) sets = [forced, ...sets];
  }
  if (opts.editSetId) {
    const target = sets.find((s) => s.id === opts.editSetId);
    if (target) sets = [...sets.filter((s) => s !== target), target];
  }
  const out: InputToken[] = [];
  for (const s of sets) {
    for (const t of s.tokens) {
      out.push({
        name: t.name,
        type: t.type,
        value: t.value,
        id: t.id,
        setId: s.id,
        setName: s.name,
      });
    }
  }
  return [...out, ...(opts.extra ?? [])];
}

/** Base font size of the file (`data.options.baseFontSize`, default 16px). */
export function baseFontSizeOf(file: ReplicaFile): number {
  const raw = (file.data as unknown as { options?: { baseFontSize?: unknown } }).options
    ?.baseFontSize;
  const n = typeof raw === 'number' ? raw : parseFloat(String(raw ?? ''));
  return Number.isFinite(n) && n > 0 ? n : 16;
}

/**
 * Resolve every token in scope. Later tokens with the same name override
 * earlier ones (later sets win). Keys are token names.
 */
export function resolveTokens(
  file: ReplicaFile,
  opts: ResolveOptions = {},
): Map<string, ResolvedToken> {
  return resolveTokenList(tokensInScope(file, opts), {
    baseFontSize: opts.baseFontSize ?? baseFontSizeOf(file),
  });
}

/** Resolve a plain list of tokens (later entries override earlier ones with the same name). */
export function resolveTokenList(
  tokens: Iterable<InputToken>,
  opts: { baseFontSize?: number } = {},
): Map<string, ResolvedToken> {
  const merged = new Map<string, InputToken>();
  for (const t of tokens) {
    merged.delete(t.name);
    merged.set(t.name, t);
  }
  const r = new Resolver(merged, opts.baseFontSize ?? 16);
  const out = new Map<string, ResolvedToken>();
  for (const name of merged.keys()) out.set(name, r.get(name));
  return out;
}

/** Resolve one value of `type` against `file`'s tokens without storing it. */
export function resolveValue(
  file: ReplicaFile,
  type: string,
  value: unknown,
  opts: ResolveOptions = {},
): ResolvedToken {
  const name = '\u0000draft';
  const map = resolveTokens(file, {
    ...opts,
    extra: [...(opts.extra ?? []), { name, type, value }],
  });
  return { ...map.get(name)!, name: '' };
}

/** `{a.b}` references in a value (strings, maps and lists). Penpot `find-token-value-references`. */
export function findReferences(value: unknown): string[] {
  const out = new Set<string>();
  const walk = (v: unknown) => {
    if (typeof v === 'string') for (const m of v.matchAll(/\{([^}]*)\}/g)) out.add(m[1]!.trim());
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(value);
  return [...out];
}

/** Penpot `update-token-value-references`: rename `{old}` to `{new}` everywhere in a value. */
export function renameReferences(value: unknown, from: string, to: string): unknown {
  if (typeof value === 'string') return value.split(`{${from}}`).join(`{${to}}`);
  if (Array.isArray(value)) return value.map((v) => renameReferences(v, from, to));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, renameReferences(v, from, to)]),
    );
  }
  return value;
}

// ---------------------------------------------------------------------------
// Font weight / text keywords (types/token.cljc)
// ---------------------------------------------------------------------------

const FONT_WEIGHT_ALIASES: Readonly<Record<string, readonly string[]>> = {
  '100': ['thin', 'hairline'],
  '200': [
    'ultra light',
    'extralight',
    'extraleicht',
    'extra-light',
    'ultra-light',
    'ultralight',
    'extra light',
  ],
  '300': ['light', 'leicht'],
  '400': ['book', 'normal', 'buch', 'regular'],
  '500': ['kräftig', 'medium', 'kraeftig'],
  '600': ['demi-bold', 'halbfett', 'demibold', 'demi bold', 'semibold', 'semi bold', 'semi-bold'],
  '700': ['dreiviertelfett', 'bold'],
  '800': ['extrabold', 'fett', 'extra-bold', 'ultrabold', 'ultra-bold', 'extra bold', 'ultra bold'],
  '900': ['heavy', 'black', 'extrafett'],
  '950': ['extra-black', 'extra black', 'ultra-black', 'ultra black'],
};
const FONT_WEIGHT_MAP = new Map<string, string>(
  Object.entries(FONT_WEIGHT_ALIASES).flatMap(([w, names]) => names.map((n) => [n, w] as const)),
);

/** Penpot `valid-font-weight-variant`: `bold italic` → `{weight: '700', style: 'italic'}`. */
export function parseFontWeightToken(value: unknown): { weight: string; style?: 'italic' } | null {
  const m = /^(.+?)\s*(italic)?$/.exec(String(value).toLowerCase().trim());
  if (!m) return null;
  const weight = FONT_WEIGHT_MAP.get(m[1]!) ?? m[1]!;
  if (!(weight in FONT_WEIGHT_ALIASES)) return null;
  return m[2] ? { weight, style: 'italic' } : { weight };
}

export const TEXT_CASE_VALUES = ['none', 'uppercase', 'lowercase', 'capitalize'] as const;
export const TEXT_DECORATION_VALUES = ['none', 'underline', 'strike-through'] as const;

/** Penpot `split-font-family`. */
export function splitFontFamily(v: string): string[] {
  return v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

// ---------------------------------------------------------------------------
// Resolver
// ---------------------------------------------------------------------------

/** px-valued types: unitless and `px` are px, `rem` converts with the base font size. */
/** Token types whose bare numbers are px. */
export const PX_TYPES: ReadonlySet<string> = new Set([
  'sizing',
  'spacing',
  'dimensions',
  'border-radius',
  'stroke-width',
  'font-size',
  'letter-spacing',
]);
const SAFE = Number.MAX_SAFE_INTEGER;

type Composite = ResolvedTypography | ResolvedShadow[];

interface Out {
  value: ResolvedValue;
  /** Text to put in place of `{name}` inside another token's expression; null for composites. */
  subst: string | null;
  warnings: string[];
}

class Resolver {
  private readonly done = new Map<string, ResolvedToken>();
  /** Text that replaces `{name}` inside expressions (null for composites). */
  private readonly subst = new Map<string, string | null>();
  private readonly stack: string[] = [];

  constructor(
    private readonly tokens: Map<string, InputToken>,
    private readonly remPx: number,
  ) {}

  get(name: string): ResolvedToken {
    const cached = this.done.get(name);
    if (cached) return cached;
    const t = this.tokens.get(name)!;
    const base: ResolvedToken = {
      name: t.name,
      type: t.type,
      value: t.value,
      resolved: undefined,
      errors: [],
      warnings: [],
      references: findReferences(t.value),
      ...(t.id ? { id: t.id } : {}),
      ...(t.setId ? { setId: t.setId } : {}),
      ...(t.setName ? { setName: t.setName } : {}),
    };
    this.stack.push(name);
    try {
      if (t.value === null || t.value === undefined || t.value === '') {
        throw new TokenResolveError('the token has no value', 'invalid-value');
      }
      const out = this.resolveTyped(t.type, t.value);
      base.resolved = out.value;
      base.warnings.push(...out.warnings);
      this.subst.set(name, out.subst);
    } catch (e) {
      if (e instanceof TokenResolveError || e instanceof MathError) base.errors.push(e.message);
      else throw e;
    } finally {
      this.stack.pop();
    }
    this.done.set(name, base);
    return base;
  }

  /** The resolved token behind `{name}`, failing on missing / cyclic / broken refs. */
  private ref(name: string): ResolvedToken {
    if (this.stack.includes(name)) {
      const cycle = [...this.stack.slice(this.stack.indexOf(name)), name];
      throw new TokenResolveError(`circular reference: ${cycle.join(' → ')}`, 'circular-reference');
    }
    if (!this.tokens.has(name)) {
      throw new TokenResolveError(`missing reference {${name}}`, 'missing-reference');
    }
    const r = this.get(name);
    if (r.errors.length) {
      const circular = r.errors.find((e) => e.startsWith('circular reference'));
      if (circular) throw new TokenResolveError(circular, 'circular-reference');
      throw new TokenResolveError(
        `references {${name}}, which does not resolve: ${r.errors[0]}`,
        'broken-reference',
      );
    }
    return r;
  }

  /** Replace every `{ref}` in `s` with the referenced value's text. */
  private expand(s: string): string {
    return s.replace(/\{([^}]*)\}/g, (_, raw: string) => {
      const name = raw.trim();
      const r = this.ref(name);
      const text = this.subst.get(name);
      if (text === null || text === undefined) {
        throw new TokenResolveError(
          `{${name}} is a ${r.type} token and cannot be used inside an expression`,
          'invalid-value',
        );
      }
      return text;
    });
  }

  /** A whole-value reference (`"{typography.body}"`) to a composite token, else null. */
  private compositeRef(v: unknown, type: string): Composite | null {
    if (typeof v !== 'string') return null;
    const m = /^\s*\{([^}]*)\}\s*$/.exec(v);
    if (!m) {
      throw new TokenResolveError(
        `a ${type} value must be ${type === 'shadow' ? 'a list of shadows' : 'a map'} or a reference to another ${type} token`,
        'invalid-value',
      );
    }
    const r = this.ref(m[1]!.trim());
    if (r.type !== type) {
      throw new TokenResolveError(`{${r.name}} is a ${r.type} token, not ${type}`, 'invalid-value');
    }
    return structuredClone(r.resolved) as Composite;
  }

  private quantity(raw: unknown): Quantity {
    const s = this.expand(typeof raw === 'number' ? String(raw) : String(raw ?? ''));
    if (s.trim() === '') throw new TokenResolveError('empty value', 'invalid-value');
    try {
      return evaluate(s, { remPx: this.remPx });
    } catch (e) {
      if (e instanceof MathError) {
        throw new TokenResolveError(`invalid value "${s}": ${e.message}`, 'invalid-value');
      }
      throw e;
    }
  }

  /** A px number (unitless, px, or rem converted). */
  private px(raw: unknown, what: string): number {
    return this.pxOf(this.quantity(raw), what);
  }

  private pxOf(q: Quantity, what: string): number {
    let n: number;
    if (q.unit === '' || q.unit === 'px') n = q.n;
    else if (q.unit === 'rem') n = q.n * this.remPx;
    else {
      throw new TokenResolveError(
        `${what} does not accept "${q.unit}" values (${formatQuantity(q)}); use px or rem`,
        'invalid-value',
      );
    }
    return this.bounded(n);
  }

  private bounded(n: number): number {
    if (n >= SAFE || n <= -SAFE) throw new TokenResolveError('number too large', 'invalid-value');
    return n;
  }

  private resolveTyped(type: string, value: unknown): Out {
    const warnings: string[] = [];
    const scalar = (v: number, unit = ''): Out => ({
      value: v,
      subst: `${v}${unit}`,
      warnings,
    });
    switch (type) {
      case 'color': {
        if (typeof value !== 'string')
          throw new TokenResolveError('a color must be a string', 'invalid-value');
        const s = this.expand(value);
        const c = parseTokenColor(s);
        if (!c) throw new TokenResolveError(`invalid color "${s}"`, 'invalid-value');
        const str = colorToString(c);
        return { value: str, subst: str, warnings };
      }
      case 'opacity': {
        const q = this.quantity(value);
        if (q.unit !== '' && q.unit !== '%') {
          throw new TokenResolveError(`opacity does not accept "${q.unit}"`, 'invalid-value');
        }
        const n = q.unit === '%' ? q.n / 100 : q.n;
        if (n < 0 || n > 1)
          throw new TokenResolveError(`opacity ${n} is outside 0..1`, 'invalid-value');
        return scalar(Number(n.toFixed(4)));
      }
      case 'number': {
        const q = this.quantity(value);
        if (q.unit !== '') {
          throw new TokenResolveError(
            `a number token cannot have a unit (${formatQuantity(q)})`,
            'invalid-value',
          );
        }
        return scalar(this.bounded(q.n));
      }
      case 'rotation': {
        const q = this.quantity(value);
        if (q.unit !== '' && q.unit !== 'deg') {
          throw new TokenResolveError(
            `rotation accepts degrees only (${formatQuantity(q)})`,
            'invalid-value',
          );
        }
        return scalar(this.bounded(q.n));
      }
      case 'stroke-width': {
        const n = this.px(value, 'stroke width');
        if (n < 0) throw new TokenResolveError('stroke width cannot be negative', 'invalid-value');
        return scalar(n, 'px');
      }
      case 'font-family': {
        const fam = this.fontFamily(value);
        return { value: fam, subst: fam.join(', '), warnings };
      }
      case 'font-weight': {
        const s = this.expand(String(value));
        const w = parseFontWeightToken(s);
        if (!w) throw new TokenResolveError(`invalid font weight "${s}"`, 'invalid-value');
        const out = w.style ? `${w.weight} italic` : w.weight;
        return { value: out, subst: s, warnings };
      }
      case 'text-case': {
        const s = this.expand(String(value)).trim().toLowerCase();
        if (!(TEXT_CASE_VALUES as readonly string[]).includes(s)) {
          throw new TokenResolveError(
            `invalid text case "${s}" (${TEXT_CASE_VALUES.join(', ')})`,
            'invalid-value',
          );
        }
        return { value: s, subst: s, warnings };
      }
      case 'text-decoration': {
        const s = this.expand(String(value)).trim().toLowerCase();
        if (!(TEXT_DECORATION_VALUES as readonly string[]).includes(s)) {
          throw new TokenResolveError(
            `invalid text decoration "${s}" (${TEXT_DECORATION_VALUES.join(', ')})`,
            'invalid-value',
          );
        }
        return { value: s, subst: s, warnings };
      }
      case 'letter-spacing': {
        const q = this.quantity(value);
        if (q.unit === '%')
          throw new TokenResolveError('letter spacing cannot be a percentage', 'invalid-value');
        return scalar(this.pxOf(q, 'letter spacing'), 'px');
      }
      case 'typography':
        return { value: this.typography(value), subst: null, warnings };
      case 'shadow':
        return { value: this.shadow(value), subst: null, warnings };
      case 'boolean':
      case 'string':
      case 'other': {
        const s = typeof value === 'string' ? this.expand(value) : JSON.stringify(value);
        return { value: s, subst: s, warnings };
      }
      default: {
        if (PX_TYPES.has(type)) {
          const n = this.px(value, type);
          return scalar(n, 'px');
        }
        throw new TokenResolveError(`unknown token type "${type}"`, 'invalid-value');
      }
    }
  }

  private fontFamily(value: unknown): string[] {
    const parts = Array.isArray(value) ? value : [value];
    const out: string[] = [];
    for (const p of parts) {
      if (typeof p !== 'string')
        throw new TokenResolveError('font families must be strings', 'invalid-value');
      for (const f of splitFontFamily(this.expand(p))) out.push(f.replace(/^["']|["']$/g, ''));
    }
    if (out.length === 0) throw new TokenResolveError('empty font family', 'invalid-value');
    return out;
  }

  private typography(value: unknown): ResolvedTypography {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return this.compositeRef(value, 'typography') as ResolvedTypography;
    }
    const raw: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      raw[normalizeTypographyKey(k)] = v;
    }
    if (Object.keys(raw).length === 0)
      throw new TokenResolveError('empty typography', 'invalid-value');
    const out: ResolvedTypography = {};
    const errors: string[] = [];
    const sub = (k: string, f: () => void) => {
      try {
        f();
      } catch (e) {
        if (e instanceof TokenResolveError) errors.push(`${k}: ${e.message}`);
        else throw e;
      }
    };
    for (const [k, v] of Object.entries(raw)) {
      if (v === undefined || v === null || v === '') continue;
      switch (k) {
        case 'fontFamily':
          sub(k, () => (out.fontFamily = this.fontFamily(v)));
          break;
        case 'fontSize':
          sub(k, () => (out.fontSize = this.px(v, 'font size')));
          break;
        case 'fontWeight':
          sub(k, () => (out.fontWeight = this.resolveTyped('font-weight', v).value as string));
          break;
        case 'letterSpacing':
          sub(
            k,
            () => (out.letterSpacing = this.resolveTyped('letter-spacing', v).value as number),
          );
          break;
        case 'textCase':
          sub(k, () => (out.textCase = this.resolveTyped('text-case', v).value as string));
          break;
        case 'textDecoration':
          sub(
            k,
            () => (out.textDecoration = this.resolveTyped('text-decoration', v).value as string),
          );
          break;
        case 'paragraphSpacing':
          sub(k, () => (out.paragraphSpacing = this.px(v, 'paragraph spacing')));
          break;
        case 'lineHeight':
          break;
        default:
          errors.push(`${k}: not a typography property`);
      }
    }
    if (raw['lineHeight'] !== undefined && raw['lineHeight'] !== null && raw['lineHeight'] !== '') {
      sub('lineHeight', () => {
        const q = this.quantity(raw['lineHeight']);
        if (q.unit === '%') out.lineHeight = Number((q.n / 100).toFixed(4));
        else if (q.unit === '') out.lineHeight = q.n;
        else if (q.unit === 'px' || q.unit === 'rem') {
          if (out.fontSize === undefined) {
            throw new TokenResolveError(
              'a px line height needs a font size in the same typography',
              'invalid-value',
            );
          }
          const px = q.unit === 'rem' ? q.n * this.remPx : q.n;
          out.lineHeight = Number((px / out.fontSize).toFixed(4));
        } else
          throw new TokenResolveError(`line height does not accept "${q.unit}"`, 'invalid-value');
      });
    }
    if (errors.length) throw new TokenResolveError(errors.join('; '), 'invalid-value');
    return out;
  }

  private shadow(value: unknown): ResolvedShadow[] {
    if (typeof value === 'string') return this.compositeRef(value, 'shadow') as ResolvedShadow[];
    const list = Array.isArray(value) ? value : value && typeof value === 'object' ? [value] : null;
    if (!list || list.length === 0)
      throw new TokenResolveError('a shadow needs at least one entry', 'invalid-value');
    const errors: string[] = [];
    const out: ResolvedShadow[] = [];
    list.forEach((entry, i) => {
      if (!entry || typeof entry !== 'object') {
        errors.push(`shadow ${i}: not a map`);
        return;
      }
      const e: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(entry as Record<string, unknown>))
        e[normalizeShadowKey(k)] = v;
      const num = (k: string, def: number) => {
        const v = e[k];
        if (v === undefined || v === null || v === '') return def;
        try {
          return this.px(v, k);
        } catch (err) {
          if (err instanceof TokenResolveError) {
            errors.push(`shadow ${i} ${k}: ${err.message}`);
            return def;
          }
          throw err;
        }
      };
      const s: ResolvedShadow = {
        offsetX: num('offsetX', 0),
        offsetY: num('offsetY', 0),
        blur: num('blur', 0),
        spread: num('spread', 0),
        color: '#000000',
        inset: false,
      };
      if (s.blur < 0) errors.push(`shadow ${i} blur: cannot be negative`);
      try {
        const c = e['color'];
        if (c === undefined || c === null || c === '')
          throw new TokenResolveError('missing color', 'invalid-value');
        s.color = this.resolveTyped('color', c).value as string;
      } catch (err) {
        if (err instanceof TokenResolveError) errors.push(`shadow ${i} color: ${err.message}`);
        else throw err;
      }
      const inset = e['inset'];
      if (typeof inset === 'boolean') s.inset = inset;
      else if (typeof inset === 'string') {
        const v = this.expand(inset).trim();
        if (v === 'true' || v === 'false') s.inset = v === 'true';
        else errors.push(`shadow ${i} inset: expected true or false`);
      } else if (inset !== undefined && inset !== null)
        errors.push(`shadow ${i} inset: expected a boolean`);
      out.push(s);
    });
    if (errors.length) throw new TokenResolveError(errors.join('; '), 'invalid-value');
    return out;
  }
}

// ---------------------------------------------------------------------------
// Composite keys: accept Penpot (kebab / camel) and DTCG names
// ---------------------------------------------------------------------------

const TYPO_KEYS: Readonly<Record<string, string>> = {
  fontFamilies: 'fontFamily',
  fontSizes: 'fontSize',
  fontWeights: 'fontWeight',
  lineHeights: 'lineHeight',
  textTransform: 'textCase',
};

export function normalizeTypographyKey(k: string): string {
  const c = camelCase(k);
  return TYPO_KEYS[c] ?? c;
}

export function normalizeShadowKey(k: string): string {
  const c = camelCase(k);
  if (c === 'x') return 'offsetX';
  if (c === 'y') return 'offsetY';
  return c;
}

/** Re-key a stored composite value to the camelCase keys our model uses. */
export function normalizeTokenValue(type: string, value: unknown): unknown {
  if (type === 'typography' && value && typeof value === 'object' && !Array.isArray(value)) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        normalizeTypographyKey(k),
        normalizeTypographyKey(k) === 'fontFamily' &&
        typeof v === 'string' &&
        !/^\s*\{[^}]*\}\s*$/.test(v)
          ? splitFontFamily(v)
          : v,
      ]),
    );
  }
  if (type === 'shadow' && value && typeof value === 'object') {
    const one = (s: unknown) => {
      if (!s || typeof s !== 'object') return s;
      const e = Object.fromEntries(
        Object.entries(s as Record<string, unknown>).map(([k, v]) => [normalizeShadowKey(k), v]),
      );
      if (e['type'] !== undefined && e['inset'] === undefined) {
        e['inset'] = e['type'] === 'innerShadow' || e['type'] === 'inner-shadow';
      }
      delete e['type'];
      for (const k of ['offsetX', 'offsetY', 'blur', 'spread']) {
        if (typeof e[k] === 'number') e[k] = String(e[k]);
      }
      return e;
    };
    return Array.isArray(value) ? value.map(one) : [one(value)];
  }
  if (type === 'font-family' && typeof value === 'string' && !/^\s*\{[^}]*\}\s*$/.test(value)) {
    return splitFontFamily(value);
  }
  if (typeof value === 'number') return String(value);
  return value;
}

export type { TokenModel };
export { formatQuantity };
