/**
 * Flex boards whose `fill` layers, held by a min / max, Penpot's layout sizes
 * differently from CSS flexbox in the same box (`penpot-geom`
 * `flex-shares.ts`): Penpot grows them by equal shares from their min, CSS
 * from a 0 basis, freezing the ones a min / max clamps. The import compares
 * with the browser's own layout at the authored size (html-to-penpot
 * `layout/fill-shares.ts`), but a later write that re-lays the board out (an
 * `edit resize` of a row, a patch, anything through the layout pass) can
 * open the gap: a row of `flex:1; min-width:120px` and `flex:1;
 * max-width:90px` matched the browser at 600 and stored 190 / 70 at 440,
 * where a browser draws 170 / 90.
 *
 * Penpot's layout is what the editor will do, so the write keeps it; the
 * caller is told, once per board, both sizes of each such layer and how to
 * get the browser's. Only boards that existed before the write and that it
 * touched or re-laid out (their own change or a child's), only lines with a
 * `fill` layer that has a min / max, only a difference over 1px, and not a
 * gap the board already had before the write (an unrelated edit repeats
 * nothing). Wrapping boards are compared line by line when both break the
 * lines the same way.
 */
import type { Change } from '@penpot-tools/penpot-model';
import { cssFillShares, FILL_SHARES_NOTE } from '@penpot-tools/penpot-geom';
import type { EditorRenderer } from '../client/editor-renderer.ts';
import { isPenpot221File } from '../client/save-command.ts';
import type { ShapeRecord } from '../apply/util.ts';
import { flexOrder, MIN_SIZE } from '../layout/flex.ts';
import { containerProps, itemProps, layoutKind } from '../layout/props.ts';
import type { ReplicaFile, Uuid } from '../types.ts';

type Rec = Record<string, unknown>;
type Objects = Record<string, ShapeRecord>;

const TOLERANCE = 1;
const r1 = (n: number) => Math.round(n * 10) / 10;

interface Gap {
  item: ShapeRecord;
  penpot: number;
  css: number;
}

function box(s: ShapeRecord, axis: 'h' | 'v'): { pos: number; size: number } {
  const sr = (s['selrect'] as unknown as Record<string, number> | undefined) ?? {};
  const dim = axis === 'h' ? 'width' : 'height';
  const pos = axis === 'h' ? 'x' : 'y';
  const size = typeof s[dim] === 'number' ? (s[dim] as number) : (sr[dim] ?? 0);
  const at = typeof s[pos] === 'number' ? (s[pos] as number) : (sr[pos] ?? 0);
  return { pos: at, size };
}

/** Each `fill` item of a line with a min / max whose stored size differs from CSS's. */
function boardGaps(
  board: ShapeRecord,
  objects: Objects,
  renderer: EditorRenderer,
  v221: boolean,
): Gap[] {
  if (layoutKind(board) !== 'flex') return [];
  const c = containerProps(board, renderer, v221);
  const row = c.dir.startsWith('row');
  const a = row ? 'h' : 'v';
  if (board[row ? 'layoutItemHSizing' : 'layoutItemVSizing'] === 'auto') return [];
  const order = ((board['shapes'] as Uuid[] | undefined) ?? []).filter((id) => objects[id]);
  const back = c.dir.endsWith('-reverse');
  const flow = flexOrder(order, back);
  const items = flow
    .map((id) => objects[id]!)
    .filter((s) => s['layoutItemAbsolute'] !== true && s['hidden'] !== true);
  const ip = new Map(items.map((s) => [s, itemProps(s, renderer, v221)]));
  const fill = (s: ShapeRecord) => (row ? ip.get(s)!.hSizing : ip.get(s)!.vSizing) === 'fill';
  const min = (s: ShapeRecord) => (row ? ip.get(s)!.minW : ip.get(s)!.minH);
  const max = (s: ShapeRecord) => (row ? ip.get(s)!.maxW : ip.get(s)!.maxH);
  const bounded = (s: ShapeRecord) => fill(s) && (min(s) !== undefined || max(s) !== undefined);
  if (!items.some(bounded)) return [];
  const margins = (s: ShapeRecord) => {
    const m = ip.get(s)!.margin;
    return row ? m.left + m.right : m.top + m.bottom;
  };
  const pad = c.padding;
  const content = box(board, a).size - (row ? pad.left + pad.right : pad.top + pad.bottom);
  const gap = row ? c.columnGap : c.rowGap;

  // the stored lines (Penpot's): an item that does not continue the flow starts one
  const lines: ShapeRecord[][] = [];
  items.forEach((s, i) => {
    const prev = items[i - 1];
    const b = box(s, a);
    const continues =
      c.wrap && prev
        ? back
          ? b.pos + b.size <= box(prev, a).pos + 0.5
          : b.pos >= box(prev, a).pos + box(prev, a).size - 0.5
        : !!prev;
    if (continues) lines[lines.length - 1]!.push(s);
    else lines.push([s]);
  });
  // CSS breaks by the hypothetical size (a 0 basis clamped: the min); other lines, other question
  if (c.wrap) {
    const cssLines: number[] = [];
    let used = 0;
    items.forEach((s, i) => {
      const own = margins(s) + (fill(s) ? (min(s) ?? 0) : box(s, a).size);
      if (i > 0 && used + gap + own <= content) used += gap + own;
      else {
        cssLines.push(i);
        used = own;
      }
    });
    const starts = lines.map((l) => items.indexOf(l[0]!));
    if (cssLines.join() !== starts.join()) return [];
  }

  const out: Gap[] = [];
  for (const line of lines) {
    if (!line.some(bounded)) continue;
    const fills = line.filter(fill);
    const space =
      content -
      gap * Math.max(0, line.length - 1) -
      line.reduce((t, s) => t + margins(s), 0) -
      line.filter((s) => !fill(s)).reduce((t, s) => t + box(s, a).size, 0);
    const css = cssFillShares(
      fills.map((s) => ({ min: min(s) ?? 0, max: Math.max(min(s) ?? 0, max(s) ?? Infinity) })),
      space,
    );
    fills.forEach((s, i) => {
      const penpot = box(s, a).size;
      // Penpot's floor for a fill item is 0.01, CSS's 0
      const want = Math.max(css[i]!, min(s) ?? MIN_SIZE);
      if (Math.abs(penpot - want) > TOLERANCE) out.push({ item: s, penpot, css: want });
    });
  }
  return out;
}

function touchedIds(changes: readonly Change[]): Map<Uuid, Set<Uuid>> {
  const out = new Map<Uuid, Set<Uuid>>();
  const add = (pageId: unknown, id: unknown) => {
    if (typeof pageId !== 'string' || typeof id !== 'string') return;
    const ids = out.get(pageId as Uuid) ?? new Set<Uuid>();
    ids.add(id as Uuid);
    out.set(pageId as Uuid, ids);
  };
  for (const c of changes as unknown as Rec[]) {
    add(c['pageId'], c['id']);
    add(c['pageId'], c['parentId']);
    for (const id of (c['shapes'] as unknown[] | undefined) ?? []) add(c['pageId'], id);
  }
  return out;
}

/**
 * Warning lines for the flex boards the write re-laid out whose min / max
 * `fill` layers now differ from CSS flexbox in the same box. `already`: the
 * plan's warnings (a board an import / patch already compared with the
 * browser is not warned twice).
 */
export function fillShareWarnings(
  pre: ReplicaFile,
  post: ReplicaFile,
  changes: readonly Change[],
  renderer: EditorRenderer = 'wasm',
  already: readonly string[] = [],
): string[] {
  const out: string[] = [];
  for (const [pageId, ids] of touchedIds(changes)) {
    const before = pre.data.pagesIndex[pageId]?.objects as unknown as Objects | undefined;
    const after = post.data.pagesIndex[pageId]?.objects as unknown as Objects | undefined;
    if (!before || !after) continue;
    const boards = new Set<Uuid>();
    for (const id of ids) {
      const s = after[id];
      if (!s) continue;
      boards.add(id);
      const p = s['parentId'] as Uuid | undefined;
      if (p && p !== id) boards.add(p);
    }
    for (const id of boards) {
      const board = after[id];
      if (!board || !before[id] || layoutKind(board) !== 'flex') continue;
      const gaps = boardGaps(board, after, renderer, isPenpot221File(post));
      if (!gaps.length) continue;
      const name = String(board['name']);
      if (
        already.some(
          (w) =>
            w.includes(`"${name}"`) &&
            (w.includes(FILL_SHARES_NOTE) || w.includes('is stored at a fixed')),
        )
      )
        continue;
      // the same gap before the write: not this write's doing
      const old = new Map(
        boardGaps(before[id]!, before, renderer, isPenpot221File(pre)).map(
          (g) => [g.item['id'], g] as const,
        ),
      );
      const same = gaps.every((g) => {
        const o = old.get(g.item['id']);
        return o && Math.abs(o.penpot - g.penpot) < 0.5 && Math.abs(o.css - g.css) < 0.5;
      });
      if (same) continue;
      const row = String(board['layoutFlexDir'] ?? 'row').startsWith('row');
      const dim = row ? 'width' : 'height';
      const main = box(board, row ? 'h' : 'v').size;
      const fixes = gaps
        .map((g) => `{op:"resize", ids:"${String(g.item['id'])}", ${dim}:${r1(g.css)}}`)
        .join(', ');
      out.push(
        `"${name}" ${id}: at ${r1(main)}px its fill layers are sized by Penpot's layout, not as a browser would size them in that box: ${gaps
          .map((g) => `"${String(g.item['name'])}" ${r1(g.penpot)}px (CSS flexbox ${r1(g.css)}px)`)
          .join(
            '; ',
          )}. ${FILL_SHARES_NOTE} and caps them at their max; CSS shares from a 0 basis and freezes the ones a min / max holds. The editor shows Penpot's sizes. For the browser's: give them fixed ${dim}s (edit ${fixes}; they then no longer stretch), or the same min-${dim} on every fill layer and no max`,
      );
    }
  }
  return out;
}
