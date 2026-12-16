/**
 * Inline-style helpers: parse `style=""` into ordered declarations, compare
 * values the way the diff needs (insensitive to formatting), and read the
 * value shapes the converter emits (px lengths, colours, `var()`).
 */

export interface Decl {
  prop: string;
  value: string;
}

/** Ordered map prop → value. Last declaration of a property wins (CSS cascade). */
export type DeclMap = Map<string, string>;

/** Split on `sep` at depth 0 (outside parentheses and quotes). */
export function splitTopLevel(input: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (quote) {
      if (ch === quote && input[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && (sep === ' ' ? /\s/.test(ch) : ch === sep)) {
      out.push(input.slice(start, i));
      start = i + 1;
    }
  }
  out.push(input.slice(start));
  return sep === ' ' ? out.filter((s) => s.length > 0) : out;
}

export function parseStyle(style: string | undefined | null): DeclMap {
  const map: DeclMap = new Map();
  if (!style) return map;
  for (const raw of splitTopLevel(style, ';')) {
    const colon = raw.indexOf(':');
    if (colon === -1) continue;
    const prop = raw.slice(0, colon).trim().toLowerCase();
    const value = raw
      .slice(colon + 1)
      .trim()
      .replace(/\s*!important\s*$/i, '');
    if (!prop || !value) continue;
    // Keep the position of the last occurrence (cascade).
    map.delete(prop);
    map.set(prop, value);
  }
  return map;
}

export function serializeStyle(decls: DeclMap): string {
  const parts: string[] = [];
  for (const [p, v] of decls) parts.push(`${p}:${v}`);
  return parts.join(';');
}

/**
 * Canonical form of a value for comparison: collapsed whitespace, no spaces
 * around `,` `(` `)` `/`, lower-case outside quotes and `url()`, hex colours
 * lower-case, quotes stripped from font family names.
 */
export function normalizeValue(prop: string, value: string): string {
  let v = value.trim().replace(/\s+/g, ' ');
  v = v.replace(/\s*([,()/])\s*/g, '$1');
  if (prop === 'font-family') v = v.replace(/["']/g, '');
  // lower-case everything except url(...) contents
  v = v
    .split(/(url\([^)]*\))/i)
    .map((part) => (/^url\(/i.test(part) ? part : part.toLowerCase()))
    .join('');
  // .5 → 0.5
  v = v.replace(/(^|[^\d.])\.(\d)/g, (_m, pre: string, d: string) => `${pre}0.${d}`);
  // 0px → 0
  v = v.replace(/(^|[\s(,])-?0(?:\.0+)?(?:px|%|deg)?(?=$|[\s),])/g, (_m, pre: string) => `${pre}0`);
  // numbers: drop trailing zeros
  v = v.replace(/(\d+\.\d*?)0+(?=\D|$)/g, '$1').replace(/(\d)\.(?=\D|$)/g, '$1');
  return v;
}

export function valuesEqual(prop: string, a: string | undefined, b: string | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return normalizeValue(prop, a) === normalizeValue(prop, b);
}

// ---------------------------------------------------------------------------
// var()
// ---------------------------------------------------------------------------

export interface VarRef {
  /** Custom property name without `--`. */
  name: string;
  fallback?: string;
}

/** A var name as CSS writes it (`a\$b`, converter `cssVarIdent`) to the name it stands for (`a$b`). */
const unescapeIdent = (name: string) => name.replace(/\\(.)/g, '$1');

/**
 * `var(--name, fallback)` when the whole value is one var(), else null
 * (`var(--a, 1px) var(--b, 2px)` is two values, not one var whose fallback
 * is `1px) var(--b, 2px`).
 */
export function parseVar(value: string): VarRef | null {
  const v = value.trim();
  const m = /^var\(\s*--((?:[\w-]|\\.)+)\s*(?:,\s*([\s\S]*))?\)$/.exec(v);
  if (!m) return null;
  // the paren closing `var(` must be the last character
  let depth = 0;
  for (let i = 3; i < v.length; i++) {
    if (v[i] === '(') depth++;
    else if (v[i] === ')' && --depth === 0 && i !== v.length - 1) return null;
  }
  return { name: unescapeIdent(m[1]!), ...(m[2] !== undefined ? { fallback: m[2].trim() } : {}) };
}

/** Every var() inside a value (for multi-part values like `padding`). */
export function findVars(value: string): VarRef[] {
  const out: VarRef[] = [];
  const re = /var\(\s*--((?:[\w-]|\\.)+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(value))) {
    // find the matching paren to extract the fallback
    let depth = 0;
    let end = m.index;
    for (let i = m.index; i < value.length; i++) {
      if (value[i] === '(') depth++;
      else if (value[i] === ')') {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    const inner = value.slice(m.index + 4, end);
    const comma = splitTopLevel(inner, ',');
    const ref: VarRef = { name: unescapeIdent(m[1]!) };
    if (comma.length > 1) ref.fallback = comma.slice(1).join(',').trim();
    out.push(ref);
  }
  return out;
}

/**
 * Replace every `var(--x, fallback)` by the resolved value (or fallback).
 * `resolve` returns undefined for unknown tokens.
 */
export function substituteVars(
  value: string,
  resolve: (name: string) => string | undefined,
  onMissing?: (name: string) => void,
): string {
  let out = value;
  for (let guard = 0; guard < 20 && /var\(/.test(out); guard++) {
    const idx = out.indexOf('var(');
    let depth = 0;
    let end = -1;
    for (let i = idx; i < out.length; i++) {
      if (out[i] === '(') depth++;
      else if (out[i] === ')') {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end === -1) break;
    const ref = parseVar(out.slice(idx, end + 1));
    let rep = '';
    if (ref) {
      const r = resolve(ref.name);
      if (r !== undefined) rep = r;
      else if (ref.fallback !== undefined) rep = ref.fallback;
      else onMissing?.(ref.name);
    }
    out = out.slice(0, idx) + rep + out.slice(end + 1);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Lengths and numbers
// ---------------------------------------------------------------------------

/** Root font size of the measuring page (html-to-penpot's preflight): what `rem` resolves to. */
export const ROOT_FONT_SIZE = 16;

const LENGTH_RE = /^(-?\d*\.?\d+(?:e-?\d+)?)(px|rem)?$/i;

function lengthOf(m: RegExpExecArray): number {
  return parseFloat(m[1]!) * (m[2]?.toLowerCase() === 'rem' ? ROOT_FONT_SIZE : 1);
}

/**
 * An absolute length in px, resolved as Chromium does for the import:
 * `12px` / `12` / `0` → 12, `0.75rem` → 12 (16px root), and `calc()` of
 * those with `+ - * /`. Anything else (%, em, vw, auto, var()) → null.
 */
export function parsePx(value: string | undefined): number | null {
  if (value === undefined) return null;
  const v = value.trim();
  const m = LENGTH_RE.exec(v);
  if (m) return lengthOf(m);
  return /^calc\(/i.test(v) ? evalCalc(v.slice(4)) : null;
}

/** The `(…)` of a `calc()` over px / rem / numbers; null on anything else. */
function evalCalc(src: string): number | null {
  const toks = src.match(/\d*\.?\d+(?:e-?\d+)?(?:px|rem)?|[-+*/()]|[^\s\d.+*/()-]+/gi) ?? [];
  let i = 0;
  const atom = (): number | null => {
    const t = toks[i++];
    if (t === '(') {
      const v = sum();
      return toks[i++] === ')' ? v : null;
    }
    if (t === '-') {
      const v = atom();
      return v === null ? null : -v;
    }
    const m = t === undefined ? null : LENGTH_RE.exec(t);
    return m ? lengthOf(m) : null;
  };
  const product = (): number | null => {
    let v = atom();
    while (v !== null && (toks[i] === '*' || toks[i] === '/')) {
      const op = toks[i++];
      const r = atom();
      if (r === null || (op === '/' && r === 0)) return null;
      v = op === '*' ? v * r : v / r;
    }
    return v;
  };
  const sum = (): number | null => {
    let v = product();
    while (v !== null && (toks[i] === '+' || toks[i] === '-')) {
      const op = toks[i++];
      const r = product();
      if (r === null) return null;
      v = op === '+' ? v + r : v - r;
    }
    return v;
  };
  const v = atom();
  return i === toks.length && v !== null && Number.isFinite(v) ? v : null;
}

export function parseNumber(value: string | undefined): number | null {
  if (value === undefined) return null;
  const m = /^(-?\d*\.?\d+(?:e-?\d+)?)$/.exec(value.trim());
  return m ? parseFloat(m[1]!) : null;
}

export function isPercent(value: string | undefined): boolean {
  return !!value && /^-?\d*\.?\d+%$/.test(value.trim());
}

/** CSS box shorthand (1–4 values) → [top, right, bottom, left] strings. */
export function expandBox(value: string): [string, string, string, string] | null {
  const parts = splitTopLevel(value.trim(), ' ');
  switch (parts.length) {
    case 1:
      return [parts[0]!, parts[0]!, parts[0]!, parts[0]!];
    case 2:
      return [parts[0]!, parts[1]!, parts[0]!, parts[1]!];
    case 3:
      return [parts[0]!, parts[1]!, parts[2]!, parts[1]!];
    case 4:
      return [parts[0]!, parts[1]!, parts[2]!, parts[3]!];
    default:
      return null;
  }
}

/** Format like the converter's `px()`: two decimals at most, no trailing zeros. */
export function fmtPx(n: number): string {
  const r = Math.round(n * 100) / 100;
  return `${Object.is(r, -0) ? 0 : r}px`;
}

// ---------------------------------------------------------------------------
// Colours
// ---------------------------------------------------------------------------

export interface ParsedColor {
  /** `#rrggbb`, lower-case. */
  hex: string;
  alpha: number;
}

const NAMED_COLORS: Record<string, string> = {
  black: '#000000',
  white: '#ffffff',
  red: '#ff0000',
  green: '#008000',
  blue: '#0000ff',
  yellow: '#ffff00',
  orange: '#ffa500',
  purple: '#800080',
  gray: '#808080',
  grey: '#808080',
  silver: '#c0c0c0',
  navy: '#000080',
  teal: '#008080',
  maroon: '#800000',
  olive: '#808000',
  lime: '#00ff00',
  aqua: '#00ffff',
  cyan: '#00ffff',
  fuchsia: '#ff00ff',
  magenta: '#ff00ff',
  pink: '#ffc0cb',
  brown: '#a52a2a',
  gold: '#ffd700',
  indigo: '#4b0082',
  violet: '#ee82ee',
  coral: '#ff7f50',
  salmon: '#fa8072',
  tomato: '#ff6347',
  crimson: '#dc143c',
  khaki: '#f0e68c',
  beige: '#f5f5dc',
  ivory: '#fffff0',
  lavender: '#e6e6fa',
  tan: '#d2b48c',
  turquoise: '#40e0d0',
  whitesmoke: '#f5f5f5',
  gainsboro: '#dcdcdc',
  lightgray: '#d3d3d3',
  lightgrey: '#d3d3d3',
  darkgray: '#a9a9a9',
  darkgrey: '#a9a9a9',
  dimgray: '#696969',
  slategray: '#708090',
};

const hex2 = (n: number) =>
  Math.round(Math.max(0, Math.min(255, n)))
    .toString(16)
    .padStart(2, '0');

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const a = s * Math.min(l, 1 - l);
  const f = (k: number) => {
    const n = (k + h / 30) % 12;
    return l - a * Math.max(-1, Math.min(n - 3, 9 - n, 1));
  };
  return [f(0) * 255, f(8) * 255, f(4) * 255];
}

const NUM = String.raw`[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?`;
const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
/** An alpha as CSS reads it: `.5`, `0.5`, `50%`; clamped to [0, 1]. */
const alphaOf = (v: string | undefined) =>
  v === undefined || v === 'none'
    ? 1
    : clamp01(v.endsWith('%') ? parseFloat(v) / 100 : parseFloat(v));

/** `rgb()` / `hsl()` arguments, legacy (commas) or modern (spaces, `/ alpha`). */
function colorArgs(body: string): { ch: string[]; alpha?: string } | null {
  const tok = String.raw`(?:${NUM})(?:%|deg|grad|rad|turn)?|none`;
  const legacy = new RegExp(
    String.raw`^\s*(${tok})\s*,\s*(${tok})\s*,\s*(${tok})\s*(?:,\s*(${tok})\s*)?$`,
  ).exec(body);
  if (legacy) return { ch: [legacy[1]!, legacy[2]!, legacy[3]!], alpha: legacy[4] };
  const modern = new RegExp(
    String.raw`^\s*(${tok})\s+(${tok})\s+(${tok})\s*(?:\/\s*(${tok})\s*)?$`,
  ).exec(body);
  if (modern) return { ch: [modern[1]!, modern[2]!, modern[3]!], alpha: modern[4] };
  return null;
}

function hueDeg(v: string): number {
  if (v === 'none') return 0;
  const n = parseFloat(v);
  if (v.endsWith('turn')) return n * 360;
  if (v.endsWith('grad')) return n * 0.9;
  if (v.endsWith('rad')) return (n * 180) / Math.PI;
  return n;
}

/**
 * Any CSS colour a browser reads: `#rgb[a]`, `#rrggbb[aa]`, `rgb()`/`rgba()`
 * and `hsl()`/`hsla()` in legacy (commas) or modern (spaces, `/ alpha`)
 * syntax, alpha as `.5`, `0.5` or `50%`, channels as numbers or `%`, named
 * colours, `transparent`. Out-of-range values are clamped as CSS does.
 */
export function parseColor(input: string): ParsedColor | null {
  const s = input.trim().toLowerCase();
  if (s === 'transparent') return { hex: '#000000', alpha: 0 };
  if (NAMED_COLORS[s]) return { hex: NAMED_COLORS[s]!, alpha: 1 };
  let m = /^#([0-9a-f]{3,4})$/.exec(s);
  if (m) {
    const [r, g, b, a] = m[1]!.split('').map((c) => parseInt(c + c, 16));
    return {
      hex: `#${hex2(r!)}${hex2(g!)}${hex2(b!)}`,
      alpha: a === undefined ? 1 : round(a / 255),
    };
  }
  m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/.exec(s);
  if (m) return { hex: `#${m[1]}`, alpha: m[2] ? round(parseInt(m[2], 16) / 255) : 1 };
  m = /^(rgba?|hsla?)\(([^()]*)\)$/.exec(s);
  const args = m ? colorArgs(m[2]!) : null;
  if (!m || !args) return null;
  const alpha = round(alphaOf(args.alpha));
  if (m[1]!.startsWith('rgb')) {
    const ch = (v: string) =>
      v === 'none' ? 0 : v.endsWith('%') ? (parseFloat(v) * 255) / 100 : parseFloat(v);
    const [r, g, b] = args.ch.map(ch) as [number, number, number];
    return { hex: `#${hex2(r)}${hex2(g)}${hex2(b)}`, alpha };
  }
  const pct = (v: string) => clamp01((v === 'none' ? 0 : parseFloat(v)) / 100);
  const h = ((hueDeg(args.ch[0]!) % 360) + 360) % 360;
  const [r, g, b] = hslToRgb(h, pct(args.ch[1]!), pct(args.ch[2]!));
  return { hex: `#${hex2(r)}${hex2(g)}${hex2(b)}`, alpha };
}

export function round(n: number, digits = 4): number {
  const f = 10 ** digits;
  const r = Math.round(n * f) / f;
  return Object.is(r, -0) ? 0 : r;
}
