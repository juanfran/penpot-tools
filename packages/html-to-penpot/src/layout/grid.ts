import type { GridCell, GridTrack, Uuid } from '@penpot-tools/converter/types';
import { randomUUID } from 'node:crypto';
import type { MeasuredNode, PickedComputedStyle } from '../types';
import { parsePx } from '../build/css';
import { ALIGN_ITEMS, commonLayoutFields, isGrid, type FrameLayoutFields } from './flex';
import { lineNamesOf, placeGridItems } from './grid-placement';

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

type AreaBox = { r1: number; r2: number; c1: number; c2: number };

/**
 * Line names of one axis: the template's `[name]`s (an auto-repeat counted
 * so the lines match the explicit tracks) and each area's `<name>-start` /
 * `<name>-end` lines.
 */
function lineNames(
  template: string | undefined,
  explicitTracks: number,
  areas: Map<string, AreaBox>,
  axis: 'r' | 'c',
): Map<string, number[]> {
  let { names } = lineNamesOf(template);
  // an auto-repeat: as many repeats as give the explicit tracks
  if (template && /repeat\(\s*auto-(fill|fit)/.test(template))
    for (let k = 2; k <= explicitTracks; k++) {
      const trial = lineNamesOf(template, k);
      if (trial.tracks > explicitTracks) break;
      names = trial.names;
    }
  const add = (name: string, line: number) => {
    const l = names.get(name) ?? [];
    if (!l.includes(line)) l.push(line);
    l.sort((a, b) => a - b);
    names.set(name, l);
  };
  for (const [name, a] of areas) {
    add(`${name}-start`, axis === 'r' ? a.r1 : a.c1);
    add(`${name}-end`, axis === 'r' ? a.r2 : a.c2);
  }
  return names;
}

/**
 * Tracks of the implicit grid: `lead` implicit tracks, the explicit ones
 * (`count`, at least the template's; an area past it adds `auto`), then
 * implicit ones up to `total`. Implicit tracks take `grid-auto-*`'s pattern
 * (repeating forwards after the explicit grid, backwards before it).
 */
function implicitTracks(
  explicit: GridTrack[],
  count: number,
  lead: number,
  total: number,
  auto: GridTrack[],
): GridTrack[] {
  const pattern = auto.length ? auto : [{ type: 'auto' } as GridTrack];
  const out: GridTrack[] = [];
  for (let k = lead; k >= 1; k--)
    out.push({ ...pattern[(pattern.length - (k % pattern.length)) % pattern.length]! });
  for (let k = 0; k < count; k++) out.push({ ...(explicit[k] ?? { type: 'auto' }) });
  for (let k = 0; out.length < total; k++) out.push({ ...pattern[k % pattern.length]! });
  return out;
}

function trackCss(t: GridTrack): string {
  switch (t.type) {
    case 'fixed':
      return `${t.value}px`;
    case 'percent':
      return `${t.value}%`;
    case 'flex':
      return `${t.value}fr`;
    default:
      return 'auto';
  }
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
 * `getComputedStyle` reports the placement as written (`auto`, `span 2`),
 * so the placement is run again as Chromium runs it (`placeGridItems`:
 * lines, spans, named lines and areas, `order`, sparse / dense flow).
 * Named areas become cells with `position: 'area'`. The result tiles the
 * whole grid like Penpot requires (one cell per free slot, child cells with
 * their spans); implicit tracks, before or after the explicit grid, take
 * `grid-auto-rows/columns`. Tracks the template lacks are warned, and so is
 * a track count other than Chromium's.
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
  const areaRows = Math.max(0, ...[...areas.values()].map((a) => a.r2 - 1));
  const areaCols = Math.max(0, ...[...areas.values()].map((a) => a.c2 - 1));
  const nCols = Math.max(explicitCols.length, areaCols);
  const nRows = Math.max(explicitRows.length, areaRows);
  const templates = {
    column: {
      count: nCols,
      names: lineNames(
        authored['grid-template-columns'] ?? parentStyle.gridTemplateColumns,
        explicitCols.length,
        areas,
        'c',
      ),
    },
    row: {
      count: nRows,
      names: lineNames(
        opts.authored ? authored['grid-template-rows'] : parentStyle.gridTemplateRows,
        explicitRows.length,
        areas,
        'r',
      ),
    },
  };
  const placement = placeGridItems(
    children.map(({ node }) => {
      const cs = node.computedStyle;
      return {
        rowStart: cs.gridRowStart,
        rowEnd: cs.gridRowEnd,
        columnStart: cs.gridColumnStart,
        columnEnd: cs.gridColumnEnd,
        order: Number(cs.order ?? 0),
      };
    }),
    templates,
    { axis: flowAxis, dense: flow.includes('dense') },
  );
  interface Entry extends GridChildEntry {
    r: number;
    c: number;
    rowSpan: number;
    colSpan: number;
    area?: string;
  }
  const entries: Entry[] = children.map((ch, i) => {
    const p = placement.areas[i]!;
    const cs = ch.node.computedStyle;
    // `grid-area: hero` (its four lines named alike) on the area's own box
    const name = cs.gridRowStart?.trim();
    const box = name ? areas.get(name) : undefined;
    const isArea =
      !!box &&
      [cs.gridRowEnd, cs.gridColumnStart, cs.gridColumnEnd].every((v) => v?.trim() === name) &&
      p.row === box.r1 + placement.leading.row &&
      p.column === box.c1 + placement.leading.column &&
      p.rowSpan === box.r2 - box.r1 &&
      p.columnSpan === box.c2 - box.c1;
    return {
      ...ch,
      r: p.row,
      c: p.column,
      rowSpan: p.rowSpan,
      colSpan: p.columnSpan,
      ...(isArea ? { area: name } : {}),
    };
  });
  const key = (r: number, c: number) => `${r},${c}`;

  const totalRows = Math.max(1, placement.total.row);
  const totalCols = Math.max(1, placement.total.column);
  const autoRows = parseTracks(authored['grid-auto-rows'] ?? parentStyle.gridAutoRows ?? 'auto');
  const autoCols = parseTracks(
    authored['grid-auto-columns'] ?? parentStyle.gridAutoColumns ?? 'auto',
  );
  const layoutGridRows = implicitTracks(
    explicitRows,
    nRows,
    placement.leading.row,
    totalRows,
    autoRows,
  );
  const layoutGridColumns = implicitTracks(
    explicitCols,
    nCols,
    placement.leading.column,
    totalCols,
    autoCols,
  );
  const who = (e: Entry) => `"${e.node.dataAttrs['data-name'] ?? e.node.semanticTag}"`;
  // implicit tracks the explicit grid does not have: written as the browser
  // lays them out, said (the agent may have meant fewer)
  const explicitAxis = (
    axis: 'row' | 'column',
    authoredCount: number,
    lead: number,
    total: number,
    auto: GridTrack[],
  ) => {
    const word = axis === 'row' ? 'row' : 'column';
    const plural = (n: number) => `${n} ${word}${n === 1 ? '' : 's'}`;
    const trail = total - lead - authoredCount;
    const autoCss = auto.length ? auto.map(trackCss).join(' ') : 'auto';
    if (lead > 0) {
      const names = entries.filter((e) => (axis === 'row' ? e.r : e.c) <= lead).map(who);
      const by =
        names.length > 5
          ? `${names.slice(0, 5).join(', ')} and ${names.length - 5} more`
          : names.join(', ');
      warnings.push(
        `grid: ${by} start${by.includes(',') ? '' : 's'} before line 1 of the grid (negative or named lines past its start): ${plural(lead)} (grid-auto-${word}s: ${autoCss}) added in front, as the browser does; Penpot numbers them from 1`,
      );
    }
    if (authoredCount > 0 && trail > 0) {
      const names = entries
        .filter(
          (e) => (axis === 'row' ? e.r + e.rowSpan : e.c + e.colSpan) - 1 > lead + authoredCount,
        )
        .map(who);
      const by =
        names.length > 5
          ? `${names.slice(0, 5).join(', ')} and ${names.length - 5} more`
          : names.join(', ');
      warnings.push(
        `grid: grid-template-${word}s has ${plural(authoredCount)}, the items need ${authoredCount + trail}: ${plural(trail)} (grid-auto-${word}s: ${autoCss}) added after them, as the browser does (${by})`,
      );
    }
  };
  explicitAxis('row', nRows, placement.leading.row, totalRows, autoRows);
  explicitAxis('column', nCols, placement.leading.column, totalCols, autoCols);
  // Chromium's own track count (its computed template lists every track,
  // implicit ones too): a placement it did differently is said
  const chromium = (v: string | undefined) =>
    v && v !== 'none' && tokens(v).every((t) => parsePx(t) !== null) ? tokens(v).length : undefined;
  const cr = chromium(parentStyle.gridTemplateRows);
  const cc = chromium(parentStyle.gridTemplateColumns);
  if (
    children.length &&
    ((cr !== undefined && cr !== totalRows) || (cc !== undefined && cc !== totalCols))
  )
    warnings.push(
      `grid: the browser laid it out in ${cr ?? totalRows} × ${cc ?? totalCols} tracks, the import places its items in ${totalRows} × ${totalCols}: check the cells (get_html shows each item's grid-row / grid-column)`,
    );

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
      existing.rowSpan === e.rowSpan &&
      existing.columnSpan === e.colSpan
    ) {
      existing.shapes.push(e.shapeId);
      continue;
    }
    let overlap: GridCell | undefined;
    for (let i = e.r; i < e.r + e.rowSpan && !overlap; i++)
      for (let j = e.c; j < e.c + e.colSpan && !overlap; j++) overlap = cellAt.get(key(i, j));
    if (overlap) {
      warnings.push(
        `grid items overlap at row ${e.r}, column ${e.c}; Penpot cells cannot overlap, "${e.node.dataAttrs['data-name'] ?? e.node.semanticTag}" was put in the existing cell`,
      );
      overlap.shapes.push(e.shapeId);
      continue;
    }
    const cs = e.node.computedStyle;
    const area = e.area;
    const cell: GridCell = {
      id: randomUUID() as Uuid,
      row: e.r,
      rowSpan: e.rowSpan,
      column: e.c,
      columnSpan: e.colSpan,
      position: area ? 'area' : 'manual',
      alignSelf: CELL_ALIGN[cs.alignSelf ?? ''] ?? 'auto',
      justifySelf: CELL_ALIGN[cs.justifySelf ?? ''] ?? 'auto',
      shapes: [e.shapeId],
      ...(area ? { areaName: area } : {}),
    } as GridCell;
    layoutGridCells[cell.id] = cell;
    for (let i = e.r; i < e.r + e.rowSpan; i++)
      for (let j = e.c; j < e.c + e.colSpan; j++) cellAt.set(key(i, j), cell);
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
