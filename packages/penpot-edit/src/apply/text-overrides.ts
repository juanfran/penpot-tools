/**
 * Text overrides of a copy in the 2.21 format: `text-content-text` for the
 * letters and one group per style. Which groups an edit touches, which a copy
 * holds against its main, and a main's content with the copy's overrides on it.
 * Spec: `changed-groups`, `override-groups`, `merge-overrides` and
 * `style-units` of Penpot's `types/text.cljc` (2.21), re-expressed on a flat
 * list of letters.
 */
import { deepEqual } from './util.ts';

type Rec = Record<string, unknown>;

export const TEXT_GROUP = 'text-content-text';
export const TYPOGRAPHY_GROUP = 'text-content-typography';
const FAMILY_GROUP = 'text-content-family';
const WEIGHT_GROUP = 'text-content-weight';
const LINE_HEIGHT_GROUP = 'text-content-line-height';

interface StyleUnit {
  level: 'run' | 'paragraph' | 'root';
  attrs: readonly string[];
  /** Attributes that tell two styles apart, when not all do. */
  compare?: readonly string[];
}

const run = (...attrs: string[]): StyleUnit => ({ level: 'run', attrs });

const STYLE_UNITS: Readonly<Record<string, StyleUnit>> = {
  [FAMILY_GROUP]: run('fontFamily', 'fontId'),
  [WEIGHT_GROUP]: {
    ...run('fontWeight', 'fontStyle', 'fontVariantId'),
    compare: ['fontWeight', 'fontStyle'],
  },
  'text-content-size': run('fontSize'),
  [LINE_HEIGHT_GROUP]: run('lineHeight'),
  'text-content-spacing': run('letterSpacing'),
  'text-content-decoration': run('textDecoration'),
  'text-content-case': run('textTransform'),
  'text-content-fills': run(
    'fills',
    'fillColor',
    'fillOpacity',
    'fillColorRefId',
    'fillColorRefFile',
    'fillColorGradient',
  ),
  [TYPOGRAPHY_GROUP]: run('typographyRefId', 'typographyRefFile'),
  'text-content-align': { level: 'paragraph', attrs: ['textAlign'] },
  'text-content-direction': { level: 'paragraph', attrs: ['textDirection'] },
  'text-content-valign': { level: 'root', attrs: ['verticalAlign'] },
};
const UNITS = Object.keys(STYLE_UNITS);

/** The styles a typography sets. */
export const TYPOGRAPHY_UNITS: readonly string[] = [
  FAMILY_GROUP,
  WEIGHT_GROUP,
  'text-content-size',
  LINE_HEIGHT_GROUP,
  'text-content-spacing',
  'text-content-case',
];

/** Token attribute of a text → the groups of the styles it sets. */
export const TOKEN_TEXT_GROUPS: Readonly<Record<string, readonly string[]>> = {
  fontFamily: [FAMILY_GROUP],
  fontWeight: [WEIGHT_GROUP],
  fontSize: ['text-content-size'],
  lineHeight: [LINE_HEIGHT_GROUP],
  letterSpacing: ['text-content-spacing'],
  textCase: ['text-content-case'],
  textDecoration: ['text-content-decoration'],
  fill: ['text-content-fills'],
  typography: [...TYPOGRAPHY_UNITS, 'text-content-decoration'],
};

/** The styles a copy must leave alone to follow its main in the token `t` of a text. */
export const tokenStyles = (t: string): readonly string[] =>
  t === 'typography' ? TYPOGRAPHY_UNITS : (TOKEN_TEXT_GROUPS[t] ?? []);

/**
 * The text groups in `touched`. The groups of older files stand for every one
 * they may cover: `text-content-attribute` any style, `text-content-structure`
 * letters and styles.
 */
export function textOverrides(touched: Iterable<string>): Set<string> {
  const all = new Set(touched);
  const out = new Set([...all].filter((g) => g === TEXT_GROUP || g in STYLE_UNITS));
  const structure = all.has('text-content-structure');
  if (structure) out.add(TEXT_GROUP);
  if (structure || all.has('text-content-attribute')) for (const u of UNITS) out.add(u);
  return out;
}

/** The copy overrides a style its main's typography sets, so it applies no typography. */
export function dropsTypography(groups: ReadonlySet<string>): boolean {
  return !groups.has(TYPOGRAPHY_GROUP) && TYPOGRAPHY_UNITS.some((u) => groups.has(u));
}

export function hasTypography(content: unknown): boolean {
  const n = content as Rec | undefined;
  if (!n || typeof n !== 'object') return false;
  return !!n['typographyRefId'] || ((n['children'] as unknown[]) ?? []).some(hasTypography);
}

// ---------------------------------------------------------------------------
// A content as letters
// ---------------------------------------------------------------------------

interface Letter {
  ch: string;
  paragraph: number;
  /** Absent on the line break before a paragraph. */
  run?: Rec;
}

interface Paragraph {
  node: Rec;
  /** Its first run, when it has no letters. */
  empty?: Rec;
}

interface Letters {
  root: Rec;
  set: Rec;
  paragraphs: Paragraph[];
  letters: Letter[];
}

function without(node: Rec | undefined, key: string): Rec {
  const { [key]: _, ...rest } = node ?? {};
  return rest;
}

const kids = (n: Rec | undefined) => (n?.['children'] as Rec[] | undefined) ?? [];

function toLetters(content: unknown): Letters {
  const root = (content ?? {}) as Rec;
  const out: Letters = {
    root: without(root, 'children'),
    set: without(kids(root)[0], 'children'),
    paragraphs: [],
    letters: [],
  };
  for (const p of kids(root).flatMap(kids)) {
    const paragraph = out.paragraphs.length;
    if (paragraph) out.letters.push({ ch: '\n', paragraph });
    const before = out.letters.length;
    for (const r of kids(p)) {
      const node = without(r, 'text');
      for (const ch of String(r['text'] ?? '')) out.letters.push({ ch, paragraph, run: node });
    }
    out.paragraphs.push({
      node: without(p, 'children'),
      ...(out.letters.length === before ? { empty: without(kids(p)[0], 'text') } : {}),
    });
  }
  return out;
}

function toContent(t: Letters): Rec {
  const children = t.paragraphs.map((p, i) => {
    const runs: Array<{ run: Rec; text: string }> = [];
    for (const l of t.letters) {
      if (l.paragraph !== i || !l.run) continue;
      const last = runs[runs.length - 1];
      if (last && (last.run === l.run || deepEqual(last.run, l.run))) last.text += l.ch;
      else runs.push({ run: l.run, text: l.ch });
    }
    return {
      ...p.node,
      children: runs.length
        ? runs.map((r) => ({ ...r.run, text: r.text }))
        : [{ ...p.empty, text: '' }],
    };
  });
  return { ...t.root, children: [{ ...t.set, type: 'paragraph-set', children }] };
}

const textOf = (t: Letters) => t.letters.map((l) => l.ch).join('');

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

interface Style {
  attrs: Rec;
  /** Equal for two styles that show the same. */
  key: string;
}

const DEFAULTS: Rec = {
  fontId: 'sourcesanspro',
  fontFamily: 'sourcesanspro',
  fontVariantId: 'regular',
  fontSize: 14,
  fontWeight: 400,
  fontStyle: 'normal',
  lineHeight: 1.2,
  letterSpacing: 0,
  textTransform: 'none',
  textAlign: 'left',
  textDecoration: 'none',
  textDirection: 'ltr',
  verticalAlign: 'top',
};

const NUMERIC = /^-?(?:\d+(?:\.\d*)?|\.\d+)$/;

function shown(attr: string, v: unknown): unknown {
  if (v === null || v === undefined || v === '') return undefined;
  if (typeof v === 'object' && Object.keys(v).length === 0) return undefined;
  const n = typeof v === 'number' || (typeof v === 'string' && NUMERIC.test(v)) ? Number(v) : NaN;
  const value = Number.isNaN(n) ? v : Math.round(n * 1000) / 1000;
  return value === DEFAULTS[attr] ? undefined : value;
}

function sorted(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sorted);
  if (!v || typeof v !== 'object') return v;
  return Object.fromEntries(
    Object.entries(v)
      .filter(([, x]) => x !== null && x !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, x]) => [k, sorted(x)]),
  );
}

/** The style `unit` of the nodes given, the first that has an attribute wins. */
function styleOf(unit: string, ...nodes: Array<Rec | undefined>): Style {
  const { attrs: names, compare } = STYLE_UNITS[unit]!;
  const attrs: Rec = {};
  for (const a of names) {
    const n = nodes.find((x) => x && a in x);
    if (n) attrs[a] = n[a];
  }
  return { attrs, key: JSON.stringify((compare ?? names).map((a) => sorted(shown(a, attrs[a])))) };
}

/** A style unit laid on a text: per letter and empty paragraph, per paragraph, or for the root. */
interface Placed {
  letters: Array<Style | undefined>;
  empty: Map<number, Style>;
  paragraphs: Style[];
  root?: Style;
}

function unitOf(t: Letters, unit: string): Placed {
  const out: Placed = { letters: [], empty: new Map(), paragraphs: [] };
  const { level } = STYLE_UNITS[unit]!;
  if (level === 'root') return { ...out, root: styleOf(unit, t.root) };
  if (level === 'paragraph')
    return { ...out, paragraphs: t.paragraphs.map((p) => styleOf(unit, p.node)) };
  const seen = new Map<Rec, Style>();
  out.letters = t.letters.map((l) => {
    if (!l.run) return undefined;
    let s = seen.get(l.run);
    if (!s) seen.set(l.run, (s = styleOf(unit, l.run, t.paragraphs[l.paragraph]!.node)));
    return s;
  });
  t.paragraphs.forEach((p, i) => {
    if (p.empty) out.empty.set(i, styleOf(unit, p.empty, p.node));
  });
  return out;
}

const stylesOf = (p: Placed): Style[] => [
  ...p.letters.filter((s): s is Style => !!s),
  ...p.empty.values(),
  ...p.paragraphs,
  ...(p.root ? [p.root] : []),
];

const samePlaced = (a: Placed, b: Placed): boolean => {
  const keys = (p: Placed) =>
    JSON.stringify([
      p.letters.map((s) => s?.key ?? null),
      [...p.empty].map(([i, s]) => [i, s.key]).sort(([a], [b]) => Number(a) - Number(b)),
      p.paragraphs.map((s) => s.key),
      p.root?.key ?? null,
    ]);
  return keys(a) === keys(b);
};

/** One value across both texts: laying one on the other changes nothing. */
const uniform = (...ps: Placed[]) => new Set(ps.flatMap(stylesOf).map((s) => s.key)).size <= 1;

// ---------------------------------------------------------------------------
// The letters two texts share
// ---------------------------------------------------------------------------

/** Equal letters in a row that count as shared; fewer are a coincidence. */
const MIN_STRETCH = 3;
/** Past this many edits the texts share only their start and end. */
const MAX_EDITS = 1000;

/** Pairs of equal items along a longest common subsequence (Myers), none past `MAX_EDITS`. */
function commonPairs(a: string[], b: string[]): Array<[number, number]> {
  const trace: Array<Map<number, number>> = [];
  let v = new Map<number, number>([[1, 0]]);
  const at = (m: Map<number, number>, k: number) => m.get(k) ?? -1;
  const from = (m: Map<number, number>, k: number, d: number) =>
    k === -d || (k !== d && at(m, k - 1) < at(m, k + 1)) ? k + 1 : k - 1;
  for (let d = 0; d <= Math.min(MAX_EDITS, a.length + b.length); d++) {
    trace.push(v);
    const next = new Map(v);
    for (let k = -d; k <= d; k += 2) {
      const p = from(next, k, d);
      let x = p === k + 1 ? at(next, p) : at(next, p) + 1;
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x++;
      next.set(k, x);
      if (x < a.length || x - k < b.length) continue;
      const out: Array<[number, number]> = [];
      let [i, j] = [a.length, b.length];
      for (let e = d; e >= 0; e--) {
        const prev = trace[e]!;
        const q = from(prev, i - j, e);
        const pi = at(prev, q);
        const pj = pi - q;
        while (i > pi && j > pj && i > 0 && j > 0) out.unshift([--i, --j]);
        [i, j] = [pi, pj];
      }
      return out;
    }
    v = next;
  }
  return [];
}

/** For each letter of `dst`, the letter of `src` it is (undefined: not shared). */
function sharedLetters(src: Letters, dst: Letters): Array<number | undefined> {
  const a = src.letters.map((l) => l.ch);
  const b = dst.letters.map((l) => l.ch);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  if (start === a.length && start === b.length) return b.map((_, i) => i);
  let end = 0;
  while (
    start + end < a.length &&
    start + end < b.length &&
    a[a.length - end - 1] === b[b.length - end - 1]
  )
    end++;
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < start; i++) pairs.push([i, i]);
  for (const [i, j] of commonPairs(a.slice(start, a.length - end), b.slice(start, b.length - end)))
    pairs.push([start + i, start + j]);
  for (let i = end; i > 0; i--) pairs.push([a.length - i, b.length - i]);
  const out: Array<number | undefined> = b.map(() => undefined);
  let first = 0;
  pairs.forEach(([i, j], n) => {
    const next = pairs[n + 1];
    if (next && next[0] === i + 1 && next[1] === j + 1) return;
    if (n + 1 - first >= MIN_STRETCH) for (const [x, y] of pairs.slice(first, n + 1)) out[y] = x;
    first = n + 1;
  });
  return out;
}

// ---------------------------------------------------------------------------
// One text's styles on another's letters
// ---------------------------------------------------------------------------

/**
 * What a letter `src` does not have takes: its own style (`own`), that of the
 * letter it replaced (`replaced`), or that of the letter before it (`before`).
 */
type Rule = 'own' | 'replaced' | 'before';
type Shared = () => Array<number | undefined>;

/** The letters of `dst` between two shared ones take, in order, those of `src` between the same two. */
function replacedStyles(
  src: Letters,
  dst: Letters,
  shared: Array<number | undefined>,
  styles: Placed,
): Map<number, Style> {
  const out = new Map<number, Style>();
  let gap: number[] = [];
  let from = 0;
  const close = (to: number) => {
    const taken = styles.letters.slice(from, to).filter((s): s is Style => !!s);
    if (taken.length) gap.forEach((j, n) => out.set(j, taken[Math.min(n, taken.length - 1)]!));
    gap = [];
    from = to + 1;
  };
  dst.letters.forEach((l, j) => {
    const i = shared[j];
    if (i !== undefined) close(i);
    else if (l.run) gap.push(j);
  });
  close(src.letters.length);
  return out;
}

/** For each paragraph of `dst`, the one of `src` that holds its first shared letter. */
function sharedParagraphs(src: Letters, dst: Letters, shared: Array<number | undefined>) {
  const out = new Map<number, number>();
  dst.letters.forEach((l, j) => {
    const i = shared[j];
    if (l.run && i !== undefined && !out.has(l.paragraph))
      out.set(l.paragraph, src.letters[i]!.paragraph);
  });
  return out;
}

function place(src: Letters, dst: Letters, shared: Shared, unit: string, rule: Rule): Placed {
  const from = unitOf(src, unit);
  const { level } = STYLE_UNITS[unit]!;
  if (level === 'root') return from;
  if (level === 'paragraph') {
    const map = sharedParagraphs(src, dst, shared());
    const same = textOf(src) === textOf(dst);
    let prev = from.paragraphs[0];
    const paragraphs = dst.paragraphs.map((_, i) => {
      const j = uniform(from) ? 0 : same ? i : map.get(i);
      return (prev = (j === undefined ? prev : from.paragraphs[j]) ?? prev);
    });
    return { ...from, paragraphs: paragraphs.filter((s): s is Style => !!s) };
  }
  const filled = from.letters.filter((s): s is Style => !!s);
  const styles = filled.length ? filled : [...from.empty.values()];
  const own = unitOf(dst, unit);
  if (!styles.length) return own;
  if (new Set(styles.map((s) => s.key)).size === 1)
    return {
      letters: own.letters.map((s) => s && styles[0]),
      empty: new Map([...own.empty.keys()].map((i) => [i, styles[0]!])),
      paragraphs: [],
    };
  const map = shared();
  const direct = map.map((i) => (i === undefined ? undefined : from.letters[i]));
  const replaced = rule === 'replaced' ? replacedStyles(src, dst, map, from) : undefined;
  const fallback = direct.find((s) => !!s) ?? styles[0]!;
  const empty = new Map<number, Style>();
  let prev: Style | undefined;
  const fillEmpty = (paragraph: number) => {
    const mine = own.empty.get(paragraph);
    if (mine) empty.set(paragraph, rule === 'own' ? mine : (prev ?? fallback));
  };
  fillEmpty(0);
  const letters = dst.letters.map((l, j) => {
    if (!l.run) {
      fillEmpty(l.paragraph);
      return undefined;
    }
    prev = direct[j] ?? (rule === 'own' ? own.letters[j] : replaced?.get(j)) ?? prev ?? fallback;
    return prev;
  });
  return { letters, empty, paragraphs: [] };
}

const lazy = (f: Shared): Shared => {
  let v: ReturnType<Shared> | undefined;
  return () => (v ??= f());
};

// ---------------------------------------------------------------------------
// Groups
// ---------------------------------------------------------------------------

/**
 * The text groups in which the content `copy` differs from its main's. The
 * letters the main lacks keep their own style, so they are no style override;
 * `before`: they are compared with the letter before.
 */
export function overrideGroups(
  main: unknown,
  copy: unknown,
  rule: 'own' | 'before' = 'own',
): Set<string> {
  const a = toLetters(main);
  const b = toLetters(copy);
  const shared = lazy(() => sharedLetters(a, b));
  const out = new Set<string>();
  for (const u of UNITS) {
    const mine = unitOf(b, u);
    if (uniform(unitOf(a, u), mine)) continue;
    if (!samePlaced(place(a, b, shared, u, rule), mine)) out.add(u);
  }
  if (textOf(a) !== textOf(b)) out.add(TEXT_GROUP);
  return out;
}

/**
 * The text groups an edit from `before` to `after` touches. Letters typed in
 * a style the text already had change no style.
 */
export function changedGroups(before: unknown, after: unknown): Set<string> {
  const a = toLetters(before);
  const b = toLetters(after);
  const sameText = textOf(a) === textOf(b);
  const shared = lazy(() => sharedLetters(a, b));
  const out = new Set<string>();
  for (const u of UNITS) {
    const was = unitOf(a, u);
    const now = unitOf(b, u);
    if (uniform(was, now)) continue;
    const known = new Set(stylesOf(was).map((s) => s.key));
    const restyled = () => {
      if (now.root) return now.root.key !== was.root!.key;
      if (now.paragraphs.length) {
        const map = sameText ? undefined : sharedParagraphs(a, b, shared());
        return now.paragraphs.some((s, i) => {
          const j = map ? map.get(i) : i;
          return j !== undefined && was.paragraphs[j]?.key !== s.key;
        });
      }
      return shared().some(
        (i, j) => i !== undefined && !!now.letters[j] && was.letters[i]?.key !== now.letters[j].key,
      );
    };
    const news = () =>
      sameText
        ? [...now.empty].some(([i, s]) => was.empty.get(i)?.key !== s.key)
        : stylesOf(now).some((s) => !known.has(s.key));
    if (restyled() || news()) out.add(u);
  }
  if (!sameText) out.add(TEXT_GROUP);
  return out;
}

// ---------------------------------------------------------------------------
// Merge
// ---------------------------------------------------------------------------

function withStyle(node: Rec, s: Style, unit: string, onlyPresent: boolean): Rec {
  const out = { ...node };
  for (const a of STYLE_UNITS[unit]!.attrs) {
    if (onlyPresent && !(a in node)) continue;
    if (a in s.attrs) out[a] = structuredClone(s.attrs[a]);
    else delete out[a];
  }
  return out;
}

/**
 * The content of a copy text: the main's, with what `groups` say the copy
 * overrides (letters, styles) kept from the copy. A typography stays only when
 * every style it sets comes from its side.
 */
export function mergeOverrides(copy: Rec, main: Rec, groups: ReadonlySet<string>): Rec {
  const ownText = groups.has(TEXT_GROUP);
  const [base, other] = ownText ? [copy, main] : [main, copy];
  const typography = groups.has(TYPOGRAPHY_GROUP);
  const noTypography = TYPOGRAPHY_UNITS.some((u) => groups.has(u) !== typography);
  if (!base || !other) return base;
  const src = toLetters(other);
  const dst = toLetters(base);
  const shared = lazy(() => sharedLetters(src, dst));
  const placed = new Map<string, Placed>();
  for (const u of UNITS) {
    if (groups.has(u) === ownText || uniform(unitOf(src, u), unitOf(dst, u))) continue;
    placed.set(u, place(src, dst, shared, u, ownText ? 'own' : 'replaced'));
  }
  if (!placed.size && !noTypography) return base;

  // A variant id names a font of its family: a new family brings the ids of its side.
  const newFamily = placed.has(FAMILY_GROUP);
  const variants = newFamily ? place(src, dst, shared, WEIGHT_GROUP, 'before') : undefined;
  const variant = (node: Rec, weight: Style | undefined): Rec =>
    weight?.attrs['fontVariantId'] && styleOf(WEIGHT_GROUP, node).key === weight.key
      ? { ...node, fontVariantId: weight.attrs['fontVariantId'] }
      : node;
  const untyped = (node: Rec): Rec => {
    if (!noTypography) return node;
    const out = { ...node };
    for (const a of STYLE_UNITS[TYPOGRAPHY_GROUP]!.attrs) if (a in out) out[a] = null;
    return out;
  };
  const runUnits = [...placed].filter(([u]) => STYLE_UNITS[u]!.level === 'run');
  const restyle = (node: Rec, at: (p: Placed) => Style | undefined): Rec => {
    let out = node;
    for (const [u, p] of runUnits) {
      const s = at(p);
      if (!s) continue;
      // a run that already shows it keeps how it says it
      if (styleOf(u, out).key === s.key && !(newFamily && u === WEIGHT_GROUP)) continue;
      out = withStyle(out, s, u, u === LINE_HEIGHT_GROUP);
    }
    return untyped(variants ? variant(out, at(variants)) : out);
  };

  const lineHeightOnRuns = new Set<number>();
  const firstLetter = new Map<number, number>();
  dst.letters.forEach((l, j) => {
    if (!l.run) return;
    if (!firstLetter.has(l.paragraph)) firstLetter.set(l.paragraph, j);
    if ('lineHeight' in l.run) lineHeightOnRuns.add(l.paragraph);
  });
  dst.paragraphs.forEach((p, i) => {
    if (p.empty && 'lineHeight' in p.empty) lineHeightOnRuns.add(i);
  });
  const letters = dst.letters.map((l, j) =>
    l.run ? { ...l, run: restyle(l.run, (p) => p.letters[j]) } : l,
  );
  const paragraphs = dst.paragraphs.map((p, i) => {
    const first = firstLetter.get(i);
    const at = (x: Placed) => (first === undefined ? x.empty.get(i) : x.letters[first]);
    let node = p.node;
    for (const [u, x] of placed) {
      const { level } = STYLE_UNITS[u]!;
      const s = level === 'run' ? at(x) : x.paragraphs[i];
      if (!s || level === 'root') continue;
      const onlyPresent = level === 'run' && (u !== LINE_HEIGHT_GROUP || lineHeightOnRuns.has(i));
      node = withStyle(node, s, u, onlyPresent);
    }
    if (variants && 'fontVariantId' in node) node = variant(node, at(variants));
    return { node: untyped(node), ...(p.empty ? { empty: restyle(p.empty, at) } : {}) };
  });
  let root = dst.root;
  for (const [u, x] of placed) if (x.root) root = withStyle(root, x.root, u, false);
  return toContent({ root, set: dst.set, paragraphs, letters });
}
