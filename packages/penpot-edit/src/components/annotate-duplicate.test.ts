/**
 * Component annotation (Penpot `update-component-annotation`) and
 * "Duplicate" as a new component (Penpot `generate-duplicate-component`).
 */
import { describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { applyChanges } from '../apply/index.ts';
import { invertChanges } from '../inverse.ts';
import { frame, makeFile, objectsOf as rawObjects, rect, seed } from '../testing/index.ts';
import type { ReplicaFile, Uuid } from '../types.ts';
import {
  componentsOf,
  planAnnotateComponent,
  planCreateComponent,
  planDuplicateComponent,
  planInstantiate,
  planAddVariant,
  planCombineAsVariants,
} from './index.ts';

type Rec = Record<string, any>;
const objectsOf = (f: ReplicaFile, pageId: Uuid) => rawObjects(f, pageId) as Record<string, Rec>;
const step = (f: ReplicaFile, p: { changes: Change[] }) => {
  const out = structuredClone(f);
  applyChanges(out, p.changes);
  return out;
};

function kit() {
  let file: ReplicaFile = makeFile();
  const pageId = file.data.pages[0]!;
  const card = frame({ name: 'Card', x: 10, y: 20, width: 200, height: 100 });
  const bg = rect({ name: 'Bg', parentId: card.id, frameId: card.id, width: 200, height: 100 });
  const icon = rect({ name: 'Icon', x: 600, width: 20, height: 20 });
  seed(file, pageId, [card, bg, icon]);
  const ic = planCreateComponent(file, { pageId, shapeIds: [icon.id], name: 'Icon' });
  file = step(file, ic);
  file = step(
    file,
    planInstantiate(file, null, ic.componentId, { pageId, parentId: card.id, x: 20, y: 20 }),
  );
  const c = planCreateComponent(file, { pageId, shapeIds: [card.id], name: 'UI / Card' });
  file = step(file, c);
  return { file, pageId, card: c.componentId, mainId: c.mainId, icon: ic.componentId };
}

describe('annotate', () => {
  it('creates, edits and removes the annotation; each one undoes exactly', () => {
    const k = kit();
    const comp = (f: ReplicaFile) => componentsOf(f)[k.card]!;
    const a = planAnnotateComponent(k.file, k.card, 'Use on light surfaces');
    const f1 = step(k.file, a);
    expect(comp(f1).annotation).toBe('Use on light surfaces');
    expect(comp(f1).name).toBe('Card');
    expect(comp(f1).path).toBe('UI');
    expect(a.warnings.join('\n')).toMatch(
      /annotation of component "UI \/ Card": \(none\) → "Use on light surfaces"/,
    );
    const f2 = step(f1, planAnnotateComponent(f1, k.card, 'Light only'));
    expect(comp(f2).annotation).toBe('Light only');
    const del = planAnnotateComponent(f2, k.card, null);
    const f3 = step(f2, del);
    expect(comp(f3).annotation).toBeUndefined();
    const back = step(f3, { changes: del.inverse });
    expect(comp(back).annotation).toBe('Light only');
  });

  it('a blank text removes it; the same text is a no-op; a long one is warned', () => {
    const k = kit();
    const f1 = step(k.file, planAnnotateComponent(k.file, k.card, 'x'));
    const blank = planAnnotateComponent(f1, k.card, '   ');
    expect(componentsOf(step(f1, blank))[k.card]!.annotation).toBeUndefined();
    expect(blank.warnings.join('\n')).toMatch(/an empty annotation removes it/);
    expect(planAnnotateComponent(f1, k.card, 'x').changes).toEqual([]);
    const long = planAnnotateComponent(k.file, k.card, 'a'.repeat(301));
    expect(long.warnings.join('\n')).toMatch(
      /301 characters; stored whole, but the editor's field holds 300/,
    );
  });

  it('refuses a component this file does not have', () => {
    const k = kit();
    expect(() => planAnnotateComponent(k.file, 'nope' as Uuid, 'x')).toThrow(
      /not found in this file/,
    );
  });
});

describe('duplicate', () => {
  it('a new component: cloned main to the right, same name and annotation, nested copy kept', () => {
    const k = kit();
    const annotated = step(k.file, planAnnotateComponent(k.file, k.card, 'note'));
    const p = planDuplicateComponent(annotated, k.card);
    const post = step(annotated, p);
    const comps = componentsOf(post);
    const dup = comps[p.componentId]!;
    expect(dup).toMatchObject({
      name: 'Card',
      path: 'UI',
      annotation: 'note',
      mainInstanceId: p.mainId,
    });
    const o = objectsOf(post, k.pageId);
    const orig = o[k.mainId]!;
    const main = o[p.mainId]!;
    expect(main).toMatchObject({
      mainInstance: true,
      componentId: p.componentId,
      parentId: orig['parentId'],
    });
    expect(main['x']).toBe(orig['x'] + orig['width'] + 50);
    expect(main['shapes']).toHaveLength(orig['shapes'].length);
    // the nested Icon copy is still a copy of Icon
    const kids = main['shapes'].map((id: string) => o[id]!);
    const iconCopy = kids.find((s: Rec) => s['componentId'] === k.icon)!;
    expect(iconCopy['mainInstance']).toBeUndefined();
    expect(iconCopy['shapeRef']).toBeDefined();
    // the original is untouched; the inverse removes the duplicate
    expect(comps[k.card]!.mainInstanceId).toBe(k.mainId);
    const back = step(post, { changes: invertChanges(annotated, p.changes) });
    expect(componentsOf(back)[p.componentId]).toBeUndefined();
    expect(objectsOf(back, k.pageId)[p.mainId]).toBeUndefined();
    expect(p.warnings.join('\n')).toMatch(/named "UI \/ Card" like the original/);
  });

  it('with a name, the duplicate and its main take it', () => {
    const k = kit();
    const p = planDuplicateComponent(k.file, k.card, { name: 'UI / Card dark' });
    const post = step(k.file, p);
    expect(componentsOf(post)[p.componentId]).toMatchObject({ name: 'Card dark', path: 'UI' });
    expect(objectsOf(post, k.pageId)[p.mainId]!['name']).toBe('UI / Card dark');
  });
});

describe('add-variant keeps the annotation (Penpot generate-duplicate-component)', () => {
  it('the new variant has the duplicated variant annotation', () => {
    let f: ReplicaFile = makeFile();
    const p = f.data.pages[0]!;
    const a = frame({ name: 'A', x: 0, width: 80, height: 30 });
    const b = frame({ name: 'B', x: 200, width: 80, height: 30 });
    seed(f, p, [a, b]);
    const ca = planCreateComponent(f, { pageId: p, shapeIds: [a.id], name: 'Primary' });
    f = step(f, ca);
    const cb = planCreateComponent(f, { pageId: p, shapeIds: [b.id], name: 'Secondary' });
    f = step(f, cb);
    f = step(f, planCombineAsVariants(f, { pageId: p, mainIds: [ca.mainId, cb.mainId] }));
    f = step(f, planAnnotateComponent(f, ca.componentId, 'Main action'));
    const add = planAddVariant(f, ca.componentId);
    const post = step(f, add);
    expect(componentsOf(post)[add.componentId]!.annotation).toBe('Main action');
  });
});
