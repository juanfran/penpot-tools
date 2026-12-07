import type { GridCell, GridTrack, Uuid } from '@penpot-tools/converter/types';
import { randomUUID } from 'node:crypto';
import type { MeasuredNode, PickedComputedStyle } from '../types';
import { parsePx } from '../build/css';
import { ALIGN_ITEMS, commonLayoutFields, isGrid, type FrameLayoutFields } from './flex';

export interface GridLayoutFields extends FrameLayoutFields {
  layout: 'grid';
  layoutGridDir: 'row' | 'column';
  layoutJustifyItems: string;
  layoutGridColumns: GridTrack[];
  layoutGridRows: GridTrack[];
  layoutGridCells: Record<string, GridCell>;
}

/** Split on top-level whitespace (parens and `[line names]` kept together). */
function tokens(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of value) {
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') depth--;
    if (depth === 0 && /\s/.test(ch)) {
      if (current) out.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current) out.push(current);
  return out.filter((t) => !t.startsWith('['));
}

function splitArgs(inner: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of inner) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** One track size token → Penpot track (`resolvedPx` covers rem/em/calc…). */
function trackOf(tok: string, resolvedPx: number | undefined, warnings?: string[]): GridTrack {
  const t = tok.trim();
  let m = t.match(/^(-?\d+(?:\.\d+)?)fr$/);
  if (m) return { type: 'flex', value: Number(m[1]) };
  m = t.match(/^(-?\d+(?:\.\d+)?)%$/);
  if (m) return { type: 'percent', value: Number(m[1]) };
  const px = parsePx(t);
  if (px !== null) return { type: 'fixed', value: px };
  if (/^(auto|min-content|max-content)$/.test(t) || t.startsWith('fit-content'))
    return { type: 'auto' };
  m = t.match(/^minmax\((.*)\)$/);
  if (m) {
    const [, max] = splitArgs(m[1]!);
    const tr = trackOf(max ?? 'auto', resolvedPx, warnings);
    warnings?.push(
      `grid track ${t} approximated as ${tr.type}${tr.value !== undefined ? ` ${tr.value}` : ''}`,
    );
    return tr;
  }
  if (resolvedPx !== undefined) return { type: 'fixed', value: resolvedPx };
  return { type: 'auto' };
}

/**
 * Parse a CSS `grid-template-columns/rows` value into Penpot `GridTrack[]`.
 * Accepts authored values (`repeat()`, `minmax()`, fr, px, %, auto) and
 * Chrome's computed form (resolved px). `resolved` is the computed list (one
 * px value per actual track), used for non-px units and `auto-fill/auto-fit`.
 */
export function parseTracks(value: string, resolved?: number[], warnings?: string[]): GridTrack[] {
  if (!value || value === 'none') return [];
  const out: GridTrack[] = [];
  const expand = (toks: string[]) => {
    for (const tok of toks) {
      const rep = tok.match(/^repeat\((.*)\)$/);
      if (rep) {
        const [countStr, ...rest] = splitArgs(rep[1]!);
        const inner = tokens(rest.join(', '));
        let count = Number(countStr);
        if (!Number.isFinite(count)) {
          // auto-fill / auto-fit: Chrome resolved how many fit.
          const remaining = Math.max(0, (resolved?.length ?? inner.length) - out.length);
          count = Math.max(1, Math.floor(remaining / Math.max(1, inner.length)));
        }
        for (let i = 0; i < count; i++) expand(inner);
        continue;
      }
      out.push(trackOf(tok, resolved?.[out.length], warnings));
    }
  };
  expand(tokens(value));
  return out;
}

function resolvedPx(value: string): number[] {
  if (!value || value === 'none') return [];
  return tokens(value)
    .map((t) => parsePx(t))
    .filter((n): n is number => n !== null);
}

/** `grid-template-areas` → name → 1-based [rowStart, rowEnd) × [colStart, colEnd). */
export function parseAreas(
  value: string | undefined,
): Map<string, { r1: number; r2: number; c1: number; c2: number }> {
  const out = new Map<string, { r1: number; r2: number; c1: number; c2: number }>();
  if (!value || value === 'none') return out;
  const rows = [...value.matchAll(/"([^"]*)"/g)].map((m) => m[1]!.trim().split(/\s+/));
  rows.forEach((cols, r) =>
    cols.forEach((name, c) => {
      if (name === '.' || /^\.+$/.test(name)) return;
      const a = out.get(name);
      if (!a) out.set(name, { r1: r + 1, r2: r + 2, c1: c + 1, c2: c + 2 });
      else {
        a.r1 = Math.min(a.r1, r + 1);
        a.r2 = Math.max(a.r2, r + 2);
        a.c1 = Math.min(a.c1, c + 1);
        a.c2 = Math.max(a.c2, c + 2);
      }
    }),
  );
  return out;
}

interface AxisPlacement {
  line: number | null;
  span: number;
  area?: string;
}

function resolveAxis(
  start: string | undefined,
  end: string | undefined,
  count: number,
  areas: Map<string, { r1: number; r2: number; c1: number; c2: number }>,
  axis: 'row' | 'col',
): AxisPlacement {
  const parse = (v: string | undefined) => {
    const t = (v ?? 'auto').trim();
    if (t === 'auto' || t === '') return { kind: 'auto' as const };
    let m = t.match(/^span\s+(\d+)$/);
    if (m) return { kind: 'span' as const, n: Number(m[1]) };
    m = t.match(/^(-?\d+)$/);
    if (m) {
      const n = Number(m[1]);
      return { kind: 'line' as const, n: n < 0 ? count + 2 + n : n };
    }
    return { kind: 'name' as const, name: t.replace(/-(start|end)$/, '') };
  };
  const s = parse(start);
  const e = parse(end);
  if (s.kind === 'name') {
    const a = areas.get(s.name);
    if (a) {
      const [l1, l2] = axis === 'row' ? [a.r1, a.r2] : [a.c1, a.c2];
      const endLine =
        e.kind === 'line'
          ? e.n
          : e.kind === 'name'
            ? (areas.get(e.name)?.[axis === 'row' ? 'r2' : 'c2'] ?? l2)
            : l2;
      return { line: l1, span: Math.max(1, endLine - l1), area: s.name };
    }
    return { line: null, span: 1 };
  }
  if (s.kind === 'line') {
    if (e.kind === 'line') {
      const [a, b] = e.n > s.n ? [s.n, e.n] : [e.n, s.n];
      return { line: a, span: Math.max(1, b - a) };
    }
    if (e.kind === 'span') return { line: s.n, span: e.n };
    return { line: s.n, span: 1 };
  }
  if (s.kind === 'span') {
    if (e.kind === 'line') return { line: Math.max(1, e.n - s.n), span: s.n };
    return { line: null, span: s.n };
  }
  if (e.kind === 'span') return { line: null, span: e.n };
  if (e.kind === 'line') return { line: Math.max(1, e.n - 1), span: 1 };
  return { line: null, span: 1 };
}

export interface GridChildEntry {
  node: MeasuredNode;
  shapeId: Uuid;
}

const CELL_ALIGN: Record<string, GridCell['alignSelf']> = {
  start: 'start',
  'flex-start': 'start',
  'self-start': 'start',
  end: 'end',
  'flex-end': 'end',
  'self-end': 'end',
  center: 'center',
  stretch: 'stretch',
};

/**
 * Build the Penpot grid container fields from a CSS grid container and its
 * (in-flow) children.
 *
 * `getComputedStyle` reports `auto` for the placement of auto-placed items,
 * so we run CSS Grid placement ourselves: explicit lines, `span N`, named
 * areas (`grid-template-areas` → cells with `position: 'area'`), row-locked
 * items, then the auto cursor along `grid-auto-flow` (sparse). The result
 * tiles the whole grid like Penpot requires (one cell per free slot, child
 * cells with their spans); tracks are extended with `grid-auto-rows/columns`
 * for implicit rows/columns.
 */
export function gridLayoutFromComputed(
  parentStyle: PickedComputedStyle,
  children: GridChildEntry[],
  opts: { authored?: Record<string, string>; warnings?: string[] } = {},
): GridLayoutFields | null {
  if (!isGrid(parentStyle)) return null;
  const warnings = opts.warnings ?? [];
  if (parentStyle.direction === 'rtl')
    warnings.push(
      'direction: rtl: Penpot lays grid columns out left to right, so the columns come out mirrored',
    );
  const authored = opts.authored ?? {};
  const colPx = resolvedPx(parentStyle.gridTemplateColumns);
  const rowPx = resolvedPx(parentStyle.gridTemplateRows);
  const explicitCols = parseTracks(
    authored['grid-template-columns'] ?? parentStyle.gridTemplateColumns,
    colPx,
    warnings,
  );
  // No authored rows: Chromium reports the implicit ones it sized (`98px`),
  // which are `grid-auto-rows` tracks (`auto`: they grow with their content).
  const explicitRows = opts.authored
    ? parseTracks(authored['grid-template-rows'] ?? 'none', rowPx, warnings)
    : parseTracks(parentStyle.gridTemplateRows, rowPx, warnings);
  const areas = parseAreas(authored['grid-template-areas'] ?? parentStyle.gridTemplateAreas);
  const flow = parentStyle.gridAutoFlow || 'row';
  const flowAxis: 'row' | 'column' = flow.includes('column') ? 'column' : 'row';
  if (flow.includes('dense'))
    warnings.push('grid-auto-flow: dense is approximated with sparse placement');
  const areaRows = Math.max(0, ...[...areas.values()].map((a) => a.r2 - 1));
  const areaCols = Math.max(0, ...[...areas.values()].map((a) => a.c2 - 1));
  const nCols = Math.max(explicitCols.length, areaCols, 1);
  const nRows = Math.max(explicitRows.length, areaRows, 1);

  interface Entry extends GridChildEntry {
    row: AxisPlacement;
    col: AxisPlacement;
    r: number;
    c: number;
  }
  const entries: Entry[] = children.map(({ node, shapeId }) => {
    const cs = node.computedStyle;
    return {
      node,
      shapeId,
      row: resolveAxis(cs.gridRowStart, cs.gridRowEnd, explicitRows.length, areas, 'row'),
      col: resolveAxis(cs.gridColumnStart, cs.gridColumnEnd, explicitCols.length, areas, 'col'),
      r: 0,
      c: 0,
    };
  });

  const occupied = new Set<string>();
  const key = (r: number, c: number) => `${r},${c}`;
  const fits = (r: number, c: number, rs: number, cspan: number) => {
    for (let i = r; i < r + rs; i++)
      for (let j = c; j < c + cspan; j++) if (occupied.has(key(i, j))) return false;
    return true;
  };
  const occupy = (e: Entry) => {
    for (let i = e.r; i < e.r + e.row.span; i++)
      for (let j = e.c; j < e.c + e.col.span; j++) occupied.add(key(i, j));
  };
  // Minor-axis size (columns in row flow) bounds the cursor.
  const minorCount =
    flowAxis === 'row'
      ? Math.max(nCols, ...entries.map((e) => e.col.span))
      : Math.max(nRows, ...entries.map((e) => e.row.span));

  // 1. Fully explicit.
  for (const e of entries) {
    if (e.row.line !== null && e.col.line !== null) {
      e.r = e.row.line;
      e.c = e.col.line;
      occupy(e);
    }
  }
  // 2. Locked to the major axis (row in row flow).
  for (const e of entries) {
    const majorLine = flowAxis === 'row' ? e.row.line : e.col.line;
    const minorLine = flowAxis === 'row' ? e.col.line : e.row.line;
    if (majorLine === null || minorLine !== null) continue;
    for (let m = 1; ; m++) {
      const [r, c] = flowAxis === 'row' ? [majorLine, m] : [m, majorLine];
      if (fits(r, c, e.row.span, e.col.span)) {
        e.r = r;
        e.c = c;
        occupy(e);
        break;
      }
    }
  }
  // 3. Auto cursor.
  let curMajor = 1;
  let curMinor = 1;
  for (const e of entries) {
    if (e.r && e.c) continue;
    const minorLine = flowAxis === 'row' ? e.col.line : e.row.line;
    const majorSpan = flowAxis === 'row' ? e.row.span : e.col.span;
    const minorSpan = flowAxis === 'row' ? e.col.span : e.row.span;
    for (let guard = 0; guard < 10000; guard++) {
      if (minorLine !== null) {
        if (curMinor > minorLine) curMajor++;
        curMinor = minorLine;
      } else if (curMinor + minorSpan - 1 > minorCount) {
        curMajor++;
        curMinor = 1;
      }
      const [r, c] = flowAxis === 'row' ? [curMajor, curMinor] : [curMinor, curMajor];
      if (
        fits(
          r,
          c,
          flowAxis === 'row' ? majorSpan : minorSpan,
          flowAxis === 'row' ? minorSpan : majorSpan,
        )
      ) {
        e.r = r;
        e.c = c;
        occupy(e);
        curMinor += minorSpan;
        break;
      }
      if (minorLine !== null) curMajor++;
      else curMinor++;
    }
  }

  const totalRows = Math.max(nRows, ...entries.map((e) => e.r + e.row.span - 1));
  const totalCols = Math.max(nCols, ...entries.map((e) => e.c + e.col.span - 1));
  const implicitRow = parseTracks(
    authored['grid-auto-rows'] ?? parentStyle.gridAutoRows ?? 'auto',
  )[0] ?? { type: 'auto' };
  const implicitCol = parseTracks(
    authored['grid-auto-columns'] ?? parentStyle.gridAutoColumns ?? 'auto',
  )[0] ?? { type: 'auto' };
  const layoutGridRows = [...explicitRows];
  while (layoutGridRows.length < totalRows) layoutGridRows.push({ ...implicitRow });
  const layoutGridColumns = [...explicitCols];
  while (layoutGridColumns.length < totalCols) layoutGridColumns.push({ ...implicitCol });

  // Cells: one per child area (children sharing an area share the cell),
  // overlapping placements merged into the first cell, free slots filled.
  const layoutGridCells: Record<string, GridCell> = {};
  const cellAt = new Map<string, GridCell>();
  for (const e of entries) {
    const existing = cellAt.get(key(e.r, e.c));
    if (
      existing &&
      existing.row === e.r &&
      existing.column === e.c &&
      existing.rowSpan === e.row.span &&
      existing.columnSpan === e.col.span
    ) {
      existing.shapes.push(e.shapeId);
      continue;
    }
    let overlap: GridCell | undefined;
    for (let i = e.r; i < e.r + e.row.span && !overlap; i++)
      for (let j = e.c; j < e.c + e.col.span && !overlap; j++) overlap = cellAt.get(key(i, j));
    if (overlap) {
      warnings.push(
        `grid items overlap at row ${e.r}, column ${e.c}; Penpot cells cannot overlap, "${e.node.dataAttrs['data-name'] ?? e.node.semanticTag}" was put in the existing cell`,
      );
      overlap.shapes.push(e.shapeId);
      continue;
    }
    const cs = e.node.computedStyle;
    const area = e.row.area && e.row.area === e.col.area ? e.row.area : undefined;
    const cell: GridCell = {
      id: randomUUID() as Uuid,
      row: e.r,
      rowSpan: e.row.span,
      column: e.c,
      columnSpan: e.col.span,
      position: area ? 'area' : 'manual',
      alignSelf: CELL_ALIGN[cs.alignSelf ?? ''] ?? 'auto',
      justifySelf: CELL_ALIGN[cs.justifySelf ?? ''] ?? 'auto',
      shapes: [e.shapeId],
      ...(area ? { areaName: area } : {}),
    } as GridCell;
    layoutGridCells[cell.id] = cell;
    for (let i = e.r; i < e.r + e.row.span; i++)
      for (let j = e.c; j < e.c + e.col.span; j++) cellAt.set(key(i, j), cell);
  }
  for (let r = 1; r <= totalRows; r++) {
    for (let c = 1; c <= totalCols; c++) {
      if (cellAt.has(key(r, c))) continue;
      const cell = {
        id: randomUUID() as Uuid,
        row: r,
        rowSpan: 1,
        column: c,
        columnSpan: 1,
        position: 'auto',
        alignSelf: 'auto',
        justifySelf: 'auto',
        shapes: [],
      } as unknown as GridCell;
      layoutGridCells[cell.id] = cell;
      cellAt.set(key(r, c), cell);
    }
  }

  const common = commonLayoutFields(parentStyle, warnings);
  return {
    layout: 'grid',
    layoutGridDir: flowAxis,
    ...common,
    layoutJustifyItems: ALIGN_ITEMS[parentStyle.justifyItems ?? 'normal'] ?? 'stretch',
    layoutGridColumns,
    layoutGridRows,
    layoutGridCells,
  };
}
