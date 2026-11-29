import { describe, expect, it } from 'vitest';
import { applyChanges } from '../apply/index.ts';
import { planCombineAsVariants, planCreateComponent } from '../components/index.ts';
import type { ReplicaFile, Uuid, WritePlan } from '../types.ts';
import { PlanError } from './context.ts';
import { planEdit } from './plan.ts';
import { frame, makeFile, obj, roundTrip, ROOT_ID, seed } from './test-helpers.ts';

function step(file: ReplicaFile, plan: WritePlan): ReplicaFile {
  const post = structuredClone(file);
  applyChanges(post, plan.changes);
  return post;
}

/** A variant set (two variants) next to a plain board and a component main. */
function scene() {
  let f: ReplicaFile = makeFile();
  const p = f.data.pages[0]!;
  const a = frame({ name: 'Btn / Primary', x: 0, y: 0, width: 50, height: 20 });
  const b = frame({ name: 'Btn / Secondary', x: 100, y: 0, width: 50, height: 20 });
  const host = frame({ name: 'Host', x: 0, y: 300, width: 400, height: 200 });
  const card = frame({ name: 'Card', x: 500, y: 300, width: 100, height: 100 });
  seed(f, p, [a, b, host, card]);
  for (const id of [a.id, b.id, card.id])
    f = step(f, planCreateComponent(f, { pageId: p, shapeIds: [id] }));
  const comb = planCombineAsVariants(f, { pageId: p, mainIds: [a.id, b.id] });
  f = step(f, comb);
  return { f, p, a: a.id, b: b.id, host: host.id, card: card.id, set: comb.variantId };
}

const fails = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(PlanError);
    return (e as Error).message;
  }
  throw new Error('expected a PlanError');
};

describe('edit on a variant set', () => {
  it('the set container can be reparented, moved and reordered like any board', () => {
    const s = scene();
    const into = roundTrip(
      s.f,
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'reparent', ids: s.set, parent: s.host }] }),
    );
    expect(obj(into, s.p, s.set).parentId).toBe(s.host);
    const back = roundTrip(
      s.f,
      planEdit(s.f, {
        pageId: s.p,
        ops: [{ op: 'reparent', ids: s.set, parent: 'root', x: 0, y: 1100 }] as never,
      }),
    );
    expect(obj(back, s.p, s.set).selrect).toMatchObject({ x: 0, y: 1100 });
    roundTrip(
      s.f,
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'reorder', ids: s.set, to: 'back' }] }),
    );
    expect(obj(s.f, s.p, s.set).parentId).toBe(ROOT_ID);
  });

  it('a variant reorders inside its set', () => {
    const s = scene();
    const post = roundTrip(
      s.f,
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'reorder', ids: s.a, to: 'back' }] }),
    );
    expect(obj(post, s.p, s.set)['shapes'][0]).toBe(s.a);
  });

  it('refusals name the components tool and op', () => {
    const s = scene();
    const out = fails(() =>
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'reparent', ids: s.a, parent: s.host }] }),
    );
    expect(out).toMatch(/variant of a set/);
    expect(out).toMatch(/`components` tool/);
    expect(out).toMatch(/op:"delete"/);
    const into = fails(() =>
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'reparent', ids: s.host, parent: s.set }] }),
    );
    expect(into).toMatch(/op:"add-variant"/);
    const del = fails(() => planEdit(s.f, { pageId: s.p, ops: [{ op: 'delete', ids: s.a }] }));
    expect(del).toMatch(/op:"delete", component:/);
  });

  it('a set (it holds mains) cannot go inside a component', () => {
    const s = scene();
    const msg = fails(() =>
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'reparent', ids: s.set, parent: s.card }] }),
    );
    expect(msg).toMatch(/component main/);
    void (null as unknown as Uuid);
  });
});
