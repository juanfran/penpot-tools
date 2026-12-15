import type { LayoutItemSizing } from '@penpot-tools/converter/types';
import type { MeasuredNode, PickedComputedStyle } from '../types';
import { parseNumber, parsePx } from '../build/css';
import { ALIGN_ITEMS, isFlex, isGrid, mirrorAlign } from './flex';

export interface LayoutItemFields {
  layoutItemHSizing?: LayoutItemSizing;
  layoutItemVSizing?: LayoutItemSizing;
  layoutItemMinW?: number;
  layoutItemMaxW?: number;
  layoutItemMinH?: number;
  layoutItemMaxH?: number;
  layoutItemMargin?: { m1: number; m2: number; m3: number; m4: number };
  layoutItemMarginType?: 'simple' | 'multiple';
  layoutItemAlignSelf?: 'start' | 'end' | 'center' | 'stretch';
  layoutItemAbsolute?: boolean;
  layoutItemZIndex?: number;
}

/** Is a flex parent's main axis horizontal (`row`, `row-reverse`)? */
export function isRow(parentStyle: PickedComputedStyle): boolean {
  const dir = parentStyle.flexDirection;
  return dir === 'row' || dir === 'row-reverse' || dir === '' || dir === 'normal' || !dir;
}

/** An authored length that fixes the size (`120px`, `10rem`…; not `auto`/`%`/content keywords). */
export function isFixedLength(v: string | undefined): boolean {
  if (!v) return false;
  const t = v.trim();
  if (/^(auto|initial|inherit|unset|revert|none|min-content|max-content|fit-content.*)$/.test(t))
    return false;
  if (t.includes('%')) return false;
  return /\d/.test(t);
}

/** A content-sized length (`fit-content`, `max-content`, `min-content`): the box hugs. */
export function isContentLength(v: string | undefined): boolean {
  return !!v && /^(min-content|max-content|fit-content)/.test(v.trim());
}

/**
 * A length relative to the containing block: `100%` / `stretch` (the
 * browser stretches the box to it) → `'full'`; any other `%` / `calc(%…)` →
 * `'part'`; else null.
 */
export function relativeLength(v: string | undefined): 'full' | 'part' | null {
  if (!v) return null;
  const t = v.trim();
  if (/^(stretch|-webkit-fill-available|-moz-available)$/.test(t)) return 'full';
  if (/^100(\.0+)?%$/.test(t)) return 'full';
  return t.includes('%') ? 'part' : null;
}

/**
 * What an authored `width` / `height` makes of a layout item's size, as
 * Chromium lays it out: `'fill'` for `100%` / `stretch`, `'fix'` for a
 * length (`120px`, `10rem`, `calc(…)`) or any other `%` (the measured size),
 * null for `auto` and the content keywords. The walker has substituted
 * `var()` already, so a custom property's name never decides.
 */
export function lengthSizing(v: string | undefined): 'fix' | 'fill' | null {
  const r = relativeLength(v);
  if (r !== null) return r === 'full' ? 'fill' : 'fix';
  return isFixedLength(v) ? 'fix' : null;
}

export interface LayoutItemOptions {
  /** What kind of shape the child becomes: hugging only makes sense for content boxes. */
  childKind?: 'frame' | 'text-auto-width' | 'text-auto-height' | 'text-fixed' | 'leaf';
  /** Is the parent a grid (sizing is relative to the cell) rather than flex. */
  grid?: boolean;
  /** Extra margin added around the shape (a text leaf's padding). */
  extraMargin?: { top: number; right: number; bottom: number; left: number };
  /**
   * The parent's content box (what a flex item's `%` min / max resolves
   * against). Without it a `%` min / max is not stored, only noted.
   */
  parentContent?: { width: number; height: number };
  /** The measured border box of the child (to tell whether a `%` min / max clamps it). */
  box?: { width: number; height: number };
  /** Receives the notes about min / max sizes Penpot cannot keep relative. */
  notes?: string[];
}

/** `50%` → 0.5; anything else (`calc()`, lengths) → null. */
function percentOf(v: string | undefined): number | null {
  const m = v?.trim().match(/^(-?\d*\.?\d+)%$/);
  return m ? Number(m[1]) / 100 : null;
}

/**
 * Min / max sizes Penpot cannot store as CSS wrote them (`layoutItemMin*` /
 * `Max*` are px, and only a `fill` axis reads them):
 *
 * - `width: <length>; max-width: 100%` across a flex line or in a grid cell
 *   (no margins on that axis) that the parent clamps: CSS takes the smaller
 *   of the length and the line; Penpot's `fill` capped at the length does
 *   exactly that, and keeps following the parent → `fill` +
 *   `layoutItemMax*` = the length (unclamped, it stays `fix` at the length);
 * - any other `%` on a `fill` axis: resolved against the parent's content
 *   box (`parentContent`) and stored in px, noted (it no longer follows the
 *   parent);
 * - a `%` on a fixed / hugging axis: the box already is the browser's
 *   clamped size; noted when it clamps (`box`).
 */
function relativeMinMax(
  out: LayoutItemFields,
  authored: Record<string, string>,
  childStyle: PickedComputedStyle,
  opts: LayoutItemOptions,
  across: { h: boolean; v: boolean },
): void {
  const absolute = childStyle.position === 'absolute' || childStyle.position === 'fixed';
  for (const axis of ['h', 'v'] as const) {
    const dim = axis === 'h' ? 'width' : 'height';
    const sizingKey = axis === 'h' ? 'layoutItemHSizing' : 'layoutItemVSizing';
    const maxKey = axis === 'h' ? 'layoutItemMaxW' : 'layoutItemMaxH';
    const minKey = axis === 'h' ? 'layoutItemMinW' : 'layoutItemMinH';
    const margins =
      axis === 'h'
        ? [childStyle.marginLeft, childStyle.marginRight]
        : [childStyle.marginTop, childStyle.marginBottom];
    const noMargins = margins.every((m) => !parsePx(m ?? ''));
    const length = parsePx(authored[dim] ?? '');
    if (
      !absolute &&
      across[axis] &&
      noMargins &&
      length !== null &&
      relativeLength(authored[`max-${dim}`]) === 'full' &&
      out[sizingKey] === 'fix' &&
      // clamped: the parent is narrower than the length (so it does not hug it)
      (opts.box?.[dim] ?? length) < length - 0.5
    ) {
      out[sizingKey] = 'fill';
      out[maxKey] = length;
      continue;
    }
    for (const [kind, key] of [
      ['max', maxKey],
      ['min', minKey],
    ] as const) {
      const prop = `${kind}-${dim}`;
      const pct = percentOf(authored[prop]);
      if (pct === null) continue;
      const base = opts.parentContent?.[dim];
      const px = base !== undefined ? Math.round(pct * base * 100) / 100 : undefined;
      if (out[sizingKey] === 'fill') {
        if (px === undefined) {
          opts.notes?.push(
            `${prop}:${authored[prop]} not kept (Penpot has no relative min / max size)`,
          );
          continue;
        }
        if (px > 0) out[key] = px;
        opts.notes?.push(
          `${prop}:${authored[prop]} stored as ${px}px (Penpot has no relative min / max size: it no longer follows the parent's size)`,
        );
        continue;
      }
      const size = opts.box?.[dim];
      if (px !== undefined && size !== undefined && Math.abs(size - px) < 0.5) {
        opts.notes?.push(
          `${prop}:${authored[prop]} holds it at ${px}px: stored fixed at that size (Penpot has no relative min / max size)`,
        );
      }
    }
  }
}

/**
 * Resolve the layout-item fields of a flex/grid child from computed and
 * authored styles. Sizing (Penpot fill / fix / auto):
 *
 *   - main axis (flex): `flex-grow > 0` → fill; an authored length
 *     (`width`/`height`/`flex-basis`) → fix; else auto (hug), except leaves
 *     (rects, images: nothing to hug) → fix;
 *   - cross axis / grid: stretched (`align-self`/`align-items` stretch or
 *     normal, no authored length) → fill; authored → fix; else auto (leaves: fix);
 *   - a relative length (`%`, `stretch`) on any axis: `100%` / `stretch` →
 *     fill (the browser sized it to the parent's content box, which is what
 *     Penpot's fill does), any other `%` → fix at the measured size. Never
 *     auto: hugging would drop the size the browser gave it (a
 *     `justify-content: space-between` row at `width:100%` collapsed);
 *   - texts: auto-width → auto on both axes, auto-height → auto vertically.
 *
 * `data-sizing="<h> <v>"` overrides (handled by the caller). Also: min/max
 * lengths, margins (`layoutItemMargin`), `align-self`, `position:absolute`
 * (`layoutItemAbsolute`) and `z-index`.
 */
export function layoutItemFromComputed(
  parentStyle: PickedComputedStyle,
  childStyle: PickedComputedStyle,
  child?: Pick<MeasuredNode, 'authored' | 'inlineStyle'>,
  opts: LayoutItemOptions = {},
): LayoutItemFields {
  const out: LayoutItemFields = {};
  const authored = child?.authored ?? {};
  const inlineW = /(?:^|;)\s*width\s*:/i.test(child?.inlineStyle ?? '');
  const inlineH = /(?:^|;)\s*height\s*:/i.test(child?.inlineStyle ?? '');
  // Fixtures without `authored`: fall back to the computed px value (the old rule).
  const hasAuthored = child?.authored !== undefined;
  const fixedW = hasAuthored
    ? isFixedLength(authored['width'])
    : inlineW || parsePx(childStyle.width) !== null;
  const fixedH = hasAuthored
    ? isFixedLength(authored['height'])
    : inlineH || parsePx(childStyle.height) !== null;

  const kind = opts.childKind ?? 'frame';
  const leaf = kind === 'leaf';
  const alignSelf =
    childStyle.alignSelf && childStyle.alignSelf !== 'auto' ? childStyle.alignSelf : '';
  const crossAlign = alignSelf || parentStyle.alignItems || 'normal';
  // CSS stretches only a box whose cross size is `auto` (not `fit-content`…).
  const content = (k: string) => hasAuthored && isContentLength(authored[k]);
  const crossStretch = crossAlign === 'stretch' || crossAlign === 'normal';

  let h: LayoutItemSizing;
  let v: LayoutItemSizing;
  if (opts.grid) {
    const jSelf =
      childStyle.justifySelf && childStyle.justifySelf !== 'auto' ? childStyle.justifySelf : '';
    const jAlign = jSelf || parentStyle.justifyItems || 'normal';
    const hStretch =
      (jAlign === 'stretch' || jAlign === 'normal' || jAlign === 'legacy') &&
      !fixedW &&
      !content('width');
    const vStretch = crossStretch && !fixedH && !content('height');
    h = hStretch ? 'fill' : fixedW || leaf ? 'fix' : 'auto';
    v = vStretch ? 'fill' : fixedH || leaf ? 'fix' : 'auto';
  } else {
    const grow = parseNumber(childStyle.flexGrow) ?? 0;
    const basisFixed = hasAuthored ? isFixedLength(authored['flex-basis']) : false;
    const row = isRow(parentStyle);
    const mainFixed = (row ? fixedW : fixedH) || basisFixed;
    const crossFixed = row ? fixedH : fixedW;
    const main: LayoutItemSizing = grow > 0 ? 'fill' : mainFixed || leaf ? 'fix' : 'auto';
    const cross: LayoutItemSizing =
      // Wrapping lines too: CSS stretches an item to its line, and so does
      // Penpot's `fill` (`calc-fill-height-data`: the line's cross size).
      crossStretch && !crossFixed && !content(row ? 'height' : 'width')
        ? 'fill'
        : crossFixed || leaf
          ? 'fix'
          : 'auto';
    h = row ? main : cross;
    v = row ? cross : main;
  }
  // `%` / `stretch` lengths (computed to px, so `fixedW`/`fixedH` miss them).
  if (hasAuthored) {
    const rel = (k: string, cur: LayoutItemSizing): LayoutItemSizing =>
      relativeLength(authored[k]) === null || cur === 'fill' ? cur : lengthSizing(authored[k])!;
    h = rel('width', h);
    v = rel('height', v);
  }
  if (childStyle.position === 'absolute' || childStyle.position === 'fixed') {
    // Out of the flow: nothing stretches or grows it.
    h = 'fix';
    v = 'fix';
  }
  if (kind === 'text-auto-width') {
    if (h !== 'fill') h = 'auto';
    if (v !== 'fill') v = 'auto';
  } else if (kind === 'text-auto-height') {
    if (v !== 'fill') v = 'auto';
    if (h === 'auto') h = 'fix';
  } else if (kind === 'text-fixed') {
    if (h === 'auto') h = 'fix';
    if (v === 'auto') v = 'fix';
  }
  const lim = (prop: string, computed: string | undefined): number | undefined => {
    if (hasAuthored && !isFixedLength(authored[prop])) return undefined;
    const n = parsePx(computed ?? '');
    return n !== null && n > 0 ? n : undefined;
  };
  const minW = lim('min-width', childStyle.minWidth);
  const maxW = lim('max-width', childStyle.maxWidth);
  const minH = lim('min-height', childStyle.minHeight);
  const maxH = lim('max-height', childStyle.maxHeight);
  // A hugging board ignores its own min size in Penpot (`calc-auto-modifiers`
  // sizes it from its content): a min that holds the box (a `min-height:
  // 100vh` hero) fixes it at that size, or the next layout collapses it.
  if (kind === 'frame') {
    const holds = (min: number | undefined, size: string | undefined) =>
      min !== undefined && Math.abs((parsePx(size ?? '') ?? -1) - min) < 0.5;
    if (h === 'auto' && holds(minW, childStyle.width)) h = 'fix';
    if (v === 'auto' && holds(minH, childStyle.height)) v = 'fix';
  }
  out.layoutItemHSizing = h;
  out.layoutItemVSizing = v;
  if (minW !== undefined) out.layoutItemMinW = minW;
  if (maxW !== undefined) out.layoutItemMaxW = maxW;
  if (minH !== undefined) out.layoutItemMinH = minH;
  if (maxH !== undefined) out.layoutItemMaxH = maxH;
  if (hasAuthored) {
    const row = isRow(parentStyle);
    relativeMinMax(out, authored, childStyle, opts, {
      h: !!opts.grid || !row,
      v: !!opts.grid || row,
    });
  }

  const extra = opts.extraMargin ?? { top: 0, right: 0, bottom: 0, left: 0 };
  const m = {
    m1: (parsePx(childStyle.marginTop ?? '') ?? 0) + extra.top,
    m2: (parsePx(childStyle.marginRight ?? '') ?? 0) + extra.right,
    m3: (parsePx(childStyle.marginBottom ?? '') ?? 0) + extra.bottom,
    m4: (parsePx(childStyle.marginLeft ?? '') ?? 0) + extra.left,
  };
  if (m.m1 || m.m2 || m.m3 || m.m4) {
    out.layoutItemMargin = m;
    out.layoutItemMarginType =
      m.m1 === m.m2 && m.m2 === m.m3 && m.m3 === m.m4 ? 'simple' : 'multiple';
  }

  if (alignSelf && ALIGN_ITEMS[alignSelf] && !opts.grid) {
    const self = ALIGN_ITEMS[alignSelf] as LayoutItemFields['layoutItemAlignSelf'];
    // an rtl column's cross start is the right edge (layout/flex.ts)
    out.layoutItemAlignSelf =
      parentStyle.direction === 'rtl' && !isRow(parentStyle) ? mirrorAlign(self) : self;
  }
  // An rtl column stretching its items: one that does not stretch (a fixed
  // width) sits at the cross start, the right edge; Penpot's `stretch`
  // puts it at the left.
  if (
    !opts.grid &&
    crossStretch &&
    h !== 'fill' &&
    parentStyle.direction === 'rtl' &&
    !isRow(parentStyle) &&
    childStyle.position !== 'absolute' &&
    childStyle.position !== 'fixed'
  )
    out.layoutItemAlignSelf = 'end';
  if (childStyle.position === 'absolute' || childStyle.position === 'fixed') {
    out.layoutItemAbsolute = true;
  }
  const z = parseNumber(childStyle.zIndex ?? '');
  if (z !== null && z !== 0) out.layoutItemZIndex = z;
  return out;
}

export type TextGrowType = 'auto-width' | 'auto-height' | 'fixed';

export interface TextSizingFacts {
  /** The text's line is wider than its box (a `nowrap` text overflowing a stretched box). */
  overflowsWidth?: boolean;
  /** The height is the author's (a fixed `height`). */
  fixedHeight?: boolean;
  /** `data-sizing` set the vertical sizing (the author asked for it). */
  explicitV?: boolean;
}

/**
 * The grow type of a text agreeing with its layout sizing. Penpot ignores
 * `fill` on an axis the grow type sizes from the content (`auto-width`: both,
 * `auto-height`: the height), so a `fill` + `auto-width` text shrinks to its
 * content on the next edit. Penpot's own rule when the layout resizes a text
 * (`next-grow-type`): a width change makes `auto-width` → `auto-height`, a
 * height change makes it `fixed`. Mutates `item`'s sizing where the axis
 * cannot be `fill`; returns the grow type.
 *
 * - `fill` width + `auto-width` → `auto-height` (`fixed` when the height is
 *   `fill` or authored); a `nowrap` line wider than the box keeps
 *   `auto-width` and hugs (it looks as CSS drew it: overflowing);
 * - `fill` height + `auto-height` → `fixed`;
 * - `fill` height + `auto-width` (hugging width): the box is its line's
 *   height (a taller one is already `fixed`), so the stretch is dropped
 *   (`auto`) unless `data-sizing` asked for it (then `fixed` + `fix` width).
 */
export function textGrowForSizing(
  grow: TextGrowType,
  item: Record<string, unknown> & { layoutItemHSizing?: unknown; layoutItemVSizing?: unknown },
  facts: TextSizingFacts = {},
): TextGrowType {
  if (grow === 'fixed') return grow;
  let g: TextGrowType = grow;
  if (g === 'auto-width' && item.layoutItemHSizing === 'fill') {
    if (facts.overflowsWidth) item.layoutItemHSizing = 'auto';
    else {
      g = 'auto-height';
      if (facts.fixedHeight && item.layoutItemVSizing !== 'fill') {
        g = 'fixed';
        item.layoutItemVSizing = 'fix';
      }
    }
  }
  if (item.layoutItemVSizing === 'fill') {
    if (g === 'auto-height') g = 'fixed';
    else if (g === 'auto-width') {
      if (facts.explicitV) {
        g = 'fixed';
        item.layoutItemHSizing = 'fix';
      } else item.layoutItemVSizing = 'auto';
    }
  }
  return g;
}

const BLOCK_LEVEL = new Set(['block', 'flex', 'grid', 'list-item', 'flow-root']);

/**
 * Can CSS make `node` larger than its content on `axis` (`h` width, `v`
 * height)? A `%` / `stretch` size; in a flex parent, growing on the main
 * axis or stretching across it (cross size `auto`); in a grid cell,
 * stretching; in block flow, a block-level box's width. `parent` undefined:
 * the top level (`hugsTop`: measured hugging its content, `MeasureInput.tops`).
 */
export function cssCanStretch(
  node: Pick<MeasuredNode, 'authored' | 'computedStyle'>,
  parent: Pick<MeasuredNode, 'computedStyle'> | undefined,
  axis: 'h' | 'v',
  hugsTop = false,
): boolean {
  const key = axis === 'h' ? 'width' : 'height';
  const authored = node.authored ?? {};
  if (relativeLength(authored[key]) !== null) return true;
  if (isContentLength(authored[key])) return false;
  const cs = node.computedStyle;
  const stretch = (v: string | undefined) => !v || v === 'stretch' || v === 'normal';
  const self = (v: string | undefined) => (v && v !== 'auto' ? v : undefined);
  if (!parent) {
    if (hugsTop)
      return axis === 'h' && (cs.alignSelf === 'stretch' || cs.justifySelf === 'stretch');
    return axis === 'h' && BLOCK_LEVEL.has(cs.display);
  }
  const ps = parent.computedStyle;
  if (isFlex(ps)) {
    if ((axis === 'h') === isRow(ps)) return (parseNumber(cs.flexGrow) ?? 0) > 0;
    return stretch(self(cs.alignSelf) ?? ps.alignItems);
  }
  if (isGrid(ps))
    return axis === 'h'
      ? stretch(self(cs.justifySelf) ?? ps.justifyItems)
      : stretch(self(cs.alignSelf) ?? ps.alignItems);
  return axis === 'h' && BLOCK_LEVEL.has(cs.display);
}
