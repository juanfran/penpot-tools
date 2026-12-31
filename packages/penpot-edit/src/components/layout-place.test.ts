/**
 * Where the layout of a copy put or sized a layer is not in the main: a change
 * of the main lands where the layer around it is in the copy, and a layer the
 * change does not concern stays.
 */
import { describe, expect, it } from 'vitest';
import { applyChanges } from '../apply/index.ts';
import { withLayout } from '../layout/engine.ts';
import { planEdit } from '../ops/plan.ts';
import { frame, group, makeFile, objectsOf, rect, seed } from '../testing/index.ts';
import { as221 } from '../testing/overrides-221.ts';
import type { ReplicaFile, Uuid, WritePlan } from '../types.ts';
import { planCreateComponent, planInstantiate } from './index.ts';
import { withComponentSync } from './sync.ts';

type Rec = Record<string, any>;

function apply(file: ReplicaFile, plan: Pick<WritePlan, 'changes'>): ReplicaFile {
  const post = structuredClone(file);
  applyChanges(post, plan.changes);
  return post;
}

/**
 * Card: a flex row (padding 10, gap 10) with Label (30×40) and the holder G
 * (60×40), which has B1 (20×40) and B2 (20×40, 40 to its right); and a copy.
 */
async function kit(as: (f: ReplicaFile) => ReplicaFile, holder: typeof group, g: Rec = {}) {
  let file = as(makeFile());
  const pageId = file.data.pages[0]!;
  const card = frame({ name: 'Card', x: 0, y: 0, width: 200, height: 100 });
  Object.assign(card, {
    layout: 'flex',
    layoutFlexDir: 'row',
    layoutWrapType: 'nowrap',
    layoutAlignItems: 'start',
    layoutJustifyContent: 'start',
    layoutGap: { rowGap: 10, columnGap: 10 },
    layoutPadding: { p1: 10, p2: 10, p3: 10, p4: 10 },
  });
  const inCard = { parentId: card.id, frameId: card.id };
  const label = rect({ name: 'Label', x: 10, y: 10, width: 30, height: 40, ...inCard });
  const G = Object.assign(holder({ name: 'G', x: 50, y: 10, width: 60, height: 40, ...inCard }), g);
  const inG = { parentId: G.id, frameId: G.type === 'frame' ? G.id : card.id };
  const b1 = rect({ name: 'B1', x: 50, y: 10, width: 20, height: 40, ...inG });
  const b2 = rect({ name: 'B2', x: 90, y: 10, width: 20, height: 40, ...inG });
  // a flex row stores its items last first
  seed(file, pageId, [card, G, b1, b2, label]);
  const c = planCreateComponent(file, { pageId, shapeIds: [card.id] });
  file = apply(file, c);
  const i = planInstantiate(file, null, c.componentId, { pageId, x: 400, y: 0 });
  file = apply(file, i);
  const edit = async (f: ReplicaFile, ...ops: Rec[]) => {
    const plan = planEdit(f, { pageId, ops: ops as never });
    // the passes of `executeWrite`
    const main = await withLayout(f, plan.changes);
    const laid = await withLayout(f, withComponentSync(f, main.changes).changes);
    return apply(f, laid);
  };
  const inCopy = (f: ReplicaFile, name: string): Rec => {
    const objects = objectsOf(f, pageId) as Record<string, Rec>;
    const find = (id: Uuid): Rec | undefined =>
      objects[id]!['name'] === name
        ? objects[id]
        : ((objects[id]!['shapes'] ?? []) as Uuid[]).map(find).find(Boolean);
    return find(i.copyId)!;
  };
  const box = (f: ReplicaFile, name: string) => {
    const s = inCopy(f, name)['selrect'];
    return [s.x, s.y, s.width, s.height].map((v: number) => Math.round(v * 100) / 100);
  };
  return { file, card, label, G, b1, b2, copyId: i.copyId, edit, inCopy, box };
}

for (const [version, as] of [
  ['2.20', (f: ReplicaFile) => f],
  ['2.21', as221],
] as const)
  describe(`layers the copy's layout moved (${version})`, () => {
    it.each([
      ['group', group],
      ['board', frame as unknown as typeof group],
    ] as const)('a layer in a %s a wider sibling pushed', async (_, holder) => {
      const k = await kit(as, holder);
      let f = await k.edit(k.file, {
        op: 'resize',
        ids: k.inCopy(k.file, 'Label')['id'],
        width: 70,
      });
      expect(k.box(f, 'G')).toEqual([490, 10, 60, 40]);
      f = await k.edit(f, { op: 'resize', ids: k.b1.id, height: 36 });
      expect(k.box(f, 'B1')).toEqual([490, 10, 20, 36]);
      expect(k.box(f, 'B2')).toEqual([530, 10, 20, 40]);
      expect(k.box(f, 'G')).toEqual([490, 10, 60, 40]);
    });

    it.each([
      ['group', group],
      ['board', frame as unknown as typeof group],
    ] as const)('a layer in a %s of a copy resized by hand', async (_, holder) => {
      const k = await kit(as, holder);
      let f = await k.edit(k.file, { op: 'resize', ids: k.copyId, width: 300, height: 160 });
      expect(k.box(f, 'G')).toEqual([450, 10, 60, 40]);
      for (const height of [44, 40, 44, 40]) {
        f = await k.edit(f, { op: 'resize', ids: k.b1.id, height });
        expect(k.box(f, 'B1')).toEqual([450, 10, 20, height]);
        expect(k.box(f, 'B2')).toEqual([490, 10, 20, 40]);
      }
    });

    it('a layer kept to the right of a board that fills the copy', async () => {
      const k = await kit(as, frame as unknown as typeof group, { layoutItemHSizing: 'fill' });
      let f = await k.edit(k.file, {
        op: 'set',
        ids: [k.b1.id, k.b2.id],
        props: { constraintsH: 'right' },
      });
      f = await k.edit(f, { op: 'resize', ids: k.copyId, width: 300 });
      const [x, , width] = k.box(f, 'G') as [number, number, number];
      expect([x, width]).toEqual([450, 240]);
      const end = (name: string) => x + width - k.box(f, name)[0]!;
      const [e1, e2] = [end('B1'), end('B2')];
      for (const height of [44, 40, 44]) {
        f = await k.edit(f, { op: 'resize', ids: k.b1.id, height });
        expect(k.box(f, 'G')).toEqual([450, 10, 240, 40]);
        expect([end('B1'), end('B2')]).toEqual([e1, e2]);
        expect(k.box(f, 'B1')[3]).toBe(height);
      }
      // the board itself changes in the main
      f = await k.edit(f, { op: 'resize', ids: k.G.id, height: 50 });
      expect(k.box(f, 'G')).toEqual([450, 10, 240, 50]);
      expect([end('B1'), end('B2')]).toEqual([e1, e2]);
    });

    it('a layer beside one the copy moved in a group stays where it was', async () => {
      const k = await kit(as, group);
      let f = await k.edit(k.file, { op: 'set', ids: k.card.id, props: { layout: null } });
      f = await k.edit(f, { op: 'move', ids: k.inCopy(f, 'B1')['id'], dx: -15, dy: -5 });
      const [x, y] = k.box(f, 'B2') as [number, number];
      f = await k.edit(f, { op: 'resize', ids: k.b2.id, height: 46 });
      expect(k.box(f, 'B2')).toEqual([x, y, 20, 46]);
    });
  });
