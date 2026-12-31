/**
 * `findShapes`: run a {@link Selector} over one page (or all pages) of a
 * replica and return compact matches, in layer-panel order (top layer
 * first, parents before children).
 */
import { editDistance } from '@penpot-tools/penpot-model';
import { PENPOT_TEXT_DEFAULTS, penpotFontCatalog } from '@penpot-tools/penpot-text';
import { inComponentCopy, ROOT_ID, type Objects, type ShapeRecord } from '../apply/util.ts';
import { mergePathItem } from '../components/model.ts';
import type { ReplicaFile, Uuid } from '../types.ts';
import {
  checkSelector,
  colorMatcher,
  compileFontPattern,
  compileNamePattern,
  compilePathPattern,
  compilePattern,
  compileTextPattern,
  normalizeKind,
  SEG_SEP,
  sizeMatcher,
  type Selector,
} from './selector.ts';

export interface FindMatch {
  id: Uuid;
  name: string;
  type: string;
  /** Layer path from the page root, `Board / Group / Shape`. */
  path: string;
  pageId: Uuid;
  page: string;
  /** Text shapes: their text (first 80 characters). */
  text?: string;
  /** Component instances: `main` or `copy`. */
  component?: 'main' | 'copy';
}

export interface FindResult {
  matches: FindMatch[];
  /** Every match of the selector (before `selector.limit`, `offset` and `limit`). */
  total: number;
  /** More of the selector's set (its first `selector.limit` matches) after this page. */
  truncated: boolean;
  /** Names taken as the last part of a longer one ({@link byLastSegment}). */
  notes?: string[];
  /** No match: up to 3 layers whose name is close to the selector's name/path. */
  suggestions?: FindMatch[];
}

export interface FindArgs {
  /** Restrict to one page. Default: every page. */
  pageId?: Uuid;
  selector: Selector;
  /**
   * Page size: at most this many matches after `offset`. `selector.limit`
   * first keeps the selector's first N matches; the page is cut from those.
   */
  limit?: number;
  /** Skip this many matches of the set first (paging; `limit` counts after it). */
  offset?: number;
}

export class SelectorError extends Error {
  readonly errors: string[];
  constructor(errors: string[]) {
    super(`Invalid selector:\n  - ${errors.join('\n  - ')}`);
    this.name = 'SelectorError';
    this.errors = errors;
  }
}

type Rec = Record<string, unknown>;

/**
 * For a selector that matched nothing: each plain `name` in it that no layer
 * matches, but that is the last ` / ` part of exactly one layer's name
 * (`Small` for `Card / Small`), taken as that layer. Undefined when there is
 * none; `notes` say what was taken.
 */
export function byLastSegment(
  file: ReplicaFile,
  sel: Selector,
  pageIds: readonly Uuid[],
): { selector: Selector; notes: string[] } | undefined {
  const pages = pageIds.map((id) => new PageQuery(file, id));
  const ids = (s: Selector) =>
    pages.flatMap((q) => q.select(s, { ignoreLimit: true }).map((id) => ({ q, id })));
  const notes: string[] = [];
  const walk = (s: Selector): Selector => {
    const out = { ...s };
    if (typeof out.within === 'object') out.within = walk(out.within);
    if (typeof out.childOf === 'object') out.childOf = walk(out.childOf);
    if (out.has) out.has = walk(out.has);
    if (out.any) out.any = out.any.map(walk);
    const { name, ...rest } = out;
    if (typeof name !== 'string' || /[*?]|^\/|\s\/\s/.test(name) || ids(out).length) return out;
    const fullName = ({ q, id }: { q: PageQuery; id: Uuid }) => String(q.objects[id]?.name ?? '');
    const found = ids(rest).filter((m) => fullName(m).split(SEG_SEP).at(-1) === name);
    if (found.length !== 1) return out;
    notes.push(`"${name}" taken as "${fullName(found[0]!)}" ${found[0]!.id}`);
    return { ids: [found[0]!.id] };
  };
  const selector = walk(sel);
  return notes.length ? { selector, notes } : undefined;
}

export function findShapes(file: ReplicaFile, args: FindArgs): FindResult {
  const errors = checkSelector(args.selector);
  if (errors.length) throw new SelectorError(errors);
  const res = findExact(file, args);
  if (res.total) return res;
  const alt = byLastSegment(file, args.selector, args.pageId ? [args.pageId] : file.data.pages);
  return alt ? { ...findExact(file, { ...args, selector: alt.selector }), notes: alt.notes } : res;
}

function findExact(file: ReplicaFile, args: FindArgs): FindResult {
  const pageIds = args.pageId ? [args.pageId] : file.data.pages;
  const all: FindMatch[] = [];
  for (const pageId of pageIds) {
    const page = file.data.pagesIndex[pageId];
    if (!page) {
      if (args.pageId) throw new SelectorError([`page ${pageId} not found`]);
      continue;
    }
    const q = new PageQuery(file, pageId);
    for (const id of q.select(args.selector, { ignoreLimit: true })) all.push(q.describe(id));
  }
  const set = args.selector.limit !== undefined ? all.slice(0, args.selector.limit) : all;
  const offset = Math.max(0, args.offset ?? 0);
  const matches = set.slice(offset, args.limit !== undefined ? offset + args.limit : undefined);
  const res: FindResult = {
    matches,
    total: all.length,
    truncated: offset + matches.length < set.length,
  };
  if (all.length === 0) {
    const sug = suggestShapes(file, args.selector, args.pageId);
    if (sug.length) res.suggestions = sug;
  }
  return res;
}

/** Literal needles (lower case) of a selector's name/path patterns; regexes are skipped. */
function needles(sel: Selector | undefined, out: string[] = []): string[] {
  if (!sel || typeof sel !== 'object') return out;
  const literal = (seg: string) =>
    seg
      .split(/[*?]+/)
      .map((x) => x.trim())
      .reduce((a, b) => (b.length > a.length ? b : a), '')
      .toLowerCase();
  const add = (p: unknown, lastSegment: boolean) => {
    if (typeof p !== 'string' || /^\/.*\/[a-z]*$/s.test(p.trim())) return;
    // a path's most specific literal segment: the last one that has one
    const segs = lastSegment
      ? p
          .trim()
          .replace(/^\//, '')
          .split(/\s+\/\s+/)
      : [p];
    for (let i = segs.length - 1; i >= 0; i--) {
      const lit = literal(segs[i]!);
      if (lit.length >= 2) {
        out.push(lit);
        return;
      }
    }
  };
  for (const n of Array.isArray(sel.name) ? sel.name : [sel.name]) add(n, false);
  add(sel.path, true);
  if (typeof sel.component === 'object') add(sel.component.name, false);
  for (const s of Array.isArray(sel.any) ? sel.any : []) needles(s, out);
  for (const r of [sel.within, sel.childOf, sel.has]) if (typeof r === 'object') needles(r, out);
  return out;
}

/**
 * For a selector that matched nothing: up to `max` layers whose name (or the
 * last ` / ` part of it) equals, contains or is contained in the selector's
 * name / last path segment, case-insensitive. Exact names first.
 */
export function suggestShapes(
  file: ReplicaFile,
  sel: Selector,
  pageId?: Uuid,
  max = 3,
): FindMatch[] {
  const ns = [...new Set(needles(sel))];
  if (!ns.length) return [];
  const exact: FindMatch[] = [];
  const near: FindMatch[] = [];
  for (const pid of pageId ? [pageId] : file.data.pages) {
    if (!file.data.pagesIndex[pid]) continue;
    const q = new PageQuery(file, pid);
    for (const id of q.order()) {
      const name = String(q.objects[id]?.name ?? '').toLowerCase();
      const cut = name.lastIndexOf(' / ');
      const tail = cut >= 0 ? name.slice(cut + 3).trim() : name;
      if (ns.some((n) => n === name || n === tail)) {
        exact.push(q.describe(id));
        if (exact.length >= max) return exact;
      } else if (
        near.length < max &&
        ns.some(
          (n) => name.includes(n) || (tail.length >= 3 && n.includes(tail)) || closeTypo(n, tail),
        )
      ) {
        near.push(q.describe(id));
      }
    }
  }
  return [...exact, ...near].slice(0, max);
}

/**
 * A typo away: edit distance ≤ 1 for names up to 5 characters, ≤ 2 above
 * (`Titel` → `Title`, `Buton` → `Button`). Short names (< 3) never match.
 */
function closeTypo(a: string, b: string): boolean {
  if (a.length < 3 || b.length < 3) return false;
  const limit = Math.min(a.length, b.length) <= 5 ? 1 : 2;
  if (Math.abs(a.length - b.length) > limit) return false;
  return editDistance(a, b) <= limit;
}

/** `did you mean: <id> "<path>"; …` for a selector that matched nothing ('' if none). */
export function didYouMean(sug: FindMatch[] | undefined): string {
  if (!sug?.length) return '';
  return `did you mean: ${sug.map((m) => `${m.id} "${m.path}"`).join('; ')}`;
}

/** Selector evaluation over one page, with per-page caches. */
export class PageQuery {
  readonly objects: Objects;
  private orderCache: Uuid[] | null = null;
  private pathCache = new Map<Uuid, string[]>();
  private textCache = new Map<Uuid, string>();

  constructor(
    readonly file: ReplicaFile,
    readonly pageId: Uuid,
  ) {
    this.objects = (file.data.pagesIndex[pageId]?.objects ?? {}) as Objects;
  }

  /** Every shape of the page (root excluded) in layer-panel order. */
  order(): Uuid[] {
    if (this.orderCache) return this.orderCache;
    const out: Uuid[] = [];
    const seen = new Set<string>();
    const walk = (id: Uuid) => {
      const kids = (this.objects[id]?.['shapes'] as Uuid[] | undefined) ?? [];
      for (let i = kids.length - 1; i >= 0; i--) {
        const k = kids[i]!;
        if (seen.has(k) || !this.objects[k]) continue;
        seen.add(k);
        out.push(k);
        walk(k);
      }
    };
    walk(ROOT_ID);
    this.orderCache = out;
    return out;
  }

  /** Layer names from the page root down to `id` (root frame excluded). */
  names(id: Uuid): string[] {
    const hit = this.pathCache.get(id);
    if (hit) return hit;
    const s = this.objects[id];
    if (!s || id === ROOT_ID) return [];
    const pid = s.parentId as Uuid | undefined;
    const parent = pid && pid !== id && pid !== ROOT_ID ? this.names(pid) : [];
    const out = [...parent, String(s.name ?? '')];
    this.pathCache.set(id, out);
    return out;
  }

  text(id: Uuid): string {
    const hit = this.textCache.get(id);
    if (hit !== undefined) return hit;
    const t = shapeText(this.objects[id]);
    this.textCache.set(id, t);
    return t;
  }

  describe(id: Uuid): FindMatch {
    const s = this.objects[id]!;
    const m: FindMatch = {
      id,
      name: String(s.name ?? ''),
      type: String(s.type),
      path: this.names(id).join(' / '),
      pageId: this.pageId,
      page: String(this.file.data.pagesIndex[this.pageId]?.name ?? ''),
    };
    if (s.type === 'text') m.text = this.text(id).slice(0, 80);
    const kind = componentKind(s);
    if (kind) m.component = kind;
    return m;
  }

  /** Ids matching `sel`, layer-panel order, `limit` applied unless `ignoreLimit`. */
  select(sel: Selector, opts: { ignoreLimit?: boolean } = {}): Uuid[] {
    const test = this.compile(sel);
    const out: Uuid[] = [];
    for (const id of this.order()) {
      if (test(id)) {
        out.push(id);
        if (!opts.ignoreLimit && sel.limit !== undefined && out.length >= sel.limit) break;
      }
    }
    return out;
  }

  /**
   * Lazily, the ids with a descendant matching `sel`: every match marks its
   * ancestors, stopping at one already marked (each shape is visited once).
   */
  private ancestorsOf(sel: Selector): () => Set<Uuid> {
    let out: Set<Uuid> | null = null;
    return () => {
      if (out) return out;
      out = new Set<Uuid>();
      for (const id of this.select(sel, { ignoreLimit: true })) {
        let pid = this.objects[id]?.parentId as Uuid | undefined;
        while (pid && pid !== ROOT_ID && !out.has(pid) && this.objects[pid]) {
          out.add(pid);
          const next = this.objects[pid]!.parentId as Uuid | undefined;
          pid = next === pid ? undefined : next;
        }
      }
      return out;
    };
  }

  private ref(v: Uuid | Selector): (id: Uuid) => boolean {
    if (typeof v === 'string') return (id) => id === v;
    const set = new Set(this.select(v, { ignoreLimit: true }));
    return (id) => set.has(id);
  }

  compile(sel: Selector): (id: Uuid) => boolean {
    const tests: Array<(id: Uuid, s: ShapeRecord) => boolean> = [];
    if (sel.id !== undefined) {
      const want = sel.id;
      tests.push((id) => id === want);
    }
    if (sel.ids !== undefined) {
      const want = new Set(sel.ids);
      tests.push((id) => want.has(id));
    }
    if (sel.name !== undefined) {
      // The whole layer name, never one of its ` / ` parts: `Forecast` must not
      // also hit a copy named `Nav / Forecast` (parts match through `path`).
      const p = compileNamePattern(sel.name);
      tests.push((_, s) => p(String(s.name ?? '')));
    }
    if (sel.path !== undefined) {
      const p = compilePathPattern(sel.path);
      tests.push((id) => p(this.names(id)));
    }
    if (sel.type !== undefined) {
      const kinds = new Set((Array.isArray(sel.type) ? sel.type : [sel.type]).map(normalizeKind));
      tests.push((_, s) => kinds.has(String(s.type)));
    }
    if (sel.text !== undefined) {
      const p = compileTextPattern(sel.text);
      tests.push((id, s) => s.type === 'text' && p(this.text(id)));
    }
    if (sel.font !== undefined || sel.fontSize !== undefined) {
      const font = sel.font !== undefined ? compileFontPattern(sel.font) : () => true;
      const size = (sel.fontSize !== undefined && sizeMatcher(sel.fontSize)) || (() => true);
      tests.push((_, s) => runFonts(s).some((r) => size(r.size) && font(r.names)));
    }
    if (sel.token !== undefined || sel.tokenAttr !== undefined) {
      const p = sel.token !== undefined ? compilePattern(sel.token) : () => true;
      const attr = sel.tokenAttr;
      tests.push((_, s) => {
        const applied = s['appliedTokens'] as Record<string, unknown> | undefined;
        if (!applied) return false;
        return Object.entries(applied).some(
          ([k, v]) => (attr === undefined || k === attr) && typeof v === 'string' && p(v),
        );
      });
    }
    if (sel.fill !== undefined) {
      const m = colorMatcher(sel.fill);
      tests.push((_, s) => fillColors(s).some(m));
    }
    if (sel.stroke !== undefined) {
      const m = colorMatcher(sel.stroke);
      tests.push((_, s) => strokeColors(s).some(m));
    }
    if (sel.color !== undefined) {
      const m = colorMatcher(sel.color);
      tests.push((_, s) => fillColors(s).some(m) || strokeColors(s).some(m));
    }
    if (sel.component === false) {
      tests.push((_, s) => !inComponentCopy(s) && componentKind(s) === undefined);
    } else if (sel.component !== undefined) {
      const q =
        sel.component === true
          ? { kind: 'any' as const }
          : typeof sel.component === 'string'
            ? { kind: sel.component }
            : sel.component;
      const namePat = q.name !== undefined ? compilePattern(q.name) : null;
      const comps = (this.file.data.components ?? {}) as unknown as Record<string, Rec>;
      tests.push((_, s) => {
        const kind = componentKind(s);
        if (!kind) return false;
        if (q.kind && q.kind !== 'any' && q.kind !== kind) return false;
        if (q.componentId && s.componentId !== q.componentId) return false;
        if (namePat) {
          const c = comps[String(s.componentId)];
          if (!c) return false;
          const name = String(c['name'] ?? '');
          const path = String(c['path'] ?? '').trim();
          const full = mergePathItem(path, name);
          if (!namePat(name) && !namePat(full)) return false;
        }
        return true;
      });
    }
    if (sel.within !== undefined) {
      const isAnc = this.ref(sel.within);
      tests.push((id) => {
        let cur = this.objects[id];
        const seen = new Set<string>([id]);
        while (cur) {
          const pid = cur.parentId as Uuid | undefined;
          if (!pid || seen.has(pid) || pid === ROOT_ID) return false;
          if (isAnc(pid)) return true;
          seen.add(pid);
          cur = this.objects[pid];
        }
        return false;
      });
    }
    if (sel.has !== undefined) {
      const hasMatch = this.ancestorsOf(sel.has);
      tests.push((id) => hasMatch().has(id));
    }
    if (sel.childOf !== undefined) {
      const isParent = this.ref(sel.childOf);
      tests.push((_, s) => isParent(s.parentId as Uuid));
    }
    if (sel.hidden !== undefined) {
      const want = sel.hidden;
      tests.push((_, s) => (s['hidden'] === true) === want);
    }
    if (sel.locked !== undefined) {
      const want = sel.locked;
      tests.push((_, s) => (s['blocked'] === true) === want);
    }
    if (sel.any !== undefined) {
      const subs = sel.any.map((x) => this.compile(x));
      tests.push((id) => subs.some((t) => t(id)));
    }
    return (id) => {
      const s = this.objects[id];
      if (!s || id === ROOT_ID) return false;
      return tests.every((t) => t(id, s));
    };
  }
}

function componentKind(s: ShapeRecord | undefined): 'main' | 'copy' | undefined {
  if (!s || !s.componentId) return undefined;
  if (s.mainInstance === true) return 'main';
  // nested copy heads inside another component carry componentId without componentRoot
  if (s.shapeRef) return 'copy';
  return undefined;
}

type AnyNode = Rec & { children?: AnyNode[] };

/** Plain text of a text shape (paragraphs joined with `\n`), '' otherwise. */
export function shapeText(s: ShapeRecord | undefined): string {
  if (!s || s.type !== 'text') return '';
  const root = s['content'] as AnyNode | null | undefined;
  if (!root) return '';
  const paras: string[] = [];
  for (const set of root.children ?? []) {
    for (const p of set.children ?? []) {
      paras.push(
        (p.children ?? []).map((l) => (typeof l['text'] === 'string' ? l['text'] : '')).join(''),
      );
    }
  }
  return paras.join('\n');
}

/** The font (every name it goes by) and size of each run of a text; an empty run only when all are. */
export function runFonts(s: ShapeRecord): Array<{ names: string[]; size: number }> {
  if (s.type !== 'text') return [];
  const root = s['content'] as AnyNode | null | undefined;
  const runs = (root?.children ?? [])
    .flatMap((set) => set.children ?? [])
    .flatMap((p) => (p.children ?? []).map((l) => ({ p, l })));
  const written = runs.filter(({ l }) => l['text']);
  return (written.length ? written : runs).map(({ p, l }) => {
    const get = (k: 'fontFamily' | 'fontId' | 'fontSize') =>
      String(l[k] ?? p[k] ?? PENPOT_TEXT_DEFAULTS[k]);
    const name = penpotFontCatalog().byId.get(get('fontId'))?.name;
    return {
      names: [get('fontFamily'), get('fontId'), ...(name ? [name] : [])],
      size: Number(get('fontSize')),
    };
  });
}

function colorsOf(list: unknown, key: 'fillColor' | 'strokeColor'): string[] {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const f of list as Rec[]) {
    if (typeof f?.[key] === 'string') out.push(f[key] as string);
    const grad = (
      f?.[key === 'fillColor' ? 'fillColorGradient' : 'strokeColorGradient'] as Rec | undefined
    )?.['stops'];
    if (Array.isArray(grad))
      for (const st of grad as Rec[]) if (typeof st['color'] === 'string') out.push(st['color']);
  }
  return out;
}

/** Fill colors of a shape; for texts also the fills of every paragraph and leaf. */
export function fillColors(s: ShapeRecord): string[] {
  const out = colorsOf(s['fills'], 'fillColor');
  if (s.type === 'text') {
    const walk = (n: AnyNode | null | undefined) => {
      if (!n) return;
      out.push(...colorsOf(n['fills'], 'fillColor'));
      for (const c of n.children ?? []) walk(c);
    };
    walk(s['content'] as AnyNode | null | undefined);
  }
  return out;
}

export function strokeColors(s: ShapeRecord): string[] {
  return colorsOf(s['strokes'], 'strokeColor');
}
