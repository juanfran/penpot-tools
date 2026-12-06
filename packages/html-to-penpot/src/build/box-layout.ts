/**
 * Padded boxes → flex boards.
 *
 * A box with padding, background or border around a single child (a button
 * `<div style="padding:10px 16px;background:…"><p>Choose plan</p></div>`, or
 * the frame + text that `chip-split` makes of `<a style="padding…">Buy</a>`)
 * is laid out by CSS block layout, which Penpot does not have. Stored as a
 * plain board, its size is frozen: the label changes and the button no longer
 * fits it. Stored as a one-child flex board whose layout reproduces the CSS
 * box, Penpot lays it out like the browser and it follows its content:
 *
 * - padding + border → `layoutPadding` (the existing flex mapping);
 * - a column, items aligned where the child sits (left / centred / right;
 *   `stretch` when it spans a box that does not hug);
 * - the box hugs (`auto`) where CSS sized it from its content (no authored
 *   length: a flex item that is not stretched or grown, an inline-block, an
 *   absolute box; its height unless one is authored), else it is fixed.
 *
 * Only applied when the child sits exactly where that flex layout puts it
 * (no collapsed margins, no extra space), so the import looks the same.
 *
 * A chip's synthesized text becomes a tight auto-width text (auto-height
 * when it wraps) placed by the board's alignment (`text-align`, or the chip's
 * own flex alignment); `textAnchor` re-places it once penpot-text sizes it.
 *
 * Works on the node copies of `buildTree` (after `splitChipPatterns`):
 * rewrites the box's `computedStyle` as that flex container and sets
 * `boxLayout`, so the regular flex mapping does the rest.
 */
import type { MeasuredNode, MeasuredRect, PickedComputedStyle } from '../types';
import { isFlex, isGrid, layoutPadding } from '../layout/flex';
import {
  isContentLength,
  isFixedLength,
  layoutItemFromComputed,
  relativeLength,
} from '../layout/layout-item';
import { HUG_ATTR } from '../measure/tops';
import { parsePx } from './css';
import { hasChipVisuals } from './chip-split';

const TOL = 0.5;
const SIZINGS = new Set(['fix', 'fill', 'auto']);
const SHRINK_TO_FIT = new Set([
  'inline',
  'inline-block',
  'inline-flex',
  'inline-grid',
  'table',
  'inline-table',
]);
const BLOCK_LIKE = new Set(['block', 'flow-root', 'list-item', 'inline-block', 'inline']);

type Kind = string;

const px = (v: string | undefined) => parsePx(v ?? '') ?? 0;

function hasPadding(cs: PickedComputedStyle): boolean {
  return [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].some((p) => px(p) > 0);
}

/** Does the box take its content size on each axis (Penpot `auto`)? */
function hugOf(
  node: MeasuredNode,
  parent: MeasuredNode | undefined,
  parentIsLayout: boolean,
): { hugH: boolean; hugV: boolean } {
  const cs = node.computedStyle;
  if (parentIsLayout && parent) {
    const item = layoutItemFromComputed(parent.computedStyle, cs, node, {
      childKind: 'frame',
      grid: isGrid(parent.computedStyle),
    });
    let h = item.layoutItemHSizing;
    let v = item.layoutItemVSizing;
    const sizing = node.dataAttrs['data-sizing']?.trim().split(/\s+/);
    if (sizing?.[0] && SIZINGS.has(sizing[0])) h = sizing[0] as typeof h;
    if (sizing?.[1] && SIZINGS.has(sizing[1])) v = sizing[1] as typeof v;
    return { hugH: h === 'auto', hugV: v === 'auto' };
  }
  return hugOutsideLayout(node);
}

/**
 * A box outside any flex/grid parent: hugs its width when CSS shrink-wraps it
 * (inline-block / inline-flex, absolute) without an authored width, and its
 * height unless one (or a min-height) is authored.
 */
export function hugOutsideLayout(node: MeasuredNode): { hugH: boolean; hugV: boolean } {
  const cs = node.computedStyle;
  const authored = node.authored ?? {};
  const out = cs.position === 'absolute' || cs.position === 'fixed';
  const shrink =
    SHRINK_TO_FIT.has(cs.display) ||
    out ||
    isContentLength(authored['width']) ||
    // a top-level element measured at its content width (`MeasureInput.tops`)
    (node.parentIndex === null &&
      node.dataAttrs[HUG_ATTR] !== undefined &&
      !authored['width'] &&
      cs.alignSelf !== 'stretch' &&
      cs.justifySelf !== 'stretch');
  return {
    hugH: shrink && !isFixedLength(authored['width']) && relativeLength(authored['width']) === null,
    hugV: !isFixedLength(authored['height']) && !isFixedLength(authored['min-height']),
  };
}

const near = (a: number, b: number) => Math.abs(a - b) <= TOL;

/** Content box: the border box minus padding and border. */
function contentBox(node: MeasuredNode, rect: MeasuredRect): MeasuredRect {
  const p = layoutPadding(node.computedStyle);
  return {
    x: rect.x + p.p4,
    y: rect.y + p.p1,
    width: Math.max(0, rect.width - p.p2 - p.p4),
    height: Math.max(0, rect.height - p.p1 - p.p3),
  };
}

/** Untransformed border box (`rect` is already untransformed; see the walker). */
function boxOf(node: MeasuredNode): MeasuredRect {
  return node.rect;
}

/** 0 / 0.5 / 1 position on the main axis for a lone flex item, or null for stretch. */
function justifyFactor(v: string): number {
  if (v === 'center' || v === 'space-around' || v === 'space-evenly') return 0.5;
  if (v === 'flex-end' || v === 'end' || v === 'right') return 1;
  return 0;
}

function alignFactor(v: string): number | 'stretch' {
  if (v === 'center') return 0.5;
  if (v === 'flex-end' || v === 'end' || v === 'self-end') return 1;
  if (v === 'stretch' || v === 'normal' || !v) return 'stretch';
  return 0;
}

/** Where `text-align` puts a line in its box: 0 start, 0.5 centre, 1 end. */
export function textAlignFactor(cs: PickedComputedStyle): number {
  const a = cs.textAlign;
  const rtl = cs.direction === 'rtl';
  if (a === 'center' || a === '-webkit-center') return 0.5;
  if (a === 'right' || a === '-webkit-right') return 1;
  if (a === 'end') return rtl ? 0 : 1;
  if (a === 'start' || a === 'justify') return rtl ? 1 : 0;
  return 0;
}

const ALIGN_OF = (f: number) => (f === 0.5 ? 'center' : f === 1 ? 'flex-end' : 'flex-start');

/** Rewrite `node.computedStyle` as a one-child flex column. */
function asColumn(node: MeasuredNode, alignItems: string): void {
  node.computedStyle = {
    ...node.computedStyle,
    display: 'flex',
    flexDirection: 'column',
    flexWrap: 'nowrap',
    justifyContent: 'flex-start',
    alignItems,
    alignContent: 'normal',
    rowGap: '0px',
    columnGap: '0px',
  };
}

/** Line box height of a text (px), or null when unknown. */
function linesHeight(n: MeasuredNode): number | null {
  if (n.textLineHeights?.length) return n.textLineHeights.reduce((a, b) => a + b, 0);
  const lh = parsePx(n.computedStyle.lineHeight ?? '');
  if (lh === null) return null;
  return lh * (n.textLines ?? 1);
}

/**
 * A chip (`chip-split` board + text): tighten the text to its line, align it
 * like CSS does, make the board a flex box when it is not one.
 */
function planChip(
  board: MeasuredNode,
  text: MeasuredNode,
  hug: { hugH: boolean; hugV: boolean },
): void {
  const cs = board.computedStyle;
  const cb = text.rect; // chip-split put the text on the content box
  const paragraphs = (text.textContent?.match(/\n/g)?.length ?? 0) + 1;
  const wrapped = (text.textLines ?? paragraphs) > paragraphs;
  const forcedGrow = text.dataAttrs['data-grow-type'];
  const flex = isFlex(cs);
  const column = flex && cs.flexDirection.startsWith('column');
  // Where the text sits in the content box, per axis.
  let fx: number;
  let fy: number | 'stretch';
  if (flex) {
    const fj = justifyFactor(cs.justifyContent);
    const fa = alignFactor(cs.alignItems);
    fx = column ? (fa === 'stretch' ? textAlignFactor(text.computedStyle) : fa) : fj;
    fy = column ? fj : fa;
  } else {
    fx = textAlignFactor(cs);
    fy = 0;
    asColumn(board, wrapped && !hug.hugH ? 'stretch' : ALIGN_OF(fx));
  }
  board.boxLayout = hug;
  // A wrapping (or fixed / auto-height) text keeps the content box.
  if (wrapped || (forcedGrow && forcedGrow !== 'auto-width')) return;

  const natural = text.textWidth ?? cb.width;
  const w = Math.min(natural, cb.width);
  const lh = linesHeight(text);
  const h = fy === 'stretch' || lh === null ? cb.height : Math.min(lh, cb.height);
  const ay = fy === 'stretch' ? 0 : fy;
  text.rect = {
    x: cb.x + (cb.width - w) * fx,
    y: cb.y + (cb.height - h) * ay,
    width: w,
    height: h,
  };
  text.offsetWidth = w;
  text.offsetHeight = h;
  text.dataAttrs = { ...text.dataAttrs, 'data-grow-type': 'auto-width' };
  // The board aligns the text; the text itself is a plain block.
  text.computedStyle = { ...text.computedStyle, display: 'block' };
  delete text.textVerticalAlign;
  text.textAnchor = { x: fx, y: ay, box: { ...cb } };
}

/** A padded box around one element: flex column when the child sits where it would put it. */
function planBox(
  box: MeasuredNode,
  child: MeasuredNode,
  childKind: Kind,
  hug: { hugH: boolean; hugV: boolean },
): void {
  const cb = contentBox(box, boxOf(box));
  const c = boxOf(child);
  const ccs = child.computedStyle;
  if (!BLOCK_LIKE.has(ccs.display) && !isFlex(ccs) && !isGrid(ccs)) return;
  if (ccs.display === 'inline') return; // line boxes add space the flex layout would not
  const m = {
    t: px(ccs.marginTop),
    r: px(ccs.marginRight),
    b: px(ccs.marginBottom),
    l: px(ccs.marginLeft),
  };
  if (!near(c.y - m.t, cb.y)) return; // collapsed margin or line-box space above
  if (hug.hugV && !near(c.y + c.height + m.b, cb.y + cb.height)) return;
  const left = near(c.x - m.l, cb.x);
  const right = near(c.x + c.width + m.r, cb.x + cb.width);
  const centred = near(c.x + c.width / 2 + (m.r - m.l) / 2, cb.x + cb.width / 2);
  let align: string;
  if (left && right) {
    // A text that hugs its line stays auto-width: never stretched.
    const hugsLine =
      childKind === 'text' && child.textWidth !== undefined && c.width - child.textWidth <= 2;
    align = hug.hugH || hugsLine ? 'flex-start' : 'stretch';
  } else if (hug.hugH) return;
  else if (left) align = 'flex-start';
  else if (right) align = 'flex-end';
  else if (centred) align = 'center';
  else return;
  asColumn(box, align);
  box.boxLayout = hug;
}

/**
 * Decide and apply the flex layout of every padded single-child box (see the
 * module comment). `kinds[i]` is the shape kind of `nodes[i]`. Mutates the
 * node copies; parents are handled before their children.
 */
export function planBoxLayouts(nodes: MeasuredNode[], kinds: readonly Kind[]): void {
  for (const node of nodes) {
    if (kinds[node.index] !== 'frame') continue;
    if (node.childIndices.length !== 1) continue;
    const forced = node.dataAttrs['data-type'];
    if (forced && forced !== 'frame') continue;
    const child = nodes[node.childIndices[0]!]!;
    if (child.computedStyle.position === 'absolute' || child.computedStyle.position === 'fixed')
      continue;
    const cs = node.computedStyle;
    if (isGrid(cs) || cs.display === 'contents' || cs.display.startsWith('table')) continue;
    const parent = node.parentIndex !== null ? nodes[node.parentIndex] : undefined;
    const parentIsLayout =
      !!parent &&
      kinds[parent.index] === 'frame' &&
      (isFlex(parent.computedStyle) || isGrid(parent.computedStyle));
    const hug = hugOf(node, parent, parentIsLayout);
    if (child._chipSplitChild) {
      planChip(node, child, hug);
      continue;
    }
    if (isFlex(cs)) continue; // already a flex board
    if (!hasPadding(cs) && !hasChipVisuals(cs)) continue;
    planBox(node, child, kinds[child.index] ?? 'frame', hug);
  }
}
