/**
 * A patch that changes a main's `data-name` renames it as the editor does:
 * the component's path / name follow (a main named otherwise than its
 * component is refused by Penpot with HTTP 400 `referential-integrity`);
 * a variant set's new name goes to its mains and components; a variant main
 * alone is refused.
 */
import { describe, expect, it } from 'vitest';
import {
  applyChanges,
  planCombineAsVariants,
  planCreateComponent,
  planInstantiate,
  simulate,
  validateTree,
  type ReplicaFile,
  type Uuid,
  type WritePlan,
} from '@penpot-tools/penpot-edit';
import { frame, makeFile, seed } from '@penpot-tools/penpot-edit/testing';
import { MarkupError, planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects } from '../shapes.ts';
import { sameSizeText } from './helpers.ts';

type Rec = Record<string, any>;

function step(file: ReplicaFile, plan: WritePlan): ReplicaFile {
  const post = structuredClone(file);
  applyChanges(post, plan.changes);
  return post;
}

async function kit() {
  let file: ReplicaFile = makeFile();
  const pageId = file.data.pages[0]!;
  const btn = frame({ name: 'Buttons / Primary', x: 0, y: 0, width: 80, height: 30 });
  const a = frame({ name: 'Chip / On', x: 0, y: 100, width: 50, height: 20 });
  const b = frame({ name: 'Chip / Off', x: 100, y: 100, width: 50, height: 20 });
  seed(file, pageId, [btn, a, b]);
  const created = planCreateComponent(file, { pageId, shapeIds: [btn.id] });
  file = step(file, created);
  for (const id of [a.id, b.id])
    file = step(file, planCreateComponent(file, { pageId, shapeIds: [id] }));
  const comb = planCombineAsVariants(file, { pageId, mainIds: [a.id, b.id] });
  file = step(file, comb);
  const inst = planInstantiate(file, null, created.componentId, { pageId, x: 0, y: 300 });
  file = step(file, inst);
  const markup = await toEditableMarkup(file, [], { pageId });
  const plan = (m: string) =>
    planMarkupPatch({ file, pageId, target: 'page', markup: m, measureText: sameSizeText });
  return {
    file,
    pageId,
    markup,
    plan,
    main: btn.id,
    comp: created.componentId,
    copy: inst.copyId,
    a: a.id,
    b: b.id,
    set: comb.variantId,
  };
}

/** `data-name` of the element with `id` set to `name`. */
function renamed(markup: string, id: string, name: string): string {
  const tag = new RegExp(`<[a-z]+ data-id="${id}"[^>]*>`).exec(markup)![0];
  expect(tag).toMatch(/ data-name="[^"]*"/);
  return markup.replace(tag, tag.replace(/ data-name="[^"]*"/, ` data-name="${name}"`));
}

const comps = (f: ReplicaFile) => (f.data as Rec)['components'] as Record<string, Rec>;

async function refusal(p: Promise<unknown>): Promise<string> {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(MarkupError);
  return (err as Error).message;
}

describe('patch: renaming a component main', () => {
  it('data-name on a main renames its component with it', async () => {
    const k = await kit();
    const plan = await k.plan(renamed(k.markup, k.main, 'Buttons/Secondary'));
    expect(plan.changes.find((c) => c.type === 'mod-component')).toMatchObject({
      id: k.comp,
      name: 'Secondary',
      path: 'Buttons',
    });
    expect(plan.preconditions.some((p) => p.kind === 'component' && p.shapeId === k.comp)).toBe(
      true,
    );
    expect(plan.warnings.join('\n')).toMatch(/path form: "Buttons \/ Secondary"/);
    const post = simulate(k.file, plan.changes).post;
    expect(pageObjects(post, k.pageId)[k.main]!['name']).toBe('Buttons / Secondary');
    expect(comps(post)[k.comp]).toMatchObject({ name: 'Secondary', path: 'Buttons' });
    expect(validateTree(post, k.pageId)).toEqual([]);
  });

  it('a copy is renamed alone', async () => {
    const k = await kit();
    const plan = await k.plan(renamed(k.markup, k.copy, 'My button'));
    expect(plan.changes.some((c) => c.type === 'mod-component')).toBe(false);
    const post = simulate(k.file, plan.changes).post;
    expect(pageObjects(post, k.pageId)[k.copy]!['name']).toBe('My button');
  });

  it('a variant set renames its mains and components; a variant alone is refused', async () => {
    const k = await kit();
    const plan = await k.plan(renamed(k.markup, k.set, 'Tags / Chip'));
    const post = simulate(k.file, plan.changes).post;
    for (const id of [k.set, k.a, k.b] as Uuid[])
      expect(pageObjects(post, k.pageId)[id]!['name']).toBe('Tags / Chip');
    const setComps = Object.values(comps(post)).filter((c) => c['variantId'] === k.set);
    for (const c of setComps) expect(c).toMatchObject({ name: 'Chip', path: 'Tags' });
    expect(validateTree(post, k.pageId)).toEqual([]);
    // the set and its variants given the same new name: one rename
    const both = renamed(renamed(k.markup, k.set, 'Tags / Chip'), k.a, 'Tags / Chip');
    expect((await k.plan(both)).changes).toEqual(plan.changes);
    // the same name in another spelling (not path form) is the same rename
    const spelled = renamed(
      renamed(renamed(k.markup, k.set, 'Pills/Chip'), k.a, 'Pills/Chip'),
      k.b,
      'Pills / Chip',
    );
    const sp = simulate(k.file, (await k.plan(spelled)).changes).post;
    for (const id of [k.set, k.a, k.b] as Uuid[])
      expect(pageObjects(sp, k.pageId)[id]!['name']).toBe('Pills / Chip');
    expect(validateTree(sp, k.pageId)).toEqual([]);
    // a variant alone, its name in another spelling: nothing to write
    const a0 = String(pageObjects(k.file, k.pageId)[k.a]!['name']);
    expect(a0).toBe('Chip');
    expect((await k.plan(renamed(k.markup, k.a, ` ${a0.replace(/ \/ /g, '/')} `))).changes).toEqual(
      [],
    );
    const out = await refusal(k.plan(renamed(k.markup, k.a, 'Other')));
    expect(out).toMatch(/rename-variant-set/);
    const clash = await refusal(
      k.plan(renamed(renamed(k.markup, k.set, 'Tags / Chip'), k.a, 'Other')),
    );
    expect(clash).toMatch(/takes its set's name "Tags \/ Chip"/);
  });
});
