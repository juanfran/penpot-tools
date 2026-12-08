/**
 * `fill` children of a board that hugs on the same axis.
 *
 * CSS sizes a hugging line from its items' content (max-content) and then
 * stretches them (`align-items: stretch`, `flex-grow`). Penpot does not: a
 * `fill` child only contributes its minimum (`layoutItemMin*`, else 0.01) to
 * its parent's `auto` size (`geom/shapes/min_size_layout.cljc`,
 * `types/shape/layout.cljc` `child-min-height`). A hugging column whose
 * stretched children are `fill` therefore collapses to its other children
 * the moment Penpot lays it out again — and a one-word edit in a sibling
 * squeezes (and wraps) the stretched ones.
 *
 * So, per flex board that hugs on an axis:
 * - main axis: there is no free space to grow into; `fill` → content sizing;
 * - cross axis, per `fill` child (stretched texts never get here: `tree.ts`
 *   imports them at their content size, placed by their text-align):
 *   - a board with no box of its own (no fill, stroke or shadow) whose content
 *     sits at the start of that axis → content sizing (it looks the same and
 *     follows its content);
 *   - anything else (a card with a background: equal heights are the
 *     point): what a designer does in Penpot. Per line, the item whose
 *     content is the line's size (the tallest card) hugs its content and so
 *     holds the line; the others keep `fill` and stretch to it. When a
 *     non-fill item already holds the line, every `fill` item stays `fill`.
 *     No `layoutItemMin*` is derived from the measured stretch (it froze the
 *     card: a row added later overflowed); an authored min stays.
 *
 * Content sizing is `auto` for what can hug (boards with a layout, auto-sized
 * texts), else `fix` (the stored size).
 */
type Rec = Record<string, unknown>;
export type Axis = 'h' | 'v';
type Pad = { p1: number; p2: number; p3: number; p4: number };

function contentSizing(s: Rec, axis: Axis): 'auto' | 'fix' {
  if (s['type'] === 'frame' && s['layout']) return 'auto';
  if (s['type'] === 'text') {
    const g = s['growType'];
    if (g === 'auto-width') return 'auto';
    if (g === 'auto-height' && axis === 'v') return 'auto';
  }
  return 'fix';
}

function margins(s: Rec, axis: Axis): number {
  const m = s['layoutItemMargin'] as { m1: number; m2: number; m3: number; m4: number } | undefined;
  if (!m) return 0;
  return axis === 'h' ? m.m2 + m.m4 : m.m1 + m.m3;
}

function marginStart(s: Rec, axis: Axis): number {
  const m = s['layoutItemMargin'] as { m1: number; m4: number } | undefined;
  return m ? (axis === 'h' ? m.m4 : m.m1) : 0;
}

const sizingKey = (axis: Axis) => (axis === 'h' ? 'layoutItemHSizing' : 'layoutItemVSizing');
const minKey = (axis: Axis) => (axis === 'h' ? 'layoutItemMinW' : 'layoutItemMinH');
const dimKey = (axis: Axis) => (axis === 'h' ? 'width' : 'height');

function hasBox(s: Rec): boolean {
  const nonEmpty = (k: string) => Array.isArray(s[k]) && (s[k] as unknown[]).length > 0;
  return nonEmpty('fills') || nonEmpty('strokes') || nonEmpty('shadow');
}

/**
 * The layout children of a board (by id, absolute ones left out) and their
 * content sizes. `deep`: a hugging flex child counts with its own content
 * too, not its stored size (which may be a stretch the browser gave it).
 */
function contentSizer(shapes: readonly Rec[], deep = false) {
  const byId = new Map<unknown, Rec>(shapes.map((s) => [s['id'], s]));
  const kidsOf = (p: Rec) =>
    ((p['shapes'] as unknown[]) ?? [])
      .map((id) => byId.get(id))
      .filter((k): k is Rec => !!k && !k['layoutItemAbsolute']);
  /** Size `s` takes from its content on `axis` (what CSS's max-content gives). */
  const contentSize = (s: Rec, axis: Axis, depth = 0): number => {
    const stored = (s[dimKey(axis)] as number | null) ?? 0;
    if (s['type'] === 'text') return stored;
    if (s['type'] !== 'frame' || s['layout'] !== 'flex' || depth > 32) {
      // A stretched leaf has no content to keep (CSS min-content 0).
      return s[sizingKey(axis)] === 'fill' && s['type'] !== 'frame' ? 0 : stored;
    }
    const kids = kidsOf(s);
    const pad = (s['layoutPadding'] as Pad | undefined) ?? { p1: 0, p2: 0, p3: 0, p4: 0 };
    const padding = axis === 'h' ? pad.p2 + pad.p4 : pad.p1 + pad.p3;
    if (!kids.length) return stored;
    const row = String(s['layoutFlexDir'] ?? 'row').startsWith('row');
    const main = (axis === 'h') === row;
    const of = (k: Rec) => {
      const own =
        k[sizingKey(axis)] === 'fill' ||
        (deep &&
          k[sizingKey(axis)] === 'auto' &&
          k['type'] === 'frame' &&
          k['layout'] === 'flex' &&
          k['layoutWrapType'] !== 'wrap')
          ? Math.max((k[minKey(axis)] as number | undefined) ?? 0, contentSize(k, axis, depth + 1))
          : ((k[dimKey(axis)] as number | null) ?? 0);
      return own + margins(k, axis);
    };
    const gap = s['layoutGap'] as { rowGap: number; columnGap: number } | undefined;
    if (main) {
      const g = (row ? gap?.columnGap : gap?.rowGap) ?? 0;
      return padding + kids.reduce((a, k) => a + of(k), 0) + g * (kids.length - 1);
    }
    return padding + Math.max(...kids.map(of));
  };

  return { byId, kidsOf, contentSize };
}

/**
 * The size Penpot's layout gives a board on `axis`: its content size where
 * it hugs a flex layout (children counted by their own content, padding as
 * written: a bordered child hugs smaller than Chromium drew it), else its
 * stored size.
 */
export function laidOutSize(shapes: readonly Rec[], s: Rec, axis: Axis): number {
  const stored = (s[dimKey(axis)] as number | null) ?? 0;
  if (s[sizingKey(axis)] !== 'auto' || s['layout'] !== 'flex') return stored;
  return contentSizer(shapes, true).contentSize(s, axis);
}

export function resolveFillInHug(shapes: readonly Rec[]): void {
  const { kidsOf, contentSize } = contentSizer(shapes);

  /** The board's content starts at the start of `axis` (hugging it moves nothing). */
  const contentAtStart = (s: Rec, axis: Axis): boolean => {
    const row = String(s['layoutFlexDir'] ?? 'row').startsWith('row');
    const main = (axis === 'h') === row;
    const v = String(
      main ? (s['layoutJustifyContent'] ?? 'start') : (s['layoutAlignItems'] ?? 'start'),
    );
    return v === 'start' || (!main && v === 'stretch');
  };

  for (const p of shapes) {
    if (p['layout'] === 'grid') {
      autoTracksHeld(p, kidsOf(p), contentSize);
      continue;
    }
    if (p['layout'] !== 'flex') continue;
    const row = String(p['layoutFlexDir'] ?? 'row').startsWith('row');
    const kids = kidsOf(p);
    if (!kids.length) continue;
    for (const axis of ['h', 'v'] as const) {
      const key = sizingKey(axis);
      if (p[key] !== 'auto') continue;
      const fills = kids.filter((k) => k[key] === 'fill');
      if (!fills.length) continue;
      const main = (axis === 'h') === row;
      if (main) {
        for (const k of fills) k[key] = contentSizing(k, axis);
        continue;
      }
      const boxed: Rec[] = [];
      for (const k of fills) {
        if (
          k['type'] === 'frame' &&
          k['layout'] === 'flex' &&
          !hasBox(k) &&
          contentAtStart(k, axis)
        )
          k[key] = 'auto';
        else boxed.push(k);
      }
      if (!boxed.length) continue;
      // Wrapping lines: Penpot sizes each line from its non-fill items (and
      // the fill items' mins, `layout_data.cljc`); lines are where Chromium
      // put them (same cross start).
      const crossStart = (k: Rec) =>
        Math.round(
          ((k[axis === 'h' ? 'x' : 'y'] as number | null) ?? 0) -
            (axis === 'h' ? marginStart(k, 'h') : marginStart(k, 'v')),
        );
      const wraps = p['layoutWrapType'] === 'wrap';
      const lines = new Map<number, Rec[]>();
      for (const k of kids) {
        const at = wraps ? crossStart(k) : 0;
        lines.set(at, [...(lines.get(at) ?? []), k]);
      }
      for (const line of lines.values()) {
        const flexible = line.filter((k) => boxed.includes(k));
        if (!flexible.length) continue;
        const sizeOf = (k: Rec) =>
          (flexible.includes(k) || k[key] === 'auto'
            ? Math.max((k[minKey(axis)] as number | undefined) ?? 0, contentSize(k, axis))
            : ((k[dimKey(axis)] as number | null) ?? 0)) + margins(k, axis);
        const lineSize = Math.max(...line.map(sizeOf));
        const held = line.some((k) => !flexible.includes(k) && sizeOf(k) >= lineSize - 0.5);
        if (held) continue;
        const tallest = flexible.reduce((a, b) => (sizeOf(b) > sizeOf(a) ? b : a));
        tallest[key] = contentSizing(tallest, axis);
      }
    }
  }
}

/**
 * A grid's `auto` track is sized by its items like a hugging flex line: a
 * `fill` item counts only with its minimum, so a row of stretched cards
 * (CSS `align-items: normal`) collapses to 0.01. Per auto track (items
 * spanning only it) that no non-fill item holds, the item whose content is
 * the largest hugs (or keeps its size) and the others stretch to it.
 */
function autoTracksHeld(
  grid: Rec,
  kids: readonly Rec[],
  contentSize: (s: Rec, axis: Axis) => number,
): void {
  const cells = Object.values((grid['layoutGridCells'] ?? {}) as Record<string, Rec>);
  for (const axis of ['v', 'h'] as const) {
    const tracks = (grid[axis === 'v' ? 'layoutGridRows' : 'layoutGridColumns'] ?? []) as Rec[];
    const key = sizingKey(axis);
    tracks.forEach((t, i) => {
      if (t['type'] !== 'auto') return;
      const ids = new Set<unknown>();
      for (const c of cells) {
        const at = Number(c[axis === 'v' ? 'row' : 'column']);
        const span = Number(c[axis === 'v' ? 'rowSpan' : 'columnSpan'] ?? 1);
        if (at === i + 1 && span === 1)
          for (const id of (c['shapes'] as unknown[]) ?? []) ids.add(id);
      }
      const line = kids.filter((k) => ids.has(k['id']));
      const fills = line.filter((k) => k[key] === 'fill');
      if (!fills.length || line.some((k) => k[key] !== 'fill')) return;
      const sizeOf = (k: Rec) =>
        Math.max((k[minKey(axis)] as number | undefined) ?? 0, contentSize(k, axis)) +
        margins(k, axis);
      const largest = fills.reduce((a, b) => (sizeOf(b) > sizeOf(a) ? b : a));
      largest[key] = contentSizing(largest, axis);
    });
  }
}

/** px a hugging board may exceed its content by and still hug (text measurement noise). */
const STRETCH_SLACK = 4;

const strokeRoom = (s: Rec, axis: Axis): number => {
  let w = 0;
  for (const st of (s['strokes'] as Rec[] | undefined) ?? []) {
    if (st['strokeAlignment'] === 'outer') continue;
    const sides =
      axis === 'h'
        ? [st['strokeWidthLeft'], st['strokeWidthRight']]
        : [st['strokeWidthTop'], st['strokeWidthBottom']];
    const own = (st['strokeWidth'] as number | undefined) ?? 0;
    w = Math.max(
      w,
      sides.reduce<number>((a, x) => a + ((x as number | undefined) ?? own), 0),
    );
  }
  return w;
};

/**
 * A flex board that hugs an axis the browser made larger than its content
 * (a block stretched to its containing block, a `justify-content:
 * space-between` row the browser spread across it): hugging would shrink it
 * to its content on the next layout. It takes the size the browser gave it
 * instead: `fill` where it spans the content box of a flex parent that does
 * not hug that axis (cross axis), else `fix` at the measured size. Wrapping
 * boards (their lines add up) and absolute ones are left alone. Run after
 * {@link resolveFillInHug}; parents first (`shapes` is in DOM order).
 *
 * `stretchable(s, axis)`: whether CSS can make the box larger than its
 * content on that axis at all (a block's width, a stretched or growing flex
 * item, a `%` size). Where it cannot (a column's height, an item centred
 * across), a larger measured box is only Chromium measuring differently
 * from Penpot (texts, component copies measured from their stand-in): the
 * board keeps hugging, so a child added later grows it.
 */
export function resolveStretchedHug(
  shapes: readonly Rec[],
  stretchable: (s: Rec, axis: Axis) => boolean = () => true,
): void {
  const { byId, contentSize } = contentSizer(shapes, true);
  for (const s of shapes) {
    if (s['type'] !== 'frame' || s['layout'] !== 'flex' || s['layoutWrapType'] === 'wrap') continue;
    if (s['layoutItemAbsolute']) continue;
    for (const axis of ['h', 'v'] as const) {
      const key = sizingKey(axis);
      if (s[key] !== 'auto') continue;
      if (!stretchable(s, axis)) continue;
      const measured = (s[dimKey(axis)] as number | null) ?? 0;
      const content = Math.max((s[minKey(axis)] as number | undefined) ?? 0, contentSize(s, axis));
      // The padding is stored as written (a border, an inner stroke, takes no
      // room), and a text's line can sit a few px inside its box (Chromium's
      // glyph advances): only a clear stretch counts.
      if (measured <= content + STRETCH_SLACK + strokeRoom(s, axis)) continue;
      const p = byId.get(s['parentId']);
      let next: 'fill' | 'fix' = 'fix';
      if (p && p['layout'] === 'flex' && p[key] !== 'auto') {
        const row = String(p['layoutFlexDir'] ?? 'row').startsWith('row');
        const cross = (axis === 'h') !== row;
        const pad = (p['layoutPadding'] as Pad | undefined) ?? { p1: 0, p2: 0, p3: 0, p4: 0 };
        const inner =
          ((p[dimKey(axis)] as number | null) ?? 0) -
          (axis === 'h' ? pad.p2 + pad.p4 : pad.p1 + pad.p3);
        const room = inner - (measured + margins(s, axis));
        if (cross && room >= -0.5 && room <= 0.5 + strokeRoom(p, axis)) next = 'fill';
      }
      s[key] = next;
    }
  }
}
