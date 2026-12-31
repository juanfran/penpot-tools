import { describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { applyChanges } from '../apply/index.ts';
import { compareReplicas } from '../conformance/compare.ts';
import { executeWrite } from '../execute.ts';
import { ReplicaStore } from '../replica.ts';
import { simulate } from '../simulate.ts';
import { FakePenpotClient } from '../testing/fake-client.ts';
import { frame, makeFile, objectsOf, rect, ROOT_ID, seed, uuid } from '../testing/index.ts';
import type { ReplicaFile, Shape, Uuid, WritePlan } from '../types.ts';
import {
  composePlans,
  mapOverrides,
  normalizePropertyText,
  planAddVariant,
  planAddVariantProperty,
  planCombineAsVariants,
  planCreateComponent,
  planCreateVariantSet,
  planCreateVariantSetFromShapes,
  planDeleteComponent,
  planDetach,
  planInstantiate,
  planOverride,
  planRemoveVariantProperty,
  planRenameComponent,
  planRenameVariantProperty,
  planResetOverrides,
  planRestoreComponent,
  planSetVariantPropertyValue,
  planSwap,
  planSwitchVariant,
  propertyIndex,
  resolveComponentRef,
  resolveLayer,
  sanitizePropertiesSet,
  variantComponents,
} from './index.ts';

type Rec = Record<string, any>;

function content(text: string, fill = '#000000') {
  return {
    type: 'root',
    children: [
      {
        type: 'paragraph-set',
        children: [
          {
            type: 'paragraph',
            children: [
              {
                text,
                fontId: 'sourcesanspro',
                fontFamily: 'sourcesanspro',
                fontVariantId: 'regular',
                fontSize: '14',
                fontWeight: '400',
                fontStyle: 'normal',
                fills: [{ fillColor: fill, fillOpacity: 1 }],
              },
            ],
          },
        ],
      },
    ],
  };
}

function text(o: Rec): Shape {
  const t: Rec = {
    ...rect(o),
    type: 'text',
    growType: 'fixed',
    content: content(o['text'] ?? 'Label'),
  };
  for (const k of ['r1', 'r2', 'r3', 'r4', 'proportion', 'proportionLock', 'text']) delete t[k];
  return t as unknown as Shape;
}

/** Apply a plan, then its inverse; the file must be back where it was. */
function apply(file: ReplicaFile, plan: WritePlan): ReplicaFile {
  const sim = simulate(file, plan.changes);
  expect(sim.hazards).toEqual([]);
  expect(sim.structure).toEqual([]);
  expect(sim.report.skipped).toEqual([]);
  const post = structuredClone(file);
  applyChanges(post, plan.changes);
  const back = structuredClone(post);
  applyChanges(back, plan.inverse);
  expect(compareReplicas(back, file)).toEqual([]);
  return post;
}

interface Kit {
  file: ReplicaFile & { pageId: Uuid };
  pageId: Uuid;
  ids: Record<string, Uuid>;
}

/** Button (Bg + Label) and Card (Title + nested Button copy) components. */
function kit(): Kit {
  let file = makeFile();
  const pageId = file.pageId;
  const ids: Record<string, Uuid> = {};
  const btn = frame({ name: 'Button', x: 0, y: 0, width: 120, height: 40 });
  const bg = rect({
    name: 'Bg',
    x: 0,
    y: 0,
    width: 120,
    height: 40,
    parentId: btn.id,
    frameId: btn.id,
  });
  const label = text({
    name: 'Label',
    x: 10,
    y: 10,
    width: 80,
    height: 20,
    parentId: btn.id,
    frameId: btn.id,
    text: 'Click',
  });
  const card = frame({ name: 'Card', x: 0, y: 200, width: 300, height: 200 });
  const title = text({
    name: 'Title',
    x: 10,
    y: 210,
    width: 200,
    height: 20,
    parentId: card.id,
    frameId: card.id,
    text: 'Title',
  });
  const other = frame({ name: 'Other', x: 400, y: 0, width: 100, height: 30 });
  const obg = rect({
    name: 'Bg',
    x: 400,
    y: 0,
    width: 100,
    height: 30,
    parentId: other.id,
    frameId: other.id,
    fills: [{ fillColor: '#FF0000', fillOpacity: 1 }],
  });
  const host = frame({ name: 'Host', x: 0, y: 600, width: 800, height: 400 });
  seed(file, pageId, [btn, bg, label, card, title, other, obg, host]);
  Object.assign(ids, {
    btn: btn.id,
    bg: bg.id,
    label: label.id,
    card: card.id,
    title: title.id,
    other: other.id,
    host: host.id,
  });
  const p1 = planCreateComponent(file, { pageId, shapeIds: [btn.id] });
  file = apply(file, p1) as typeof file;
  ids['btnComp'] = p1.componentId;
  const p2 = planCreateComponent(file, { pageId, shapeIds: [other.id] });
  file = apply(file, p2) as typeof file;
  ids['otherComp'] = p2.componentId;
  const p3 = planInstantiate(file, null, ids['btnComp']!, {
    pageId,
    parentId: card.id,
    x: 20,
    y: 300,
  });
  file = apply(file, p3) as typeof file;
  ids['nested'] = p3.copyId;
  const p4 = planCreateComponent(file, { pageId, shapeIds: [card.id] });
  file = apply(file, p4) as typeof file;
  ids['cardComp'] = p4.componentId;
  return { file, pageId, ids };
}

describe('create component', () => {
  it('a single board becomes the main (stays on its page)', () => {
    const { file, pageId, ids } = kit();
    const o = objectsOf(file, pageId);
    expect(o[ids['btn']!]).toMatchObject({
      componentId: ids['btnComp'],
      componentFile: file.id,
      componentRoot: true,
      mainInstance: true,
    });
    expect((file.data.components as Rec)[ids['btnComp']!]).toMatchObject({
      name: 'Button',
      path: '',
      mainInstanceId: ids['btn'],
      mainInstancePage: pageId,
    });
    // the nested copy inside the Card main lost componentRoot
    expect(o[ids['nested']!]!['componentRoot']).toBeUndefined();
    expect(o[ids['nested']!]).toMatchObject({ componentId: ids['btnComp'], shapeRef: ids['btn'] });
  });

  it('several shapes are wrapped in a new board; names are normalised', () => {
    const file = makeFile();
    const r1 = rect({ name: 'R1', x: 400, y: 100, width: 50, height: 50 });
    const r2 = rect({ name: 'R2', x: 500, y: 120, width: 50, height: 50 });
    const star = rect({ name: 'Icons/Star', x: 700, y: 120, width: 30, height: 30 });
    seed(file, file.pageId, [r1, r2, star]);
    const plan = planCreateComponent(file, { pageId: file.pageId, shapeIds: [r2.id, r1.id] });
    const post = apply(file, plan);
    const o = objectsOf(post, file.pageId);
    const board = o[plan.mainId]!;
    expect(board).toMatchObject({
      name: 'Component 1',
      type: 'frame',
      x: 400,
      y: 100,
      width: 150,
      height: 70,
      fills: [],
      hideInViewer: true,
      showContent: true,
    });
    expect(board['shapes']).toEqual([r1.id, r2.id]);
    expect(o[ROOT_ID]!['shapes']).toEqual([plan.mainId, star.id]);
    expect(o[r1.id]).toMatchObject({
      constraintsH: 'scale',
      constraintsV: 'scale',
      parentId: plan.mainId,
      frameId: plan.mainId,
    });
    const p2 = planCreateComponent(post, { pageId: file.pageId, shapeIds: [star.id] });
    const post2 = apply(post, p2);
    expect(objectsOf(post2, file.pageId)[p2.mainId]!['name']).toBe('Icons / Star');
    expect((post2.data.components as Rec)[p2.componentId]).toMatchObject({
      name: 'Star',
      path: 'Icons',
    });
  });

  it('several boards in one create: one component, warned', () => {
    const file = makeFile();
    const boards = [0, 1, 2].map((i) =>
      frame({ name: `Board ${i}`, x: i * 100, y: 0, width: 80, height: 80 }),
    );
    seed(file, file.pageId, boards);
    const create = (shapeIds: Uuid[]) =>
      planCreateComponent(file, { pageId: file.pageId, shapeIds }).warnings;
    expect(create(boards.map((b) => b.id))).toEqual([
      expect.stringMatching(/3 boards wrapped in ONE component; .*one create op per board/),
    ]);
    expect(create([boards[0]!.id])).toEqual([]);
  });

  it('refuses mains inside mains and shapes inside copies', () => {
    const { file, pageId, ids } = kit();
    expect(() => planCreateComponent(file, { pageId, shapeIds: [ids['bg']!] })).toThrow(/main/);
    const inst = planInstantiate(file, null, ids['btnComp']!, { pageId, x: 0, y: 1000 });
    const post = apply(file, inst);
    const kid = (objectsOf(post, pageId)[inst.copyId]!['shapes'] as Uuid[])[0]!;
    expect(() => planCreateComponent(post, { pageId, shapeIds: [kid] })).toThrow(/copy/);
  });
});

describe('instantiate', () => {
  it('clones the main with new ids, links every shape and moves the tree', () => {
    const { file, pageId, ids } = kit();
    const plan = planInstantiate(file, null, ids['cardComp']!, {
      pageId,
      parentId: ids['host'],
      x: 50,
      y: 650,
    });
    const post = apply(file, plan);
    const o = objectsOf(post, pageId);
    const copy = o[plan.copyId]!;
    expect(copy).toMatchObject({
      name: 'Card',
      componentId: ids['cardComp'],
      componentFile: file.id,
      componentRoot: true,
      shapeRef: ids['card'],
      parentId: ids['host'],
      frameId: ids['host'],
      x: 50,
      y: 650,
    });
    expect(copy['mainInstance']).toBeUndefined();
    const [t, nb] = (copy['shapes'] as Uuid[]).map((id) => o[id]!);
    expect(t).toMatchObject({
      name: 'Title',
      shapeRef: ids['title'],
      x: 60,
      y: 660,
      frameId: plan.copyId,
    });
    // nested copy references the nested copy inside the Card main (near main)
    expect(nb).toMatchObject({
      componentId: ids['btnComp'],
      shapeRef: ids['nested'],
      x: 70,
      y: 750,
    });
    expect(nb!['componentRoot']).toBeUndefined();
    const nbg = o[(nb!['shapes'] as Uuid[])[0]!]!;
    const mainNestedBg = (objectsOf(file, pageId)[ids['nested']!]!['shapes'] as Uuid[])[0];
    expect(nbg['shapeRef']).toBe(mainNestedBg);
    expect(nbg['selrect']).toMatchObject({ x: 70, y: 750, x2: 190 });
    for (const id of [plan.copyId, ...(copy['shapes'] as Uuid[])])
      expect(o[id]!['touched']).toBeUndefined();
  });

  it('from a linked library: componentFile is the library id', () => {
    const { file: lib, ids } = kit();
    const local = makeFile();
    const plan = planInstantiate(local, lib, ids['btnComp']!, {
      pageId: local.pageId,
      x: 10,
      y: 10,
    });
    const post = apply(local, plan);
    expect(objectsOf(post, local.pageId)[plan.copyId]).toMatchObject({
      componentFile: lib.id,
      componentId: ids['btnComp'],
      shapeRef: ids['btn'],
    });
  });

  it('a copy root does not keep the main layout-item attrs; index puts it in place', () => {
    const { file, pageId, ids } = kit();
    const main = objectsOf(file, pageId)[ids['btn']!]!;
    main['layoutItemAbsolute'] = true;
    main['layoutItemZIndex'] = 3;
    const host = objectsOf(file, pageId)[ids['host']!]!;
    const a = rect({ parentId: ids['host'], frameId: ids['host'], x: 0, y: 600 });
    seed(file, pageId, [a]);
    void host;
    const plan = planInstantiate(file, null, ids['btnComp']!, {
      pageId,
      parentId: ids['host'],
      x: 5,
      y: 605,
      index: 0,
    });
    const post = apply(file, plan);
    const o = objectsOf(post, pageId);
    expect(o[plan.copyId]!['layoutItemAbsolute']).toBeUndefined();
    expect(o[ids['host']!]!['shapes']).toEqual([plan.copyId, a.id]);
  });
});

it('instantiate refuses a parent inside a component copy, also by sibling', () => {
  const k = kit();
  const copy = planInstantiate(k.file, null, k.ids['cardComp']!, {
    pageId: k.pageId,
    x: 50,
    y: 650,
  });
  const file = apply(k.file, copy);
  const nested = (objectsOf(file, k.pageId)[copy.copyId]!['shapes'] as Uuid[])[1]!;
  for (const place of [{ parentId: copy.copyId }, { parentId: nested }, { above: nested }])
    expect(() =>
      planInstantiate(file, null, k.ids['otherComp']!, { pageId: k.pageId, x: 0, y: 0, ...place }),
    ).toThrow(/inside a component copy: its structure cannot change/);
});

describe('overrides, reset, detach', () => {
  function withCopy() {
    const k = kit();
    const plan = planInstantiate(k.file, null, k.ids['cardComp']!, {
      pageId: k.pageId,
      parentId: k.ids['host'],
      x: 50,
      y: 650,
    });
    const file = apply(k.file, plan);
    const o = objectsOf(file, k.pageId);
    const copy = o[plan.copyId]!;
    const [title, nested] = copy['shapes'] as Uuid[];
    const [nbg, nlabel] = o[nested!]!['shapes'] as Uuid[];
    return {
      ...k,
      file,
      copy: plan.copyId,
      title: title!,
      nested: nested!,
      nbg: nbg!,
      nlabel: nlabel!,
    };
  }

  it('override width / height on a hugging copy switches that axis to fix (as edit resize)', () => {
    const { file, pageId, ids } = kit();
    const inst = planInstantiate(file, null, ids['btnComp']!, { pageId, x: 0, y: 1000 });
    const post = apply(file, inst);
    Object.assign(objectsOf(post, pageId)[inst.copyId]!, {
      layoutItemHSizing: 'auto',
      layoutItemVSizing: 'auto',
    });
    const plan = planOverride(post, inst.copyId, { width: 260 });
    const after = objectsOf(apply(post, plan), pageId)[inst.copyId]!;
    expect((after['selrect'] as Rec)['width']).toBeCloseTo(260);
    expect(after['layoutItemHSizing']).toBe('fix');
    expect(after['layoutItemVSizing']).toBe('auto');
    expect(plan.warnings).toEqual(
      expect.arrayContaining([expect.stringMatching(/sizing switched to fix/)]),
    );
  });

  it('override width "260px" is 260; another unit is refused in one line', () => {
    const { file, pageId, ids } = kit();
    const inst = planInstantiate(file, null, ids['btnComp']!, { pageId, x: 0, y: 1000 });
    const post = apply(file, inst);
    const plan = planOverride(post, inst.copyId, { width: '260px' });
    const after = objectsOf(apply(post, plan), pageId)[inst.copyId]!;
    expect((after['selrect'] as Rec)['width']).toBeCloseTo(260);
    expect(() => planOverride(post, inst.copyId, { width: '50%' })).toThrow(
      /^props\.width: expected a number of px \(e\.g\. 260\), got "50%"$/,
    );
  });

  it('override marks the touched groups; text keeps font ids', () => {
    const c = withCopy();
    let file = c.file;
    file = apply(
      file,
      planOverride(file, c.nbg, { fills: [{ fillColor: '#00FF00', fillOpacity: 1 }] }),
    );
    const tp = planOverride(file, c.title, { text: 'New title' });
    file = apply(file, tp);
    file = apply(file, planOverride(file, c.nlabel, { name: 'Caption' }));
    const o = objectsOf(file, c.pageId);
    expect(o[c.nbg]!['touched']).toEqual(['fill-group']);
    expect(o[c.title]!['touched']).toEqual(['content-group', 'text-content-text']);
    expect(o[c.nlabel]!['touched']).toEqual(['name-group']);
    const leaf = (o[c.title]!['content'] as Rec)['children'][0].children[0].children[0];
    expect(leaf).toMatchObject({
      text: 'New title',
      fontId: 'sourcesanspro',
      fontVariantId: 'regular',
      fontSize: '14',
    });
    expect(() => planOverride(file, c.ids['card']!, { name: 'x' })).toThrow(/main/);
    expect(() => planOverride(file, c.ids['title']!, { name: 'x' })).toThrow(
      /not inside a component copy/,
    );
  });

  it("override reads edit set's names: radius, CSS aliases; unknown keys get a did-you-mean", () => {
    const c = withCopy();
    const nbg = objectsOf(c.file, c.pageId)[c.nbg]!;
    const radius = planOverride(c.file, c.nbg, { radius: 12 });
    const o = objectsOf(apply(c.file, radius), c.pageId)[c.nbg]!;
    expect(nbg['type']).toBe('rect');
    expect([o['r1'], o['r2'], o['r3'], o['r4']]).toEqual([12, 12, 12, 12]);
    const css = planOverride(c.file, c.nbg, { borderRadius: '4px 8px', background: '#00ff00' });
    expect(css.warnings.join('\n')).toContain('borderRadius → radius');
    const o2 = objectsOf(apply(c.file, css), c.pageId)[c.nbg]!;
    expect([o2['r1'], o2['r2']]).toEqual([4, 8]);
    expect(o2['fills']).toEqual([{ fillColor: '#00ff00', fillOpacity: 1 }]);
    expect(() => planOverride(c.file, c.nbg, { radious: 4 })).toThrow(
      /unknown key radious; did you mean radius/,
    );
  });

  it('on a text color is its fill (a token binds); on an icon the layers inside', () => {
    const c = withCopy();
    const colored = (props: Rec) =>
      objectsOf(apply(c.file, planOverride(c.file, c.title, props)), c.pageId)[c.title]!;
    const runOf = (s: Rec) => (s['content'] as Rec)['children'][0].children[0].children[0];
    const red = [{ fillColor: '#ff0000', fillOpacity: 1 }];
    expect(runOf(colored({ color: '#ff0000', text: 'New' }))).toMatchObject({
      text: 'New',
      fills: red,
    });
    const bound = colored({ color: '#ff0000', colorToken: 'color.red' });
    expect(runOf(bound).fills).toEqual(red);
    expect(bound['appliedTokens']).toMatchObject({ fill: 'color.red' });
    expect(() => colored({ color: '#ff0000', fill: '#fff' })).toThrow(/either color or fill/);
  });

  it('text and fill say what they drop, as edit set', () => {
    const c = withCopy();
    const title = objectsOf(c.file, c.pageId)[c.title]! as Rec;
    const runs = title['content'].children[0].children[0].children as Rec[];
    runs.push({ ...runs[0], text: ' more', fills: [{ fillColor: '#00ff00', fillOpacity: 1 }] });
    const said = (props: Rec) => planOverride(c.file, c.title, props).warnings.join('\n');
    expect(said({ text: 'New' })).toContain("the new text has the first run's style only");
    expect(said({ color: '#ff0000' })).toContain('its runs had different fills');
    const nbg = objectsOf(c.file, c.pageId)[c.nbg]! as Rec;
    nbg['fills'] = [...nbg['fills'], ...nbg['fills']];
    expect(planOverride(c.file, c.nbg, { fill: '#ff0000' }).warnings.join()).toContain(
      'fill replaced its 2 fills',
    );
  });

  it('one side of the gap, a shadow without id', () => {
    const c = withCopy();
    Object.assign(objectsOf(c.file, c.pageId)[c.nested]!, {
      layout: 'flex',
      layoutGap: { rowGap: 4, columnGap: 8 },
      appliedTokens: { rowGap: 's', columnGap: 'm' },
    });
    const plan = planOverride(c.file, c.nested, {
      columnGap: '12px',
      shadow: { blur: 4, color: '#000' },
    });
    const o = objectsOf(apply(c.file, plan), c.pageId)[c.nested]! as Rec;
    expect(o['layoutGap']).toEqual({ rowGap: 4, columnGap: 12 });
    expect(o['appliedTokens']).toEqual({ rowGap: 's' });
    expect(o['shadow'][0]).toMatchObject({ id: expect.any(String), blur: 4, style: 'drop-shadow' });
  });

  it('move override moves the subtree and marks geometry', () => {
    const c = withCopy();
    const file = apply(c.file, planOverride(c.file, c.nested, { x: 80, y: 760 }));
    const o = objectsOf(file, c.pageId);
    expect(o[c.nested]).toMatchObject({ x: 80, y: 760 });
    expect(o[c.nbg]).toMatchObject({ x: 80, y: 760 });
    expect(o[c.nested]!['touched']).toEqual(['geometry-group']);
  });

  it('reset a nested copy: values back, touched cleared, remoteSynced on nested shapes', () => {
    const c = withCopy();
    let file = c.file;
    file = apply(
      file,
      planOverride(file, c.nbg, { fills: [{ fillColor: '#00FF00', fillOpacity: 1 }] }),
    );
    file = apply(file, planOverride(file, c.nlabel, { name: 'Caption' }));
    file = apply(file, planOverride(file, c.title, { text: 'New' }));
    file = apply(file, planResetOverrides(file, [], c.nested));
    let o = objectsOf(file, c.pageId);
    expect(o[c.nbg]).toMatchObject({
      fills: [{ fillColor: '#B1B2B5', fillOpacity: 1 }],
      remoteSynced: true,
    });
    expect(o[c.nbg]!['touched']).toBeUndefined();
    expect(o[c.nlabel]).toMatchObject({ name: 'Label', remoteSynced: true });
    expect(o[c.nested]!['remoteSynced']).toBe(true);
    expect(o[c.title]!['touched']).toEqual(['content-group', 'text-content-text']);
    file = apply(file, planResetOverrides(file, [], c.copy));
    o = objectsOf(file, c.pageId);
    expect(o[c.title]!['touched']).toBeUndefined();
    expect((o[c.title]!['content'] as Rec)['children'][0].children[0].children[0].text).toBe(
      'Title',
    );
    for (const id of [c.nested, c.nbg, c.nlabel]) expect(o[id]!['remoteSynced']).toBeUndefined();
  });

  it('reset restores deleted children and removes extra ones', () => {
    const c = withCopy();
    const file = structuredClone(c.file);
    const o = objectsOf(file, c.pageId);
    // simulate a broken copy: Title gone, an extra rect added
    o[c.copy]!['shapes'] = (o[c.copy]!['shapes'] as Uuid[]).filter((id) => id !== c.title);
    delete o[c.title];
    const extra = rect({ parentId: c.copy, frameId: c.copy, x: 50, y: 650, shapeRef: uuid() });
    seed(file, c.pageId, [extra as Shape]);
    const post = apply(file, planResetOverrides(file, [], c.copy));
    const p = objectsOf(post, c.pageId);
    const kids = (p[c.copy]!['shapes'] as Uuid[]).map((id) => p[id]!);
    expect(kids.map((k) => k['name'])).toEqual(['Title', 'Button']);
    expect(kids[0]).toMatchObject({ shapeRef: c.ids['title'], x: 60, y: 660 });
    expect(p[extra.id]).toBeUndefined();
  });

  it('detach removes component links; nested heads become top copies and advance a level', () => {
    const c = withCopy();
    const post = apply(c.file, planDetach(c.file, [], c.copy));
    const o = objectsOf(post, c.pageId);
    for (const k of ['componentId', 'componentFile', 'componentRoot', 'shapeRef', 'touched']) {
      expect(o[c.copy]![k]).toBeUndefined();
      expect(o[c.title]![k]).toBeUndefined();
    }
    expect(o[c.nested]).toMatchObject({
      componentRoot: true,
      componentId: c.ids['btnComp'],
      shapeRef: c.ids['btn'],
      touched: [],
    });
    expect(o[c.nbg]!['shapeRef']).toBe(c.ids['bg']);
    expect(() => planDetach(c.file, [], c.nested)).toThrow(/nested/);
  });
});

describe('swap', () => {
  it('replaces a nested copy keeping its id and slot', () => {
    const k = kit();
    const inst = planInstantiate(k.file, null, k.ids['cardComp']!, {
      pageId: k.pageId,
      x: 50,
      y: 650,
    });
    let file = apply(k.file, inst);
    const nested = (objectsOf(file, k.pageId)[inst.copyId]!['shapes'] as Uuid[])[1]!;
    objectsOf(file, k.pageId)[nested]!['layoutItemHSizing'] = 'fix';
    const plan = planSwap(file, [], nested, k.ids['otherComp']!);
    file = apply(file, plan);
    const o = objectsOf(file, k.pageId);
    expect(o[nested]).toMatchObject({
      name: 'Other',
      componentId: k.ids['otherComp'],
      shapeRef: k.ids['other'],
      touched: [`swap-slot-${k.ids['nested']}`],
      x: 70,
      y: 750,
      width: 100,
      layoutItemHSizing: 'fix',
    });
    expect((o[inst.copyId]!['shapes'] as Uuid[])[1]).toBe(nested);
    // Penpot names the new copy after its main: the diff says so
    expect(plan.diff.find((d) => d.id === nested)!.attrs).toContain(
      'renamed "Button" → "Other" (as Penpot)',
    );
    const kid = o[(o[nested]!['shapes'] as Uuid[])[0]!]!;
    expect(kid).toMatchObject({
      shapeRef: (objectsOf(k.file, k.pageId)[k.ids['other']!]!['shapes'] as Uuid[])[0],
      fills: [{ fillColor: '#FF0000', fillOpacity: 1 }],
    });
    // reset of the swapped copy undoes the swap (its parent copy is reset)
    const reset = apply(file, planResetOverrides(file, [], nested));
    const r = objectsOf(reset, k.pageId);
    const back = (r[inst.copyId]!['shapes'] as Uuid[]).map((id) => r[id]!);
    expect(back.map((s) => s['name'])).toEqual(['Title', 'Button']);
    expect(back[1]).toMatchObject({ componentId: k.ids['btnComp'], shapeRef: k.ids['nested'] });
    // detach drops the slot
    const det = apply(file, planDetach(file, [], inst.copyId));
    expect(objectsOf(det, k.pageId)[nested]!['touched']).toEqual([]);
  });

  it('refuses a nesting loop', () => {
    const k = kit();
    const inst = planInstantiate(k.file, null, k.ids['cardComp']!, {
      pageId: k.pageId,
      x: 50,
      y: 650,
    });
    const file = apply(k.file, inst);
    const nested = (objectsOf(file, k.pageId)[inst.copyId]!['shapes'] as Uuid[])[1]!;
    expect(() => planSwap(file, [], nested, k.ids['cardComp']!)).toThrow(/nest/);
  });
});

describe('rename, delete, restore', () => {
  it('rename sets path/name, the main name and untouched copy names', () => {
    const k = kit();
    let file = apply(
      k.file,
      planInstantiate(k.file, null, k.ids['btnComp']!, { pageId: k.pageId, x: 0, y: 1000 }),
    );
    const plan = planRenameComponent(file, k.ids['btnComp']!, ' Forms /Primary button ');
    file = apply(file, plan);
    const o = objectsOf(file, k.pageId);
    expect((file.data.components as Rec)[k.ids['btnComp']!]).toMatchObject({
      name: 'Primary button',
      path: 'Forms',
    });
    expect(o[k.ids['btn']!]!['name']).toBe('Forms / Primary button');
    expect(o[k.ids['nested']!]!['name']).toBe('Forms / Primary button');
    const copies = Object.values(o).filter((s) => s['shapeRef'] === k.ids['btn']);
    expect(copies.every((s) => s['name'] === 'Forms / Primary button')).toBe(true);
    // deliberate difference: the same name again writes nothing (Penpot writes it)
    const again = planRenameComponent(file, k.ids['btnComp']!, 'Forms / Primary button');
    expect(again.changes).toEqual([]);
    expect(again.warnings).toEqual([
      'nothing to change: the component is already named "Forms / Primary button"',
    ]);
  });

  it('delete keeps the main shapes in the component; restore brings them back', () => {
    const k = kit();
    const del = planDeleteComponent(k.file, k.ids['otherComp']!);
    const file = apply(k.file, del);
    const comp = (file.data.components as Rec)[k.ids['otherComp']!];
    expect(comp.deleted).toBe(true);
    expect(Object.keys(comp.objects)).toContain(k.ids['other']);
    expect(objectsOf(file, k.pageId)[k.ids['other']!]).toBeUndefined();
    const res = planRestoreComponent(file, k.ids['otherComp']!);
    const back = apply(file, res);
    expect(objectsOf(back, k.pageId)[k.ids['other']!]).toMatchObject({
      componentRoot: true,
      mainInstance: true,
    });
    expect((back.data.components as Rec)[k.ids['otherComp']!].deleted).toBeUndefined();
    // Penpot appends the restored main on top of its parent
    const root = objectsOf(back, k.pageId)[ROOT_ID]!;
    expect((root['shapes'] as Uuid[]).at(-1)).toBe(k.ids['other']);
    const diff = compareReplicas(back, k.file).filter(
      (d) => !d.startsWith('shape Root Frame.shapes'),
    );
    expect(diff).toEqual([]);
  });
});

describe('fields mod-component drops (annotation, variant data)', () => {
  it('renaming an annotated component keeps its annotation (no data-loss hazard)', () => {
    const k = kit();
    ((k.file.data.components as Rec)[k.ids['btnComp']!] as Rec)['annotation'] = 'Primary CTA';
    const plan = planRenameComponent(k.file, k.ids['btnComp']!, 'Forms / Submit');
    expect(plan.changes.find((c) => c.type === 'mod-component')).toMatchObject({
      annotation: 'Primary CTA',
    });
    const file = apply(k.file, plan);
    expect((file.data.components as Rec)[k.ids['btnComp']!]).toMatchObject({
      name: 'Submit',
      annotation: 'Primary CTA',
    });
  });

  it('restoring a variant whose set is gone declares the variant removal and is written', async () => {
    const k = kit();
    const file = apply(k.file, planDeleteComponent(k.file, k.ids['otherComp']!));
    const comp = (file.data.components as Rec)[k.ids['otherComp']!];
    comp.variantId = uuid();
    comp.variantProperties = [{ name: 'Size', value: 'L' }];
    comp.annotation = 'kept';
    const plan = planRestoreComponent(file, k.ids['otherComp']!);
    expect(plan.intents).toEqual([
      {
        kind: 'drop-component-fields',
        componentId: k.ids['otherComp'],
        fields: ['variantId', 'variantProperties'],
      },
    ]);
    // without the intent the hazard check would refuse it as accidental data loss
    expect(simulate(file, plan.changes).hazards.join('\n')).toMatch(/would remove variantId/);
    expect(simulate(file, plan.changes, { intents: plan.intents }).hazards).toEqual([]);
    const client = new FakePenpotClient([file]);
    const res = await executeWrite({
      client,
      store: new ReplicaStore(client),
      fileId: file.id,
      plan,
      journal: null,
      lock: false,
    });
    expect(res.status, JSON.stringify(res.warnings)).toBe('written');
    const stored = (client.server(file.id).data.components as Rec)[k.ids['otherComp']!];
    expect(stored.variantId).toBeUndefined();
    expect(stored.annotation).toBe('kept');
    expect(stored.deleted).toBeUndefined();
  });
});

describe('variants', () => {
  function variantKit() {
    let file: ReplicaFile = makeFile();
    const pageId = (file as Rec)['pageId'] as Uuid;
    const mk = (name: string, x: number, color: string, label = 'Go') => {
      const b = frame({ name, x, y: 0, width: 120, height: 40 });
      const bg = rect({
        name: 'Bg',
        x,
        y: 0,
        width: 120,
        height: 40,
        parentId: b.id,
        frameId: b.id,
        fills: [{ fillColor: color, fillOpacity: 1 }],
      });
      const lb = text({
        name: 'Label',
        x: x + 10,
        y: 10,
        width: 80,
        height: 20,
        parentId: b.id,
        frameId: b.id,
        text: label,
      });
      return [b, bg, lb];
    };
    const p = mk('Button / Primary', 0, '#0000FF');
    const s = mk('Button / Secondary', 200, '#888888');
    seed(file, pageId, [...p, ...s]);
    const ids: Record<string, Uuid> = { primary: p[0]!.id, secondary: s[0]!.id };
    for (const key of ['primary', 'secondary']) {
      const plan = planCreateComponent(file, { pageId, shapeIds: [ids[key]!] });
      file = apply(file, plan);
      ids[`${key}Comp`] = plan.componentId;
    }
    const comb = planCombineAsVariants(file, {
      pageId,
      mainIds: [ids['primary']!, ids['secondary']!],
    });
    file = apply(file, comb);
    ids['variantId'] = comb.variantId;
    return { file, pageId, ids };
  }

  it('combine: container, names, properties from the paths', () => {
    const { file, pageId, ids } = variantKit();
    const o = objectsOf(file, pageId);
    const c = o[ids['variantId']!]!;
    expect(c).toMatchObject({
      name: 'Button',
      isVariantContainer: true,
      x: -30,
      y: -30,
      width: 380,
      height: 100,
      fills: [],
      r1: 20,
    });
    expect(c['strokes']).toEqual([
      {
        strokeAlignment: 'inner',
        strokeStyle: 'solid',
        strokeColor: '#bb97d8',
        strokeOpacity: 1,
        strokeWidth: 2,
      },
    ]);
    expect(c['shapes']).toEqual([ids['secondary'], ids['primary']]);
    expect(o[ids['primary']!]).toMatchObject({
      name: 'Button',
      variantId: ids['variantId'],
      variantName: 'Primary',
      constraintsH: 'left',
      hideInViewer: true,
    });
    expect((file.data.components as Rec)[ids['secondaryComp']!]).toMatchObject({
      name: 'Button',
      path: '',
      variantId: ids['variantId'],
      variantProperties: [{ name: 'Property 1', value: 'Secondary' }],
    });
  });

  it('properties: add, rename, set, remove (with dedupe)', () => {
    let { file, ids, pageId } = variantKit();
    const v = ids['variantId']!;
    file = apply(file, planAddVariantProperty(file, v, { name: 'State' }));
    file = apply(file, planRenameVariantProperty(file, v, 0, 'Type'));
    file = apply(file, planSetVariantPropertyValue(file, ids['primaryComp']!, 1, 'Hover'));
    const comps = file.data.components as Rec;
    expect(comps[ids['primaryComp']!].variantProperties).toEqual([
      { name: 'Type', value: 'Primary' },
      { name: 'State', value: 'Hover' },
    ]);
    expect(objectsOf(file, pageId)[ids['primary']!]!['variantName']).toBe('Primary, Hover');
    const add = planAddVariant(file, ids['secondaryComp']!);
    file = apply(file, add);
    expect((file.data.components as Rec)[add.componentId].variantProperties).toEqual([
      { name: 'Type', value: 'Secondary' },
      { name: 'State', value: 'Value 3' },
    ]);
    const o = objectsOf(file, pageId);
    expect(o[v]!['width']).toBe(520);
    file = apply(file, planRemoveVariantProperty(file, v, 1));
    expect((file.data.components as Rec)[add.componentId].variantProperties).toEqual([
      { name: 'Type', value: 'Secondary (1)' },
    ]);
    expect(objectsOf(file, pageId)[ids['primary']!]!['variantName']).toBe('Primary');
  });

  it('create a set from one component (flex container + duplicate)', () => {
    const file = makeFile();
    const t = frame({ name: 'Tag', x: 0, y: 300, width: 120, height: 40 });
    seed(file, file.pageId, [t]);
    const f1 = apply(file, planCreateComponent(file, { pageId: file.pageId, shapeIds: [t.id] }));
    const plan = planCreateVariantSet(f1, { pageId: file.pageId, mainId: t.id });
    const post = apply(f1, plan);
    const o = objectsOf(post, file.pageId);
    expect(o[plan.variantId]).toMatchObject({
      layout: 'flex',
      x: -30,
      y: 270,
      width: 320,
      height: 100,
      isVariantContainer: true,
    });
    const comps = variantComponents(post, plan.variantId);
    expect(comps.map((c) => c.variantProperties)).toEqual([
      [{ name: 'Property 1', value: 'Value 1' }],
      [{ name: 'Property 1', value: 'Value 2' }],
    ]);
    const dup = o[(o[plan.variantId]!['shapes'] as Uuid[])[0]!]!;
    expect(dup).toMatchObject({ x: 140, y: 300, variantName: 'Value 2', mainInstance: true });
  });

  it('switch keeps overrides the variants agree on', () => {
    const { file: f0, pageId, ids } = variantKit();
    let file = apply(f0, planInstantiate(f0, null, ids['primaryComp']!, { pageId, x: 0, y: 600 }));
    const copyId = Object.values(objectsOf(file, pageId)).find(
      (s) => s['shapeRef'] === ids['primary'],
    )!['id'] as Uuid;
    const [cbg, clb] = objectsOf(file, pageId)[copyId]!['shapes'] as Uuid[];
    file = apply(
      file,
      planOverride(file, cbg!, { fills: [{ fillColor: '#00FF00', fillOpacity: 1 }] }),
    );
    file = apply(file, planOverride(file, clb!, { text: 'Buy' }));
    const sw = planSwitchVariant(file, [], copyId, { property: 'Property 1', value: 'Secondary' });
    file = apply(file, sw);
    expect(sw.componentId).toBe(ids['secondaryComp']);
    const o = objectsOf(file, pageId);
    expect(o[copyId]).toMatchObject({
      componentId: ids['secondaryComp'],
      shapeRef: ids['secondary'],
    });
    const [nbg, nlb] = (o[copyId]!['shapes'] as Uuid[]).map((id) => o[id]!);
    // fills differ between the two mains: the override is dropped
    expect(nbg!['fills']).toEqual([{ fillColor: '#888888', fillOpacity: 1 }]);
    // both labels read "Go": the text override survives
    expect((nlb!['content'] as Rec)['children'][0].children[0].children[0].text).toBe('Buy');
    expect(nlb!['touched']).toEqual(['content-group', 'text-content-text']);
  });

  it('sanitizePropertiesSet numbers clashes like Penpot', () => {
    expect(
      sanitizePropertiesSet([
        [{ name: 'Type', value: 'Primary' }],
        [{ name: 'Type', value: 'Secondary' }],
        [{ name: 'Type', value: 'Secondary' }],
      ]).map((p) => p[0]!.value),
    ).toEqual(['Primary', 'Secondary', 'Secondary (1)']);
  });

  it('resolveComponentRef and mapOverrides', () => {
    const { file, ids, pageId } = variantKit();
    const r = resolveComponentRef(file, [], {
      component: 'Button',
      variant: 'Property 1=Secondary',
    });
    expect(r).toMatchObject({
      componentId: ids['secondaryComp'],
      fileId: file.id,
      variant: 'Property 1=Secondary',
    });
    // no variant given: the primary variant (last child of the container)
    expect(resolveComponentRef(file, [], { component: 'button' }).componentId).toBe(
      ids['primaryComp'],
    );
    expect(() => resolveComponentRef(file, [], { component: 'Nope' })).toThrow(/not found/);
    expect(() => resolveComponentRef(file, [], { component: 'Buton' })).toThrow(
      /did you mean "Button"/,
    );
    const inst = planInstantiate(file, null, ids['primaryComp']!, { pageId, x: 0, y: 600 });
    const post = apply(file, inst);
    const m = mapOverrides(post, [], inst.copyId, ['Label', 'Bg', 'Missing']);
    const kids = objectsOf(post, pageId)[inst.copyId]!['shapes'] as Uuid[];
    expect(m.ids).toEqual({ Label: kids[1], Bg: kids[0] });
    expect(m.missing).toEqual(['Missing']);
  });
});

describe('plans', () => {
  it('are atomic and guard what they read', () => {
    const { file, pageId, ids } = kit();
    const plan = planInstantiate(file, null, ids['btnComp']!, {
      pageId,
      parentId: ids['host'],
      x: 5,
      y: 605,
    });
    expect(plan.atomic).toBe(true);
    const pre = plan.preconditions.find((p) => p.shapeId === plan.copyId);
    expect(pre?.hash).toBeNull();
    const parent = plan.preconditions.find((p) => p.shapeId === ids['host']);
    expect(parent?.attrs).toEqual([]);
    expect(plan.diff.filter((d) => d.kind === 'created')).toHaveLength(3);
    const ch: Change[] = plan.changes;
    expect(ch.every((c) => c.type === 'add-obj')).toBe(true);
  });
});

describe('a variant set from scratch', () => {
  it('components, combine, properties and values in one atomic plan', () => {
    const file = makeFile();
    const a = frame({ name: 'A', x: 0, y: 0, width: 100, height: 40 });
    const b2 = frame({ name: 'B', x: 150, y: 0, width: 100, height: 40 });
    const c = rect({ name: 'C', x: 300, y: 0, width: 100, height: 40 });
    seed(file, file.pageId, [a, b2, c]);
    const plan = planCreateVariantSetFromShapes(file, {
      pageId: file.pageId,
      name: 'Controls / Button',
      properties: ['Type', 'State'],
      variants: [
        { shapeIds: [a.id], values: ['Primary', 'Default'] },
        { shapeIds: [b2.id], values: ['Primary', 'Hover'] },
        { shapeIds: [c.id], values: ['Secondary', 'Default'] },
      ],
    });
    expect(plan.atomic).toBe(true);
    const post = apply(file, plan);
    const comps = variantComponents(post, plan.variantId);
    expect(comps.map((x) => [x.path, x.name])).toEqual([
      ['Controls', 'Button'],
      ['Controls', 'Button'],
      ['Controls', 'Button'],
    ]);
    expect(comps.map((x) => x.variantProperties)).toEqual([
      [
        { name: 'Type', value: 'Primary' },
        { name: 'State', value: 'Default' },
      ],
      [
        { name: 'Type', value: 'Primary' },
        { name: 'State', value: 'Hover' },
      ],
      [
        { name: 'Type', value: 'Secondary' },
        { name: 'State', value: 'Default' },
      ],
    ]);
    const o = objectsOf(post, file.pageId);
    expect(o[plan.variantId]).toMatchObject({
      name: 'Controls / Button',
      isVariantContainer: true,
    });
    expect(o[a.id]).toMatchObject({ variantName: 'Primary, Default', name: 'Controls / Button' });
    const r = resolveComponentRef(post, [], {
      component: 'Controls / Button',
      variant: 'Type=Secondary',
    });
    expect(r.variant).toBe('Type=Secondary, State=Default');
  });
});

describe('references resolve to the exact component', () => {
  function set3() {
    let file: ReplicaFile = makeFile();
    const pageId = file.data.pages[0]!;
    const a = frame({ name: 'Button / Primary', x: 0, y: 0, width: 100, height: 40 });
    const b = frame({ name: 'Button / Secondary', x: 150, y: 0, width: 120, height: 40 });
    seed(file, pageId, [a, b]);
    const ca = planCreateComponent(file, { pageId, shapeIds: [a.id] });
    file = apply(file, ca);
    const cb = planCreateComponent(file, { pageId, shapeIds: [b.id] });
    file = apply(file, cb);
    file = apply(file, planCombineAsVariants(file, { pageId, mainIds: [a.id, b.id] }));
    const add = planAddVariant(file, cb.componentId);
    file = apply(file, add);
    return {
      file,
      pageId,
      primary: ca.componentId,
      secondary: cb.componentId,
      third: add.componentId,
    };
  }

  it('an exact id is that component, never the set default', () => {
    const s = set3();
    for (const id of [s.secondary, s.third]) {
      const r = resolveComponentRef(s.file, [], { component: id });
      expect(r.componentId).toBe(id);
      expect(r.defaulted).toBeUndefined();
      expect(r.warnings).toEqual([]);
    }
  });

  it('a set name without a variant takes the default variant and says so', () => {
    const s = set3();
    const r = resolveComponentRef(s.file, [], { component: 'Button' });
    expect(r.componentId).toBe(s.primary);
    expect(r.defaulted).toBe(true);
    expect(r.warnings.join()).toMatch(/default variant/);
  });

  it('an id plus a variant narrows from that component', () => {
    const s = set3();
    const r = resolveComponentRef(s.file, [], {
      component: s.third,
      variant: 'Property 1=Secondary',
    });
    expect(r.componentId).toBe(s.secondary);
  });

  it('every op that takes a component acts on the one referenced', () => {
    const s = set3();
    // add-variant on Secondary duplicates Secondary
    const add = planAddVariant(
      s.file,
      resolveComponentRef(s.file, [], { component: s.secondary }).componentId,
    );
    const post = apply(s.file, add);
    const comps = post.data.components as Rec;
    // the duplicate is Secondary's (120 wide), with a fresh value like the editor's
    expect(objectsOf(post, s.pageId)[comps[add.componentId].mainInstanceId]!['width']).toBe(120);
    expect(comps[add.componentId].variantProperties[0].value).toMatch(/^Value \d+$/);
    // set-variant-property on the third variant changes the third variant
    const third = resolveComponentRef(post, [], { component: s.third }).componentId;
    const after = apply(post, planSetVariantPropertyValue(post, third, 0, 'Ghost'));
    expect((after.data.components as Rec)[s.third].variantProperties[0].value).toBe('Ghost');
    expect((after.data.components as Rec)[s.primary].variantProperties[0].value).toBe('Primary');
    // rename, delete and instantiate by id
    const inst = planInstantiate(
      post,
      null,
      resolveComponentRef(post, [], { component: s.secondary }).componentId,
      {
        pageId: s.pageId,
        x: 0,
        y: 500,
      },
    );
    expect(objectsOf(apply(post, inst), s.pageId)[inst.copyId]!['componentId']).toBe(s.secondary);
    const del = apply(
      post,
      planDeleteComponent(post, resolveComponentRef(post, [], { component: s.third }).componentId),
    );
    expect((del.data.components as Rec)[s.third].deleted).toBe(true);
    expect((del.data.components as Rec)[s.secondary].deleted).toBeUndefined();
  });
});

describe('combine names', () => {
  function two(names: [string, string]) {
    let file: ReplicaFile = makeFile();
    const pageId = file.data.pages[0]!;
    const a = frame({ name: names[0], x: 0, y: 0, width: 100, height: 40 });
    const b = frame({ name: names[1], x: 150, y: 0, width: 100, height: 40 });
    seed(file, pageId, [a, b]);
    file = apply(file, planCreateComponent(file, { pageId, shapeIds: [a.id] }));
    file = apply(file, planCreateComponent(file, { pageId, shapeIds: [b.id] }));
    return { file, pageId, a: a.id, b: b.id };
  }

  it('no common path: "Component", values from the names (as the editor)', () => {
    const s = two(['Primary', 'Secondary']);
    const c = planCombineAsVariants(s.file, { pageId: s.pageId, mainIds: [s.a, s.b] });
    const o = objectsOf(apply(s.file, c), s.pageId);
    expect(o[c.variantId]!['name']).toBe('Component');
    expect([o[s.a]!['variantName'], o[s.b]!['variantName']]).toEqual(['Primary', 'Secondary']);
  });

  it('a given name names the set, the mains and the components', () => {
    const s = two(['Primary', 'Secondary']);
    const c = planCombineAsVariants(s.file, {
      pageId: s.pageId,
      mainIds: [s.a, s.b],
      name: 'Forms / Button',
    });
    const post = apply(s.file, c);
    const o = objectsOf(post, s.pageId);
    expect(o[c.variantId]!['name']).toBe('Forms / Button');
    expect([o[s.a]!['name'], o[s.b]!['name']]).toEqual(['Forms / Button', 'Forms / Button']);
    expect([o[s.a]!['variantName'], o[s.b]!['variantName']]).toEqual(['Primary', 'Secondary']);
    for (const comp of variantComponents(post, c.variantId))
      expect([comp.path, comp.name]).toEqual(['Forms', 'Button']);
  });

  function navItems() {
    let file: ReplicaFile = makeFile();
    const pageId = file.data.pages[0]!;
    const names = [
      'Nav item / Active / Row',
      'Nav item / Inactive / Row',
      'Nav item / Active / Stacked',
      'Nav item / Inactive / Stacked',
    ];
    const ids = names.map((name, i) => {
      const f = frame({ name, x: i * 150, y: 0, width: 100, height: 40 });
      seed(file, pageId, [f]);
      return f.id;
    });
    for (const id of ids) file = apply(file, planCreateComponent(file, { pageId, shapeIds: [id] }));
    return { file, pageId, ids };
  }

  it('properties name the path columns; the result lists the canonical set', () => {
    const s = navItems();
    const c = planCombineAsVariants(s.file, {
      pageId: s.pageId,
      mainIds: s.ids,
      properties: ['State', 'Layout'],
    });
    expect(c.summary).toBe('Nav item: State=Active|Inactive, Layout=Row|Stacked');
    expect(c.properties).toEqual([
      { name: 'State', values: ['Active', 'Inactive'] },
      { name: 'Layout', values: ['Row', 'Stacked'] },
    ]);
    expect(c.warnings).toEqual([]);
    const post = apply(s.file, c);
    for (const comp of variantComponents(post, c.variantId))
      expect(comp.variantProperties!.map((p) => p.name)).toEqual(['State', 'Layout']);
    // fewer names: the rest keep Property N; without: Penpot's defaults
    const one = planCombineAsVariants(s.file, {
      pageId: s.pageId,
      mainIds: s.ids,
      properties: ['State'],
    });
    expect(one.summary).toBe('Nav item: State=Active|Inactive, Property 2=Row|Stacked');
    expect(planCombineAsVariants(s.file, { pageId: s.pageId, mainIds: s.ids }).summary).toBe(
      'Nav item: Property 1=Active|Inactive, Property 2=Row|Stacked',
    );
  });

  it('properties: too many names is refused; a normalised one is warned', () => {
    const s = navItems();
    expect(() =>
      planCombineAsVariants(s.file, {
        pageId: s.pageId,
        mainIds: s.ids,
        properties: ['A', 'B', 'C'],
      }),
    ).toThrow(/3 property names for 2 value column/);
    const c = planCombineAsVariants(s.file, {
      pageId: s.pageId,
      mainIds: s.ids,
      properties: ['State, mode', 'State mode'],
    });
    expect(c.summary).toBe('Nav item: State mode=Active|Inactive, State mode (1)=Row|Stacked');
    expect(c.warnings).toEqual([
      'property name "State, mode" stored as "State mode" ("," and "=" are not allowed)',
      'property name "State mode" stored as "State mode (1)" (made unique)',
    ]);
  });

  it('a value with a comma in a main name is warned', () => {
    const s = two(['Tag / On, big', 'Tag / Off']);
    const c = planCombineAsVariants(s.file, { pageId: s.pageId, mainIds: [s.a, s.b] });
    expect(c.summary).toBe('Tag: Property 1=On big|Off');
    expect(c.warnings).toEqual([
      'value (from "Tag / On, big") "On, big" stored as "On big" ("," and "=" are not allowed)',
    ]);
  });
});

describe('property names Penpot normalises', () => {
  it('warn with the stored form; lookups by the original spelling still find it', () => {
    const s = (() => {
      let file: ReplicaFile = makeFile();
      const pageId = file.data.pages[0]!;
      const a = frame({ name: 'Nav / A', x: 0, y: 0, width: 100, height: 40 });
      const b = frame({ name: 'Nav / B', x: 150, y: 0, width: 100, height: 40 });
      seed(file, pageId, [a, b]);
      const ca = planCreateComponent(file, { pageId, shapeIds: [a.id] });
      file = apply(file, ca);
      const cb = planCreateComponent(file, { pageId, shapeIds: [b.id] });
      file = apply(file, cb);
      const comb = planCombineAsVariants(file, { pageId, mainIds: [a.id, b.id] });
      file = apply(file, comb);
      return { file, pageId, variantId: comb.variantId, ca: ca.componentId, cb: cb.componentId };
    })();
    let file = s.file;
    const add = planAddVariantProperty(file, s.variantId, {
      name: 'Destination, state & layout',
      value: 'Home, row',
    });
    expect(add.warnings).toEqual([
      'property name "Destination, state & layout" stored as "Destination state & layout" ("," and "=" are not allowed)',
      'value "Home, row" stored as "Home row" ("," and "=" are not allowed)',
    ]);
    file = apply(file, add);
    const props = getComponentProps(file, s.ca);
    expect(props.map((p) => p.name)).toEqual(['Property 1', 'Destination state & layout']);
    expect(propertyIndex(props, 'Destination, state & layout')).toBe(1);
    expect(propertyIndex(props, 'Nope')).toBe(-1);
    expect(normalizePropertyText(' a=b, c ')).toBe('ab c');
    const ren = planRenameVariantProperty(file, s.variantId, 1, 'Where=');
    expect(ren.warnings).toEqual([
      'property name "Where=" stored as "Where" ("," and "=" are not allowed)',
    ]);
    const val = planSetVariantPropertyValue(file, s.cb, 1, 'Away, stacked');
    expect(val.warnings).toEqual([
      'value "Away, stacked" stored as "Away stacked" ("," and "=" are not allowed)',
    ]);
    file = apply(file, val);
    expect(() => planRenameVariantProperty(file, s.variantId, 1, ',=')).toThrow(
      /invalid property name ",=" \(empty without "," and "="\)/,
    );
    expect(() => planAddVariantProperty(file, s.variantId, { value: 'x'.repeat(61) })).toThrow(
      /over 60 characters/,
    );
    // switch by the original spelling of both property and value
    const inst = planInstantiate(file, null, s.ca, { pageId: s.pageId, x: 0, y: 300 });
    file = apply(file, inst);
    const sw = planSwitchVariant(file, [], inst.copyId, {
      property: 'Destination, state & layout',
      value: 'Away, stacked',
    });
    expect(sw.componentId).toBe(s.cb);
  });
});

function getComponentProps(file: ReplicaFile, id: Uuid) {
  return ((file.data.components as Rec)[id].variantProperties ?? []) as Array<{
    name: string;
    value: string;
  }>;
}

describe('instantiate into a flex parent: visual order', () => {
  function row(dir = 'row') {
    const k = kit();
    const r = frame({
      name: 'Row',
      x: 0,
      y: 1000,
      width: 600,
      height: 100,
      layout: 'flex',
      layoutFlexDir: dir,
    });
    const a = rect({
      name: 'A',
      parentId: r.id,
      frameId: r.id,
      x: 10,
      y: 1010,
      width: 20,
      height: 20,
    });
    const b = rect({
      name: 'B',
      parentId: r.id,
      frameId: r.id,
      x: 40,
      y: 1010,
      width: 20,
      height: 20,
    });
    seed(k.file, k.pageId, [r, a, b]);
    return { ...k, row: r.id, a: a.id, b: b.id };
  }
  const shapesOf = (f: ReplicaFile, p: Uuid, id: Uuid) => objectsOf(f, p)[id]!['shapes'] as Uuid[];
  const put = (s: ReturnType<typeof row>, opts: Rec) => {
    const plan = planInstantiate(s.file, null, s.ids['btnComp']!, {
      pageId: s.pageId,
      parentId: s.row,
      x: 0,
      y: 1000,
      ...opts,
    });
    return { list: shapesOf(apply(s.file, plan), s.pageId, s.row), id: plan.copyId };
  };

  it('row: Penpot lays out shapes last-first; a new copy goes visually last', () => {
    const s = row();
    // visual order now: B, A (shapes [A, B])
    const d = put(s, {});
    expect(d.list).toEqual([d.id, s.a, s.b]);
    const first = put(s, { index: 0 });
    expect(first.list).toEqual([s.a, s.b, first.id]);
    const mid = put(s, { index: 1 });
    expect(mid.list).toEqual([s.a, mid.id, s.b]);
    // above = visually right before, below = visually right after
    const before = put(s, { above: s.b });
    expect(before.list).toEqual([s.a, s.b, before.id]);
    const between = put(s, { above: s.a });
    expect(between.list).toEqual([s.a, between.id, s.b]);
    const after = put(s, { below: s.a });
    expect(after.list).toEqual([after.id, s.a, s.b]);
  });

  it('above / below without a parent: the sibling’s parent', () => {
    const s = row();
    const plan = planInstantiate(s.file, null, s.ids['btnComp']!, {
      pageId: s.pageId,
      x: 0,
      y: 1000,
      above: s.a,
    });
    const post = apply(s.file, plan);
    expect(objectsOf(post, s.pageId)[plan.copyId]!['parentId']).toBe(s.row);
    expect(shapesOf(post, s.pageId, s.row)).toEqual([s.a, plan.copyId, s.b]);
    expect(() =>
      planInstantiate(s.file, null, s.ids['btnComp']!, {
        pageId: s.pageId,
        below: uuid(),
      }),
    ).toThrow(/not found/);
  });

  it('row-reverse / column-reverse: visual order is shapes order', () => {
    const s = row('row-reverse');
    const d = put(s, {});
    expect(d.list).toEqual([s.a, s.b, d.id]);
    const first = put(s, { index: 0 });
    expect(first.list).toEqual([first.id, s.a, s.b]);
  });

  it('no layout: index is the layer index (unchanged)', () => {
    const k = kit();
    const plan = planInstantiate(k.file, null, k.ids['btnComp']!, {
      pageId: k.pageId,
      parentId: k.ids['host'],
      x: 0,
      y: 600,
      index: 0,
    });
    expect(shapesOf(apply(k.file, plan), k.pageId, k.ids['host']!)[0]).toBe(plan.copyId);
  });
});

describe('second verification run', () => {
  it('swap in a flex row keeps the copy id and its place in the flow; the diff says replaced', () => {
    const k = kit();
    const r = frame({
      name: 'Row',
      x: 0,
      y: 1000,
      width: 600,
      height: 100,
      layout: 'flex',
      layoutFlexDir: 'row',
    });
    seed(k.file, k.pageId, [r]);
    let file: ReplicaFile = k.file;
    const copies: Uuid[] = [];
    for (let i = 0; i < 3; i++) {
      const p = planInstantiate(file, null, k.ids['btnComp']!, {
        pageId: k.pageId,
        parentId: r.id,
        x: 0,
        y: 1000,
      });
      file = apply(file, p);
      copies.push(p.copyId);
    }
    const before = objectsOf(file, k.pageId)[r.id]!['shapes'] as Uuid[];
    const mid = before[1]!;
    const plan = planSwap(file, [], mid, k.ids['otherComp']!);
    const post = apply(file, plan);
    expect(objectsOf(post, k.pageId)[r.id]!['shapes']).toEqual(before);
    expect(objectsOf(post, k.pageId)[mid]!['componentId']).toBe(k.ids['otherComp']);
    // what Penpot emits: del-obj, add-obj (appended), mov-objects to the old index
    expect(
      plan.changes.find((c) => c.type === 'add-obj' && (c as Rec)['id'] === mid),
    ).not.toHaveProperty('index');
    expect(plan.changes.some((c) => c.type === 'mov-objects' && (c as Rec)['index'] === 1)).toBe(
      true,
    );
    const d = plan.diff.find((x) => x.id === mid)!;
    expect(d).toMatchObject({ kind: 'modified' });
    expect(d.attrs).toEqual(expect.arrayContaining(['replaced', 'componentId']));
  });

  it('a layer reference: refused when ambiguous (with candidates), by id, by path', () => {
    const k = kit();
    const inst = planInstantiate(k.file, null, k.ids['cardComp']!, {
      pageId: k.pageId,
      x: 0,
      y: 2000,
    });
    const file = apply(k.file, inst);
    const o = objectsOf(file, k.pageId);
    const [title, nested] = o[inst.copyId]!['shapes'] as Uuid[];
    const [bg, label] = o[nested!]!['shapes'] as Uuid[];
    expect(resolveLayer(file, [], inst.copyId, label!)).toBe(label);
    expect(resolveLayer(file, [], inst.copyId, 'Button / Label')).toBe(label);
    expect(resolveLayer(file, [], inst.copyId, 'Card / Button / Bg')).toBe(bg);
    expect(resolveLayer(file, [], inst.copyId, 'Title')).toBe(title);
    // make two layers share a name
    let renamed = apply(file, planOverride(file, label!, { name: 'Thing' }));
    renamed = apply(renamed, planOverride(renamed, bg!, { name: 'Thing' }));
    expect(() => resolveLayer(renamed, [], inst.copyId, 'Thing')).toThrow(
      new RegExp(`matches 2 layers.*Card / Button / Thing \\(${bg}\\).*\\(${label}\\)`),
    );
    expect(() => resolveLayer(file, [], inst.copyId, k.ids['bg']!)).toThrow(/not found in copy/);
    const m = mapOverrides(renamed, [], inst.copyId, ['Thing']);
    expect(m.ids).toEqual({});
    expect(m.candidates['Thing']!.map((c) => c.id).sort()).toEqual([bg, label].sort());
  });

  it('instantiate: a negative index counts from the end', () => {
    const k = kit();
    const a = rect({ parentId: k.ids['host'], frameId: k.ids['host'], x: 0, y: 600 });
    seed(k.file, k.pageId, [a]);
    const plan = planInstantiate(k.file, null, k.ids['btnComp']!, {
      pageId: k.pageId,
      parentId: k.ids['host'],
      x: 0,
      y: 600,
      index: -1,
    });
    expect(
      (objectsOf(apply(k.file, plan), k.pageId)[k.ids['host']!]!['shapes'] as Uuid[]).at(-1),
    ).toBe(plan.copyId);
  });
});

describe('third verification run: no noise', () => {
  function set2() {
    let file: ReplicaFile = makeFile();
    const pageId = file.data.pages[0]!;
    const a = frame({ name: 'Button / Primary', x: 0, y: 0, width: 100, height: 40 });
    const b = frame({ name: 'Button / Secondary', x: 150, y: 0, width: 100, height: 40 });
    seed(file, pageId, [a, b]);
    const ca = planCreateComponent(file, { pageId, shapeIds: [a.id] });
    file = apply(file, ca);
    const cb = planCreateComponent(file, { pageId, shapeIds: [b.id] });
    file = apply(file, cb);
    const comb = planCombineAsVariants(file, { pageId, mainIds: [a.id, b.id] });
    file = apply(file, comb);
    return { file, pageId, a: ca.componentId, b: cb.componentId, set: comb.variantId };
  }

  it('a set-level reference does not warn about the default variant', () => {
    const s = set2();
    expect(resolveComponentRef(s.file, [], { component: 'Button', scope: 'set' }).warnings).toEqual(
      [],
    );
    expect(resolveComponentRef(s.file, [], { component: 'Button' }).warnings).toHaveLength(1);
  });

  it('variant set validity is checked on the final state of the plan', () => {
    const s = set2();
    // one op that leaves two equal variants: warned
    const bad = planSetVariantPropertyValue(s.file, s.b, 0, 'Primary');
    expect(bad.warnings.join()).toMatch(/has two variants with Property 1=Primary/);
    // the same, fixed by a later op of the same plan: no warning
    const fixed = composePlans(s.file, [
      (f) => planSetVariantPropertyValue(f, s.b, 0, 'Primary'),
      (f) => planSetVariantPropertyValue(f, s.a, 0, 'Brand'),
    ]);
    expect(fixed.warnings.filter((w) => /two variants/.test(w))).toEqual([]);
  });
});
