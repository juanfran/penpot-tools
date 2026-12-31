/**
 * Flex layout solver: positions and fill sizes of a flex board's children,
 * and the board's own size when it hugs (sizing `auto`). Pure; boxes are in
 * the board's axes (the board is unrotated, so page axes).
 *
 * Spec: the editor's WASM layout, what the workspace runs with the WebGL
 * renderer (`render-wasm/v1`; render-wasm `shapes/modifiers/flex_layout.rs`;
 * read, re-implemented). The SVG renderer runs the older CLJS layout,
 * `flex-cljs.ts`; which one a write follows: `client/editor-renderer.ts`.
 * The WASM rules (checked with the oracle), where they differ from CLJS:
 *
 * - children are laid out last-of-`shapes` first (reverse directions: first
 *   first; CLJS too);
 * - `justify-content: center` centres the line in the whole board, ignoring
 *   uneven paddings; `end` keeps the end padding;
 * - `align-self` only overrides `align-items` with `center` / `end`;
 *   `start` (and `stretch`, `auto`) fall back to `align-items`;
 * - `align-items: stretch` does not resize anything (only `fill` does);
 * - fill children start at their min size and grow by equal shares, capped
 *   by their max, the rest re-shared; lines wrap when the next child goes
 *   past the main space by more than 0.01;
 * - a hugging board sums its children (fill ones at their min size), gaps
 *   and paddings, and keeps its top-left corner.
 *
 * Penpot 2.21 (`v221`): a hugging board keeps its own min / max, and when they
 * change its size its children are laid out in that size (main axis first: a
 * max width can wrap them); a child wider than the board opens no line while
 * the current one is empty.
 */
import type {
  AlignContent,
  AlignItems,
  AlignSelf,
  ContainerProps,
  Justify,
  Sides,
} from './props.ts';

export const MIN_SIZE = 0.01;

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FlexChild {
  id: string;
  /** Bounding box in the board's axes. */
  box: Box;
  hFill: boolean;
  vFill: boolean;
  minW?: number;
  maxW?: number;
  minH?: number;
  maxH?: number;
  margin: Sides;
  alignSelf?: AlignSelf;
  /**
   * CLJS solvers only: a fill child that is a flex / grid board, with the
   * size its own content needs (`min-size-layout`); WASM ignores it.
   */
  content?: { kind: 'flex' | 'grid'; width: number; height: number };
}

/** A board's own min / max sizes. */
export interface SizeBounds {
  minW?: number;
  maxW?: number;
  minH?: number;
  maxH?: number;
}

export interface FlexInput {
  box: Box;
  /** The file is in the 2.21 format (`isPenpot221File`): lay out as that version. */
  v221?: boolean;
  /** 2.21: the board's own min / max, kept on the axes it hugs. */
  own?: SizeBounds;
  props: ContainerProps;
  /** Hug width / height (sizing `auto`, and the board has children). */
  autoW: boolean;
  autoH: boolean;
  /** In-flow children in layout order (see {@link flexOrder}). */
  children: FlexChild[];
}

export interface Placed {
  id: string;
  /** Final top-left corner and size of the child's box. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutResult {
  children: Placed[];
  /** The board's size after hugging (unchanged axes keep the input size). */
  width: number;
  height: number;
}

/**
 * 2.21: the size of a board that fits its content once its own min / max
 * apply, as in CSS: the min wins over a smaller max, which never goes below
 * the min size.
 */
export function clampOwn(size: number, min: number | undefined, max: number | undefined): number {
  const s = max === undefined ? size : Math.min(size, Math.max(max, MIN_SIZE));
  return min === undefined ? s : Math.max(s, min);
}

/** Layout order: last of `shapes` first, unless the direction is reversed. */
export function flexOrder<T>(shapesOrder: readonly T[], reverse: boolean): T[] {
  return reverse ? [...shapesOrder] : [...shapesOrder].reverse();
}

interface Axis {
  row: boolean;
  mainSize: number;
  acrossSize: number;
  padMainStart: number;
  padMainEnd: number;
  padAcrossStart: number;
  padAcrossEnd: number;
  gapMain: number;
  gapAcross: number;
  autoMain: boolean;
  autoAcross: boolean;
  wrap: boolean;
}

interface Item {
  id: string;
  mainSize: number;
  acrossSize: number;
  mMainStart: number;
  mMainEnd: number;
  mAcrossStart: number;
  mAcrossEnd: number;
  minMain: number;
  maxMain: number;
  minAcross: number;
  maxAcross: number;
  fillMain: boolean;
  fillAcross: boolean;
  alignSelf?: AlignSelf;
  box: Box;
}

interface Track {
  mainSize: number;
  acrossSize: number;
  maxAcross: number;
  fillAcross: boolean;
  items: Item[];
  /** Offset of the track's across start from the board origin. */
  anchor: number;
}

const mainSpace = (a: Axis) => a.mainSize - a.padMainStart - a.padMainEnd;
const acrossSpace = (a: Axis) => a.acrossSize - a.padAcrossStart - a.padAcrossEnd;

function axisOf(input: FlexInput): Axis {
  const { box, props: p } = input;
  const row = p.dir === 'row' || p.dir === 'row-reverse';
  return row
    ? {
        row,
        mainSize: box.width,
        acrossSize: box.height,
        padMainStart: p.padding.left,
        padMainEnd: p.padding.right,
        padAcrossStart: p.padding.top,
        padAcrossEnd: p.padding.bottom,
        gapMain: p.columnGap,
        gapAcross: p.rowGap,
        autoMain: input.autoW,
        autoAcross: input.autoH,
        wrap: p.wrap,
      }
    : {
        row,
        mainSize: box.height,
        acrossSize: box.width,
        padMainStart: p.padding.top,
        padMainEnd: p.padding.bottom,
        padAcrossStart: p.padding.left,
        padAcrossEnd: p.padding.right,
        gapMain: p.rowGap,
        gapAcross: p.columnGap,
        autoMain: input.autoH,
        autoAcross: input.autoW,
        wrap: p.wrap,
      };
}

function itemOf(c: FlexChild, row: boolean): Item {
  const it: Item = row
    ? {
        id: c.id,
        mainSize: c.box.width,
        acrossSize: c.box.height,
        mMainStart: c.margin.left,
        mMainEnd: c.margin.right,
        mAcrossStart: c.margin.top,
        mAcrossEnd: c.margin.bottom,
        minMain: c.minW ?? MIN_SIZE,
        maxMain: c.maxW ?? Infinity,
        minAcross: c.minH ?? MIN_SIZE,
        maxAcross: c.maxH ?? Infinity,
        fillMain: c.hFill,
        fillAcross: c.vFill,
        box: c.box,
      }
    : {
        id: c.id,
        mainSize: c.box.height,
        acrossSize: c.box.width,
        mMainStart: c.margin.top,
        mMainEnd: c.margin.bottom,
        mAcrossStart: c.margin.left,
        mAcrossEnd: c.margin.right,
        minMain: c.minH ?? MIN_SIZE,
        maxMain: c.maxH ?? Infinity,
        minAcross: c.minW ?? MIN_SIZE,
        maxAcross: c.maxW ?? Infinity,
        fillMain: c.vFill,
        fillAcross: c.hFill,
        box: c.box,
      };
  if (c.alignSelf) it.alignSelf = c.alignSelf;
  if (it.fillMain) it.mainSize = it.minMain;
  if (it.fillAcross) it.acrossSize = it.minAcross;
  return it;
}

function initTracks(axis: Axis, items: Item[], v221: boolean): Track[] {
  const tracks: Track[] = [];
  let cur: Track = {
    mainSize: MIN_SIZE,
    acrossSize: MIN_SIZE,
    maxAcross: Infinity,
    fillAcross: false,
    items: [],
    anchor: 0,
  };
  for (const it of items) {
    const childMain = it.mMainStart + it.mMainEnd + it.mainSize;
    const childAcross = it.mAcrossStart + it.mAcrossEnd + it.acrossSize;
    const childMaxAcross = it.fillAcross ? it.maxAcross : it.acrossSize;
    const next = cur.items.length === 0 ? childMain : cur.mainSize + childMain + axis.gapMain;
    const exceeds = next > mainSpace(axis) + MIN_SIZE;
    if (!axis.autoMain && axis.wrap && exceeds && !(v221 && cur.items.length === 0)) {
      tracks.push(cur);
      cur = {
        mainSize: childMain,
        acrossSize: childAcross,
        maxAcross: childMaxAcross,
        fillAcross: it.fillAcross,
        items: [it],
        anchor: 0,
      };
    } else {
      cur.mainSize = next;
      cur.acrossSize = Math.max(childAcross, cur.acrossSize);
      cur.items.push(it);
      cur.fillAcross = cur.fillAcross || it.fillAcross;
      cur.maxAcross = Math.max(cur.maxAcross, childMaxAcross);
    }
  }
  tracks.push(cur);
  return tracks;
}

function distributeFillMain(axis: Axis, tracks: Track[]): void {
  for (const t of tracks) {
    let left = axis.autoMain ? 0 : mainSpace(axis) - t.mainSize;
    const pending = t.items.filter((c) => c.fillMain && c.mainSize < c.maxMain);
    while (left > MIN_SIZE && pending.length) {
      const share = left / pending.length;
      for (let i = pending.length - 1; i >= 0; i--) {
        const c = pending[i]!;
        const delta = Math.min(c.maxMain, c.mainSize + share) - c.mainSize;
        c.mainSize += delta;
        left -= delta;
        t.mainSize += delta;
        if (Math.abs(c.mainSize - c.maxMain) < MIN_SIZE) {
          // swap-remove, as the spec does (order matters for the next shares)
          pending[i] = pending[pending.length - 1]!;
          pending.pop();
        }
      }
    }
  }
}

const closeTo = (a: number, b: number) => Math.abs(a - b) <= 1e-4;

function distributeFillAcross(axis: Axis, tracks: Track[]): void {
  const n = tracks.length;
  const total = tracks.reduce((s, t) => s + t.acrossSize, 0) + (n - 1) * axis.gapAcross;
  let left = axis.autoAcross ? 0 : acrossSpace(axis) - total;
  const pending = tracks.filter((t) => t.fillAcross && t.acrossSize < t.maxAcross);
  while (left > MIN_SIZE && pending.length) {
    const share = left / pending.length;
    for (let i = pending.length - 1; i >= 0; i--) {
      const t = pending[i]!;
      let delta: number;
      if (closeTo(t.acrossSize, MIN_SIZE)) {
        delta = Math.min(t.maxAcross, t.acrossSize + share);
        t.acrossSize = delta;
      } else {
        delta = Math.min(t.maxAcross, t.acrossSize + share) - t.acrossSize;
        t.acrossSize += delta;
      }
      left -= delta;
      if (Math.abs(t.acrossSize - t.maxAcross) < MIN_SIZE) {
        pending[i] = pending[pending.length - 1]!;
        pending.pop();
      }
    }
  }
  for (const t of tracks) {
    if (!t.fillAcross) continue;
    for (const c of t.items) {
      if (!c.fillAcross) continue;
      let size = t.acrossSize - c.mAcrossStart - c.mAcrossEnd;
      size = Math.min(Math.max(size, c.minAcross), c.maxAcross);
      if (!axis.autoAcross) size = Math.min(size, acrossSpace(axis));
      // a board padded wider than itself has no room left: never below the
      // min size (a negative size would be stored as a flip)
      c.acrossSize = Math.max(size, MIN_SIZE);
    }
  }
}

function trackPositions(
  axis: Axis,
  alignContent0: AlignContent,
  tracks: Track[],
  totalAcross: number,
): void {
  const align: AlignContent = axis.autoAcross || !axis.wrap ? 'start' : alignContent0;
  const n = tracks.length;
  const totalGap = totalAcross + (n - 1) * axis.gapAcross;
  let margin: number;
  let gap: number;
  switch (align) {
    case 'end':
      margin = axis.acrossSize - totalGap - axis.padAcrossEnd;
      gap = axis.gapAcross;
      break;
    case 'center':
      margin = (axis.acrossSize - totalGap) / 2;
      gap = axis.gapAcross;
      break;
    case 'space-between':
      margin = axis.padAcrossStart;
      gap = Math.max(axis.gapAcross, (acrossSpace(axis) - totalAcross) / (n - 1));
      break;
    case 'space-around': {
      const eff = (acrossSpace(axis) - totalAcross) / n;
      margin = axis.padAcrossStart + eff / 2;
      gap = eff;
      break;
    }
    case 'space-evenly': {
      const eff = (acrossSpace(axis) - totalAcross) / (tracks.length + 1);
      margin = axis.padAcrossStart + eff;
      gap = eff;
      break;
    }
    default:
      margin = axis.padAcrossStart;
      gap = axis.gapAcross;
  }
  let next = margin;
  for (const t of tracks) {
    t.anchor = next;
    next += t.acrossSize + gap;
  }
}

function firstAnchor(axis: Axis, justify: Justify, t: Track, totalShapes: number): number {
  if (axis.autoMain) return axis.padMainStart;
  const n = Math.max(t.items.length, 1);
  switch (justify) {
    case 'center':
      return (axis.mainSize - t.mainSize) / 2;
    case 'end':
      return axis.mainSize - axis.padMainEnd - t.mainSize;
    case 'space-around': {
      const eff = (mainSpace(axis) - totalShapes) / n;
      return axis.padMainStart + Math.max(axis.gapMain, eff / 2);
    }
    case 'space-evenly': {
      const eff = (mainSpace(axis) - totalShapes) / (t.items.length + 1);
      return axis.padMainStart + Math.max(axis.gapMain, eff);
    }
    default:
      return axis.padMainStart;
  }
}

function nextAnchor(
  axis: Axis,
  justify: Justify,
  c: Item,
  t: Track,
  prev: number,
  totalShapes: number,
): number {
  if (axis.autoMain) return prev + c.mMainStart + c.mMainEnd + c.mainSize + axis.gapMain;
  let step: number;
  const space = mainSpace(axis) - totalShapes;
  switch (justify) {
    case 'space-between': {
      const eff = t.items.length > 1 ? space / (t.items.length - 1) : 0;
      step = c.mainSize + Math.max(axis.gapMain, eff);
      break;
    }
    case 'space-around':
      step = c.mainSize + Math.max(axis.gapMain, space / t.items.length);
      break;
    case 'space-evenly':
      step = c.mainSize + Math.max(axis.gapMain, space / (t.items.length + 1));
      break;
    default:
      step = c.mainSize + axis.gapMain;
  }
  return prev + c.mMainStart + c.mMainEnd + step;
}

function acrossPosition(alignItems: AlignItems, c: Item, t: Track): number {
  const mid = (t.acrossSize - c.acrossSize + c.mAcrossStart - c.mAcrossEnd) / 2;
  const end = t.acrossSize - c.acrossSize - c.mAcrossEnd;
  const self = c.alignSelf;
  if (self === 'center') return mid;
  if (self === 'end') return end;
  if (alignItems === 'center') return mid;
  if (alignItems === 'end') return end;
  return c.mAcrossStart;
}

/** The lines of the board's children, sized and placed across (`calculate_track_data`). */
function layTracks(axis: Axis, input: FlexInput): Track[] {
  const p = input.props;
  const items = input.children.map((c) => itemOf(c, axis.row));
  const tracks = initTracks(axis, items, !!input.v221);
  distributeFillMain(axis, tracks);
  distributeFillAcross(axis, tracks);
  const totalAcross = tracks.reduce((s, t) => s + t.acrossSize, 0);
  const stretch = !axis.wrap || p.alignContent === 'stretch';
  if (!axis.autoAcross && stretch) {
    const n = tracks.length;
    const left = acrossSpace(axis) - (totalAcross + (n - 1) * axis.gapAcross);
    const delta = left / tracks.length;
    for (const t of tracks) t.acrossSize += delta;
  }
  trackPositions(axis, p.alignContent, tracks, totalAcross);
  return tracks;
}

/** The board's size (main, across) around its content, paddings included. */
function contentSizes(axis: Axis, tracks: Track[]): { main: number; across: number } {
  const across =
    tracks.reduce((s, t) => s + t.acrossSize, 0) +
    (tracks.length - 1) * axis.gapAcross +
    axis.padAcrossStart +
    axis.padAcrossEnd;
  const main =
    tracks
      .map(
        (t) =>
          t.items.reduce((s, c) => s + c.mMainStart + c.mMainEnd + c.mainSize, 0) +
          (Math.max(t.items.length, 1) - 1) * axis.gapMain,
      )
      .reduce((a, b) => Math.max(a, b), MIN_SIZE) +
    axis.padMainStart +
    axis.padMainEnd;
  return { main, across };
}

export function solveFlex(input: FlexInput): LayoutResult {
  const axis = axisOf(input);
  const p = input.props;
  const { autoMain, autoAcross } = axis;
  let tracks = layTracks(axis, input);
  let size = contentSizes(axis, tracks);
  if (input.v221) {
    const own = input.own ?? {};
    const mainBounds = axis.row ? [own.minW, own.maxW] : [own.minH, own.maxH];
    const acrossBounds = axis.row ? [own.minH, own.maxH] : [own.minW, own.maxW];
    // the main size first: a constrained one can wrap the children into more lines
    let main = size.main;
    if (autoMain) {
      const c = clampOwn(main, mainBounds[0], mainBounds[1]);
      if (Math.abs(c - main) > MIN_SIZE) {
        main = c;
        axis.mainSize = c;
        axis.autoMain = false;
        tracks = layTracks(axis, input);
      }
    }
    let { across } = contentSizes(axis, tracks);
    if (autoAcross) {
      const c = clampOwn(across, acrossBounds[0], acrossBounds[1]);
      if (Math.abs(c - across) > MIN_SIZE) {
        across = c;
        axis.acrossSize = c;
        axis.autoAcross = false;
        tracks = layTracks(axis, input);
      }
    }
    size = { main, across };
  }

  const { x: bx, y: by } = input.box;
  const out: Placed[] = [];
  for (const t of tracks) {
    const totalShapes = t.items.reduce((s, c) => s + c.mainSize + c.mMainStart + c.mMainEnd, 0);
    let anchor = firstAnchor(axis, p.justifyContent, t, totalShapes);
    for (const c of t.items) {
      const main = anchor + c.mMainStart;
      const across = t.anchor + acrossPosition(p.alignItems, c, t);
      out.push(
        axis.row
          ? { id: c.id, x: bx + main, y: by + across, width: c.mainSize, height: c.acrossSize }
          : { id: c.id, x: bx + across, y: by + main, width: c.acrossSize, height: c.mainSize },
      );
      anchor = nextAnchor(axis, p.justifyContent, c, t, anchor, totalShapes);
    }
  }

  let width = input.box.width;
  let height = input.box.height;
  if (input.children.length > 0) {
    if (axis.row ? autoMain : autoAcross) width = axis.row ? size.main : size.across;
    if (axis.row ? autoAcross : autoMain) height = axis.row ? size.across : size.main;
  }
  return { children: out, width, height };
}
