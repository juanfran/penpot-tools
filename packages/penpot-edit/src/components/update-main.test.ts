/** Copy → main (Penpot `generate-sync-shape-inverse`, "Update main component"), same file. */
import { describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { applyChanges } from '../apply/index.ts';
import { frame, makeFile, objectsOf as rawObjects, rect, seed } from '../testing/index.ts';
import type { ReplicaFile, Uuid } from '../types.ts';
import { planCreateComponent, planInstantiate, planOverride, planUpdateMain } from './index.ts';
import { syncPlan } from './sync.ts';
import { invertChanges } from '../inverse.ts';

type Rec = Record<string, any>;
const objectsOf = (f: ReplicaFile, p: Uuid) => rawObjects(f, p) as Record<string, Rec>;
const step = (f: ReplicaFile, p: { changes: Change[] }) => {
  const o = structuredClone(f);
  applyChanges(o, p.changes);
  return o;
};

function kit() {
  let f: ReplicaFile = makeFile();
  const p = f.data.pages[0]!;
  const card = frame({ name: 'Card', width: 200, height: 100 });
  const bg = rect({
    name: 'Bg',
    parentId: card.id,
    frameId: card.id,
    width: 200,
    height: 100,
    fills: [{ fillColor: '#ffffff', fillOpacity: 1 }],
  });
  seed(f, p, [card, bg]);
  const c = planCreateComponent(f, { pageId: p, shapeIds: [card.id], name: 'Card' });
  f = step(f, c);
  const a = planInstantiate(f, null, c.componentId, { pageId: p, x: 300, y: 0 });
  f = step(f, a);
  const b = planInstantiate(f, null, c.componentId, { pageId: p, x: 600, y: 0 });
  f = step(f, b);
  const kid = (f2: ReplicaFile, head: Uuid) =>
    objectsOf(f2, p)[(objectsOf(f2, p)[head]!['shapes'] as Uuid[])[0]!]!;
  return { f, p, comp: c.componentId, main: c.mainId, a: a.copyId, b: b.copyId, kid, bgId: bg.id };
}

describe('update-main', () => {
  it("pushes a copy's override into its main, clears it, and the other copies follow", () => {
    const k = kit();
    const aBg = k.kid(k.f, k.a)['id'] as Uuid;
    const over = planOverride(k.f, aBg, { fills: [{ fillColor: '#ff0000', fillOpacity: 1 }] });
    const f1 = step(k.f, over);
    expect(k.kid(f1, k.a)['touched']).toContain('fill-group');
    const plan = syncPlan(f1, planUpdateMain(f1, k.a));
    const f2 = step(f1, plan);
    const o = objectsOf(f2, k.p);
    expect(o[k.bgId]!['fills'][0].fillColor).toBe('#ff0000');
    expect(k.kid(f2, k.a)['touched'] ?? []).toEqual([]);
    expect(k.kid(f2, k.b)['fills'][0].fillColor).toBe('#ff0000');
    // undo restores the main, the override and the other copy
    const back = step(f2, { changes: invertChanges(f1, plan.changes) });
    expect(objectsOf(back, k.p)[k.bgId]!['fills'][0].fillColor).toBe('#ffffff');
    expect(k.kid(back, k.a)['touched']).toContain('fill-group');
    expect(k.kid(back, k.b)['fills'][0].fillColor).toBe('#ffffff');
  });

  it('nothing to push: a no-op; a library copy and a non-copy are refused', () => {
    const k = kit();
    const p = planUpdateMain(k.f, k.a);
    expect(p.changes).toEqual([]);
    expect(p.warnings.join('\n')).toMatch(/nothing to change/);
    expect(() => planUpdateMain(k.f, k.main)).toThrow(/not the root of a component copy/);
    const lib = structuredClone(k.f);
    (objectsOf(lib, k.p)[k.a] as Rec)['componentFile'] = 'ffffffff-0000-4000-8000-000000000000';
    expect(() => planUpdateMain(lib, k.a)).toThrow(/is in library .*would write that file too/);
  });

  it("a copy's own name renames the component, and the answer says so", () => {
    const k = kit();
    const f1 = step(k.f, planOverride(k.f, k.a, { name: 'Card / Promo' }));
    const p = planUpdateMain(f1, k.a);
    expect(p.warnings.join('\n')).toMatch(/renames component "Card" → "Card \/ Promo"/);
    const f2 = step(f1, p);
    expect((f2.data as Rec)['components'][k.comp]).toMatchObject({ name: 'Promo', path: 'Card' });
  });
});
