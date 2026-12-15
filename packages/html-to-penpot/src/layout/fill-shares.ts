/**
 * Main-axis `fill` items of a flex board, shared as Penpot shares them.
 *
 * CSS grows `flex: 1` items from their flex-basis (0) by their flex-grow and
 * freezes an item its min / max clamps at that size, sharing the rest among
 * the others. Penpot's `fill` has no basis or grow factor: both of its
 * layouts start every `fill` layer at its min size (`layoutItemMin*`, else
 * 0.01) and grow them by equal shares, capped by their max
 * (`flex_layout/layout_data.cljc` `distribute-space`; the WASM layout the
 * same). So a `flex:1` sidebar with `min-width: 300px` next to a `flex:1`
 * main got its 300 plus half of what was left: 100 / 400 in a 500px row
 * where the browser drew 200 / 300.
 *
 * A wrapping board shares per line. Penpot breaks the lines in flow order by
 * each child's min size when it fills (else its size), margins and gaps,
 * wrapping when the next child passes the main space (by 0.01 in the WASM
 * layout, 0.5 in the CLJS one: `init-layout-lines`); CSS by its hypothetical
 * size (the flex-basis clamped by min / max). The browser's lines are read
 * from its boxes: an item that does not continue the flow starts one.
 *
 * Per flex board with a size of its own on the main axis (not hugging), the
 * browser's sizes are compared with that sharing (on the browser's content
 * box, gaps and margins):
 *
 * - a `fill` item Penpot's sharing sizes as the browser did stays `fill`,
 *   held at a min / max or not: it keeps responding to later resizes;
 * - a `fill` item the browser held at its min size that Penpot would draw
 *   larger (min + an equal share) is stored `fix` at that size, the others
 *   keep `fill` and share the rest, as in CSS (kept only when that does not
 *   make it worse, e.g. break a line elsewhere). Warned: it no longer
 *   stretches when the board grows (CSS grows it again once the equal share
 *   passes its min), with the size `fill` would give it. Shrinking, CSS
 *   keeps it at its min too, so the fixed size matches there;
 * - an item held at its max is never fixed: a fixed max does not shrink with
 *   the board and starves its `fill` siblings to 0.01 (CSS shrinks it). It
 *   differs only when other items have unequal (inactive) min sizes;
 * - whatever still differs (unequal flex-grow, a flex-basis, an inactive min,
 *   a held max, other lines) is warned per board with each layer's two
 *   sizes. Nothing else changes: the layer keeps `fill`, as the author asked.
 *
 * Measured (Chromium vs Penpot's layout after an edit resize, 0.5–1.6× the
 * authored width): fixing the min-held items is exact up to the authored
 * width and closer than `fill` above it; fixing the max-held ones never
 * helped at the authored size and collapsed a sibling once narrower.
 *
 * Used by the import (every board it builds: `resolveFillShares`) and by a
 * markup patch (the boards it changes: `resolveBoardFillShares` with the
 * patched attributes and the boxes its own Chromium pass measured).
 */
type Rec = Record<string, unknown>;
type Axis = 'h' | 'v';

const MIN_SIZE = 0.01;
/** Text sizes differ by up to a pixel between Chromium and Penpot. */
const TOLERANCE = 1;
const HELD = 0.5;
/** How far past the main space the next child may reach on a line: WASM, CLJS. */
const WRAP_SLACKS = [0.01, 0.5] as const;

export interface FillSharesHooks {
  /** The board's content box along `axis` as the browser laid it out (padding and border off). */
  contentSize(board: Rec, axis: Axis): number | undefined;
  /** The author fixed this layer's sizing (`data-sizing`): never changed. */
  explicit(s: Rec): boolean;
  /** A note on the board. */
  warn(board: Rec, message: string): void;
}

const sizingKey = (a: Axis) => (a === 'h' ? 'layoutItemHSizing' : 'layoutItemVSizing');
const minKey = (a: Axis) => (a === 'h' ? 'layoutItemMinW' : 'layoutItemMinH');
const maxKey = (a: Axis) => (a === 'h' ? 'layoutItemMaxW' : 'layoutItemMaxH');
const dimKey = (a: Axis) => (a === 'h' ? 'width' : 'height');
const posKey = (a: Axis) => (a === 'h' ? 'x' : 'y');

function sizeOf(s: Rec, a: Axis): number {
  const v = s[dimKey(a)];
  if (typeof v === 'number') return v;
  const r = s['selrect'] as Record<string, number> | undefined;
  return r?.[dimKey(a)] ?? 0;
}

function posOf(s: Rec, a: Axis): number {
  const v = s[posKey(a)];
  if (typeof v === 'number') return v;
  const r = s['selrect'] as Record<string, number> | undefined;
  return r?.[posKey(a)] ?? 0;
}

function marginsOf(s: Rec, a: Axis): number {
  const m = s['layoutItemMargin'] as Partial<Record<'m1' | 'm2' | 'm3' | 'm4', number>> | undefined;
  if (!m) return 0;
  return a === 'h' ? (m.m2 ?? 0) + (m.m4 ?? 0) : (m.m1 ?? 0) + (m.m3 ?? 0);
}

const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

/** Penpot's sizes for the `fill` items: their min, then equal shares capped by their max. */
export function penpotFillShares(
  fills: ReadonlyArray<{ min: number; max: number }>,
  space: number,
): number[] {
  const out = fills.map((f) => f.min);
  let left = space - out.reduce((a, b) => a + b, 0);
  for (let guard = 0; left > 1e-9 && guard < 1000; guard++) {
    const open = out.map((v, i) => i).filter((i) => out[i]! < fills[i]!.max - 1e-9);
    if (!open.length) break;
    const share = left / open.length;
    for (const i of open) {
      const inc = Math.min(share, fills[i]!.max - out[i]!);
      out[i] = out[i]! + inc;
      left -= inc;
    }
  }
  return out;
}

/**
 * Every flex board of `shapes` (the import's), its children in Penpot's
 * layout order: the last of `shapes` first, unless the direction is reversed.
 */
export function resolveFillShares(shapes: Rec[], hooks: FillSharesHooks): void {
  const kidsOf = new Map<unknown, Rec[]>();
  for (const s of shapes) {
    const p = s['parentId'];
    if (p === s['id']) continue;
    const list = kidsOf.get(p) ?? [];
    list.push(s);
    kidsOf.set(p, list);
  }
  for (const board of shapes) {
    const kids = kidsOf.get(board['id']) ?? [];
    const order = (board['shapes'] as unknown[] | undefined) ?? [];
    const flow = String(board['layoutFlexDir'] ?? 'row').endsWith('-reverse')
      ? order
      : [...order].reverse();
    const rank = new Map(flow.map((id, i) => [id, i]));
    const sorted = [...kids].sort(
      (x, y) => (rank.get(x['id']) ?? Infinity) - (rank.get(y['id']) ?? Infinity),
    );
    resolveBoardFillShares(board, sorted, hooks);
  }
}

/** Item indexes per line, in flow order. */
type Lines = number[][];

const sameLines = (a: Lines, b: Lines) =>
  a.length === b.length && a.every((l, i) => l.join() === b[i]!.join());

/**
 * One flex board. `children`: its children in Penpot's layout order (the
 * editable markup's order), with the browser's boxes (`x` / `y` / `width` / `height`) and the layout
 * attributes they will be stored with; a held one's sizing is set to `fix`.
 */
export function resolveBoardFillShares(
  board: Rec,
  children: readonly Rec[],
  hooks: FillSharesHooks,
): void {
  if (board['type'] !== 'frame' || board['layout'] !== 'flex') return;
  const dir = String(board['layoutFlexDir'] ?? 'row');
  const row = dir.startsWith('row');
  const a: Axis = row ? 'h' : 'v';
  if (board[sizingKey(a)] === 'auto') return;
  const items = children.filter((s) => s['layoutItemAbsolute'] !== true && s['hidden'] !== true);
  if (!items.some((s) => s[sizingKey(a)] === 'fill')) return;
  const content = hooks.contentSize(board, a);
  if (content === undefined) return;
  const gap = (board['layoutGap'] as { rowGap?: number; columnGap?: number } | undefined) ?? {};
  const gapM = (row ? gap.columnGap : gap.rowGap) ?? 0;
  const wrap = board['layoutWrapType'] === 'wrap';
  const fill = (s: Rec) => s[sizingKey(a)] === 'fill';
  const minOf = (s: Rec) => num(s[minKey(a)]) ?? MIN_SIZE;
  const maxOf = (s: Rec) => Math.max(minOf(s), num(s[maxKey(a)]) ?? Infinity);

  // the browser's lines: an item that does not continue the flow starts one
  const back = dir.endsWith('-reverse');
  const browserLines: Lines = [];
  if (!wrap) browserLines.push(items.map((_, i) => i));
  else
    items.forEach((s, i) => {
      const prev = items[i - 1];
      const lo = posOf(s, a);
      const continues =
        prev &&
        (back
          ? lo + sizeOf(s, a) <= posOf(prev, a) + 0.5
          : lo >= posOf(prev, a) + sizeOf(prev, a) - 0.5);
      if (continues) browserLines[browserLines.length - 1]!.push(i);
      else browserLines.push([i]);
    });

  /** Penpot's lines: by each child's min size (fill) or size, margins and gaps. */
  const penpotLines = (slack: number): Lines => {
    if (!wrap) return [items.map((_, i) => i)];
    const lines: Lines = [];
    let used = 0;
    items.forEach((s, i) => {
      const own = marginsOf(s, a) + (fill(s) ? minOf(s) : sizeOf(s, a));
      const cur = lines[lines.length - 1];
      if (cur && used + gapM + own <= content + slack) {
        cur.push(i);
        used += gapM + own;
      } else {
        lines.push([i]);
        used = own;
      }
    });
    return lines;
  };

  const simulate = () => {
    const lines = penpotLines(WRAP_SLACKS[0]);
    const linesDiffer = WRAP_SLACKS.some((k) => !sameLines(penpotLines(k), browserLines));
    const penpot = new Map<Rec, number>();
    for (const line of lines) {
      const ls = line.map((i) => items[i]!);
      const fills = ls.filter(fill);
      const space =
        content -
        gapM * Math.max(0, ls.length - 1) -
        ls.reduce((t, s) => t + marginsOf(s, a), 0) -
        ls.filter((s) => !fill(s)).reduce((t, s) => t + sizeOf(s, a), 0);
      const sizes = penpotFillShares(
        fills.map((s) => ({ min: minOf(s), max: maxOf(s) })),
        space,
      );
      fills.forEach((s, i) => penpot.set(s, sizes[i]!));
    }
    const off = [...penpot]
      .map(([s, p]) => ({ s, browser: sizeOf(s, a), penpot: p }))
      .filter((d) => Math.abs(d.browser - d.penpot) > TOLERANCE);
    return { off, linesDiffer, lines };
  };
  const worse = (x: ReturnType<typeof simulate>, y: ReturnType<typeof simulate>) =>
    (x.linesDiffer ? 1000 : 0) + x.off.length > (y.linesDiffer ? 1000 : 0) + y.off.length;

  const initial = simulate();
  let state = initial;
  if (!state.off.length && !state.linesDiffer) return;
  // the browser froze these at their min; Penpot would add a share to it
  const frozen: Rec[] = [];
  for (let round = 0; round < items.length && state.off.length; round++) {
    const off = new Set(state.off.map((d) => d.s));
    const held = items.filter((s) => {
      const lim = num(s[minKey(a)]);
      return (
        fill(s) &&
        off.has(s) &&
        !hooks.explicit(s) &&
        lim !== undefined &&
        Math.abs(sizeOf(s, a) - lim) <= HELD
      );
    });
    if (!held.length) break;
    for (const s of held) s[sizingKey(a)] = 'fix';
    const next = simulate();
    if (worse(next, state)) {
      for (const s of held) s[sizingKey(a)] = 'fill';
      break;
    }
    frozen.push(...held);
    state = next;
  }
  const px = (n: number) => `${Math.round(n * 10) / 10}px`;
  const dim = dimKey(a);
  if (frozen.length) {
    const asFill = new Map(initial.off.map((d) => [d.s, d.penpot]));
    const one = frozen.length === 1;
    hooks.warn(
      board,
      `${frozen
        .map(
          (s) =>
            `"${String(s['name'])}" is stored at a fixed ${dim} of ${px(sizeOf(s, a))} (its min-${dim}, where the browser held it; as fill Penpot would draw it ${px(asFill.get(s) ?? sizeOf(s, a))}: it adds an equal share to each fill layer's min size)`,
        )
        .join(
          '; ',
        )}. ${one ? 'It no longer stretches' : 'They no longer stretch'} when "${String(board['name'])}" grows, where the browser grows ${one ? 'it' : 'them'} again once the shares pass the min; to keep ${one ? 'it' : 'them'} stretching, make ${one ? 'it' : 'them'} fill (edit set ${sizingKey(a)}: "fill", or data-sizing="${a === 'h' ? 'fill …' : '… fill'}") at Penpot's share`,
    );
  }
  if (!state.off.length && !state.linesDiffer) return;
  const name = (i: number) => `"${String(items[i]!['name'])}"`;
  const linesText = (ls: Lines) => ls.map((l) => l.map(name).join(', ')).join(' | ');
  const parts: string[] = [];
  if (state.off.length)
    parts.push(
      `Penpot shares the space of its fill layers equally from their min size (CSS by flex-grow from flex-basis), so the next layout changes their ${dim}: ${state.off
        .map(
          (d) =>
            `"${String(d.s['name'])}" ${px(d.browser)} in the browser, ${px(d.penpot)} in Penpot`,
        )
        .join('; ')}`,
    );
  if (state.linesDiffer)
    parts.push(
      `Penpot wraps a line by each layer's min size (fill) or size (CSS by its flex-basis), so its lines differ: ${linesText(browserLines)} in the browser, ${linesText(state.lines)} in Penpot`,
    );
  hooks.warn(
    board,
    `${parts.join('. ')}. Give them a fixed ${dim} (or equal flex and min sizes) to keep the browser's`,
  );
}
