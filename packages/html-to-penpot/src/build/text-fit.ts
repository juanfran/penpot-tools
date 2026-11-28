/**
 * Text fitting: lay the HTML out again with every text at the size Penpot's
 * text layout gives it.
 *
 * Chromium and Penpot size the same text differently (Chromium on Linux
 * rounds glyph advances; Penpot stores `ceil(width) + 1` / `ceil(height)` for
 * auto-sized texts), so a board that hugs a label measured by Chromium is a
 * pixel or two off what Penpot computes from its children — and Penpot draws
 * its own number, pushing the siblings. The second pass forces those sizes on
 * the text elements (or on a chip's box, whose content the text is), so every
 * hugging box, gap and sibling comes out where Penpot puts them.
 */
import type { Shape, Uuid } from '@penpot-tools/converter/types';
import type { SizeOverride } from '../measure/headless';
import type { MeasuredNode } from '../types';
import type { BuildTreeResult } from './tree';
import { layoutPadding } from '../layout/flex';

type Rec = Record<string, unknown>;
const EPS = 0.01;

/**
 * Overrides for the texts whose Penpot size (already measured into
 * `tree.shapes`) differs from Chromium's on an axis their content decides.
 */
export function textFitOverrides(tree: BuildTreeResult): SizeOverride[] {
  const byId = new Map<Uuid, Rec>();
  for (const s of tree.shapes as unknown as Rec[]) byId.set(s['id'] as Uuid, s);
  const shapeOf = (n: MeasuredNode) => {
    const id = tree.nodeToShape.get(n.index);
    return id ? byId.get(id) : undefined;
  };
  const out: SizeOverride[] = [];
  for (const job of tree.textJobs) {
    if (job.growType === 'fixed') continue;
    const shape = (tree.shapes as Shape[])[job.shapeIndex] as unknown as Rec;
    const node = tree.nodes[job.nodeIndex];
    if (!node) continue;
    const width = shape['width'] as number;
    const height = shape['height'] as number;
    let el: MeasuredNode = node;
    let fitW = job.growType === 'auto-width' && shape['layoutItemHSizing'] !== 'fill';
    let fitH = shape['layoutItemVSizing'] !== 'fill';
    if (node._chipSplitChild) {
      // The text is the chip's content: size the chip's content box where it hugs.
      const board = node.parentIndex !== null ? tree.nodes[node.parentIndex] : undefined;
      const bs = board ? shapeOf(board) : undefined;
      if (!board || !bs || !board.boxLayout) continue;
      el = board;
      fitW &&= bs['layoutItemHSizing'] === 'auto';
      fitH &&= bs['layoutItemVSizing'] === 'auto';
    } else if (node.computedStyle.display === 'inline') continue;
    if (!el.domPath) continue;
    const o: SizeOverride = { path: el.domPath };
    // The override is a CSS width/height: add padding + border for border-box.
    const border = el.computedStyle.boxSizing === 'border-box';
    const pad = layoutPadding(el.computedStyle);
    const wDiff = fitW && Math.abs(width - job.box.width) > EPS;
    const hDiff = fitH && Math.abs(height - job.box.height) > EPS;
    // Both axes once either differs: a narrower box would otherwise wrap the
    // line in Chromium and grow it.
    if (wDiff || hDiff) {
      if (fitW) o.width = width + (border ? pad.p2 + pad.p4 : 0);
      if (fitH) o.height = height + (border ? pad.p1 + pad.p3 : 0);
    }
    // A text sized to its content where CSS stretched it (`tree.ts`): placed
    // by its text-align, as Penpot will.
    const self = shape['layoutItemAlignSelf'];
    if (o.width !== undefined && !node._chipSplitChild && (self === 'center' || self === 'end'))
      o.alignSelf = self === 'center' ? 'center' : 'flex-end';
    if (o.width !== undefined || o.height !== undefined) out.push(o);
  }
  if (!out.length) return out;
  // Penpot never shrinks a hugging flex item (only `fill` ones share space):
  // a label that grew must push its row, not squeeze a sibling.
  const byPath = new Map(out.map((o) => [o.path.join('/'), o]));
  for (const n of tree.nodes) {
    const s = shapeOf(n);
    const parent = s ? byId.get(s['parentId'] as Uuid) : undefined;
    if (!s || !n.domPath || parent?.['layout'] !== 'flex') continue;
    const row = String(parent['layoutFlexDir'] ?? 'row').startsWith('row');
    if (s[row ? 'layoutItemHSizing' : 'layoutItemVSizing'] !== 'auto') continue;
    const k = n.domPath.join('/');
    const o = byPath.get(k);
    if (o) o.noShrink = true;
    else {
      const add: SizeOverride = { path: n.domPath, noShrink: true };
      out.push(add);
      byPath.set(k, add);
    }
  }
  return out;
}

/**
 * The first pass's nodes with the second pass's boxes. Null when the two
 * walks do not line up (then the first pass is kept). Text grow types are
 * pinned to the first pass's: the fitted box must not change them.
 */
export function mergeFittedNodes(
  first: readonly MeasuredNode[],
  second: readonly MeasuredNode[],
  tree: BuildTreeResult,
): MeasuredNode[] | null {
  if (first.length !== second.length) return null;
  for (let i = 0; i < first.length; i++) {
    if (first[i]!.semanticTag !== second[i]!.semanticTag) return null;
  }
  // A chip's text is synthesized from its box: pin the box (chip-split passes it on).
  const grow = new Map<number, string>();
  for (const job of tree.textJobs) {
    const n = tree.nodes[job.nodeIndex];
    const i = n?._chipSplitChild ? n.parentIndex : job.nodeIndex;
    if (i !== null && i !== undefined && i < first.length) grow.set(i, job.growType);
  }
  return first.map((n, i) => {
    const b = second[i]!;
    const g = grow.get(i);
    return {
      ...n,
      rect: b.rect,
      offsetWidth: b.offsetWidth,
      offsetHeight: b.offsetHeight,
      // `transform-origin` (in px) follows the fitted box.
      ...(b.transformOrigin ? { transformOrigin: b.transformOrigin } : {}),
      ...(g && !n.dataAttrs['data-grow-type']
        ? n.textContent !== undefined
          ? { pinnedGrowType: g as MeasuredNode['pinnedGrowType'] }
          : // a chip's box: chip-split hands it to the synthesized text
            { dataAttrs: { ...n.dataAttrs, 'data-grow-type': g } }
        : {}),
    };
  });
}
