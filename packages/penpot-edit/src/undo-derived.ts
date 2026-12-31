/**
 * Undo conflicts that are not someone's edit: attributes the engine (or the
 * editor) derives from others and recomputes after every write.
 *
 * - a text's `positionData` (its line layout, from content + box);
 * - the position of a flow child of a flex / grid board (the layout sets it);
 * - the size the layout or the content gives: `fill` / `auto` sizing in a
 *   layout, a hugging board, an auto-width / auto-height text.
 *
 * A layer whose only changes since a write are of that kind does not block
 * the undo: its inverse is applied without those attributes (the current,
 * recomputed values stay; the layout pass recomputes them again for what
 * the undo changes) and a text whose content or size the undo restores is
 * measured again.
 *
 * "Derived" is judged twice: in the current file (does the change since
 * block the undo?) and in the file the inverse leaves (is the value still
 * the layout's?). An undo that restores fixed sizing, a fixed-width text or
 * a layer's place outside a layout makes the old value the layer's own
 * again: it is restored, with the rest of the box so the geometry stays
 * coherent (the layout pass then places it if it is still a flow child).
 */
import { shareFile } from './clone-file.ts';
import type { Change, ObjOperation } from '@penpot-tools/penpot-model';
import { applyChanges } from './apply/index.ts';
import type { Objects, ShapeRecord } from './apply/util.ts';
import { layoutKind } from './layout/props.ts';
import { entityKey } from './partition.ts';
import type { PreconditionFailure } from './preconditions.ts';
import type { ReplicaFile, Uuid } from './types.ts';

type Rec = Record<string, unknown>;

export const POSITION = ['x', 'y', 'selrect', 'points'];
const BOX = ['selrect', 'points'];
const GEOMETRY = new Set(['x', 'y', 'width', 'height', 'selrect', 'points']);

/**
 * The flow item of a layout board that holds `s`: `s` itself when it is a
 * flow child, else the outermost group (or bool) holding it that is one.
 */
export function flowItemOf(objects: Objects, s: ShapeRecord): ShapeRecord | undefined {
  if (s['layoutItemAbsolute'] === true) return undefined;
  let item = s;
  let pid = s.parentId as Uuid | undefined;
  for (let guard = 0; pid && guard < 200; guard++) {
    const p = objects[pid];
    if (!p || p.id === s.id) return undefined;
    if (p.type === 'group' || p.type === 'bool') {
      item = p;
      pid = p.parentId as Uuid | undefined;
      continue;
    }
    return layoutKind(p) && item['layoutItemAbsolute'] !== true ? item : undefined;
  }
  return undefined;
}

/**
 * Attributes of `s` that are recomputed from others, in its current file.
 * `groupChildren: false`: a layer inside a group that is the flow item
 * does not count as placed by the layout (it may have been moved inside
 * its group; see `baseConflicts`).
 */
export function derivedAttrs(
  objects: Objects,
  s: ShapeRecord,
  opts: { groupChildren?: boolean } = {},
): Set<string> {
  const out = new Set<string>();
  if (s.type === 'text') out.add('positionData');
  const item = flowItemOf(objects, s);
  const inFlow = !!item && (item === s || opts.groupChildren !== false);
  if (inFlow) for (const a of POSITION) out.add(a);
  const sizing = (axis: 'H' | 'V') => String(s[`layoutItem${axis}Sizing`] ?? '');
  const grow = s.type === 'text' ? String(s['growType'] ?? 'fixed') : '';
  const w =
    grow === 'auto-width' ||
    (inFlow && sizing('H') === 'fill') ||
    (!!layoutKind(s) && sizing('H') === 'auto');
  const h =
    grow === 'auto-width' ||
    grow === 'auto-height' ||
    (inFlow && sizing('V') === 'fill') ||
    (!!layoutKind(s) && sizing('V') === 'auto');
  if (w) out.add('width');
  if (h) out.add('height');
  if (w || h) for (const a of BOX) out.add(a);
  return out;
}

/** A shape failure whose changed attributes are all derived ones. */
export function isDerivedOnly(file: ReplicaFile, f: PreconditionFailure): boolean {
  if ((f.kind ?? 'shape') !== 'shape' || !f.changedAttrs?.length) return false;
  const objects = file.data.pagesIndex[f.pageId]?.objects as Objects | undefined;
  const s = objects?.[f.shapeId];
  if (!objects || !s) return false;
  const d = derivedAttrs(objects, s);
  return f.changedAttrs.every((a) => d.has(a));
}

const TEXT_SOURCE = new Set(['content', 'width', 'height', 'selrect', 'growType']);

/**
 * The inverse without the derived attributes that changed since the write,
 * for the layers of `failures` (all derived-only): their current values are
 * kept while they stay derived once the inverse is applied. An attribute
 * the inverse makes the layer's own again (sizing back to fixed, a text
 * back to fixed width, the layer back out of a layout) is restored, and
 * then so is its whole box. A text the inverse still re-styles or resizes
 * loses its position-data, so the layout pass measures it again.
 */
export function relaxDerived(
  file: ReplicaFile,
  inverse: readonly Change[],
  failures: readonly PreconditionFailure[],
): Change[] {
  if (!failures.length) return [...inverse];
  // the file the full inverse leaves
  const after = shareFile(file);
  applyChanges(after, inverse);
  const drop = new Map<string, Set<string>>();
  for (const f of failures) {
    const changed = f.changedAttrs ?? [];
    const objects = after.data.pagesIndex[f.pageId]?.objects as Objects | undefined;
    const s = objects?.[f.shapeId];
    // a layer the inverse removes: nothing of it is kept anyway
    if (!objects || !s) {
      drop.set(entityKey(f), new Set(changed));
      continue;
    }
    const still = derivedAttrs(objects, s);
    const restored = changed.some((a) => GEOMETRY.has(a) && !still.has(a));
    const attrs = new Set(changed.filter((a) => still.has(a) && !(restored && GEOMETRY.has(a))));
    // geometry stays coherent: a box the layout changed keeps all of it,
    // unless part of it is restored (then all of it is)
    if (!restored && changed.some((a) => GEOMETRY.has(a)))
      for (const a of still) if (GEOMETRY.has(a)) attrs.add(a);
    drop.set(entityKey(f), attrs);
  }
  const out: Change[] = [];
  for (const c of inverse) {
    const r = c as unknown as Rec;
    const attrs =
      r['type'] === 'mod-obj'
        ? drop.get(entityKey({ pageId: r['pageId'] as Uuid, shapeId: r['id'] as Uuid }))
        : undefined;
    if (!attrs) {
      out.push(c);
      continue;
    }
    const ops = (r['operations'] as ObjOperation[]).filter(
      (o) => o.type !== 'set' || !attrs.has(o.attr),
    );
    const sets = ops.filter((o) => o.type === 'set');
    if (
      attrs.has('positionData') &&
      sets.some((o) => TEXT_SOURCE.has((o as { attr: string }).attr))
    ) {
      ops.push({
        type: 'set',
        attr: 'positionData',
        val: null,
        ignoreTouched: true,
      } as ObjOperation);
    }
    if (ops.length) out.push({ ...r, operations: ops } as unknown as Change);
  }
  return out;
}
