import { describe, expect, it } from 'vitest';
import { applyChanges } from '../apply/index.ts';
import {
  planCombineAsVariants,
  planCreateComponent,
  planRenameVariantSet,
  resolveComponentRef,
  variantComponents,
} from '../components/index.ts';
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

  it('a duplicated set is a new set: new components, same names and properties, the copy’s variants linked to it', () => {
    const s = scene();
    const plan = planEdit(s.f, { pageId: s.p, ops: [{ op: 'duplicate', ids: s.set }] });
    const post = roundTrip(s.f, plan);
    const o = post.data.pagesIndex[s.p]!.objects as Record<string, Record<string, any>>;
    const set = o[s.set]!;
    const dup = Object.values(o).find((x) => x['isVariantContainer'] && x['id'] !== s.set)!;
    expect(dup).toMatchObject({ name: set['name'], parentId: ROOT_ID });
    // to the right of the original, as Penpot's duplicate of a board
    expect(dup['selrect'].x).toBeCloseTo(set['selrect'].x + set['selrect'].width + 50);
    const comps = (post.data as Record<string, any>)['components'] as Record<string, any>;
    const before = variantComponents(s.f, s.set);
    const after = variantComponents(post, dup['id']);
    expect(after).toHaveLength(2);
    expect(after.map((c) => c.id).some((id) => before.some((b) => b.id === id))).toBe(false);
    expect(after.map((c) => [c.name, c.path, c.variantProperties])).toEqual(
      before.map((c) => [c.name, c.path, c.variantProperties]),
    );
    // the original set is untouched
    expect(variantComponents(post, s.set).map((c) => c.id)).toEqual(before.map((c) => c.id));
    // each new main: a main of its new component, in the new set, same layer name and variant name
    const kids = dup['shapes'] as Uuid[];
    expect(kids).toHaveLength(2);
    (set['shapes'] as Uuid[]).forEach((oldId, i) => {
      const m = o[kids[i]!]!;
      const was = o[oldId]!;
      const c = comps[m['componentId']]!;
      expect(m).toMatchObject({
        mainInstance: true,
        componentRoot: true,
        variantId: dup['id'],
        name: was['name'],
        variantName: was['variantName'],
      });
      expect(c).toMatchObject({
        mainInstanceId: m['id'],
        mainInstancePage: s.p,
        variantId: dup['id'],
      });
      expect(m['componentId']).not.toBe(was['componentId']);
    });
    expect(plan.warnings.join('\n')).toMatch(/duplicated as a new set .* of 2 variants/);
  });

  it('the id the duplicate reports names the new set (rename-variant-set takes it)', () => {
    const s = scene();
    const plan = planEdit(s.f, { pageId: s.p, ops: [{ op: 'duplicate', ids: s.set }] });
    const post = roundTrip(s.f, plan);
    const dupId = /new set ([0-9a-f-]{36})/.exec(plan.warnings.join('\n'))![1]!;
    const r = resolveComponentRef(post, [], { component: dupId });
    expect(r.component.variantId).toBe(dupId);
    const renamed = roundTrip(post, planRenameVariantSet(post, dupId as Uuid, 'Btn copy'));
    const o = renamed.data.pagesIndex[s.p]!.objects as Record<string, Record<string, any>>;
    expect(o[dupId]!['name']).toBe('Btn copy');
    expect(o[s.set]!['name']).not.toBe('Btn copy');
  });

  it('a duplicate with a name renames the new set as rename-variant-set does: container, variant mains, components', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'duplicate', ids: s.set, name: 'Forms/Btn copy' }],
    });
    const post = roundTrip(s.f, plan);
    const dupId = plan.results[0]!.created[0]!;
    const o = post.data.pagesIndex[s.p]!.objects as Record<string, Record<string, any>>;
    expect(o[dupId]!['name']).toBe('Forms / Btn copy');
    const comps = variantComponents(post, dupId);
    expect(comps).toHaveLength(2);
    for (const c of comps) {
      expect(c).toMatchObject({ name: 'Btn copy', path: 'Forms' });
      expect(o[c.mainInstanceId]).toMatchObject({ name: 'Forms / Btn copy', variantId: dupId });
    }
    // variant names and properties stay; the original set keeps its name
    expect(comps.map((c) => c.variantProperties)).toEqual(
      variantComponents(s.f, s.set).map((c) => c.variantProperties),
    );
    expect(o[s.set]!['name']).toBe('Btn');
    for (const c of variantComponents(post, s.set)) expect(c.name).toBe('Btn');
    // the answer names the new set and its id; no rename hint
    const w = plan.warnings.join('\n');
    expect(w).toContain(`new set ${dupId} of 2 variants`);
    expect(w).toContain('named "Forms / Btn copy"');
    expect(w).toContain('stored in path form: "Forms / Btn copy"');
    expect(w).not.toMatch(/rename-variant-set/);
    // same as duplicating, then renaming the new set
    const plain = planEdit(s.f, { pageId: s.p, ops: [{ op: 'duplicate', ids: s.set }] });
    const mid = roundTrip(s.f, plain);
    const id2 = plain.results[0]!.created[0]!;
    const renamed = roundTrip(mid, planRenameVariantSet(mid, id2, 'Forms/Btn copy'));
    const o2 = renamed.data.pagesIndex[s.p]!.objects as Record<string, Record<string, any>>;
    expect(o2[id2]!['name']).toBe(o[dupId]!['name']);
    expect(variantComponents(renamed, id2).map((c) => [c.name, c.path])).toEqual(
      comps.map((c) => [c.name, c.path]),
    );
    // a bare name resolves to the new set alone
    expect(
      resolveComponentRef(post, [], { component: 'Forms / Btn copy' }).component.variantId,
    ).toBe(dupId);
  });

  it('a duplicate of a set with count and an {index} name: one consistent set per copy', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'duplicate', ids: s.set, count: 2, name: '{name} {index}', dy: 200 }],
    });
    const post = roundTrip(s.f, plan);
    const made = plan.results[0]!.created;
    expect(made).toHaveLength(2);
    made.forEach((id, i) => {
      const o = post.data.pagesIndex[s.p]!.objects as Record<string, Record<string, any>>;
      expect(o[id]!['name']).toBe(`Btn ${i + 1}`);
      for (const c of variantComponents(post, id)) {
        expect(c.name).toBe(`Btn ${i + 1}`);
        expect(o[c.mainInstanceId]!['name']).toBe(`Btn ${i + 1}`);
      }
    });
    // a blank name is refused, nothing planned
    expect(
      fails(() =>
        planEdit(s.f, { pageId: s.p, ops: [{ op: 'duplicate', ids: s.set, name: ' / ' }] }),
      ),
    ).toMatch(/not a usable variant set name/);
  });

  it('a duplicate with a name of a board holding a set names the board only', () => {
    const s = scene();
    const moved = roundTrip(
      s.f,
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'reparent', ids: s.set, parent: s.host }] }),
    );
    const plan = planEdit(moved, {
      pageId: s.p,
      ops: [{ op: 'duplicate', ids: s.host, name: 'Host 2' }],
    });
    const post = roundTrip(moved, plan);
    const o = post.data.pagesIndex[s.p]!.objects as Record<string, Record<string, any>>;
    const host2 = plan.results[0]!.created[0]!;
    expect(o[host2]!['name']).toBe('Host 2');
    const set2 = (o[host2]!['shapes'] as Uuid[]).find((x) => o[x]!['isVariantContainer'])!;
    expect(o[set2]!['name']).toBe('Btn');
  });

  it('two sets of one name: the refusal lists each set once, with its id, size and place', () => {
    const s = scene();
    const plan = planEdit(s.f, { pageId: s.p, ops: [{ op: 'duplicate', ids: s.set }] });
    const post = roundTrip(s.f, plan);
    const dupId = /new set ([0-9a-f-]{36})/.exec(plan.warnings.join('\n'))![1]!;
    let msg = '';
    try {
      resolveComponentRef(post, [], { component: 'Btn', variant: 'Property 1=Primary' });
    } catch (e) {
      msg = (e as Error).message;
    }
    const o = post.data.pagesIndex[s.p]!.objects as Record<string, Record<string, any>>;
    const place = (id: string) => `${Math.round(o[id]!['x'])},${Math.round(o[id]!['y'])}`;
    expect(msg).toBe(
      `"Btn" is ambiguous: 2 matches: ` +
        `variant set "Btn" ${s.set} (2 variants at ${place(s.set)}); ` +
        `variant set "Btn" ${dupId} (2 variants at ${place(dupId)}). ` +
        'Pass one of these ids as the component (a set id takes the set, with its variant), ' +
        `or rename a set apart: components {op:"rename-variant-set", component:"${s.set}", name}`,
    );
    // the set id it offers resolves
    expect(resolveComponentRef(post, [], { component: dupId }).component.variantId).toBe(dupId);
  });

  it('a board holding a set duplicates the set with it; a variant alone is still refused', () => {
    const s = scene();
    const moved = roundTrip(
      s.f,
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'reparent', ids: s.set, parent: s.host }] }),
    );
    const post = roundTrip(
      moved,
      planEdit(moved, { pageId: s.p, ops: [{ op: 'duplicate', ids: s.host }] }),
    );
    const o = post.data.pagesIndex[s.p]!.objects as Record<string, Record<string, any>>;
    const sets = Object.values(o).filter((x) => x['isVariantContainer']);
    expect(sets).toHaveLength(2);
    for (const set of sets) expect(variantComponents(post, set['id'])).toHaveLength(2);
    const one = fails(() => planEdit(s.f, { pageId: s.p, ops: [{ op: 'duplicate', ids: s.a }] }));
    expect(one).toMatch(/variant of a set/);
    expect(one).toMatch(/op:"add-variant"/);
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
