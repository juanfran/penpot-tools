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
 *   - anything else (a row with a background: equal widths are the point)
 *     keeps `fill` with `layoutItemMin*` = its content size, so the hugging
 *     parent is at least as large as that content, exactly like CSS's
 *     max-content line; a sibling's edit can never squeeze it below it.
 *
 * Content sizing is `auto` for what can hug (boards with a layout, auto-sized
 * texts), else `fix` (the stored size).
 */
type Rec = Record<string, unknown>;
type Axis = 'h' | 'v';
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

const sizingKey = (axis: Axis) => (axis === 'h' ? 'layoutItemHSizing' : 'layoutItemVSizing');
const minKey = (axis: Axis) => (axis === 'h' ? 'layoutItemMinW' : 'layoutItemMinH');
const dimKey = (axis: Axis) => (axis === 'h' ? 'width' : 'height');

function hasBox(s: Rec): boolean {
  const nonEmpty = (k: string) => Array.isArray(s[k]) && (s[k] as unknown[]).length > 0;
  return nonEmpty('fills') || nonEmpty('strokes') || nonEmpty('shadow');
}

export function resolveFillInHug(shapes: readonly Rec[]): void {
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
        k[sizingKey(axis)] === 'fill'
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
      // Wrapping lines: each line's cross size is the max of its items' mins
      // (Penpot `layout_data.cljc`), so the same min rule keeps every line.
      for (const k of fills) {
        if (
          k['type'] === 'frame' &&
          k['layout'] === 'flex' &&
          !hasBox(k) &&
          contentAtStart(k, axis)
        ) {
          k[key] = 'auto';
          continue;
        }
        const min = Math.ceil(contentSize(k, axis) * 100) / 100;
        const cur = (k[minKey(axis)] as number | undefined) ?? 0;
        if (min > cur) k[minKey(axis)] = min;
      }
    }
  }
}
