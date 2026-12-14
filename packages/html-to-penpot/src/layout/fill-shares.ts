/**
 * Main-axis `fill` items of a flex line, shared as Penpot shares them.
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
 * Per flex board with a size of its own on the main axis (not hugging, not
 * wrapping), the import's sizes are compared with that sharing (on the
 * browser's content box, gaps and margins):
 *
 * - when they differ, the `fill` items the browser held at their min size are
 *   stored `fix` at that size (the others keep `fill` and share the rest, as
 *   in CSS); then, if still needed, the ones held at their max;
 * - whatever still differs (unequal flex-grow, a flex-basis, an inactive min)
 *   is warned per board with each layer's two sizes. Nothing else changes:
 *   the layer keeps `fill`, as the author asked.
 */
type Rec = Record<string, unknown>;
type Axis = 'h' | 'v';

const MIN_SIZE = 0.01;
/** Text sizes differ by up to a pixel between Chromium and Penpot. */
const TOLERANCE = 1;
const HELD = 0.5;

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

function sizeOf(s: Rec, a: Axis): number {
  const v = s[dimKey(a)];
  if (typeof v === 'number') return v;
  const r = s['selrect'] as Record<string, number> | undefined;
  return r?.[dimKey(a)] ?? 0;
}

function marginsOf(s: Rec, a: Axis): number {
  const m = s['layoutItemMargin'] as Record<'m1' | 'm2' | 'm3' | 'm4', number> | undefined;
  if (!m) return 0;
  return a === 'h' ? m.m2 + m.m4 : m.m1 + m.m3;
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
    if (board['type'] !== 'frame' || board['layout'] !== 'flex') continue;
    if (board['layoutWrapType'] === 'wrap') continue;
    const row = String(board['layoutFlexDir'] ?? 'row').startsWith('row');
    const a: Axis = row ? 'h' : 'v';
    if (board[sizingKey(a)] === 'auto') continue;
    const items = (kidsOf.get(board['id']) ?? []).filter((s) => s['layoutItemAbsolute'] !== true);
    if (!items.some((s) => s[sizingKey(a)] === 'fill')) continue;
    const content = hooks.contentSize(board, a);
    if (content === undefined) continue;
    const gap = (board['layoutGap'] as { rowGap?: number; columnGap?: number } | undefined) ?? {};
    const gapM = (row ? gap.columnGap : gap.rowGap) ?? 0;

    const simulate = () => {
      const fills = items.filter((s) => s[sizingKey(a)] === 'fill');
      const others = items
        .filter((s) => s[sizingKey(a)] !== 'fill')
        .reduce((t, s) => t + sizeOf(s, a), 0);
      const space =
        content -
        gapM * Math.max(0, items.length - 1) -
        items.reduce((t, s) => t + marginsOf(s, a), 0) -
        others;
      const sizes = penpotFillShares(
        fills.map((s) => {
          const min = num(s[minKey(a)]) ?? MIN_SIZE;
          return { min, max: Math.max(min, num(s[maxKey(a)]) ?? Infinity) };
        }),
        space,
      );
      return fills
        .map((s, i) => ({ s, browser: sizeOf(s, a), penpot: sizes[i]! }))
        .filter((d) => Math.abs(d.browser - d.penpot) > TOLERANCE);
    };

    let off = simulate();
    if (!off.length) continue;
    // the browser froze these at their min / max: so does a fixed size
    for (const key of [minKey(a), maxKey(a)]) {
      const held = items.filter((s) => {
        const lim = num(s[key]);
        return (
          s[sizingKey(a)] === 'fill' &&
          !hooks.explicit(s) &&
          lim !== undefined &&
          Math.abs(sizeOf(s, a) - lim) <= HELD
        );
      });
      if (!held.length) continue;
      for (const s of held) s[sizingKey(a)] = 'fix';
      off = simulate();
      if (!off.length) break;
    }
    if (!off.length) continue;
    const px = (n: number) => `${Math.round(n * 10) / 10}px`;
    hooks.warn(
      board,
      `Penpot shares the space of its fill layers equally from their min size (CSS by flex-grow from flex-basis), so the next layout changes their ${dimKey(a)}: ${off
        .map(
          (d) =>
            `"${String(d.s['name'])}" ${px(d.browser)} in the browser, ${px(d.penpot)} in Penpot`,
        )
        .join(
          '; ',
        )}. Give them a fixed ${dimKey(a)} (or equal flex and min sizes) to keep the browser's`,
    );
  }
}
