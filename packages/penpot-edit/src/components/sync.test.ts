import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { applyChanges } from '../apply/index.ts';
import { SYNC_ATTRS } from '../apply/touched.ts';
import { TOKEN_ATTR_KEYS } from '../tokens/attributes.ts';
import { compareReplicas } from '../conformance/compare.ts';
import { executeUndo, executeWrite } from '../execute.ts';
import { invertChanges } from '../inverse.ts';
import { Journal } from '../journal.ts';
import { ReplicaStore } from '../replica.ts';
import { moveShape, type StoredGeometry } from '@penpot-tools/penpot-geom';
import { withLayout } from '../layout/index.ts';
import { simulate } from '../simulate.ts';
import { FakePenpotClient, frame, makeFile, objectsOf, rect, seed } from '../testing/index.ts';
import type { ReplicaFile, Shape, Uuid, WritePlan } from '../types.ts';
import {
  planCombineAsVariants,
  planCreateComponent,
  planInstantiate,
  planOverride,
} from './index.ts';
import { attrEqual, syncPlan, tokenAttrsOf, withComponentSync } from './sync.ts';

type Rec = Record<string, any>;
const ch = (c: unknown) => c as Change;

function content(text: string, fontSize = '14') {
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
                fontSize,
                fontWeight: '400',
                fontStyle: 'normal',
                fills: [{ fillColor: '#000000', fillOpacity: 1 }],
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

function step(file: ReplicaFile, plan: WritePlan): ReplicaFile {
  const post = structuredClone(file);
  applyChanges(post, plan.changes);
  return post;
}

/** Sync `changes`, apply, check the inverse restores everything (copies included). */
function synced(file: ReplicaFile, changes: Change[]) {
  const res = withComponentSync(file, changes);
  const sim = simulate(file, res.changes);
  expect(sim.hazards).toEqual([]);
  expect(sim.structure).toEqual([]);
  const post = structuredClone(file);
  applyChanges(post, res.changes);
  const back = structuredClone(post);
  applyChanges(back, invertChanges(file, res.changes));
  expect(compareReplicas(back, file)).toEqual([]);
  return { res, post, o: objectsOf(post, (file as Rec)['pageId'] ?? file.data.pages[0]!) };
}

/**
 * Button main (Bg, Label, Dot); Card main with a nested Button copy;
 * copies: b1 (plain), b2 (Bg fill overridden, Label text overridden), c1 (Card).
 */
function kit() {
  let file: ReplicaFile = makeFile();
  const pageId = file.data.pages[0]!;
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
  const lb = text({
    name: 'Label',
    x: 10,
    y: 10,
    width: 80,
    height: 20,
    parentId: btn.id,
    frameId: btn.id,
    text: 'Click',
  });
  const dot = rect({
    name: 'Dot',
    x: 100,
    y: 5,
    width: 10,
    height: 10,
    parentId: btn.id,
    frameId: btn.id,
  });
  const card = frame({ name: 'Card', x: 0, y: 200, width: 300, height: 200 });
  seed(file, pageId, [btn, bg, lb, dot, card]);
  const bc = planCreateComponent(file, { pageId, shapeIds: [btn.id] });
  file = step(file, bc);
  const nested = planInstantiate(file, null, bc.componentId, {
    pageId,
    parentId: card.id,
    x: 20,
    y: 300,
  });
  file = step(file, nested);
  const cc = planCreateComponent(file, { pageId, shapeIds: [card.id] });
  file = step(file, cc);
  const b1 = planInstantiate(file, null, bc.componentId, { pageId, x: 400, y: 0 });
  file = step(file, b1);
  const b2 = planInstantiate(file, null, bc.componentId, { pageId, x: 600, y: 0 });
  file = step(file, b2);
  const c1 = planInstantiate(file, null, cc.componentId, { pageId, x: 400, y: 200 });
  file = step(file, c1);
  const o = objectsOf(file, pageId);
  const kids = (id: Uuid) => o[id]!['shapes'] as Uuid[];
  file = step(
    file,
    planOverride(file, kids(b2.copyId)[0]!, { fills: [{ fillColor: '#00FF00', fillOpacity: 1 }] }),
  );
  file = step(file, planOverride(file, kids(b2.copyId)[1]!, { text: 'Buy' }));
  const c1nested = kids(c1.copyId)[0]!;
  return {
    file,
    pageId,
    ids: {
      btn: btn.id,
      bg: bg.id,
      lb: lb.id,
      dot: dot.id,
      card: card.id,
      nested: nested.copyId,
      b1: b1.copyId,
      b2: b2.copyId,
      c1: c1.copyId,
      c1nested,
    },
    comps: { button: bc.componentId, card: cc.componentId },
    part: (copy: Uuid, i: number) => kids(copy)[i]!,
  };
}

const set = (pageId: Uuid, id: Uuid, attrs: Rec) =>
  ch({
    type: 'mod-obj',
    pageId,
    id,
    operations: Object.entries(attrs).map(([attr, val]) => ({ type: 'set', attr, val })),
  });

describe('component sync: attributes', () => {
  it('fills reach every copy, through nested copies and copies of copies; touched copies keep theirs', () => {
    const k = kit();
    const red = [{ fillColor: '#FF0000', fillOpacity: 1 }];
    const { res, o } = synced(k.file, [set(k.pageId, k.ids.bg, { fills: red })]);
    expect(o[k.part(k.ids.b1, 0)]!['fills']).toEqual(red);
    expect(o[k.part(k.ids.b2, 0)]!['fills']).toEqual([{ fillColor: '#00FF00', fillOpacity: 1 }]);
    expect(o[k.part(k.ids.nested, 0)]!['fills']).toEqual(red);
    expect(o[k.part(k.ids.c1nested, 0)]!['fills']).toEqual(red);
    // synced shapes are not marked touched
    expect(o[k.part(k.ids.b1, 0)]!['touched']).toBeUndefined();
    expect(res.components.map((c) => c.name)).toEqual(['Button', 'Card']);
    expect(res.copies.map((c) => c.copyId).sort()).toEqual(
      [k.ids.b1, k.ids.nested, k.ids.c1].sort(),
    );
    const mods = res.added.filter((c) => c.type === 'mod-obj') as Rec[];
    expect(
      mods.every((m) => m['operations'].every((op: Rec) => op['ignoreTouched'] === true)),
    ).toBe(true);
  });

  it('text: a copy with its text overridden keeps the text and takes the new style', () => {
    const k = kit();
    const { o } = synced(k.file, [set(k.pageId, k.ids.lb, { content: content('Press', '20') })]);
    const leaf = (id: Uuid) => (o[id]!['content'] as Rec)['children'][0].children[0].children[0];
    expect(leaf(k.part(k.ids.b1, 1))).toMatchObject({
      text: 'Press',
      fontSize: '20',
      fontId: 'sourcesanspro',
    });
    expect(leaf(k.part(k.ids.b2, 1))).toMatchObject({ text: 'Buy', fontSize: '20' });
    expect(leaf(k.part(k.ids.c1nested, 1))).toMatchObject({ text: 'Press', fontSize: '20' });
  });

  it('geometry is synced relative to the copy root; touched geometry is kept', () => {
    const k = kit();
    const sr = { x: 90, y: 20, width: 30, height: 10, x1: 90, y1: 20, x2: 120, y2: 30 };
    const pts = [
      { x: 90, y: 20 },
      { x: 120, y: 20 },
      { x: 120, y: 30 },
      { x: 90, y: 30 },
    ];
    const file = step(k.file, planOverride(k.file, k.part(k.ids.b2, 2), { x: 605, y: 2 }));
    const { o } = synced(file, [
      set(k.pageId, k.ids.dot, { x: 90, y: 20, width: 30, selrect: sr, points: pts }),
    ]);
    expect(o[k.part(k.ids.b1, 2)]).toMatchObject({ x: 490, y: 20, width: 30 });
    expect(o[k.part(k.ids.b1, 2)]!['selrect']).toMatchObject({ x: 490, x2: 520 });
    expect(o[k.part(k.ids.c1nested, 2)]).toMatchObject({ x: 510, y: 320, width: 30 });
    expect(o[k.part(k.ids.b2, 2)]).toMatchObject({ x: 605, y: 2, width: 10 });
  });

  it('layout, visibility, radius and applied tokens', () => {
    const k = kit();
    const { o } = synced(k.file, [
      set(k.pageId, k.ids.btn, {
        layout: 'flex',
        layoutFlexDir: 'row',
        layoutGap: { rowGap: 0, columnGap: 8 },
      }),
      set(k.pageId, k.ids.dot, { hidden: true, r1: 4 }),
      set(k.pageId, k.ids.bg, { appliedTokens: { fill: 'color.primary', r1: 'radius.m' } }),
    ]);
    expect(o[k.ids.b1]).toMatchObject({
      layout: 'flex',
      layoutFlexDir: 'row',
      layoutGap: { rowGap: 0, columnGap: 8 },
    });
    expect(o[k.part(k.ids.b1, 2)]).toMatchObject({ hidden: true, r1: 4 });
    expect(o[k.part(k.ids.b1, 0)]!['appliedTokens']).toEqual({
      fill: 'color.primary',
      r1: 'radius.m',
    });
    // b2 has fill-group touched: the fill token is not synced, the radius one is
    expect(o[k.part(k.ids.b2, 0)]!['appliedTokens']).toEqual({ r1: 'radius.m' });
  });

  it('gap tokens follow the gap; a copy that overrode its gap keeps value and token', () => {
    // Main with gap 16 bound to space.4; b1 plain, b2 with its own gap (space.2).
    let { file, pageId, ids } = kit();
    const gap = (g: number) => ({ rowGap: g, columnGap: g });
    file = step(file, {
      ...syncPlan(file, {
        changes: [
          set(pageId, ids.btn, {
            layout: 'flex',
            layoutGap: gap(16),
            appliedTokens: { rowGap: 'space.4', columnGap: 'space.4' },
          }),
        ],
        inverse: [],
        preconditions: [],
        diff: [],
        warnings: [],
        rootIds: [],
      }),
    });
    expect(objectsOf(file, pageId)[ids.b1]!['appliedTokens']).toEqual({
      rowGap: 'space.4',
      columnGap: 'space.4',
    });
    file = step(
      file,
      planOverride(file, ids.b2, {
        layoutGap: gap(8),
        appliedTokens: { rowGap: 'space.2', columnGap: 'space.2' },
      }),
    );
    // main → space.3 (12): untouched copies take value and binding
    let r = synced(file, [
      set(pageId, ids.btn, {
        layoutGap: gap(12),
        appliedTokens: { rowGap: 'space.3', columnGap: 'space.3' },
      }),
    ]);
    for (const id of [ids.b1, ids.nested, ids.c1nested]) {
      expect(r.o[id]!['layoutGap']).toEqual(gap(12));
      expect(r.o[id]!['appliedTokens']).toEqual({ rowGap: 'space.3', columnGap: 'space.3' });
    }
    expect(r.o[ids.b2]!['layoutGap']).toEqual(gap(8));
    expect(r.o[ids.b2]!['appliedTokens']).toEqual({ rowGap: 'space.2', columnGap: 'space.2' });
    // main unbinds its gap: the untouched copies lose the binding too
    r = synced(file, [set(pageId, ids.btn, { layoutGap: gap(12), appliedTokens: {} })]);
    expect(r.o[ids.b1]!['appliedTokens']).toEqual({});
    expect(r.o[ids.c1nested]!['appliedTokens']).toEqual({});
    expect(r.o[ids.b2]!['appliedTokens']).toEqual({ rowGap: 'space.2', columnGap: 'space.2' });
  });

  it('every token attribute follows some synced attribute', () => {
    const reached = new Set(Object.keys(SYNC_ATTRS).flatMap(tokenAttrsOf));
    expect(TOKEN_ATTR_KEYS.filter((t) => !reached.has(t))).toEqual([]);
  });

  it('a variant main edit reaches its copies', () => {
    let file: ReplicaFile = makeFile();
    const pageId = file.data.pages[0]!;
    const a = frame({ name: 'Tag / On', x: 0, y: 0, width: 50, height: 20 });
    const b = frame({ name: 'Tag / Off', x: 100, y: 0, width: 50, height: 20 });
    seed(file, pageId, [a, b]);
    const ca = planCreateComponent(file, { pageId, shapeIds: [a.id] });
    file = step(file, ca);
    file = step(file, planCreateComponent(file, { pageId, shapeIds: [b.id] }));
    file = step(file, planCombineAsVariants(file, { pageId, mainIds: [a.id, b.id] }));
    const inst = planInstantiate(file, null, ca.componentId, { pageId, x: 0, y: 300 });
    file = step(file, inst);
    const { o } = synced(file, [
      set(pageId, a.id, { fills: [{ fillColor: '#123456', fillOpacity: 1 }] }),
    ]);
    expect(o[inst.copyId]!['fills']).toEqual([{ fillColor: '#123456', fillOpacity: 1 }]);
  });
});

const kid = (o: Record<string, Rec>, copy: Uuid, i: number) => (o[copy]!['shapes'] as Uuid[])[i]!;

/**
 * A hugging flex button main (Label: a text of `growType`), one copy whose
 * label the editor overrode with a longer text: content without
 * ignoreTouched (content-group), the text's and the copy's new size with it
 * (commit-resize-text / layout reflow): 50 → 134 wide, two lines when
 * auto-height.
 */
function overriddenLabel(growType: 'auto-width' | 'auto-height' | 'fixed') {
  let file: ReplicaFile = makeFile();
  const pageId = file.data.pages[0]!;
  const btn = frame({
    name: 'Btn',
    x: 0,
    y: 0,
    width: 82,
    height: 36,
    layout: 'flex',
    layoutFlexDir: 'row',
    layoutGap: { rowGap: 0, columnGap: 0 },
    layoutPadding: { p1: 8, p2: 16, p3: 8, p4: 16 },
    layoutAlignItems: 'start',
    layoutJustifyContent: 'start',
    layoutItemHSizing: 'auto',
    layoutItemVSizing: 'auto',
  } as Rec);
  const lb = text({
    name: 'Label',
    x: 16,
    y: 8,
    width: 50,
    height: 20,
    parentId: btn.id,
    frameId: btn.id,
    text: 'Button',
  });
  (lb as Rec)['growType'] = growType;
  seed(file, pageId, [btn, lb]);
  const bc = planCreateComponent(file, { pageId, shapeIds: [btn.id] });
  file = step(file, bc);
  const cp = planInstantiate(file, null, bc.componentId, { pageId, x: 0, y: 100 });
  file = step(file, cp);
  const label = (objectsOf(file, pageId)[cp.copyId]!['shapes'] as Uuid[])[0]!;
  file = step(file, planOverride(file, label, { text: 'Text override longer' }));
  const [w, h] = growType === 'auto-width' ? [134, 20] : [50, 40];
  const box = (x: number, y: number, bw: number, bh: number) => ({
    x,
    y,
    width: bw,
    height: bh,
    selrect: { x, y, width: bw, height: bh, x1: x, y1: y, x2: x + bw, y2: y + bh },
    points: [
      { x, y },
      { x: x + bw, y },
      { x: x + bw, y: y + bh },
      { x, y: y + bh },
    ],
  });
  const resized = (id: Uuid, attrs: Rec) =>
    ch({
      type: 'mod-obj',
      pageId,
      id,
      operations: Object.entries(attrs).map(([attr, val]) => ({
        type: 'set',
        attr,
        val,
        ignoreTouched: true,
      })),
    });
  if (growType !== 'fixed') {
    applyChanges(file, [
      resized(label, box(16, 108, w, h)),
      resized(cp.copyId, box(0, 100, w + 32, h + 16)),
    ]);
  }
  const o = objectsOf(file, pageId);
  expect(o[label]!['touched']).toContain('content-group');
  expect(o[label]!['touched'] ?? []).not.toContain('geometry-group');
  return { file, pageId, main: btn.id, mainLabel: lb.id, copy: cp.copyId, label, w, h };
}

describe('component sync: a copy text overridden with a longer text (Penpot with-own-text-size)', () => {
  it('auto-width: keeps its own size, follows the main’s position; the hugging copy stays as wide', async () => {
    const k = overriddenLabel('auto-width');
    // the main's padding changes: its label moves, the copy's follows
    const change = set(k.pageId, k.main, { layoutPadding: { p1: 10, p2: 20, p3: 10, p4: 20 } });
    const { o } = synced(k.file, [change]);
    expect(o[k.label]).toMatchObject({ width: 134, height: 20 });
    // with the layout pass and no text measurer (nothing re-measures it)
    const lay = await withLayout(k.file, withComponentSync(k.file, [change]).changes, {});
    const post = objectsOf(simulate(k.file, lay.changes).post, k.pageId);
    expect(post[k.label]).toMatchObject({ width: 134, x: 20, y: 110 });
    expect(post[k.copy]).toMatchObject({ width: 174, height: 40 });
  });

  it('a change to the main label’s size does not reach the overridden copy text', () => {
    const k = overriddenLabel('auto-width');
    const { o } = synced(k.file, [
      set(k.pageId, k.mainLabel, {
        width: 60,
        selrect: { x: 16, y: 8, width: 60, height: 20, x1: 16, y1: 8, x2: 76, y2: 28 },
      }),
    ]);
    expect(o[k.label]).toMatchObject({ width: 134, height: 20 });
  });

  it('auto-height: keeps its height, takes the main’s width', () => {
    const k = overriddenLabel('auto-height');
    const sr = { x: 16, y: 8, width: 70, height: 20, x1: 16, y1: 8, x2: 86, y2: 28 };
    const { o } = synced(k.file, [set(k.pageId, k.mainLabel, { width: 70, selrect: sr })]);
    expect(o[k.label]).toMatchObject({ width: 70, height: 40 });
  });

  it('fixed: the main’s size is synced as before', () => {
    const k = overriddenLabel('fixed');
    const sr = { x: 16, y: 8, width: 70, height: 30, x1: 16, y1: 8, x2: 86, y2: 38 };
    const { o } = synced(k.file, [
      set(k.pageId, k.mainLabel, { width: 70, height: 30, selrect: sr }),
    ]);
    expect(o[k.label]).toMatchObject({ width: 70, height: 30 });
  });
});

/**
 * `kit()` with b2's label overridden as Penpot's editor writes it
 * (`change-text`: every leaf carries the paragraph's attrs and a few of its
 * own, e.g. `lineHeight` 1.2, that the main's leaves do not have).
 */
function editorOverride() {
  const k = kit();
  const label = k.part(k.ids.b2, 1);
  const own = structuredClone(content('A much longer label')) as Rec;
  Object.assign(own['children'][0].children[0].children[0], {
    lineHeight: '1.2',
    textAlign: 'left',
    textDirection: 'ltr',
    typographyRefId: null,
  });
  const file = step(k.file, {
    changes: [set(k.pageId, label, { content: own })],
  } as unknown as WritePlan);
  expect(objectsOf(file, k.pageId)[label]!['touched']).toContain('content-group');
  const leaf = (o: Record<string, Rec>) =>
    (o[label]!['content'] as Rec)['children'][0].children[0].children[0] as Rec;
  return { ...k, file, label, own, leaf };
}

describe('component sync: a copy text the editor overrode', () => {
  it('a main edit that leaves its text alone does not rewrite the copy’s text', () => {
    const k = editorOverride();
    const red = [{ fillColor: '#FF0000', fillOpacity: 1 }];
    const { res, o } = synced(k.file, [set(k.pageId, k.ids.bg, { fills: red })]);
    expect(o[k.label]!['content']).toEqual(k.own);
    // b2 keeps its own fill and its own text: nothing synced, not listed
    expect(res.copies.map((c) => c.copyId)).not.toContain(k.ids.b2);
    expect(res.added.some((c) => (c as Rec)['id'] === k.label)).toBe(false);
  });

  it('a main moved as a whole syncs nothing', () => {
    const k = editorOverride();
    const o0 = objectsOf(k.file, k.pageId);
    const moves = [k.ids.btn, k.ids.bg, k.ids.lb, k.ids.dot].map((id) =>
      set(k.pageId, id, moveShape(o0[id] as unknown as StoredGeometry, 0, 300) as Rec),
    );
    const { res, o } = synced(k.file, moves);
    expect(res.copies).toEqual([]);
    expect(o[k.label]!['content']).toEqual(k.own);
  });

  it('path data is compared by its numbers, not their spelling (the editor saves `816.0`)', () => {
    let file: ReplicaFile = makeFile();
    const pageId = file.data.pages[0]!;
    const icon = frame({ name: 'Icon', x: 0, y: 0, width: 20, height: 20 });
    const star = {
      ...rect({ name: 'Star', x: 0, y: 0, width: 10, height: 10, parentId: icon.id }),
      type: 'path',
      frameId: icon.id,
      content: 'M0,0L10,0L10,10Z',
    } as unknown as Shape;
    seed(file, pageId, [icon, star]);
    const c = planCreateComponent(file, { pageId, shapeIds: [icon.id] });
    file = step(file, c);
    const cp = planInstantiate(file, null, c.componentId, { pageId, x: 100, y: 0 });
    file = step(file, cp);
    const copyStar = (objectsOf(file, pageId)[cp.copyId]!['shapes'] as Uuid[])[0]!;
    // as the editor stores it after a save
    objectsOf(file, pageId)[copyStar]!['content'] = 'M100.0,0.0L110.0,0.0L110.0,10.0Z';
    const red = [{ fillColor: '#FF0000', fillOpacity: 1 }];
    const { res } = synced(file, [set(pageId, star.id, { fills: red })]);
    expect(res.copies.map((x) => x.attrs)).toEqual([['fills']]);
    // what a reset or a library sync (no state before the write) compares
    const p = (content: string) => ({ content });
    expect(attrEqual('content', p('M100,0L110,0Z'), p('M100.0,0.0L110.0,0.0Z'))).toBe(true);
    expect(attrEqual('content', p('M100,0L110,0Z'), p('M100.0,0.0L110.5,0.0Z'))).toBe(false);
    expect(attrEqual('content', p('M100,0L110,0Z'), p('M100,0C110,0Z'))).toBe(false);
  });

  it('a main text change is synced and keeps the leaf attrs only the copy has', () => {
    const k = editorOverride();
    const { o } = synced(k.file, [set(k.pageId, k.ids.lb, { content: content('Press', '20') })]);
    expect(k.leaf(o)).toMatchObject({
      text: 'A much longer label',
      fontSize: '20',
      lineHeight: '1.2',
      textAlign: 'left',
      textDirection: 'ltr',
    });
  });
});

describe('component sync: structure', () => {
  it('a child added to a main is added to every copy at the same index', () => {
    const k = kit();
    const bar = rect({
      name: 'Bar',
      x: 5,
      y: 30,
      width: 20,
      height: 5,
      parentId: k.ids.btn,
      frameId: k.ids.btn,
    });
    const { o } = synced(k.file, [
      ch({
        type: 'add-obj',
        pageId: k.pageId,
        id: bar.id,
        obj: bar,
        parentId: k.ids.btn,
        frameId: k.ids.btn,
      }),
    ]);
    const b1kid = o[kid(o, k.ids.b1, 3)]!;
    expect(b1kid).toMatchObject({
      name: 'Bar',
      shapeRef: bar.id,
      x: 405,
      y: 30,
      parentId: k.ids.b1,
      frameId: k.ids.b1,
    });
    expect(b1kid['touched']).toBeUndefined();
    const nestedBar = o[kid(o, k.ids.nested, 3)]!;
    expect(nestedBar).toMatchObject({ shapeRef: bar.id, x: 25, y: 330 });
    // copy of a copy: references the Bar of the nested copy in the Card main
    expect(o[kid(o, k.ids.c1nested, 3)]).toMatchObject({
      shapeRef: nestedBar['id'],
      x: 425,
      y: 330,
    });
  });

  it('a child removed from a main is removed from the copies (even overridden ones)', () => {
    const k = kit();
    const touchedBg = k.part(k.ids.b2, 0);
    const { o } = synced(k.file, [ch({ type: 'del-obj', pageId: k.pageId, id: k.ids.bg })]);
    expect(o[kid(o, k.ids.b1, 0)]!['name']).toBe('Label');
    expect(o[touchedBg]).toBeUndefined();
    expect((o[k.ids.c1nested]!['shapes'] as Uuid[]).length).toBe(2);
  });

  it('a reorder in the main reorders the copies', () => {
    const k = kit();
    const { res, o } = synced(k.file, [
      ch({
        type: 'mov-objects',
        pageId: k.pageId,
        parentId: k.ids.btn,
        shapes: [k.ids.dot],
        index: 0,
      }),
    ]);
    expect(o[kid(o, k.ids.b1, 0)]!['name']).toBe('Dot');
    expect(o[kid(o, k.ids.c1nested, 0)]!['name']).toBe('Dot');
    expect(res.added.filter((c) => c.type === 'mov-objects')).toHaveLength(4);
  });

  it('nothing to do when no main is touched (and no clone of the file)', () => {
    const k = kit();
    const res = withComponentSync(k.file, [set(k.pageId, k.part(k.ids.b1, 0), { opacity: 0.5 })]);
    expect(res.added).toEqual([]);
  });
});

describe('component sync in executeWrite', () => {
  const dir = mkdtempSync(join(tmpdir(), 'penpot-sync-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('syncs, reports one diff entry per copy, guards the copies, and undo restores them', async () => {
    const k = kit();
    const client = new FakePenpotClient([k.file]);
    const store = new ReplicaStore(client);
    const journal = new Journal({ dir: join(dir, 'journal') });
    const common = { client, store, fileId: k.file.id, journal, lock: { dir: join(dir, 'locks') } };
    const plan: WritePlan = {
      changes: [set(k.pageId, k.ids.bg, { fills: [{ fillColor: '#FF0000', fillOpacity: 1 }] })],
      inverse: [],
      preconditions: [],
      diff: [],
      warnings: [],
      rootIds: [],
    };
    const res = await executeWrite({ ...common, plan });
    expect(res.status).toBe('written');
    expect(res.plan.componentSync).toEqual({ copies: 3, components: ['Button', 'Card'] });
    const synced = res.plan.diff.filter((d) => d.attrs?.[0]?.startsWith('synced from'));
    expect(synced.map((d) => d.id).sort()).toEqual([k.ids.b1, k.ids.nested, k.ids.c1].sort());
    expect(synced.find((d) => d.id === k.ids.b1)!.attrs).toEqual(['synced from "Button"', 'fills']);
    expect(res.plan.preconditions.some((p) => p.shapeId === k.part(k.ids.b1, 0))).toBe(true);
    const server = objectsOf(client.server(k.file.id), k.pageId);
    expect(server[k.part(k.ids.c1nested, 0)]!['fills']).toEqual([
      { fillColor: '#FF0000', fillOpacity: 1 },
    ]);
    const undo = await executeUndo({ ...common, writeId: res.writeId });
    expect(undo.status).toBe('written');
    expect(
      compareReplicas(client.server(k.file.id), k.file).filter((d) => !d.includes('revn')),
    ).toEqual([]);
  });

  it('componentSync: false leaves the copies alone', async () => {
    const k = kit();
    const client = new FakePenpotClient([k.file]);
    const store = new ReplicaStore(client);
    const plan: WritePlan = {
      changes: [set(k.pageId, k.ids.bg, { fills: [{ fillColor: '#FF0000', fillOpacity: 1 }] })],
      inverse: [],
      preconditions: [],
      diff: [],
      warnings: [],
      rootIds: [],
    };
    const res = await executeWrite({
      client,
      store,
      fileId: k.file.id,
      plan,
      journal: null,
      lock: false,
      componentSync: false,
    });
    expect(res.plan.changes).toHaveLength(1);
    expect(res.plan.componentSync).toBeUndefined();
  });

  it('syncPlan folds the sync into a plan (dry planning)', () => {
    const k = kit();
    const plan = syncPlan(k.file, {
      changes: [set(k.pageId, k.ids.dot, { hidden: true })],
      inverse: [],
      preconditions: [],
      diff: [],
      warnings: [],
      rootIds: [],
    });
    expect(plan.componentSync?.copies).toBe(4);
    const back = step(step(k.file, plan), { ...plan, changes: plan.inverse });
    expect(compareReplicas(back, k.file)).toEqual([]);
  });
});
