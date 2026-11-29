/**
 * A board as a variant set (`planDefineVariantSet`, markup `data-variants`)
 * and the overlap warning of `planCombineAsVariants`.
 */
import { describe, expect, it } from 'vitest';
import { applyChanges } from '../apply/index.ts';
import { compareReplicas } from '../conformance/compare.ts';
import { simulate } from '../simulate.ts';
import { frame, makeFile, objectsOf, rect, seed } from '../testing/index.ts';
import type { ReplicaFile, Uuid, WritePlan } from '../types.ts';
import { planCombineAsVariants, planCreateComponent, planDefineVariantSet } from './index.ts';

type Rec = Record<string, any>;

function apply(file: ReplicaFile, plan: WritePlan): ReplicaFile {
  const sim = simulate(file, plan.changes);
  expect(sim.hazards).toEqual([]);
  const post = structuredClone(file);
  applyChanges(post, plan.changes);
  const back = structuredClone(post);
  applyChanges(back, plan.inverse);
  expect(compareReplicas(back, file)).toEqual([]);
  return post;
}

/** A flex row board "Buttons" holding two plain mains, Primary (left) and Ghost. */
function kit() {
  let file: ReplicaFile = makeFile();
  const pageId = (file as Rec)['pageId'] as Uuid;
  const set = frame({
    name: 'Buttons',
    x: 0,
    y: 0,
    width: 300,
    height: 80,
    layout: 'flex',
    layoutFlexDir: 'row',
  });
  const primary = frame({
    name: 'P',
    x: 20,
    y: 20,
    width: 120,
    height: 40,
    parentId: set.id,
    frameId: set.id,
  });
  const ghost = frame({
    name: 'G',
    x: 160,
    y: 20,
    width: 120,
    height: 40,
    parentId: set.id,
    frameId: set.id,
  });
  // flex: the last of `shapes` is the first item
  seed(file, pageId, [set, ghost, primary]);
  const comps: Record<string, Uuid> = {};
  for (const [k, s] of [
    ['primary', primary],
    ['ghost', ghost],
  ] as const) {
    const p = planCreateComponent(file, { pageId, shapeIds: [s.id], name: `tmp / ${k}` });
    file = apply(file, p);
    comps[k] = p.componentId;
  }
  return { file, pageId, set, primary, ghost, comps };
}

describe('planDefineVariantSet', () => {
  it('makes the board the set, in place, with the given values (what Penpot validates)', () => {
    const k = kit();
    const plan = planDefineVariantSet(k.file, {
      pageId: k.pageId,
      boardId: k.set.id,
      name: 'Controls/Button',
      variants: [
        { mainId: k.primary.id, properties: [{ name: 'Kind', value: 'Primary' }] },
        { mainId: k.ghost.id, properties: [{ name: 'Kind', value: 'Ghost' }] },
      ],
    });
    expect(plan.summary).toBe('Controls / Button: Kind=Primary|Ghost');
    expect(plan.warnings).toEqual([]);
    const post = apply(k.file, plan);
    const o = objectsOf(post, k.pageId);
    const board = o[k.set.id]!;
    expect(board).toMatchObject({
      isVariantContainer: true,
      name: 'Controls / Button',
      layout: 'flex',
      x: 0,
      width: 300,
    });
    for (const [main, comp, value] of [
      [k.primary.id, k.comps['primary']!, 'Primary'],
      [k.ghost.id, k.comps['ghost']!, 'Ghost'],
    ] as const) {
      expect(o[main]).toMatchObject({
        name: 'Controls / Button',
        variantId: k.set.id,
        variantName: value,
        hideInViewer: true,
      });
      expect((post.data.components as Rec)[comp]).toMatchObject({
        name: 'Button',
        path: 'Controls',
        variantId: k.set.id,
        variantProperties: [{ name: 'Kind', value }],
      });
    }
    expect(o[k.primary.id]!['x']).toBe(20);
  });

  it('aligns properties across variants, warns Penpot’s renames, refuses a non-variant child', () => {
    const k = kit();
    const plan = planDefineVariantSet(k.file, {
      pageId: k.pageId,
      boardId: k.set.id,
      name: 'Button',
      variants: [
        {
          mainId: k.primary.id,
          properties: [
            { name: 'Kind', value: 'Primary' },
            { name: 'Size', value: 'L' },
          ],
        },
        { mainId: k.ghost.id, properties: [{ name: 'Kind', value: 'Ghost, quiet' }] },
      ],
    });
    expect(plan.summary).toBe('Button: Kind=Primary|Ghost quiet, Size=L|""');
    expect(plan.warnings.join('\n')).toMatch(/"Ghost, quiet" stored as "Ghost quiet"/);

    seed(k.file, k.pageId, [
      rect({ name: 'Note', x: 0, y: 0, parentId: k.set.id, frameId: k.set.id }),
    ]);
    expect(() =>
      planDefineVariantSet(k.file, {
        pageId: k.pageId,
        boardId: k.set.id,
        name: 'Button',
        variants: [{ mainId: k.primary.id, properties: [{ name: 'Kind', value: 'A' }] }],
      }),
    ).toThrow(/"tmp \/ ghost" in variant set "Buttons" is not a variant/);
  });

  it('adds a main to an existing set: the new property reaches the old variants empty', () => {
    const k = kit();
    let file = apply(
      k.file,
      planDefineVariantSet(k.file, {
        pageId: k.pageId,
        boardId: k.set.id,
        name: 'Button',
        variants: [
          { mainId: k.primary.id, properties: [{ name: 'Kind', value: 'Primary' }] },
          { mainId: k.ghost.id, properties: [{ name: 'Kind', value: 'Ghost' }] },
        ],
      }),
    );
    const outline = frame({
      name: 'O',
      x: 300,
      y: 20,
      width: 120,
      height: 40,
      parentId: k.set.id,
      frameId: k.set.id,
    });
    seed(file, k.pageId, [outline]);
    const c = planCreateComponent(file, { pageId: k.pageId, shapeIds: [outline.id], name: 'x' });
    file = apply(file, c);
    const plan = planDefineVariantSet(file, {
      pageId: k.pageId,
      boardId: k.set.id,
      variants: [
        {
          mainId: outline.id,
          properties: [
            { name: 'Kind', value: 'Outline' },
            { name: 'Size', value: 'S' },
          ],
        },
      ],
    });
    expect(plan.summary).toBe('Button: Kind=Outline|Primary|Ghost, Size=S|""');
    const post = apply(file, plan);
    expect((post.data.components as Rec)[k.comps['ghost']!]['variantProperties']).toEqual([
      { name: 'Kind', value: 'Ghost' },
      { name: 'Size', value: '' },
    ]);
    expect(objectsOf(post, k.pageId)[outline.id]).toMatchObject({
      name: 'Button',
      variantName: 'Outline, S',
    });
    expect(plan.warnings).toEqual([
      'variant "Kind=Primary" of "Button" now reads Kind=Primary, Size="" (the set gained a property)',
      'variant "Kind=Ghost" of "Button" now reads Kind=Ghost, Size="" (the set gained a property)',
    ]);
  });

  it('a new variant duplicating an existing value is the one renamed, warned', () => {
    const k = kit();
    let file = apply(
      k.file,
      planDefineVariantSet(k.file, {
        pageId: k.pageId,
        boardId: k.set.id,
        name: 'Button',
        variants: [
          { mainId: k.primary.id, properties: [{ name: 'Kind', value: 'Primary' }] },
          { mainId: k.ghost.id, properties: [{ name: 'Kind', value: 'Ghost' }] },
        ],
      }),
    );
    const n = frame({
      name: 'N',
      x: 300,
      y: 20,
      width: 120,
      height: 40,
      parentId: k.set.id,
      frameId: k.set.id,
    });
    seed(file, k.pageId, [n]);
    const c = planCreateComponent(file, { pageId: k.pageId, shapeIds: [n.id], name: 'x' });
    file = apply(file, c);
    const plan = planDefineVariantSet(file, {
      pageId: k.pageId,
      boardId: k.set.id,
      variants: [{ mainId: n.id, properties: [{ name: 'Kind', value: 'Primary' }] }],
    });
    const post = apply(file, plan);
    const comps = post.data.components as Rec;
    expect(comps[k.comps['primary']!]['variantProperties']).toEqual([
      { name: 'Kind', value: 'Primary' },
    ]);
    expect(comps[c.componentId]['variantProperties']).toEqual([
      { name: 'Kind', value: 'Primary (1)' },
    ]);
    expect(plan.warnings).toEqual([
      '"Kind=Primary": value of Kind "Primary" stored as "Primary (1)" (made unique)',
    ]);
    expect(plan.variants.map((v) => v.properties)).toEqual([
      [{ name: 'Kind', value: 'Primary (1)' }],
    ]);
  });
});

describe('planCombineAsVariants', () => {
  it('warns about the layers the new set covers next to its mains', () => {
    let file: ReplicaFile = makeFile();
    const pageId = (file as Rec)['pageId'] as Uuid;
    const a = frame({ name: 'Chip / Tide', x: 0, y: 0, width: 80, height: 30 });
    const b2 = frame({ name: 'Chip / Warning', x: 200, y: 0, width: 80, height: 30 });
    const rule = rect({ name: 'Section rule', x: 0, y: 50, width: 400, height: 1 });
    const far = rect({ name: 'Far', x: 1000, y: 0, width: 10, height: 10 });
    seed(file, pageId, [a, b2, rule, far]);
    for (const s of [a, b2])
      file = apply(file, planCreateComponent(file, { pageId, shapeIds: [s.id] }));
    const plan = planCombineAsVariants(file, { pageId, mainIds: [a.id, b2.id] });
    expect(plan.warnings).toContainEqual(
      expect.stringMatching(
        /the new variant set "Chip" .*at -30,-30 340×90\) overlaps 1 layer next to them: "Section rule" .*\(310×1 px\)/,
      ),
    );
    expect(plan.warnings.join(' ')).not.toMatch(/"Far"/);
  });

  it('in a flex board the set is one more item: no overlap warning', () => {
    let file: ReplicaFile = makeFile();
    const pageId = (file as Rec)['pageId'] as Uuid;
    const row = frame({ name: 'Row', x: 0, y: 0, width: 400, height: 40, layout: 'flex' });
    const kid = (name: string, x: number) =>
      frame({ name, x, y: 0, width: 80, height: 30, parentId: row.id, frameId: row.id });
    const a = kid('Chip / Tide', 0);
    const note = kid('Note', 100);
    const b2 = kid('Chip / Warning', 200);
    seed(file, pageId, [row, b2, note, a]);
    for (const s of [a, b2])
      file = apply(file, planCreateComponent(file, { pageId, shapeIds: [s.id] }));
    const plan = planCombineAsVariants(file, { pageId, mainIds: [a.id, b2.id] });
    expect(plan.warnings.join(' ')).not.toMatch(/overlaps/);
  });
});
