/**
 * CSS grid item placement (CSS Grid 2 §8.3 line resolution and §8.5 the
 * placement algorithm), as Chromium runs it: integer, negative and named
 * lines (`[name]` in the templates, `area-start` / `area-end` from
 * `grid-template-areas`), `span N` / `span name`, conflict handling,
 * `order`, sparse and dense auto flow, implicit tracks after and **before**
 * the explicit grid. Placement depends only on the templates' track counts
 * and line names, never on sizes, so it is exact without a layout pass.
 * `grid-placement.integration.test.ts` diffs it against Chromium's layout.
 */

export type Axis = 'row' | 'column';

export interface AxisTemplate {
  /** Explicit tracks of the axis. */
  count: number;
  /** Line name → its explicit lines (1-based, ascending). */
  names: Map<string, number[]>;
}

export interface PlacementItemInput {
  rowStart?: string | undefined;
  rowEnd?: string | undefined;
  columnStart?: string | undefined;
  columnEnd?: string | undefined;
  /** CSS `order` (order-modified document order). */
  order?: number | undefined;
}

export interface PlacedArea {
  /** 1-based track, counted from the first track of the implicit grid. */
  row: number;
  rowSpan: number;
  column: number;
  columnSpan: number;
}

export interface GridPlacement {
  /** One per input item, in input order. */
  areas: PlacedArea[];
  /** Implicit tracks before the explicit grid (negative / named lines past its start). */
  leading: Record<Axis, number>;
  /** Tracks of the implicit grid, leading + explicit + trailing. */
  total: Record<Axis, number>;
}

type Part =
  | { kind: 'auto' }
  | { kind: 'line'; n: number; name?: string }
  | { kind: 'ident'; name: string }
  | { kind: 'span'; n: number; name?: string };

/** One computed placement value: `auto`, `3`, `-1`, `span 2`, `foo`, `2 foo`, `span foo`, `span 2 foo`. */
export function parsePart(value: string | undefined): Part {
  const words = (value ?? 'auto').trim().split(/\s+/).filter(Boolean);
  if (!words.length || (words.length === 1 && words[0] === 'auto')) return { kind: 'auto' };
  const span = words.includes('span');
  const int = words.find((w) => /^[+-]?\d+$/.test(w));
  const name = words.find((w) => w !== 'span' && !/^[+-]?\d+$/.test(w));
  const n = int !== undefined ? Number(int) : undefined;
  if (span) {
    if (n !== undefined && n < 1) return { kind: 'auto' };
    return { kind: 'span', n: n ?? 1, ...(name ? { name } : {}) };
  }
  if (n !== undefined) {
    if (n === 0) return { kind: 'auto' };
    return { kind: 'line', n, ...(name ? { name } : {}) };
  }
  if (name) return { kind: 'ident', name };
  return { kind: 'auto' };
}

type Resolved = { definite: true; start: number; end: number } | { definite: false; span: number };

/** The nth line named `name` (negative: from the end); implicit lines all carry every name. */
function nthNamed(t: AxisTemplate, name: string, n: number): number {
  const lines = t.names.get(name) ?? [];
  if (n > 0) return n <= lines.length ? lines[n - 1]! : t.count + 1 + (n - lines.length);
  const k = -n;
  return k <= lines.length ? lines[lines.length - k]! : 1 - (k - lines.length);
}

/** Lines named `name` past `from` (forward) or before it (backward), the nth; implicit ones count. */
function spanNamed(
  t: AxisTemplate,
  from: number,
  name: string,
  n: number,
  forward: boolean,
): number {
  const lines = (t.names.get(name) ?? []).filter((l) => (forward ? l > from : l < from));
  if (forward) {
    return n <= lines.length ? lines[n - 1]! : Math.max(from, t.count + 1) + (n - lines.length);
  }
  const desc = [...lines].reverse();
  return n <= desc.length ? desc[n - 1]! : Math.min(from, 1) - (n - desc.length);
}

/** §8.3 line resolution and §8.3.1 conflict handling for one axis. */
export function resolveAxis(
  start: string | undefined,
  end: string | undefined,
  t: AxisTemplate,
): Resolved {
  const s = parsePart(start);
  let e = parsePart(end);
  if (s.kind === 'span' && e.kind === 'span') e = { kind: 'auto' };
  const line = (p: Part, side: 'start' | 'end'): number | undefined => {
    if (p.kind === 'ident') {
      const edge = t.names.get(`${p.name}-${side}`);
      if (edge?.length) return edge[0]!;
      return nthNamed(t, p.name, 1);
    }
    if (p.kind === 'line')
      return p.name ? nthNamed(t, p.name, p.n) : p.n > 0 ? p.n : t.count + 2 + p.n;
    return undefined;
  };
  const a = line(s, 'start');
  const b = line(e, 'end');
  if (a !== undefined && b !== undefined) {
    if (a === b) return { definite: true, start: a, end: a + 1 };
    return { definite: true, start: Math.min(a, b), end: Math.max(a, b) };
  }
  if (a !== undefined) {
    if (e.kind === 'span')
      return {
        definite: true,
        start: a,
        end: e.name ? spanNamed(t, a, e.name, e.n, true) : a + e.n,
      };
    return { definite: true, start: a, end: a + 1 };
  }
  if (b !== undefined) {
    if (s.kind === 'span')
      return {
        definite: true,
        start: s.name ? spanNamed(t, b, s.name, s.n, false) : b - s.n,
        end: b,
      };
    return { definite: true, start: b - 1, end: b };
  }
  // auto placed: a span for a named line alone counts 1
  const spanOf = (p: Part) => (p.kind === 'span' ? (p.name ? 1 : p.n) : undefined);
  return { definite: false, span: spanOf(s) ?? spanOf(e) ?? 1 };
}

/** A position of the auto-placement cursor or an item's corner: major (row in row flow), minor. */
interface Pos {
  M: number;
  N: number;
}
const before = (a: Pos, b: Pos) => (a.M !== b.M ? a.M < b.M : a.N < b.N);
const notAfter = (a: Pos, b: Pos) => (a.M === b.M ? a.N <= b.N : a.M < b.M);

/** A placed item, 0-based lines of the implicit grid: [start, end) per axis. */
interface Placed {
  start: Pos;
  end: Pos;
}

/**
 * Chromium's auto-placement cursor (`grid_placement.cc`, read and
 * re-implemented): it walks the placed items in start order, keeps those
 * overlapping its major line, and on a new major line jumps to the end of
 * the earliest-ending one of them. That jump differs from the spec text in
 * rare span cases; the browser's layout is the reference here.
 */
class Cursor {
  pos: Pos = { M: 0, N: 0 };
  private overlapping: Placed[] = [];
  private jump = true;
  constructor(
    private list: Placed[],
    private next = 0,
  ) {}

  private front(): Placed {
    let f = this.overlapping[0]!;
    for (const o of this.overlapping) if (before(o.end, f.end)) f = o;
    return f;
  }

  private update(): void {
    while (this.overlapping.length) {
      const f = this.front();
      const last = { M: f.end.M - 1, N: f.end.N };
      if (before(this.pos, last)) break;
      if (this.pos.M === last.M) this.jump = false;
      this.overlapping.splice(this.overlapping.indexOf(f), 1);
    }
    while (this.next < this.list.length && notAfter(this.list[this.next]!.start, this.pos)) {
      const it = this.list[this.next]!;
      const last = { M: it.end.M - 1, N: it.end.N };
      if (this.pos.M <= last.M) this.jump = false;
      if (before(this.pos, last)) this.overlapping.push(it);
      this.next++;
    }
  }

  toMajor(m: number): void {
    this.pos.M = m;
  }

  toMinor(n: number): void {
    if (n < this.pos.N) this.pos.M++;
    this.pos.N = n;
  }

  private nextMajor(allowMinor: boolean): void {
    this.pos.M++;
    if (this.jump && this.overlapping.length) this.pos.M = this.front().end.M;
    if (allowMinor) this.pos.N = 0;
    this.jump = true;
  }

  /** Move to the first place a majorSpan × minorSpan block fits. */
  fit(
    majorSpan: number,
    minorSpan: number,
    minorMaxEnd: number,
    mode: 'auto' | 'major' | 'minor',
  ): void {
    const allowMinor = mode !== 'minor';
    const maxStart = mode === 'major' ? minorMaxEnd : minorMaxEnd - minorSpan;
    let next = this.pos.N;
    const needsNextMajor = () => next > maxStart || (!allowMinor && next !== this.pos.N);
    const settle = (): boolean => {
      if (needsNextMajor()) this.nextMajor(allowMinor);
      else {
        if (this.pos.N === next) return true;
        this.toMinor(next);
      }
      return false;
    };
    if (this.pos.N > maxStart) this.nextMajor(allowMinor);
    for (;;) {
      this.update();
      next = this.pos.N;
      for (const it of this.overlapping) {
        if (next < it.end.N && it.start.N < next + minorSpan) {
          next = it.end.N;
          if (needsNextMajor()) break;
        }
      }
      if (!settle()) continue;
      for (let k = this.next; k < this.list.length; k++) {
        const up = this.list[k]!;
        if (
          next < up.end.N &&
          this.pos.M < up.end.M &&
          up.start.M < this.pos.M + majorSpan &&
          up.start.N < next + minorSpan
        ) {
          next = up.end.N;
          if (needsNextMajor()) break;
        }
      }
      if (settle()) break;
    }
  }

  /** Insert `item` (placed at the cursor) in start order, before the next placed item. */
  insert(item: Placed): void {
    this.list.splice(this.next, 0, item);
    this.toMinor(item.end.N);
    this.update();
  }
}

/** Run the CSS grid placement algorithm, as Chromium does. */
export function placeGridItems(
  items: readonly PlacementItemInput[],
  templates: Record<Axis, AxisTemplate>,
  flow: { axis: Axis; dense: boolean },
): GridPlacement {
  const major: Axis = flow.axis; // `row` flow: rows are the major axis
  const minor: Axis = major === 'row' ? 'column' : 'row';
  const resolved = items.map((it, i) => ({
    i,
    order: Number.isFinite(it.order) ? it.order! : 0,
    row: resolveAxis(it.rowStart, it.rowEnd, templates.row),
    column: resolveAxis(it.columnStart, it.columnEnd, templates.column),
  }));
  // order-modified document order (stable)
  const ordered = [...resolved].sort((x, y) => x.order - y.order || x.i - y.i);
  // implicit tracks before the explicit grid: lines are 0-based from the
  // implicit grid's start from here on
  const offset: Record<Axis, number> = { row: 0, column: 0 };
  for (const it of resolved)
    for (const axis of ['row', 'column'] as const) {
      const x = it[axis];
      if (x.definite) offset[axis] = Math.max(offset[axis], 1 - x.start);
    }
  const spanOf = (x: Resolved) => (x.definite ? x.end - x.start : x.span);
  const startOf = (x: Resolved, axis: Axis) => (x.definite ? x.start - 1 + offset[axis] : -1);

  const area = new Map<number, Placed>();
  const list: Placed[] = [];
  let minorMaxEnd = offset[minor] + templates[minor].count;
  const lockedToMajor: typeof ordered = [];
  const rest: typeof ordered = [];
  for (const it of ordered) {
    const m = it[major];
    const n = it[minor];
    minorMaxEnd = Math.max(minorMaxEnd, n.definite ? startOf(n, minor) + spanOf(n) : n.span);
    if (m.definite && n.definite) {
      const p = {
        start: { M: startOf(m, major), N: startOf(n, minor) },
        end: { M: startOf(m, major) + spanOf(m), N: startOf(n, minor) + spanOf(n) },
      };
      area.set(it.i, p);
      list.push(p);
    } else if (m.definite) lockedToMajor.push(it);
    else rest.push(it);
  }
  list.sort((a, b) => (before(a.start, b.start) ? -1 : before(b.start, a.start) ? 1 : 0));

  // 2. items locked to a major track (sparse: past the ones placed there before)
  const minorCursors = new Map<number, number>();
  for (const it of lockedToMajor) {
    const m = it[major];
    const minorSpan = Math.min(spanOf(it[minor]), minorMaxEnd);
    const start = startOf(m, major);
    const cursor = new Cursor(list);
    cursor.toMajor(start);
    if (!flow.dense && minorCursors.has(start)) cursor.toMinor(minorCursors.get(start)!);
    cursor.fit(spanOf(m), minorSpan, minorMaxEnd, 'major');
    const end = cursor.pos.N + minorSpan;
    if (!flow.dense) minorCursors.set(start, end);
    minorMaxEnd = Math.max(minorMaxEnd, end);
    const p = {
      start: { M: start, N: cursor.pos.N },
      end: { M: start + spanOf(m), N: end },
    };
    area.set(it.i, p);
    cursor.insert(p);
  }

  // 4. the rest, with the auto-placement cursor
  let cursor = new Cursor(list);
  for (const it of rest) {
    const n = it[minor];
    const majorSpan = spanOf(it[major]);
    let p: Placed;
    if (n.definite) {
      cursor.toMinor(startOf(n, minor));
      cursor.fit(majorSpan, spanOf(n), minorMaxEnd, 'minor');
      p = {
        start: { M: cursor.pos.M, N: startOf(n, minor) },
        end: { M: cursor.pos.M + majorSpan, N: startOf(n, minor) + spanOf(n) },
      };
    } else {
      const minorSpan = Math.min(n.span, minorMaxEnd);
      cursor.fit(majorSpan, minorSpan, minorMaxEnd, 'auto');
      p = {
        start: { M: cursor.pos.M, N: cursor.pos.N },
        end: { M: cursor.pos.M + majorSpan, N: cursor.pos.N + minorSpan },
      };
    }
    area.set(it.i, p);
    cursor.insert(p);
    if (flow.dense) cursor = new Cursor(list);
  }

  const total: Record<Axis, number> = {
    row: offset.row + templates.row.count,
    column: offset.column + templates.column.count,
  };
  const areas = resolved.map((it) => {
    const p = area.get(it.i)!;
    const rows = major === 'row' ? [p.start.M, p.end.M] : [p.start.N, p.end.N];
    const cols = major === 'row' ? [p.start.N, p.end.N] : [p.start.M, p.end.M];
    total.row = Math.max(total.row, rows[1]!);
    total.column = Math.max(total.column, cols[1]!);
    return {
      row: rows[0]! + 1,
      rowSpan: rows[1]! - rows[0]!,
      column: cols[0]! + 1,
      columnSpan: cols[1]! - cols[0]!,
    };
  });
  return { areas, leading: offset, total };
}

/**
 * Line names of a track list as written (`[a] 1fr [b c] repeat(2, [r] 10px)`):
 * name → 1-based lines. `repeat(auto-fill | auto-fit, …)` repeats `autoCount` times.
 */
export function lineNamesOf(
  value: string | undefined,
  autoCount = 1,
): { names: Map<string, number[]>; tracks: number } {
  const names = new Map<string, number[]>();
  if (!value || value === 'none') return { names, tracks: 0 };
  let lineNo = 1;
  const add = (group: string) => {
    for (const n of group.slice(1, -1).trim().split(/\s+/).filter(Boolean)) {
      const l = names.get(n) ?? [];
      if (!l.includes(lineNo)) l.push(lineNo);
      names.set(n, l);
    }
  };
  const walk = (toks: string[]) => {
    for (const tok of toks) {
      if (tok.startsWith('[')) {
        add(tok);
        continue;
      }
      const rep = /^repeat\((.*)\)$/s.exec(tok);
      if (rep) {
        const comma = topLevelComma(rep[1]!);
        const countStr = rep[1]!.slice(0, comma).trim();
        const inner = splitTokens(rep[1]!.slice(comma + 1));
        const count = /^\d+$/.test(countStr) ? Number(countStr) : autoCount;
        for (let k = 0; k < count; k++) walk(inner);
        continue;
      }
      lineNo++;
    }
  };
  walk(splitTokens(value));
  for (const l of names.values()) l.sort((a, b) => a - b);
  return { names, tracks: lineNo - 1 };
}

function topLevelComma(s: string): number {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ',' && depth === 0) return i;
  }
  return s.length;
}

/** Top-level whitespace tokens, `( … )` and `[ … ]` kept whole, adjacent `[a][b]` split. */
function splitTokens(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  const flush = () => {
    if (cur) out.push(cur);
    cur = '';
  };
  for (const ch of value) {
    if (depth === 0 && ch === '[') flush();
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') depth--;
    if (depth === 0 && /\s/.test(ch)) {
      flush();
      continue;
    }
    cur += ch;
    if (depth === 0 && ch === ']') flush();
  }
  flush();
  return out;
}
