/**
 * Renaming a component main with `edit` (`rename`, `set` name) writes what
 * the editor's `end-rename-shape` writes: the main's name in path form and
 * the component's path / name with it. A mod-obj alone left the main named
 * otherwise than its component, which Penpot refuses with HTTP 400
 * `referential-integrity` (`invalid-main-instance-name`).
 */
import { describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { applyChanges } from '../apply/index.ts';
import {
  planCombineAsVariants,
  planCreateComponent,
  planInstantiate,
} from '../components/index.ts';
import { simulate, validateTree } from '../simulate.ts';
import type { ReplicaFile, Uuid, WritePlan } from '../types.ts';
import { PlanError } from './context.ts';
import { planEdit } from './plan.ts';
import { frame, makeFile, obj, roundTrip, seed } from './test-helpers.ts';

type Rec = Record<string, any>;

function step(file: ReplicaFile, plan: WritePlan): ReplicaFile {
  const post = structuredClone(file);
  applyChanges(post, plan.changes);
  return post;
}

/** A main ("Buttons / Primary") with a copy, and a variant set of two. */
function scene() {
  let f: ReplicaFile = makeFile();
  const p = f.data.pages[0]!;
  const btn = frame({ name: 'Buttons / Primary', x: 0, y: 0, width: 80, height: 30 });
  const a = frame({ name: 'Chip / On', x: 0, y: 100, width: 50, height: 20 });
  const b = frame({ name: 'Chip / Off', x: 100, y: 100, width: 50, height: 20 });
  seed(f, p, [btn, a, b]);
  const created = planCreateComponent(f, { pageId: p, shapeIds: [btn.id] });
  f = step(f, created);
  for (const id of [a.id, b.id]) f = step(f, planCreateComponent(f, { pageId: p, shapeIds: [id] }));
  const comb = planCombineAsVariants(f, { pageId: p, mainIds: [a.id, b.id] });
  f = step(f, comb);
  const inst = planInstantiate(f, null, created.componentId, { pageId: p, x: 0, y: 300 });
  f = step(f, inst);
  return {
    f,
    p,
    main: btn.id,
    comp: created.componentId,
    copy: inst.copyId,
    a: a.id,
    set: comb.variantId,
  };
}

const comps = (f: ReplicaFile) => (f.data as Rec)['components'] as Record<string, Rec>;

function fails(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(PlanError);
    return (e as Error).message;
  }
  throw new Error('expected a PlanError');
}

describe('renaming a component main with edit', () => {
  it('rename: the component path / name follow the main', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'rename', ids: s.main, name: 'Buttons / Secondary' }],
    });
    expect(plan.changes.map((c) => c.type)).toEqual(['mod-obj', 'mod-component']);
    expect(plan.changes[1]).toMatchObject({ id: s.comp, name: 'Secondary', path: 'Buttons' });
    // a concurrent change to the component is a conflict
    expect(plan.preconditions.some((p) => p.kind === 'component' && p.shapeId === s.comp)).toBe(
      true,
    );
    const post = roundTrip(s.f, plan);
    expect(obj(post, s.p, s.main).name).toBe('Buttons / Secondary');
    expect(comps(post)[s.comp]).toMatchObject({ name: 'Secondary', path: 'Buttons' });
    expect(validateTree(post, s.p)).toEqual([]);
  });

  it('set name: the name is stored in path form, without a path too', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'set', ids: s.main, props: { name: ' Forms/ Submit ' } }],
    });
    const post = roundTrip(s.f, plan);
    expect(obj(post, s.p, s.main).name).toBe('Forms / Submit');
    expect(comps(post)[s.comp]).toMatchObject({ name: 'Submit', path: 'Forms' });
    expect(plan.warnings.join('\n')).toMatch(/path form: "Forms \/ Submit"/);
    const plain = roundTrip(
      s.f,
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'rename', ids: s.main, name: 'Plain' }] }),
    );
    expect(comps(plain)[s.comp]).toMatchObject({ name: 'Plain', path: '' });
    expect(validateTree(plain, s.p)).toEqual([]);
  });

  it('a name with no usable path is refused', () => {
    const s = scene();
    expect(
      fails(() =>
        planEdit(s.f, { pageId: s.p, ops: [{ op: 'rename', ids: s.main, name: 'Buttons /' }] }),
      ),
    ).toMatch(/not a usable component name/);
  });

  it('a copy is renamed alone (its name is an override)', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'rename', ids: s.copy, name: 'My button' }],
    });
    expect(plan.changes.map((c) => c.type)).toEqual(['mod-obj']);
    const post = roundTrip(s.f, plan);
    expect(obj(post, s.p, s.copy).name).toBe('My button');
    expect(comps(post)[s.comp]).toMatchObject({ name: 'Primary', path: 'Buttons' });
  });

  it('a variant main is refused, pointing at the set rename and its values', () => {
    const s = scene();
    const out = fails(() =>
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'rename', ids: s.a, name: 'Other' }] }),
    );
    expect(out).toMatch(/rename-variant-set/);
    expect(out).toMatch(/set-variant-property/);
  });

  it('a variant set container renames the whole set, as the editor does', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'rename', ids: s.set, name: 'Tags/Chip' }],
    });
    const post = roundTrip(s.f, plan);
    const set = obj(post, s.p, s.set);
    expect(set.name).toBe('Tags / Chip');
    for (const id of set.shapes as Uuid[]) expect(obj(post, s.p, id).name).toBe('Tags / Chip');
    const setComps = Object.values(comps(post)).filter((c) => c['variantId'] === s.set);
    expect(setComps).toHaveLength(2);
    for (const c of setComps) expect(c).toMatchObject({ name: 'Chip', path: 'Tags' });
    expect(validateTree(post, s.p)).toEqual([]);
  });

  it('the same name again writes nothing', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'rename', ids: s.main, name: 'Buttons / Primary' }],
    });
    expect(plan.changes).toEqual([]);
  });
});

describe('validateTree: main names', () => {
  it('a main renamed without its component breaks the tree (what Penpot refused with HTTP 400)', () => {
    const s = scene();
    const bare = [
      {
        type: 'mod-obj',
        pageId: s.p,
        id: s.main,
        operations: [{ type: 'set', attr: 'name', val: 'Plain' }],
      },
    ] as unknown as Change[];
    expect(simulate(s.f, bare).structure).toEqual([
      `main ${s.main}: its name "Plain" is not its component's "Buttons / Primary" (rename the component with it)`,
    ]);
    // a variant main alone, and a set name not in path form
    const variant = [
      {
        type: 'mod-obj',
        pageId: s.p,
        id: s.a,
        operations: [{ type: 'set', attr: 'name', val: 'Other' }],
      },
      {
        type: 'mod-obj',
        pageId: s.p,
        id: s.set,
        operations: [{ type: 'set', attr: 'name', val: 'Tags/Chip' }],
      },
    ] as unknown as Change[];
    expect(simulate(s.f, variant).structure.join('\n')).toMatch(/variant set .* not in path form/);
    expect(simulate(s.f, variant.slice(0, 1)).structure.join('\n')).toMatch(
      /variant main .* must carry the set's name/,
    );
  });

  it('a file already damaged elsewhere does not block unrelated edits', () => {
    const s = scene();
    obj(s.f, s.p, s.main).name = 'Stale';
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'move', ids: s.copy, dx: 10 }],
    });
    expect(simulate(s.f, plan.changes).structure).toEqual([]);
  });
});
