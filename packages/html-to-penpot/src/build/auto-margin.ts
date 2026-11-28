/**
 * `auto` margins of flex items. Penpot has no auto margins: stored as the px
 * Chromium resolved them to, they stop absorbing the free space the moment a
 * label changes (a badge pushed out of its row). Where Penpot can express
 * the same layout, the margin is rewritten into it:
 *
 * - main axis, one item `I` with an auto start margin (`margin-left:auto` in
 *   a row, `margin-top:auto` in a column) in a non-wrapping, start-justified
 *   line: the items from `I` on move into a synthetic `End group` board that
 *   fills the rest of the line, packs them at its end (`justify-content:
 *   flex-end`) with the line's gap and alignment, never narrower than its
 *   content (`layoutItemMinW/H`). `I` first → the board
 *   itself justifies to the end. An auto end margin (`margin-right:auto`) on
 *   an item is the auto start margin of the next one; on the last item it
 *   does nothing (the line already starts at the start).
 * - cross axis: one auto margin → `align-self` to the other side; both →
 *   `align-self: center`.
 *
 * Anything else (several auto margins on the main axis, centring with both,
 * wrapping lines, reversed directions, a justified line) keeps the resolved
 * px with a warning. Auto margins that resolved to 0 are dropped silently.
 *
 * Works on the node copies of `buildTree` (after `splitChipPatterns`); the
 * synthetic board is appended (its children keep their indices).
 */
import type { MeasuredNode, PickedComputedStyle } from '../types';
import { isFlex, layoutPadding } from '../layout/flex';
import { parsePx } from './css';

const START_JUSTIFY = new Set(['normal', 'flex-start', 'start', 'left', '']);

const isAuto = (v: string | undefined) => v?.trim() === 'auto';
const px = (v: string | undefined) => parsePx(v ?? '') ?? 0;

type Side = 'Top' | 'Right' | 'Bottom' | 'Left';
const marginKey = (s: Side) => `margin${s}` as const;

function setMargin(n: MeasuredNode, side: Side, v: string): void {
  n.computedStyle = { ...n.computedStyle, [marginKey(side)]: v } as PickedComputedStyle;
}

export interface AutoMarginResult {
  nodes: MeasuredNode[];
  /** Warnings per node index. */
  notes: Array<[number, string]>;
}

export function planAutoMargins(input: readonly MeasuredNode[]): AutoMarginResult {
  const nodes = [...input];
  const notes: Array<[number, string]> = [];
  const originalCount = nodes.length;
  for (let pi = 0; pi < originalCount; pi++) {
    const parent = nodes[pi]!;
    if (!parent.childIndices.length || !isFlex(parent.computedStyle)) continue;
    if (parent.dataAttrs['data-type'] && parent.dataAttrs['data-type'] !== 'frame') continue;
    const pcs = parent.computedStyle;
    const dir = pcs.flexDirection || 'row';
    const row = dir.startsWith('row');
    const [start, end, crossStart, crossEnd]: Side[] = row
      ? ['Left', 'Right', 'Top', 'Bottom']
      : ['Top', 'Bottom', 'Left', 'Right'];
    const kids = parent.childIndices.map((i) => nodes[i]!);
    const inFlow = kids.filter(
      (k) => k.computedStyle.position !== 'absolute' && k.computedStyle.position !== 'fixed',
    );
    const authored = (k: MeasuredNode, s: Side) =>
      isAuto(k.authored?.[`margin-${s.toLowerCase()}`]);

    // Cross axis: align-self.
    for (const k of inFlow) {
      const a = authored(k, crossStart);
      const b = authored(k, crossEnd);
      if (!a && !b) continue;
      if (a) setMargin(k, crossStart, '0px');
      if (b) setMargin(k, crossEnd, '0px');
      k.computedStyle = {
        ...k.computedStyle,
        alignSelf: a && b ? 'center' : a ? 'flex-end' : 'flex-start',
      };
    }

    // Main axis.
    const autos: Array<{ k: MeasuredNode; side: Side; at: number }> = [];
    inFlow.forEach((k, i) => {
      if (authored(k, start)) autos.push({ k, side: start, at: i });
      if (authored(k, end)) autos.push({ k, side: end, at: i + 1 });
    });
    if (!autos.length) continue;
    const label = (s: Side) => `margin-${s.toLowerCase()}:auto`;
    // Free space actually absorbed.
    const used = autos.filter((a) => px(a.k.computedStyle[marginKey(a.side)]) > 0.5);
    for (const a of autos) {
      if (!used.includes(a)) setMargin(a.k, a.side, '0px');
    }
    if (!used.length) continue;
    const reversed = dir.endsWith('reverse');
    const wraps = pcs.flexWrap === 'wrap' || pcs.flexWrap === 'wrap-reverse';
    const justified = !START_JUSTIFY.has(pcs.justifyContent ?? '');
    if (used.length > 1 || reversed || wraps || justified) {
      for (const a of used) {
        notes.push([
          a.k.index,
          `${label(a.side)} has no Penpot equivalent here (${
            used.length > 1
              ? 'several auto margins'
              : reversed
                ? 'reversed direction'
                : wraps
                  ? 'wrapping line'
                  : `justify-content: ${pcs.justifyContent}`
          }); kept as a fixed ${Math.round(px(a.k.computedStyle[marginKey(a.side)]))}px margin`,
        ]);
      }
      continue;
    }
    const a = used[0]!;
    const at = a.at;
    setMargin(a.k, a.side, '0px');
    if (at >= inFlow.length) continue; // auto end margin on the last item: no effect
    if (at === 0) {
      // Everything is pushed to the end.
      parent.computedStyle = { ...pcs, justifyContent: 'flex-end' };
      continue;
    }
    // Items from `at` on go into an End group that fills the rest of the line.
    const moved = inFlow.slice(at);
    const prev = inFlow[at - 1]!;
    const pad = layoutPadding(pcs);
    const content = {
      x: parent.rect.x + pad.p4,
      y: parent.rect.y + pad.p1,
      width: parent.rect.width - pad.p2 - pad.p4,
      height: parent.rect.height - pad.p1 - pad.p3,
    };
    const gap = px(row ? pcs.columnGap : pcs.rowGap);
    const prevEnd = row
      ? prev.rect.x + prev.rect.width + px(prev.computedStyle.marginRight)
      : prev.rect.y + prev.rect.height + px(prev.computedStyle.marginBottom);
    const groupStart = prevEnd + gap;
    const rect = row
      ? {
          x: groupStart,
          y: content.y,
          width: Math.max(0, content.x + content.width - groupStart),
          height: content.height,
        }
      : {
          x: content.x,
          y: groupStart,
          width: content.width,
          height: Math.max(0, content.y + content.height - groupStart),
        };
    // Never narrower than what it holds: a growing sibling pushes the line
    // (as Penpot does with any item), it does not slide over the group.
    const minMain =
      moved.reduce(
        (sum, m) =>
          sum +
          (row
            ? m.rect.width + px(m.computedStyle.marginLeft) + px(m.computedStyle.marginRight)
            : m.rect.height + px(m.computedStyle.marginTop) + px(m.computedStyle.marginBottom)),
        0,
      ) +
      gap * (moved.length - 1);
    const minKey = row ? 'min-width' : 'min-height';
    const index = nodes.length;
    const group: MeasuredNode = {
      index,
      parentIndex: parent.index,
      childIndices: moved.map((m) => m.index),
      semanticTag: 'div',
      rect,
      offsetWidth: rect.width,
      offsetHeight: rect.height,
      computedStyle: {
        ...pcs,
        display: 'flex',
        position: 'static',
        transform: 'none',
        opacity: '1',
        mixBlendMode: 'normal',
        filter: 'none',
        backdropFilter: 'none',
        backgroundColor: 'rgba(0, 0, 0, 0)',
        backgroundImage: 'none',
        borderTopWidth: '0px',
        borderRightWidth: '0px',
        borderBottomWidth: '0px',
        borderLeftWidth: '0px',
        borderTopLeftRadius: '0px',
        borderTopRightRadius: '0px',
        borderBottomRightRadius: '0px',
        borderBottomLeftRadius: '0px',
        boxShadow: 'none',
        outlineStyle: 'none',
        outlineWidth: '0px',
        paddingTop: '0px',
        paddingRight: '0px',
        paddingBottom: '0px',
        paddingLeft: '0px',
        marginTop: '0px',
        marginRight: '0px',
        marginBottom: '0px',
        marginLeft: '0px',
        overflowX: 'visible',
        overflowY: 'visible',
        justifyContent: 'flex-end',
        flexGrow: '1',
        flexShrink: '1',
        flexBasis: '0px',
        alignSelf: 'stretch',
        zIndex: 'auto',
        ...(row
          ? { minWidth: `${Math.ceil(minMain)}px`, minHeight: '0px' }
          : { minHeight: `${Math.ceil(minMain)}px`, minWidth: '0px' }),
        maxWidth: 'none',
        maxHeight: 'none',
      },
      dataAttrs: { 'data-name': 'End group' },
      authored: { [minKey]: `${Math.ceil(minMain)}px` },
      inlineStyle: '',
    };
    nodes.push(group);
    const movedNames = moved
      .map((m) => `"${m.dataAttrs['data-name'] ?? m.semanticTag}"`)
      .join(', ');
    notes.push([
      index,
      `added to keep ${label(a.side)} of ${movedNames} (Penpot has no auto margins): it fills the rest of the line and packs them at its end; its align-items follows the line's, change both to realign`,
    ]);
    const movedSet = new Set(moved.map((m) => m.index));
    // The group takes the place of the first moved item (DOM order kept).
    const list: number[] = [];
    for (const i of parent.childIndices) {
      if (i === moved[0]!.index) list.push(index);
      if (!movedSet.has(i)) list.push(i);
    }
    nodes[pi] = { ...parent, childIndices: list };
    for (const m of moved) nodes[m.index] = { ...nodes[m.index]!, parentIndex: index };
  }
  return { nodes, notes };
}
