/**
 * `replace-color` and `replace-text`: one value for another wherever it is
 * used, on a page, in subtrees or in the whole file. Penpot's "Selected
 * colors" (`change-color-in-selected`) and "Find and replace"
 * (`replace-text-in-shapes`), with what a whole-file edit also needs: a layer
 * of a component copy that follows its main is left to the component sync
 * (written, it would stop following it).
 */
import { parseCssColor } from '@penpot-tools/penpot-geom';
import { textOverrides, TEXT_GROUP } from '../apply/text-overrides.ts';
import { resolveSyncGroup, syncAttrs, textContentDiffType } from '../apply/touched.ts';
import { deepEqual, inComponentCopy, type ShapeRecord } from '../apply/util.ts';
import { findContentRef, libraryMap, touchedOf } from '../components/model.ts';
import { PageQuery, shapeText } from '../find/find.ts';
import { colorMatcher } from '../find/selector.ts';
import { mapTextNodes } from '../tokens/text.ts';
import type { Uuid } from '../types.ts';
import type { PlanContext } from './context.ts';
import type { ReplaceColorOp, ReplaceTextOp } from './types.ts';

type Rec = Record<string, unknown>;

/** Where to look: one page (as a context on it), whole or only these subtrees. */
export interface ReplaceScope {
  ctx: PlanContext;
  roots?: readonly Uuid[];
}

export interface ReplaceReport {
  /** Layers written, on any page. */
  changed: Uuid[];
  /** Pages with a layer written. */
  pages: Uuid[];
  /** Layers of component copies left to follow their changed main. */
  followed: number;
  /** What was replaced and where, one line. */
  note: string;
}

/** The new value of one attribute of a layer. */
interface Edit {
  attr: string;
  value: unknown;
  /** Override group of a copy that keeps the attribute from following its main. */
  group: string;
  /** Applied-token keys the new value takes the place of. */
  tokens?: readonly string[];
  /** Attributes derived from it, written with it (never an override of their own). */
  derived?: Rec;
  /** For the note: `fill`, `text colour`… */
  what: string;
}

interface Site {
  ctx: PlanContext;
  id: Uuid;
  edits: Edit[];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const firstOf = (list: readonly string[], max: number) =>
  `${list.slice(0, max).join(', ')}${list.length > max ? ` and ${list.length - max} more` : ''}`;

function layersOf({ ctx, roots }: ReplaceScope): Uuid[] {
  const order = new PageQuery(ctx.work, ctx.pageId).order();
  if (!roots) return order;
  const inside = new Set(roots.flatMap((r) => [r, ...ctx.descendants(r)]));
  return order.filter((id) => inside.has(id));
}

/** The copy already has its own value where `e` writes. */
function overrides(s: ShapeRecord, e: Edit): boolean {
  const touched = touchedOf(s);
  return touched.includes(e.group) || (s.type === 'text' && textOverrides(touched).has(e.group));
}

/** The component sync gives copy `s`, changed by `e`, the `value` its main gets. */
function follows(s: ShapeRecord, value: unknown, e: Edit, v221: boolean): boolean {
  if (overrides(s, e)) return false;
  // before 2.21 a text with another override takes nothing from a main of other paragraphs or runs
  return (
    v221 ||
    e.attr !== 'content' ||
    !touchedOf(s).includes('content-group') ||
    !textContentDiffType(s['content'], value).has('text-content-structure')
  );
}

/** Write `edits` of every layer in `scopes`, less what component copies take from their mains. */
function writeSites(
  scopes: readonly ReplaceScope[],
  editsOf: (ctx: PlanContext, s: ShapeRecord) => Edit[],
): { written: Site[]; followed: number } {
  const sites = new Map<string, Site>();
  for (const scope of scopes)
    for (const id of layersOf(scope)) {
      const edits = editsOf(scope.ctx, scope.ctx.need(id));
      if (edits.length) sites.set(`${scope.ctx.pageId}|${id}`, { ctx: scope.ctx, id, edits });
    }
  const first = scopes[0]?.ctx;
  if (!first || !sites.size) return { written: [], followed: 0 };
  const libs = libraryMap(first.work);
  // decided for all before anything is written: the sync runs on the whole write
  const written: Site[] = [];
  const outside = new Map<string, number>();
  let followed = 0;
  for (const site of sites.values()) {
    const { ctx, id } = site;
    const s = ctx.need(id);
    if (!inComponentCopy(s)) {
      written.push(site);
      continue;
    }
    const ref = findContentRef(libs, ctx.objects(), s);
    const main = ref?.container.pageId
      ? sites.get(`${ref.container.pageId}|${String(ref.shape.id)}`)
      : undefined;
    const inMain = (e: Edit) => main?.edits.find((m) => m.attr === e.attr && m.what === e.what);
    const own = site.edits.filter((e) => {
      const m = inMain(e);
      return !m || !follows(s, m.value, e, ctx.v221);
    });
    if (!own.length) {
      followed++;
      continue;
    }
    if (own.some((e) => !inMain(e) && !overrides(s, e))) {
      const name = ref ? `"${String(ref.container.component.name)}"` : 'components of a library';
      outside.set(name, (outside.get(name) ?? 0) + 1);
    }
    written.push({ ...site, edits: own });
  }
  for (const { ctx, id, edits } of written) {
    const s = ctx.need(id);
    const attrs: Rec = {};
    const derived: Rec = {};
    const applied = { ...(s['appliedTokens'] as Rec | undefined) };
    for (const e of edits) {
      attrs[e.attr] = e.value;
      Object.assign(derived, e.derived);
      for (const k of e.tokens ?? []) delete applied[k];
    }
    if (!deepEqual(applied, s['appliedTokens'] ?? {}))
      attrs['appliedTokens'] = Object.keys(applied).length ? applied : null;
    ctx.mod(id, attrs);
    ctx.mod(id, derived, { ignoreTouched: true });
  }
  if (outside.size) {
    const n = [...outside.values()].reduce((a, b) => a + b, 0);
    first.warn(
      `${plural(n, 'layer')} of component copies changed as overrides, because this op did not change their main (another page, file or outside the target): ${firstOf([...outside.keys()], 5)}; changing the main instead keeps the copies following it`,
    );
  }
  return { written, followed };
}

function report(
  found: { written: Site[]; followed: number },
  what: string,
  extra: string[] = [],
): ReplaceReport {
  const pages = new Map<Uuid, { name: string; n: number }>();
  for (const { ctx } of found.written) {
    const p = pages.get(ctx.pageId) ?? { name: ctx.pageName(), n: 0 };
    p.n++;
    pages.set(ctx.pageId, p);
  }
  const where =
    pages.size > 1
      ? ` on ${pages.size} pages (${firstOf(
          [...pages.values()].map((p) => `"${p.name}" ${p.n}`),
          8,
        )})`
      : '';
  return {
    changed: found.written.map((w) => w.id),
    pages: [...pages.keys()],
    followed: found.followed,
    note: [
      `${what} in ${plural(found.written.length, 'layer')}${where}`,
      ...(found.followed
        ? [
            `${plural(found.followed, 'layer')} of component copies ${found.followed === 1 ? 'follows its main' : 'follow their mains'}`,
          ]
        : []),
      ...extra,
    ].join(' · '),
  };
}

/** The pages of the file no scope covers whole, when the op was not limited to some layers. */
function otherPages(scopes: readonly ReplaceScope[], limited: boolean): PlanContext[] {
  const first = scopes[0]?.ctx;
  if (!first || limited) return [];
  const done = new Set(scopes.map((s) => s.ctx.pageId));
  return first.work.data.pages.filter((p) => !done.has(p)).map((p) => first.forPage(p));
}

const elsewhere = (n: number) =>
  n ? [`${plural(n, 'more layer')} on other pages: allPages: true`] : [];

// ---------------------------------------------------------------------------
// replace-color
// ---------------------------------------------------------------------------

interface Paint {
  hex: string;
  /** Given with the colour (`#11223380`, `#112233ff`): replaces the opacity too. */
  opacity?: number;
}

function readColor(ctx: PlanContext, v: unknown, key: string): Paint {
  const c = typeof v === 'string' ? parseCssColor(v) : null;
  if (!c || v === 'transparent')
    ctx.fail(`${key}: expected a colour (#hex, rgb(), hsl(), a name), got ${JSON.stringify(v)}`);
  return {
    hex: c.hex,
    ...(c.alpha < 1 || ALPHA.test(String(v).trim())
      ? { opacity: Math.round(c.alpha * 1000) / 1000 }
      : {}),
  };
}

/** A colour written with its alpha, also when that is 1. */
const ALPHA = /^#(?:[0-9a-f]{4}|[0-9a-f]{8})$|^(?:rgb|hsl)a?\((?:.*\/|[^,]*,[^,]*,[^,]*,)/i;

/** How a paint names its colour, opacity, library colour and gradient. */
const FILL = {
  color: 'fillColor',
  opacity: 'fillOpacity',
  ref: 'fillColorRefId',
  refFile: 'fillColorRefFile',
  gradient: 'fillColorGradient',
} as const;
const STROKE = {
  color: 'strokeColor',
  opacity: 'strokeOpacity',
  ref: 'strokeColorRefId',
  refFile: 'strokeColorRefFile',
  gradient: 'strokeColorGradient',
} as const;
const SHADOW = {
  color: 'color',
  opacity: 'opacity',
  ref: 'refId',
  refFile: 'refFile',
  gradient: 'gradient',
} as const;

/** Colours this close to `from` (RGB distance) are named when it is not used. */
const NEAR = 24;

export function replaceColor(
  scopes: readonly ReplaceScope[],
  op: ReplaceColorOp,
  limited: boolean,
): ReplaceReport {
  const ctx = scopes[0]!.ctx;
  const from = readColor(ctx, op.from, 'from');
  const to = readColor(ctx, op.to, 'to');
  if (op.tolerance !== undefined && !(op.tolerance >= 0))
    ctx.fail('tolerance: expected a number >= 0 (RGB distance)');
  const same =
    from.hex === to.hex && to.opacity === undefined && !op.tolerance && op.linked !== true;
  if (same) {
    ctx.warn(`from and to are the same colour (${from.hex}): nothing replaced`);
    return report({ written: [], followed: 0 }, `${from.hex} → ${to.hex}: nothing`);
  }
  const query = { color: from.hex, tolerance: op.tolerance ?? 0 };
  const matches = colorMatcher(query);
  const close = colorMatcher({ color: from.hex, tolerance: NEAR });
  const linked = new Map<string, number>();
  const near = new Map<string, number>();
  const counts = new Map<string, number>();
  const assets = (ctx.work.data as { colors?: Record<string, Rec> }).colors ?? {};

  /** `list` recoloured, or undefined when nothing in it changes. */
  const recolour = (
    list: unknown,
    k: typeof FILL | typeof STROKE | typeof SHADOW,
    /** Token applied to the entry at `i`. */
    tokenAt: (i: number) => string | undefined,
    seen?: Set<string>,
  ): Rec[] | undefined => {
    if (!Array.isArray(list)) return undefined;
    let changed = false;
    const out = (list as Rec[]).map((p, i) => {
      const uses = (hex: unknown) => {
        if (matches(hex)) return true;
        if (typeof hex === 'string' && close(hex))
          near.set(hex.toLowerCase(), (near.get(hex.toLowerCase()) ?? 0) + 1);
        return false;
      };
      const g = p?.[k.gradient] as { stops?: Rec[] } | undefined;
      const inStops = g?.stops?.some((st) => uses(st['color'])) ?? false;
      if (!uses(p?.[k.color]) && !inStops) return p;
      const source = op.linked === true ? undefined : sourceOf(p, k, tokenAt(i));
      if (source) {
        seen?.add(source);
        return p;
      }
      changed = true;
      const next: Rec = { ...p };
      if (inStops)
        next[k.gradient] = {
          ...g,
          stops: g!.stops!.map((st) =>
            matches(st['color'])
              ? {
                  ...st,
                  color: to.hex,
                  ...(to.opacity !== undefined ? { opacity: to.opacity } : {}),
                }
              : st,
          ),
        };
      if (matches(p[k.color])) {
        next[k.color] = to.hex;
        if (to.opacity !== undefined) next[k.opacity] = to.opacity;
        delete next[k.ref];
        delete next[k.refFile];
      }
      return next;
    });
    return changed ? out : undefined;
  };

  /** What gives a paint its colour, as the call that changes it once. */
  const sourceOf = (p: Rec, k: typeof FILL | typeof STROKE | typeof SHADOW, token?: string) => {
    if (token) return `token {${token}} (tokens {op:"update-token"})`;
    const ref = p[k.ref];
    if (!ref) return undefined;
    if (p[k.refFile] && p[k.refFile] !== ctx.work.id) return 'a colour of a linked library';
    const c = assets[String(ref)];
    return c ? `library colour ${assetName(c)} (library {op:"update-color"})` : undefined;
  };

  const editsOf = (c: PlanContext, s: ShapeRecord): Edit[] => {
    const table = syncAttrs(c.v221);
    const tokens = (s['appliedTokens'] ?? {}) as Record<string, string | undefined>;
    const edits: Edit[] = [];
    // each source once per layer, however many runs show it
    const seen = new Set<string>();
    const add = (attr: string, value: unknown, what: string, more: Partial<Edit> = {}) => {
      if (value === undefined) return;
      const group = resolveSyncGroup(s.type, attr, table) ?? '';
      edits.push({ attr, value, what, group, ...more });
    };
    // a colour token is on the first paint; a shadow token on the whole list
    const first = (token: string | undefined) => (i: number) => (i === 0 ? token : undefined);
    const lost = (list: Rec[] | undefined, was: unknown, key: string) =>
      list && tokens[key] && !deepEqual(list[0], (was as Rec[])[0]) ? { tokens: [key] } : {};
    if (s.type === 'text') {
      let hit = false;
      let token: Partial<Edit> = {};
      const paint = (n: Rec): Rec => {
        const fills = recolour(n['fills'], FILL, first(tokens['fill']), seen);
        hit ||= !!fills;
        token = { ...token, ...lost(fills, n['fills'], 'fill') };
        return fills ? { ...n, fills } : n;
      };
      const content = mapTextNodes(s['content'], paint);
      if (hit)
        add('content', content, 'text colour', {
          group: 'text-content-fills',
          ...token,
          ...(Array.isArray(s['positionData'])
            ? { derived: { positionData: (s['positionData'] as unknown as Rec[]).map(paint) } }
            : {}),
        });
    } else {
      const fills = recolour(s['fills'], FILL, first(tokens['fill']), seen);
      add('fills', fills, 'fill', lost(fills, s['fills'], 'fill'));
    }
    const strokes = recolour(s['strokes'], STROKE, first(tokens['strokeColor']), seen);
    add('strokes', strokes, 'stroke', lost(strokes, s['strokes'], 'strokeColor'));
    const shadow = s['shadow'] as Rec[] | undefined;
    const colors = recolour(
      Array.isArray(shadow) ? shadow.map((x) => (x['color'] ?? {}) as Rec) : undefined,
      SHADOW,
      () => tokens['shadow'],
      seen,
    );
    add('shadow', colors && shadow!.map((x, i) => ({ ...x, color: colors[i] })), 'shadow', {
      ...(tokens['shadow'] ? { tokens: ['shadow'] } : {}),
    });
    for (const x of seen) linked.set(x, (linked.get(x) ?? 0) + 1);
    return edits;
  };

  const found = writeSites(scopes, editsOf);
  for (const w of found.written)
    for (const e of w.edits) counts.set(e.what, (counts.get(e.what) ?? 0) + 1);
  const label = op.tolerance ? `${from.hex} (±${op.tolerance})` : from.hex;
  if (linked.size)
    ctx.warn(
      `${label} left where a token or library colour gives it: ${firstOf(
        [...linked].map(([x, n]) => `${x} in ${plural(n, 'layer')}`),
        6,
      )}. Change it there once and every use follows; linked: true writes the colour on those layers instead and unlinks them`,
    );
  if (from.opacity !== undefined && found.written.length)
    ctx.warn(
      `the opacity of from (${from.opacity}) is not compared: ${from.hex} was replaced at any opacity`,
    );
  const sources = [...linked.keys()];
  const nearby = [...near].sort((a, b) => b[1] - a[1]).map(([hex]) => hex);
  // the pages not looked at count without the notes above
  const others = otherPages(scopes, limited).reduce(
    (n, c) => n + layersOf({ ctx: c }).filter((id) => editsOf(c, c.need(id)).length).length,
    0,
  );
  if (!found.written.length && !sources.length)
    ctx.warn(
      `no layer uses ${label} here${nearby.length ? `; close to it: ${firstOf(nearby, 5)} (tolerance: ${NEAR} takes them all)` : ''}`,
    );
  const canvas = scopes.filter(({ ctx: c, roots }) => {
    const page = c.work.data.pagesIndex[c.pageId] as unknown as Rec | undefined;
    return !roots && matches(page?.['background']);
  });
  return report(
    found,
    `${label} → ${to.hex}${to.opacity !== undefined ? ` at ${to.opacity}` : ''}: ${[...counts].map(([k, n]) => plural(n, k)).join(', ') || 'nothing'}`,
    [
      ...elsewhere(others),
      ...(canvas.length
        ? [
            `also the canvas of ${firstOf(
              canvas.map((s) => `"${s.ctx.pageName()}"`),
              3,
            )}: pages {op:"set-background"}`,
          ]
        : []),
    ],
  );
}

const assetName = (a: Rec) => `"${a['path'] ? `${String(a['path'])} / ` : ''}${String(a['name'])}"`;

// ---------------------------------------------------------------------------
// replace-text
// ---------------------------------------------------------------------------

interface Match {
  start: number;
  end: number;
  text: string;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** `$1`, `$<name>`, `$&` and `$$` of a `/regex/` replacement. */
function expand(template: string, m: RegExpMatchArray): string {
  return template.replace(/\$(?:\$|&|(\d{1,2})|<([^>]+)>)/g, (all, n?: string, name?: string) => {
    if (all === '$$') return '$';
    if (all === '$&') return m[0];
    if (name !== undefined) return m.groups ? (m.groups[name] ?? '') : all;
    const group = (d: string) =>
      Number(d) > 0 && Number(d) < m.length ? (m[Number(d)] ?? '') : null;
    // as JavaScript: `$10` with fewer groups is `$1` and a 0
    return group(n!) ?? (n!.length > 1 ? `${group(n![0]!) ?? `$${n![0]!}`}${n![1]!}` : all);
  });
}

/** `\-`, `\'`…: escapes unicode mode refuses, written so that it takes them. */
const looseEscapes = (source: string) =>
  source.replace(/\\([\s\S])/g, (all, c: string) =>
    /[\w^$\\.*+?()[\]{}|/]/.test(c) && c !== '_' ? all : `\\u{${c.codePointAt(0)!.toString(16)}}`,
  );

function textFinder(ctx: PlanContext, op: ReplaceTextOp): (text: string) => Match[] {
  if (typeof op.find !== 'string' || !op.find) ctx.fail('find: expected the text to look for');
  if (typeof op.replace !== 'string')
    ctx.fail('replace: expected a text ("" removes what is found)');
  if (/[\r\n]/.test(op.find))
    ctx.fail(
      'find: a line break is a new paragraph, and a match stays in one: replace each line in its own op, or give the whole text (edit set text)',
    );
  const replace = op.replace.replace(/\r\n?/g, '\n');
  const re = /^\/(.+)\/([a-z]*)$/s.exec(op.find);
  let rx: RegExp;
  try {
    const word = (s: string) =>
      op.wholeWord ? `(?<![\\p{L}\\p{N}_])(?:${s})(?![\\p{L}\\p{N}_])` : s;
    rx = re
      ? new RegExp(word(looseEscapes(re[1]!)), [...new Set(`${re[2]!}gu`)].join(''))
      : new RegExp(word(escapeRegExp(op.find)), op.matchCase ? 'gu' : 'giu');
  } catch (e) {
    return ctx.fail(`find: invalid regular expression ${op.find}: ${(e as Error).message}`);
  }
  return (text) =>
    [...text.matchAll(rx)]
      .filter((m) => m[0])
      .map((m) => ({
        start: m.index,
        end: m.index + m[0].length,
        text: re ? expand(replace, m) : replace,
      }));
}

/**
 * The runs of a paragraph with `matches` replaced. A match may span runs
 * (`<b>Buy</b> now`): the new text takes the style of the run it starts in,
 * and a run left with no text goes.
 */
function replaceInRuns(runs: readonly Rec[], matches: readonly Match[]): Rec[] {
  const spans: Array<{ start: number; end: number }> = [];
  let at = 0;
  for (const r of runs) {
    const end = at + String(r['text'] ?? '').length;
    spans.push({ start: at, end });
    at = end;
  }
  const full = runs.map((r) => String(r['text'] ?? '')).join('');
  const out = runs.map(() => '');
  const copy = (a: number, b: number) =>
    spans.forEach((s, i) => {
      if (Math.max(a, s.start) < Math.min(b, s.end))
        out[i] += full.slice(Math.max(a, s.start), Math.min(b, s.end));
    });
  let done = 0;
  for (const m of matches) {
    copy(done, m.start);
    out[spans.findIndex((s) => m.start >= s.start && m.start < s.end)] += m.text;
    done = m.end;
  }
  copy(done, full.length);
  const next = runs.map((r, i) => ({ ...r, text: out[i]! }));
  const kept = next.filter((r) => r.text);
  return kept.length ? kept : [next[0]!];
}

/** A paragraph as one per line of its text (a replacement may bring line breaks). */
function splitLines(paragraph: Rec, runs: readonly Rec[]): Rec[] {
  const lines: Rec[][] = [[]];
  for (const r of runs)
    String(r['text'])
      .split('\n')
      .forEach((t, i) => {
        if (i) lines.push([]);
        lines.at(-1)!.push({ ...r, text: t });
      });
  return lines.map((line, i) => {
    const kept = line.filter((r) => r['text']);
    const { key: _k, ...rest } = paragraph;
    return { ...(i ? rest : paragraph), children: kept.length ? kept : [line[0]!] };
  });
}

/** Penpot's `generate-shape-name`: the name a text layer takes from its content. */
const nameOf = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 280);

export function replaceText(
  scopes: readonly ReplaceScope[],
  op: ReplaceTextOp,
  limited: boolean,
): ReplaceReport {
  const ctx = scopes[0]!.ctx;
  const find = textFinder(ctx, op);
  const times = new Map<string, number>();
  const editsOf = (_: PlanContext, s: ShapeRecord): Edit[] => {
    if (s.type !== 'text') return [];
    let n = 0;
    const kids = (x: Rec | undefined) => (x?.['children'] as Rec[] | undefined) ?? [];
    const root = s['content'] as Rec | null | undefined;
    if (!root) return [];
    const children = kids(root).map((set) => ({
      ...set,
      children: kids(set).flatMap((p) => {
        const runs = kids(p);
        const matches = find(runs.map((r) => String(r['text'] ?? '')).join(''));
        n += matches.length;
        return matches.length ? splitLines(p, replaceInRuns(runs, matches)) : [p];
      }),
    }));
    if (!n) return [];
    const content = { ...root, children };
    if (deepEqual(content, root)) return [];
    times.set(String(s.id), n);
    const before = nameOf(shapeText(s));
    const name = nameOf(shapeText({ ...s, content } as unknown as ShapeRecord));
    return [
      {
        attr: 'content',
        value: content,
        what: 'text',
        group: TEXT_GROUP,
        // measured again on the write; a name the layer took from its text follows it
        derived: {
          ...(s['positionData'] ? { positionData: null } : {}),
          ...(before && s.name === before && name ? { name } : {}),
        },
      },
    ];
  };
  const texts = new Map<string, string>();
  for (const scope of scopes)
    for (const id of layersOf(scope)) texts.set(id, shapeText(scope.ctx.need(id)));
  const found = writeSites(scopes, editsOf);
  const count = found.written.reduce((n, w) => n + (times.get(w.id) ?? 0), 0);
  const others = otherPages(scopes, limited).reduce(
    (n, c) => n + layersOf({ ctx: c }).filter((id) => editsOf(c, c.need(id)).length).length,
    0,
  );
  const quote = (t: string) => JSON.stringify(t.length > 60 ? `${t.slice(0, 59)}…` : t);
  if (!found.written.length)
    ctx.warn(
      `no text here has ${quote(op.find)}${op.matchCase || op.wholeWord ? ' (matchCase / wholeWord narrow the search)' : ''}: nothing replaced`,
    );
  else
    ctx.warn(
      `${plural(found.written.length, 'text')}: position data cleared; Penpot lays the text out again when the page is opened`,
    );
  const empty = found.written.filter((w) => !shapeText(w.ctx.need(w.id)).trim());
  if (empty.length)
    ctx.warn(
      `${plural(empty.length, 'text')} left empty: ${firstOf(
        empty.map((w) => `${w.ctx.describe(w.id)} ${w.id}`),
        5,
      )} (edit {op:"delete"} removes them)`,
    );
  const examples = found.written
    .slice(0, 3)
    .map((w) => `${quote(texts.get(w.id) ?? '')} → ${quote(shapeText(w.ctx.need(w.id)))}`);
  return report(found, `${quote(op.find)} → ${quote(op.replace)}: ${plural(count, 'time')}`, [
    ...elsewhere(others),
    ...(examples.length ? [`e.g. ${examples.join('; ')}`] : []),
  ]);
}
