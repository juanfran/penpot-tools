/**
 * Component overrides on a file of Penpot 2.21 (`isPenpot221File`): what each
 * operation writes, checked after every step with the rules 2.21 validates a
 * file by (`testing/overrides-221.ts`). The rest of the suites run the same
 * operations on files of 2.19 / 2.20.
 */
import { describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { applyChanges } from '../apply/index.ts';
import { compareReplicas } from '../conformance/compare.ts';
import { planEdit } from '../ops/plan.ts';
import { text } from '../ops/test-helpers.ts';
import { frame, makeFile, objectsOf, rect, seed } from '../testing/index.ts';
import { as221, overrideProblems221 } from '../testing/overrides-221.ts';
import type { ReplicaFile, Uuid, WritePlan } from '../types.ts';
import {
  planCombineAsVariants,
  planCreateComponent,
  planDetach,
  planInstantiate,
  planOverride,
  planResetOverrides,
  planSwap,
  planSwitchVariant,
} from './index.ts';
import { planUpdateMain, syncPlan } from './sync.ts';
import { barePlan } from '../testing/fixtures.ts';

type Rec = Record<string, any>;

/** Applies `plan` with the sync of the copies, checks the result and its undo. */
function step(file: ReplicaFile, plan: WritePlan): ReplicaFile {
  const full = syncPlan(file, plan);
  const post = structuredClone(file);
  applyChanges(post, full.changes);
  expect(overrideProblems221(post)).toEqual([]);
  const back = structuredClone(post);
  applyChanges(back, full.inverse);
  expect(compareReplicas(back, file)).toEqual([]);
  return post;
}

const EMPTY: WritePlan = barePlan([]);
const paint = (c: string) => [{ fillColor: c, fillOpacity: 1 }];

/** Btn, Icon and Star components; Card (Bg, Btn); Panel (Card); a copy of each of the last two. */
function kit() {
  let file: ReplicaFile = as221(makeFile());
  const pageId = file.data.pages[0]!;
  const comp: Record<string, Uuid> = {};
  const main: Record<string, Uuid> = {};
  const create = (name: string, id: Uuid) => {
    const p = planCreateComponent(file, { pageId, shapeIds: [id], name });
    file = step(file, p);
    comp[name] = p.componentId;
    main[name] = p.mainId;
  };
  const place = (name: string, x: number, y: number, parentId?: Uuid) => {
    const p = planInstantiate(file, null, comp[name]!, {
      pageId,
      x,
      y,
      ...(parentId ? { parentId } : {}),
    });
    file = step(file, p);
    return p.copyId;
  };
  ['Btn', 'Icon', 'Star'].forEach((name, i) => {
    const board = frame({ name, x: i * 100, y: 0, width: 30, height: 30 });
    const dot = rect({
      name: 'Dot',
      x: i * 100 + 5,
      y: 5,
      width: 20,
      height: 20,
      parentId: board.id,
      frameId: board.id,
    });
    seed(file, pageId, [board, dot]);
    create(name, board.id);
  });
  const card = frame({ name: 'Card', x: 0, y: 200, width: 200, height: 100 });
  seed(file, pageId, [card]);
  const mainBtn = place('Btn', 10, 210, card.id);
  create('Card', card.id);
  const panel = frame({ name: 'Panel', x: 0, y: 400, width: 300, height: 200 });
  seed(file, pageId, [panel]);
  const mainCard = place('Card', 10, 410, panel.id);
  create('Panel', panel.id);
  const cardCopy = place('Card', 600, 200);
  const panelCopy = place('Panel', 600, 400);
  return { file, pageId, comp, main, mainBtn, mainCard, cardCopy, panelCopy };
}

const mainOf = (f: ReplicaFile, comp: Uuid): Uuid =>
  (f.data as unknown as { components: Record<string, Rec> }).components[comp]!['mainInstanceId'];

type Kit = ReturnType<typeof kit>;
const all = (k: Kit, f: ReplicaFile) => objectsOf(f, k.pageId) as unknown as Record<string, Rec>;
const kids = (k: Kit, f: ReplicaFile, id: Uuid): Rec[] =>
  (all(k, f)[id]!['shapes'] as Uuid[]).map((c) => all(k, f)[c]!);
/** The only nested copy under `id`. */
const nested = (k: Kit, f: ReplicaFile, id: Uuid): Rec => kids(k, f, id)[0]!;
const setAll = (k: Kit, f: ReplicaFile, id: Uuid, props: Rec): WritePlan =>
  planEdit(f, { pageId: k.pageId, ops: [{ op: 'set', ids: id, props }] }) as WritePlan;
const set = (k: Kit, f: ReplicaFile, id: Uuid, attr: string, val: unknown): WritePlan => {
  const p = planEdit(f, {
    pageId: k.pageId,
    ops: [{ op: 'set', ids: id, props: { [attr]: val } }],
  });
  return p as WritePlan;
};

describe('2.21 format: swaps', () => {
  it('in a copy: swap-group, shapeRef the position; its layers copy their own component', () => {
    const k = kit();
    const btn = nested(k, k.file, k.cardCopy);
    const f = step(k.file, planSwap(k.file, [], btn['id'], k.comp['Icon']!));
    const icon = nested(k, f, k.cardCopy);
    expect(icon).toMatchObject({
      id: btn['id'],
      componentId: k.comp['Icon'],
      shapeRef: k.mainBtn,
      touched: ['swap-group'],
    });
    expect(nested(k, f, icon['id'])['shapeRef']).toBe(nested(k, f, k.main['Icon']!)['id']);
    // a second swap keeps the position; back to its component it is no swap
    const star = step(f, planSwap(f, [], icon['id'], k.comp['Star']!));
    expect(nested(k, star, k.cardCopy)).toMatchObject({
      shapeRef: k.mainBtn,
      touched: ['swap-group'],
    });
    const back = step(star, planSwap(star, [], icon['id'], k.comp['Btn']!));
    const again = nested(k, back, k.cardCopy);
    expect(again['touched']).toBeUndefined();
    expect(again['shapeRef']).toBe(k.mainBtn);
    expect(nested(k, back, again['id'])['shapeRef']).toBe(nested(k, back, k.mainBtn)['id']);
  });

  it('takes the constraints of its position, in the swap and in each sync', () => {
    const k = kit();
    const own = nested(k, k.file, k.cardCopy)['id'];
    const constraints = (f: ReplicaFile) => {
      const s = all(k, f)[own]!;
      return [s['constraintsH'], s['constraintsV'], !!s['fixedScroll']];
    };
    const pin = { constraintsH: 'right', constraintsV: 'bottom', fixedScroll: true };
    let f = step(k.file, setAll(k, k.file, k.mainBtn, pin));
    f = step(f, planSwap(f, [], own, k.comp['Icon']!));
    expect(constraints(f)).toEqual(['right', 'bottom', true]);
    f = step(f, set(k, f, k.mainBtn, 'constraintsH', 'center'));
    expect(constraints(f)).toEqual(['center', 'bottom', true]);
    // the sync from its own component leaves them
    f = step(f, set(k, f, k.main['Icon']!, 'constraintsH', 'scale'));
    expect(constraints(f)).toEqual(['center', 'bottom', true]);
    // its own stay
    f = step(f, set(k, f, own, 'constraintsH', 'left'));
    f = step(f, set(k, f, k.mainBtn, 'constraintsV', 'top'));
    expect(constraints(f)).toEqual(['left', 'bottom', true]);
    f = step(f, planSwap(f, [], own, k.comp['Star']!));
    expect(constraints(f)).toEqual(['left', 'bottom', true]);
    expect(all(k, f)[own]!['touched']).toContain('constraints-group');
  });

  it('in a main: a plain copy; plain copies follow, swapped ones stay', () => {
    const k = kit();
    const own = nested(k, k.file, k.cardCopy)['id'];
    let f = step(k.file, planSwap(k.file, [], own, k.comp['Star']!));
    const plan = planSwap(f, [], k.mainBtn, k.comp['Icon']!);
    f = step(f, plan);
    expect(all(k, f)[k.mainBtn]).toMatchObject({
      componentId: k.comp['Icon'],
      shapeRef: k.main['Icon'],
    });
    expect(all(k, f)[k.mainBtn]!['touched']).toBeUndefined();
    expect(nested(k, f, k.cardCopy)).toMatchObject({
      id: own,
      componentId: k.comp['Star'],
      touched: ['swap-group'],
    });
    const deep = nested(k, f, nested(k, f, k.panelCopy)['id']);
    expect(deep['componentId']).toBe(k.comp['Icon']);
    expect(deep['touched']).toBeUndefined();
  });

  it('in a copy inside a main: its copies show it with no swap of their own', () => {
    const k = kit();
    const inner = nested(k, k.file, k.mainCard)['id'];
    const f = step(k.file, planSwap(k.file, [], inner, k.comp['Icon']!));
    expect(all(k, f)[inner]).toMatchObject({ shapeRef: k.mainBtn, touched: ['swap-group'] });
    const shown = nested(k, f, nested(k, f, k.panelCopy)['id']);
    expect(shown).toMatchObject({ componentId: k.comp['Icon'], shapeRef: inner });
    expect(shown['touched']).toBeUndefined();
  });

  it('a swapped copy follows its own component, not its position', () => {
    const k = kit();
    const own = nested(k, k.file, k.cardCopy)['id'];
    let f = step(k.file, planSwap(k.file, [], own, k.comp['Icon']!));
    f = step(f, set(k, f, nested(k, f, k.main['Icon']!)['id'], 'fills', paint('#ff0000')));
    expect(nested(k, f, own)['fills']).toEqual(paint('#ff0000'));
    f = step(f, set(k, f, nested(k, f, k.main['Btn']!)['id'], 'fills', paint('#00ff00')));
    expect(nested(k, f, own)['fills']).toEqual(paint('#ff0000'));
    // the position's main changes: the swap stays
    f = step(f, set(k, f, k.main['Card']!, 'fills', paint('#0000ff')));
    expect(all(k, f)[own]).toMatchObject({ componentId: k.comp['Icon'], touched: ['swap-group'] });
  });

  it('reset takes the position’s component back, its id kept, the outer copy’s overrides too', () => {
    const k = kit();
    const own = nested(k, k.file, k.cardCopy)['id'];
    let f = step(k.file, planOverride(k.file, k.cardCopy, { fills: paint('#123456') }));
    f = step(f, planSwap(f, [], own, k.comp['Icon']!));
    f = step(f, planResetOverrides(f, [], own));
    const btn = nested(k, f, k.cardCopy);
    expect(btn).toMatchObject({ id: own, componentId: k.comp['Btn'], shapeRef: k.mainBtn });
    expect(btn['touched']).toBeUndefined();
    expect(nested(k, f, own)['shapeRef']).toBe(nested(k, f, k.mainBtn)['id']);
    expect(all(k, f)[k.cardCopy]!['touched']).toEqual(['fill-group']);
  });

  it('detach leaves a swapped copy as a copy of its own component', () => {
    const k = kit();
    const own = nested(k, k.file, k.cardCopy)['id'];
    let f = step(k.file, planSwap(k.file, [], own, k.comp['Icon']!));
    f = step(f, planDetach(f, [], k.cardCopy));
    expect(all(k, f)[own]).toMatchObject({ componentRoot: true, shapeRef: k.main['Icon'] });
    expect(all(k, f)[own]!['touched'] ?? []).toEqual([]);
    // a swap made in the main one level up becomes the copy's own
    const inner = nested(k, f, k.mainCard)['id'];
    f = step(f, planSwap(f, [], inner, k.comp['Star']!));
    const card = nested(k, f, k.panelCopy)['id'];
    f = step(f, planDetach(f, [], k.panelCopy));
    expect(nested(k, f, card)).toMatchObject({
      componentId: k.comp['Star'],
      shapeRef: k.mainBtn,
      touched: ['swap-group'],
    });
  });

  it('update-main: the main takes the swap in the same id, other copies keep theirs', () => {
    const k = kit();
    const own = nested(k, k.file, k.cardCopy)['id'];
    const other = nested(k, k.file, k.mainCard)['id'];
    let f = step(k.file, planSwap(k.file, [], own, k.comp['Icon']!));
    f = step(f, planSwap(f, [], other, k.comp['Star']!));
    f = step(f, planUpdateMain(f, k.cardCopy));
    expect(nested(k, f, k.main['Card']!)).toMatchObject({
      id: k.mainBtn,
      componentId: k.comp['Icon'],
      shapeRef: k.main['Icon'],
    });
    expect(all(k, f)[own]).toMatchObject({ componentId: k.comp['Icon'], shapeRef: k.mainBtn });
    expect(all(k, f)[own]!['touched']).toBeUndefined();
    expect(all(k, f)[other]).toMatchObject({
      componentId: k.comp['Star'],
      touched: ['swap-group'],
    });
  });

  it('a swapped copy copied to another page is a plain copy of its component', () => {
    const k = kit();
    const own = nested(k, k.file, k.cardCopy)['id'];
    const page2 = '11111111-1111-4111-8111-111111111111' as Uuid;
    let f = step(k.file, planSwap(k.file, [], own, k.comp['Icon']!));
    applyChanges(f, [{ type: 'add-page', id: page2, name: 'Second' } as Change]);
    const p = planEdit(f, {
      pageId: k.pageId,
      ops: [{ op: 'copy-to-page', ids: own, page: page2 }],
    }) as WritePlan;
    f = step(f, p);
    const head = Object.values(objectsOf(f, page2)).find((s) => s.componentId)!;
    expect(head).toMatchObject({ componentRoot: true, shapeRef: k.main['Icon'] });
    expect(head['touched']).toBeUndefined();
  });

  it('a file of an older Penpot still gets slots', () => {
    const k = kit();
    const old = { ...k.file, migrations: ['0044-other'] };
    const btn = nested(k, k.file, k.cardCopy);
    const plan = planSwap(old, [], btn['id'], k.comp['Icon']!);
    const post = structuredClone(old) as ReplicaFile;
    applyChanges(post, plan.changes);
    expect(nested(k, post, k.cardCopy)).toMatchObject({
      shapeRef: k.main['Icon'],
      touched: [`swap-slot-${k.mainBtn}`],
    });
  });
});

/** A variant set Tag (S, L: letters `S`/`L`, L in 20 px when `sizes`), each with a nested Btn; a copy of S. */
function variants(opts: { label?: [string, string]; sizes?: boolean } = {}) {
  let file: ReplicaFile = as221(makeFile());
  const pageId = file.data.pages[0]!;
  const comps: Record<string, Uuid> = {};
  const create = (name: string, id: Uuid) => {
    const p = planCreateComponent(file, { pageId, shapeIds: [id], name });
    file = step(file, p);
    comps[name] = p.componentId;
  };
  for (const [i, name] of ['Btn', 'Icon'].entries()) {
    const board = frame({ name, x: i * 100, y: 0, width: 20, height: 20 });
    seed(file, pageId, [board]);
    create(name, board.id);
  }
  const slots: Uuid[] = [];
  const [s, l] = opts.label ?? ['Tag', 'Tag'];
  for (const [i, name] of ['Tag / S', 'Tag / L'].entries()) {
    const board = frame({ name, x: i * 300, y: 100, width: 200, height: 60 });
    const label = text({
      name: 'Label',
      text: i ? l : s,
      x: i * 300 + 10,
      y: 110,
      width: 80,
      height: 20,
      parentId: board.id,
      frameId: board.id,
    }) as unknown as Rec;
    if (i && opts.sizes) label['content'].children[0].children[0].children[0].fontSize = '20';
    seed(file, pageId, [board, label as never]);
    const p = planInstantiate(file, null, comps['Btn']!, {
      pageId,
      parentId: board.id,
      x: i * 300 + 100,
      y: 110,
    });
    file = step(file, p);
    slots.push(p.copyId);
    create(name, board.id);
  }
  file = step(
    file,
    planCombineAsVariants(file, {
      pageId,
      mainIds: [comps['Tag / S']!, comps['Tag / L']!].map((c) => mainOf(file, c)),
    }),
  );
  const inst = planInstantiate(file, null, comps['Tag / S']!, { pageId, x: 0, y: 400 });
  file = step(file, inst);
  const layer = (f: ReplicaFile, name: string) =>
    (objectsOf(f, pageId)[inst.copyId]!['shapes'] as Uuid[])
      .map((id) => objectsOf(f, pageId)[id] as unknown as Rec)
      .find((x) => (name === 'Label' ? x['type'] === 'text' : x['componentId']))!;
  const run = (f: ReplicaFile) => layer(f, 'Label')['content'].children[0].children[0].children[0];
  const toL = (f: ReplicaFile) =>
    planSwitchVariant(f, [], inst.copyId, { property: 'Property 1', value: 'L' }) as WritePlan;
  return { file, pageId, copyId: inst.copyId, comps, slots, layer, run, toL };
}

describe('2.21 format: update-main', () => {
  it('of a renamed copy of a variant keeps the names of both', () => {
    const v = variants();
    const main = mainOf(v.file, v.comps['Tag / S']!);
    const at = (f: ReplicaFile, id: Uuid) => objectsOf(f, v.pageId)[id] as unknown as Rec;
    const name = at(v.file, main)['name'];
    let f = step(v.file, planOverride(v.file, v.copyId, { name: 'Mine', fills: paint('#123456') }));
    const plan = planUpdateMain(f, v.copyId);
    expect(plan.warnings.join('\n')).toMatch(/its name "Mine".*the copy keeps it/);
    f = step(f, plan);
    expect(at(f, main)).toMatchObject({ name, fills: paint('#123456') });
    expect(at(f, v.copyId)).toMatchObject({ name: 'Mine', touched: ['name-group'] });
  });

  it('a layout the copy adds goes up first, what its children set on it in the next one', () => {
    const k = kit();
    const child = nested(k, k.file, k.cardCopy)['id'];
    let f = step(k.file, setAll(k, k.file, k.cardCopy, { layout: 'flex' }));
    const margin = { m1: 3, m2: 3, m3: 3, m4: 3 };
    f = step(f, setAll(k, f, child, { layoutItemMargin: margin }));
    const own = all(k, f)[child]!['touched'];
    f = step(f, planUpdateMain(f, k.cardCopy));
    expect(all(k, f)[k.main['Card']!]!['layout']).toBe('flex');
    expect(all(k, f)[k.mainBtn]!['layoutItemMargin'] ?? null).toBeNull();
    expect(all(k, f)[child]).toMatchObject({ layoutItemMargin: margin, touched: own });
    f = step(f, planUpdateMain(f, k.cardCopy));
    expect(all(k, f)[k.mainBtn]!['layoutItemMargin']).toEqual(margin);
  });

  it('a reset drops the glyphs of the text it takes back', () => {
    const v = variants();
    let f = v.file;
    const id = v.layer(f, 'Label')['id'];
    f = step(
      f,
      planEdit(f, {
        pageId: v.pageId,
        ops: [{ op: 'set', ids: id, props: { text: 'Other' } }],
      }) as WritePlan,
    );
    const main = objectsOf(f, v.pageId)[v.layer(f, 'Label')['shapeRef']] as unknown as Rec;
    delete main['positionData'];
    v.layer(f, 'Label')['positionData'] = [{ x: 0, y: 0, width: 1, height: 1, text: 'Other' }];
    f = step(f, planResetOverrides(f, [], v.copyId));
    expect(v.run(f).text).toBe('Tag');
    expect(v.layer(f, 'Label')['positionData'] ?? null).toBeNull();
  });
});

describe('2.21 format: variant switch', () => {
  it('a swapped child takes the place of the new variant’s one', () => {
    const v = variants();
    const own = v.layer(v.file, 'Btn')['id'];
    let f = step(v.file, planSwap(v.file, [], own, v.comps['Icon']!));
    f = step(f, v.toL(f));
    expect(v.layer(f, 'Btn')).toMatchObject({
      id: own,
      componentId: v.comps['Icon'],
      shapeRef: v.slots[1],
      touched: ['swap-group'],
    });
  });

  it('a style override goes along, the rest is the new variant’s', () => {
    const v = variants({ label: ['Small', 'Large'], sizes: true });
    const label = v.layer(v.file, 'Label')['id'];
    let f = step(v.file, planOverride(v.file, label, { fills: paint('#ff0000') }));
    expect(v.layer(f, 'Label')['touched']).toEqual(['text-content-fills', 'content-group']);
    f = step(f, v.toL(f));
    expect(v.run(f)).toMatchObject({ text: 'Large', fontSize: '20', fills: paint('#ff0000') });
    expect([...v.layer(f, 'Label')['touched']].sort()).toEqual([
      'content-group',
      'text-content-fills',
    ]);
  });

  it('a flip is not carried, and said', () => {
    const v = variants();
    const label = v.layer(v.file, 'Label')['id'];
    const flip = planEdit(v.file, {
      pageId: v.file.data.pages[0]!,
      ops: [{ op: 'flip', ids: label, axis: 'horizontal' }],
    }) as WritePlan;
    const plan = v.toL(step(v.file, flip));
    expect(plan.warnings.join('\n')).toMatch(/flipX \(a swap carries no flip\)/);
  });

  it('the copy’s letters stay in the new variant’s style; a style the variants differ in is said', () => {
    const v = variants({ label: ['Small', 'Large'], sizes: true });
    const label = v.layer(v.file, 'Label')['id'];
    let f = step(v.file, planOverride(v.file, label, { text: 'Mine', fontSize: 30 }));
    const plan = v.toL(f);
    expect(plan.warnings.join('\n')).toMatch(/not kept in .*text styles/);
    f = step(f, plan);
    expect(v.run(f)).toMatchObject({ text: 'Mine', fontSize: '20' });
    expect([...v.layer(f, 'Label')['touched']].sort()).toEqual([
      'content-group',
      'text-content-text',
    ]);
  });
});

describe('2.21 format: what an edit overrides', () => {
  function copyOf(shape: Rec) {
    let file: ReplicaFile = as221(makeFile());
    const pageId = file.data.pages[0]!;
    const board = frame({ name: 'Main', x: 0, y: 0, width: 200, height: 100 });
    seed(file, pageId, [board, { ...shape, parentId: board.id, frameId: board.id } as never]);
    const c = planCreateComponent(file, { pageId, shapeIds: [board.id] });
    file = step(file, c);
    const i = planInstantiate(file, null, c.componentId, { pageId, x: 400, y: 0 });
    file = step(file, i);
    const id = (objectsOf(file, pageId)[i.copyId]!['shapes'] as Uuid[])[0]!;
    const main = shape['id'] as Uuid;
    const at = (f: ReplicaFile, x: Uuid = id) => objectsOf(f, pageId)[x] as unknown as Rec;
    const edit = (f: ReplicaFile, ops: Rec[]) =>
      planEdit(f, { pageId, ops: ops as never }) as WritePlan;
    return { file, id, main, at, edit };
  }

  it('a flip is its own group; a resize overrides no flip', () => {
    const c = copyOf(rect({ name: 'R', x: 10, y: 10, width: 40, height: 20 }));
    const flip = step(c.file, c.edit(c.file, [{ op: 'flip', ids: c.id, axis: 'horizontal' }]));
    expect(c.at(flip)).toMatchObject({ flipX: true, touched: ['flip-group'] });
    const size = step(c.file, planOverride(c.file, c.id, { width: 60 }));
    expect(c.at(size)['touched']).toEqual(['geometry-group']);
  });

  it('a copy flipped whole overrides its own flip, not the place of its layers', () => {
    const c = copyOf(rect({ name: 'R', x: 10, y: 10, width: 40, height: 20 }));
    const root = c.at(c.file)['parentId'] as Uuid;
    const f = step(c.file, c.edit(c.file, [{ op: 'flip', ids: root, axis: 'horizontal' }]));
    expect(c.at(f, root)).toMatchObject({ flipX: true, touched: ['flip-group'] });
    expect(c.at(f)['touched']).toBeUndefined();
  });

  it('a flip of the main reaches its copies', () => {
    const c = copyOf(rect({ name: 'R', x: 10, y: 10, width: 40, height: 20 }));
    const f = step(c.file, c.edit(c.file, [{ op: 'flip', ids: c.main, axis: 'horizontal' }]));
    expect(c.at(f)).toMatchObject({ flipX: true });
    expect(c.at(f)['transform'].a).toBe(-1);
    expect(c.at(f)['touched']).toBeUndefined();
  });

  it('a text style: its group, and the main’s other styles and tokens still arrive', () => {
    const label = text({ name: 'T', text: 'Hello', x: 10, y: 10, width: 80, height: 20 });
    const c = copyOf(label);
    let f = step(c.file, planOverride(c.file, c.id, { fontSize: 22 }));
    expect([...c.at(f)['touched']].sort()).toEqual(['content-group', 'text-content-size']);
    const content = structuredClone(c.at(f, c.main)['content']);
    content.children[0].children[0].children[0].fills = paint('#ff0000');
    f = step(f, {
      ...EMPTY,
      changes: [
        {
          type: 'mod-obj',
          pageId: f.data.pages[0],
          id: c.main,
          operations: [
            { type: 'set', attr: 'content', val: content },
            {
              type: 'set',
              attr: 'appliedTokens',
              val: { fill: 'color.red', fontSize: 'size.md' },
            },
          ],
        } as unknown as Change,
      ],
    });
    expect(c.at(f)['content'].children[0].children[0].children[0]).toMatchObject({
      text: 'Hello',
      fontSize: '22',
      fills: paint('#ff0000'),
    });
    expect(c.at(f)['appliedTokens']).toEqual({ fill: 'color.red' });
  });
});

describe('switch between equally near variants', () => {
  it('2.21 takes the first of them among the children of the set, 2.20 the last', () => {
    for (const v221 of [true, false]) {
      const base = makeFile();
      let file: ReplicaFile = v221 ? as221(base) : base;
      const pageId = file.data.pages[0]!;
      const apply = (plan: WritePlan) => {
        const post = structuredClone(file);
        applyChanges(post, syncPlan(file, plan).changes);
        file = post;
      };
      const mains = ['Set / One / x', 'Set / Two / y', 'Set / Two / z'].map((name, i) => {
        const b = frame({ name, x: i * 200, y: 0, width: 100, height: 40 });
        seed(file, pageId, [b]);
        const p = planCreateComponent(file, { pageId, shapeIds: [b.id], name });
        apply(p);
        return p;
      });
      const set = planCombineAsVariants(file, {
        pageId,
        mainIds: mains.map((m) => m.mainId),
        properties: ['Kind', 'State'],
      });
      apply(set);
      const copy = planInstantiate(file, null, mains[0]!.componentId, { pageId, x: 0, y: 400 });
      apply(copy);
      const plan = planSwitchVariant(file, [], copy.copyId, { property: 'Kind', value: 'Two' });
      // combining lists the last main first
      expect(plan.componentId, v221 ? '2.21' : '2.20').toBe(mains[v221 ? 2 : 1]!.componentId);
    }
  });
});
