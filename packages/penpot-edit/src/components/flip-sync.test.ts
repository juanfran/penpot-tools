/**
 * Flips and turns through component sync, on files of 2.19 / 2.20 and of 2.21:
 * a flip made in a copy (of a layer, or of the whole copy) stays through any
 * sync, and what the main changes lands in the copy's own orientation.
 */
import { describe, expect, it } from 'vitest';
import { computeShapeGeometry } from '@penpot-tools/penpot-geom';
import { applyChanges } from '../apply/index.ts';
import { planEdit } from '../ops/plan.ts';
import { frame, makeFile, objectsOf, rect, seed } from '../testing/index.ts';
import { as221, overrideProblems221 } from '../testing/overrides-221.ts';
import type { ReplicaFile, Uuid, WritePlan } from '../types.ts';
import {
  planCreateComponent,
  planInstantiate,
  planLibrarySync,
  planOverride,
  planResetOverrides,
  planSwap,
} from './index.ts';

type Rec = Record<string, any>;

const formats = [
  ['2.19 / 2.20', (f: ReplicaFile) => f, false],
  ['2.21', as221<ReplicaFile>, true],
] as const;

function apply(file: ReplicaFile, plan: Pick<WritePlan, 'changes'>): ReplicaFile {
  const post = structuredClone(file);
  applyChanges(post, plan.changes);
  return post;
}

/**
 * Library: Card (200×100 at 0,0) with Box (40×20 at 10,10, turned by
 * `rotation`) and a nested Icon (20×20 at 100,40, dot at its left). File: a
 * copy of Card at 400,0.
 */
function kit(as: (f: ReplicaFile) => ReplicaFile, rotation = 0) {
  let lib = as(makeFile());
  const lp = lib.data.pages[0]!;
  const comp: Record<string, Uuid> = {};
  for (const [i, name] of ['Icon', 'Star'].entries()) {
    const x = 500 + i * 100;
    const board = frame({ name, x, y: 0, width: 20, height: 20 });
    const dot = rect({
      name: 'Dot',
      x,
      y: 5,
      width: 5,
      height: 5,
      parentId: board.id,
      frameId: board.id,
    });
    seed(lib, lp, [board, dot]);
    const c = planCreateComponent(lib, { pageId: lp, shapeIds: [board.id] });
    lib = apply(lib, c);
    comp[name] = c.componentId;
  }
  const card = frame({ name: 'Card', x: 0, y: 0, width: 200, height: 100 });
  const box = {
    ...rect({ name: 'Box', parentId: card.id, frameId: card.id }),
    ...computeShapeGeometry({ x: 10, y: 10, width: 40, height: 20, rotation }),
  };
  seed(lib, lp, [card, box as never]);
  lib = apply(
    lib,
    planInstantiate(lib, null, comp['Icon']!, { pageId: lp, parentId: card.id, x: 100, y: 40 }),
  );
  const c = planCreateComponent(lib, { pageId: lp, shapeIds: [card.id] });
  lib = apply(lib, c);
  let file = as(makeFile());
  const pageId = file.data.pages[0]!;
  const i = planInstantiate(file, lib, c.componentId, { pageId, x: 400, y: 0 });
  file = apply(file, i);
  const [boxId, iconId] = objectsOf(file, pageId)[i.copyId]!['shapes'] as [Uuid, Uuid];
  const at = (f: ReplicaFile, id: Uuid): Rec => objectsOf(f, f.data.pages[0]!)[id] as Rec;
  const edit = (f: ReplicaFile, ...ops: Rec[]) =>
    apply(f, planEdit(f, { pageId: f.data.pages[0]!, ops: ops as never }) as WritePlan);
  /** The library edited by `ops`, then synced into `f`. */
  const sync = (f: ReplicaFile, ...ops: Rec[]) => {
    const l = ops.length ? edit(lib, ...ops) : lib;
    const post = apply(f, planLibrarySync(f, [l]));
    if (f.migrations) expect(overrideProblems221(post, [l])).toEqual([]);
    return post;
  };
  const red = {
    op: 'set',
    ids: box.id,
    props: { fills: [{ fillColor: '#ff0000', fillOpacity: 1 }] },
  };
  return {
    lib,
    file,
    comp,
    copy: i.copyId,
    card: card.id,
    box: box.id,
    boxId,
    iconId,
    at,
    edit,
    sync,
    red,
  };
}

const flip = (ids: Uuid) => ({ op: 'flip', ids, axis: 'horizontal' });
const GEOMETRY = ['selrect', 'points', 'transform', 'rotation', 'flipX', 'flipY'];
const geometry = (s: Rec) => Object.fromEntries(GEOMETRY.map((k) => [k, s[k] || undefined]));
const close = (a: unknown, b: unknown) =>
  expect(JSON.parse(JSON.stringify(a), round)).toEqual(JSON.parse(JSON.stringify(b), round));
const round = (_: string, v: unknown) =>
  typeof v === 'number' ? Math.round(v * 1e4) / 1e4 + 0 : v;

describe.each(formats)('flips through a sync, %s', (_, as, v221) => {
  it.each([0, 30])(
    'a layer flipped in the copy, turned %i° in the main, takes a new fill',
    (deg) => {
      const k = kit(as, deg);
      const f = k.edit(k.file, { op: 'set', ids: k.boxId, props: { flipX: true } });
      expect(k.at(f, k.boxId)['touched']).toEqual([v221 ? 'flip-group' : 'geometry-group']);
      const post = k.sync(f, k.red);
      expect(k.at(post, k.boxId)['fills'][0].fillColor).toBe('#ff0000');
      close(geometry(k.at(post, k.boxId)), geometry(k.at(f, k.boxId)));
      expect(k.at(post, k.boxId)['transform'].a).toBeLessThan(0);
    },
  );

  it('a copy flipped whole stays flipped, its layers too', () => {
    const k = kit(as);
    const f = k.edit(k.file, flip(k.copy));
    expect(k.at(f, k.boxId)['selrect'].x).toBe(550);
    const post = k.sync(f, k.red);
    for (const id of [k.copy, k.boxId, k.iconId])
      close(geometry(k.at(post, id)), geometry(k.at(f, id)));
    expect(k.at(post, k.copy)['transform'].a).toBe(-1);
  });

  it('a layer the main moves lands mirrored in a flipped copy', () => {
    const k = kit(as);
    const f = k.edit(k.file, flip(k.copy));
    const post = k.sync(f, { op: 'move', ids: k.box, dx: 20, dy: 0 });
    expect(k.at(post, k.boxId)['selrect'].x).toBe(530);
    expect(k.at(post, k.boxId)).toMatchObject({ flipX: true, transform: { a: -1, d: 1 } });
  });

  it('a layer the main gains lands mirrored too', () => {
    const k = kit(as);
    const f = k.edit(k.file, flip(k.copy));
    const lib = structuredClone(k.lib);
    seed(lib, lib.data.pages[0]!, [
      rect({ name: 'New', x: 0, y: 0, width: 30, height: 10, parentId: k.card, frameId: k.card }),
    ]);
    const post = apply(f, planLibrarySync(f, [lib]));
    const added = Object.values(objectsOf(post, post.data.pages[0]!)).find((s) => s.name === 'New');
    expect(added).toMatchObject({ selrect: { x: 570 }, transform: { a: -1 } });
  });

  it('a copy turned whole takes a move in its own turn', () => {
    const k = kit(as);
    const f = k.edit(k.file, { op: 'rotate', ids: k.copy, to: 90 });
    const post = k.sync(f, { op: 'move', ids: k.box, dx: 20, dy: 0 });
    // 20 to the right in the main is 20 down in a copy turned by 90°
    const [a, b] = [k.at(f, k.boxId)['selrect'], k.at(post, k.boxId)['selrect']];
    close({ dx: b.x - a.x, dy: b.y - a.y }, { dx: 0, dy: 20 });
    expect(k.at(post, k.copy)['rotation']).toBe(90);
    expect(k.at(post, k.boxId)['rotation']).toBe(90);
  });

  it('a swapped copy in a flipped one keeps the flip when its own main changes', () => {
    const k = kit(as);
    let f = apply(k.file, planSwap(k.file, [k.lib], k.iconId, k.comp['Star']!));
    f = k.edit(f, flip(k.copy));
    const star = (k.lib.data as Rec)['components'][k.comp['Star']!].mainInstanceId as Uuid;
    const dot = (k.at(k.lib, star)['shapes'] as Uuid[])[0]!;
    const post = k.sync(f, { op: 'move', ids: dot, dx: 5, dy: 0 });
    close(geometry(k.at(post, k.iconId)), geometry(k.at(f, k.iconId)));
    const mine = (k.at(f, k.iconId)['shapes'] as Uuid[])[0]!;
    expect(k.at(post, mine)['selrect'].x).toBe(k.at(f, mine)['selrect'].x - 5);
  });

  it('a nested copy reset in a flipped one keeps the flip of the copy around it', () => {
    const k = kit(as);
    let f = k.edit(k.file, flip(k.copy));
    const before = geometry(k.at(f, k.iconId));
    f = apply(f, planOverride(f, k.iconId, { fills: [] }));
    f = apply(f, planResetOverrides(f, [k.lib], k.iconId));
    close(geometry(k.at(f, k.iconId)), before);
  });
});

describe('flips the main makes, 2.21', () => {
  const k221 = () => kit(as221);

  it('a layer resized in the copy is mirrored in place', () => {
    const k = k221();
    const f = apply(k.file, planOverride(k.file, k.boxId, { width: 60 }));
    const post = k.sync(f, flip(k.box));
    expect(k.at(post, k.boxId)).toMatchObject({
      flipX: true,
      transform: { a: -1, d: 1 },
      selrect: { x: 410, y: 10, width: 60, height: 20 },
      points: [{ x: 470 }, { x: 410 }, { x: 410 }, { x: 470 }],
      touched: ['geometry-group'],
    });
    // and only once
    close(geometry(k.at(k.sync(post, flip(k.box)), k.boxId)), geometry(k.at(post, k.boxId)));
  });

  it('… also when the whole main flips', () => {
    const k = k221();
    const f = apply(k.file, planOverride(k.file, k.boxId, { width: 60 }));
    const post = k.sync(f, flip(k.card));
    expect(k.at(post, k.copy)).toMatchObject({ flipX: true, transform: { a: -1 } });
    // 10 from the left becomes 10 from the right
    expect(k.at(post, k.boxId)).toMatchObject({
      flipX: true,
      transform: { a: -1 },
      selrect: { x: 530, width: 60 },
    });
  });

  it('a layer flipped in the copy too shows unflipped', () => {
    const k = k221();
    const f = k.edit(k.file, flip(k.boxId));
    const post = k.sync(f, flip(k.card));
    expect(!!k.at(post, k.boxId)['flipX']).toBe(false);
    expect(k.at(post, k.boxId)).toMatchObject({ transform: { a: 1 }, selrect: { x: 550 } });
  });

  it('a copy that keeps its own size flips with its layers', () => {
    const k = k221();
    const f = apply(k.file, planOverride(k.file, k.copy, { width: 300 }));
    const post = k.sync(f, flip(k.card));
    expect(k.at(post, k.copy)).toMatchObject({
      flipX: true,
      transform: { a: -1 },
      selrect: { x: 400, width: 300 },
    });
    // 10 from the left of 400…700 becomes 10 from its right
    expect(k.at(post, k.boxId)).toMatchObject({ flipX: true, selrect: { x: 650 } });
  });
});

describe.each(formats)('a nested copy inside a main, %s', (_name, as) => {
  /** Library: Icon (20×20, dot at its left). File: the main Card with a copy of Icon at 100,40. */
  function nested() {
    const { lib, comp } = kit(as);
    let file = as(makeFile());
    const pageId = file.data.pages[0]!;
    const card = frame({ name: 'Card', x: 0, y: 0, width: 200, height: 100 });
    seed(file, pageId, [card]);
    const i = planInstantiate(file, lib, comp['Icon']!, {
      pageId,
      parentId: card.id,
      x: 100,
      y: 40,
    });
    file = apply(file, i);
    file = apply(file, planCreateComponent(file, { pageId, shapeIds: [card.id] }));
    const [dot] = objectsOf(file, pageId)[i.copyId]!['shapes'] as [Uuid];
    const main = objectsOf(lib, lib.data.pages[0]!);
    const icon = lib.data.components![comp['Icon']!]!['mainInstanceId'] as Uuid;
    const [mainDot] = main[icon]!['shapes'] as [Uuid];
    const edit = (f: ReplicaFile, op: Rec) =>
      apply(f, planEdit(f, { pageId: f.data.pages[0]!, ops: [op] as never }) as WritePlan);
    const at = (f: ReplicaFile, id: Uuid) => objectsOf(f, pageId)[id] as Rec;
    const sync = (f: ReplicaFile, op: Rec) => apply(f, planLibrarySync(f, [edit(lib, op)]));
    return { file, card: card.id, icon: i.copyId, dot, mainDot, edit, at, sync };
  }
  const paint = (id: Uuid) => ({
    op: 'set',
    ids: id,
    props: { fills: [{ fillColor: '#ff0000', fillOpacity: 1 }] },
  });

  it.each([
    ['flipped', { op: 'flip', axis: 'horizontal' }],
    ['turned', { op: 'rotate', by: 90 }],
  ])('keeps its place in a main %s whole when its library changes a colour', (_n, op) => {
    const k = nested();
    const before = k.edit(k.file, { ...op, ids: k.card });
    const after = k.sync(before, paint(k.mainDot));
    expect(k.at(after, k.dot)['fills'][0].fillColor).toBe('#ff0000');
    for (const id of [k.icon, k.dot]) close(geometry(k.at(after, id)), geometry(k.at(before, id)));
  });

  it('moved inside its main, still follows its library', () => {
    const k = nested();
    const moved = k.edit(k.file, { op: 'move', ids: k.icon, dx: 20, dy: 10 });
    const after = k.sync(moved, { op: 'resize', ids: k.mainDot, width: 13, height: 5 });
    expect(k.at(after, k.dot)['selrect'].width).toBe(13);
  });
});
