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
 */
import type { Change, ObjOperation } from '@penpot-tools/penpot-model';
import type { Objects, ShapeRecord } from './apply/util.ts';
import { layoutKind } from './layout/props.ts';
import { entityKey } from './partition.ts';
import type { PreconditionFailure } from './preconditions.ts';
import type { ReplicaFile, Uuid } from './types.ts';

type Rec = Record<string, unknown>;

const POSITION = ['x', 'y', 'selrect', 'points'];
const BOX = ['selrect', 'points'];
const GEOMETRY = new Set(['x', 'y', 'width', 'height', 'selrect', 'points']);

/** The layout board `s` is a flow item of (walking up through groups). */
function flowParent(objects: Objects, s: ShapeRecord): ShapeRecord | undefined {
  if (s['layoutItemAbsolute'] === true) return undefined;
  let pid = s.parentId as Uuid | undefined;
  for (let guard = 0; pid && guard < 200; guard++) {
    const p = objects[pid];
    if (!p || p.id === s.id) return undefined;
    if (p.type === 'group' || p.type === 'bool') {
      pid = p.parentId as Uuid | undefined;
      continue;
    }
    return layoutKind(p) ? p : undefined;
  }
  return undefined;
}

/** Attributes of `s` that are recomputed from others, in its current file. */
export function derivedAttrs(objects: Objects, s: ShapeRecord): Set<string> {
  const out = new Set<string>();
  if (s.type === 'text') out.add('positionData');
  const inFlow = !!flowParent(objects, s);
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
 * kept. A text the inverse still re-styles or resizes loses its
 * position-data, so the layout pass measures it again.
 */
export function relaxDerived(
  file: ReplicaFile,
  inverse: readonly Change[],
  failures: readonly PreconditionFailure[],
): Change[] {
  if (!failures.length) return [...inverse];
  const drop = new Map<string, Set<string>>();
  for (const f of failures) {
    const attrs = new Set(f.changedAttrs ?? []);
    // geometry stays coherent: a box the layout changed keeps all of it
    if ([...attrs].some((a) => GEOMETRY.has(a))) {
      const objects = file.data.pagesIndex[f.pageId]?.objects as Objects | undefined;
      const s = objects?.[f.shapeId];
      if (objects && s) for (const a of derivedAttrs(objects, s)) if (GEOMETRY.has(a)) attrs.add(a);
    }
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
