/** lint `integrity` (Penpot `validate.cljc` codes), read-only. */
import { describe, expect, it } from 'vitest';
import { applyChanges } from '../apply/index.ts';
import { planCreateComponent, planInstantiate } from '../components/index.ts';
import { frame, makeFile, objectsOf, rect, seed } from '../testing/index.ts';
import type { ReplicaFile, Uuid } from '../types.ts';
import { lintDesign } from './index.ts';

type Rec = Record<string, any>;

function kit() {
  const f: ReplicaFile & { pageId: Uuid } = makeFile();
  const board = frame({ name: 'Board', width: 200, height: 200 });
  const r = rect({ name: 'R', parentId: board.id, frameId: board.id });
  seed(f, f.pageId, [board, r]);
  const c = planCreateComponent(f, { pageId: f.pageId, shapeIds: [board.id], name: 'Card' });
  applyChanges(f, c.changes);
  const i = planInstantiate(f, null, c.componentId, { pageId: f.pageId, x: 400, y: 0 });
  applyChanges(f, i.changes);
  return { f, board, r, copy: i.copyId, componentId: c.componentId };
}
const codes = (f: ReplicaFile, pageId: Uuid) =>
  lintDesign(f, { pageId, checks: ['integrity'] }).issues.map((i) => i.message.split(':')[0]);

describe('lint integrity', () => {
  it('a sound file has no issue, and the answer says what is not checked; not run by default', () => {
    const k = kit();
    const res = lintDesign(k.f, { pageId: k.f.pageId, checks: ['integrity'] });
    expect(res.issues).toEqual([]);
    expect(res.notes?.[0]).toMatch(/^integrity: not checked .*geometry/);
    expect(lintDesign(k.f, { pageId: k.f.pageId }).notes).toBeUndefined();
  });

  it('finds broken parents, frames, children and main / copy references', () => {
    const k = kit();
    const o = objectsOf(k.f, k.f.pageId) as Record<string, Rec>;
    o[k.r.id]!['frameId'] = '00000000-0000-0000-0000-000000000000';
    const stray = rect({ name: 'Stray', parentId: 'aaaaaaaa-0000-4000-8000-000000000000' as Uuid });
    o[stray.id] = stray as unknown as Rec;
    o[k.board.id]!['shapes'] = [
      ...o[k.board.id]!['shapes'],
      'bbbbbbbb-0000-4000-8000-000000000000',
    ];
    const kid = (o[k.copy]!['shapes'] as string[])[0]!;
    o[kid]!['shapeRef'] = 'cccccccc-0000-4000-8000-000000000000';
    const comps = (k.f.data as Rec)['components'];
    comps[k.componentId].mainInstanceId = 'dddddddd-0000-4000-8000-000000000000';
    expect(codes(k.f, k.f.pageId).sort()).toEqual(
      [
        'child-not-found',
        'invalid-frame',
        'invalid-main-instance',
        'invalid-main-instance-id',
        'parent-not-found',
        'ref-shape-not-found',
      ].sort(),
    );
  });

  it('a variant main whose own variantId points nowhere', async () => {
    const k = kit();
    const o = objectsOf(k.f, k.f.pageId) as Record<string, Rec>;
    // a variant set: the Card main inside a container, both ids consistent, then broken
    const main = Object.values(o).find((s) => s['mainInstance'])!;
    main['variantId'] = 'abababab-0000-4000-8000-000000000000';
    expect(codes(k.f, k.f.pageId)).toContain('main-instance-invalid-variant-id');
  });
});
