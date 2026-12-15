/**
 * Copy geometry and sizing overrides survive the main → copy sync that
 * follows any edit of a main (design trial r5):
 *   - a nested copy switched to another variant keeps the fill sizing it had
 *     from its slot (Penpot `get-flex-child-main` looks the slot up inside
 *     the near main only);
 *   - a shape moved or reshaped inside a copy follows what the sync does to
 *     its parent, so the layout pass that puts the parent back does not push
 *     it away (Penpot `follow-parent-modifiers`), through main edits and
 *     theme switches, on any page;
 *   - a swapped copy follows its parent and goes to its slot's place;
 *   - a swap in a grid keeps the old copy's cell, and says nothing about it.
 */
import { describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { applyChanges } from '../apply/index.ts';
import { executeWrite } from '../execute.ts';
import { ReplicaStore } from '../replica.ts';
import {
  FakePenpotClient,
  frame,
  makeFile,
  objectsOf,
  rect,
  seed,
  uuid,
} from '../testing/index.ts';
import { planTokens } from '../tokens/index.ts';
import { withTokens } from '../tokens/testing.ts';
import type { ReplicaFile, Shape, Uuid, WritePlan } from '../types.ts';
import {
  planCombineAsVariants,
  planCreateComponent,
  planInstantiate,
  planOverride,
  planSwap,
  planSwitchVariant,
} from './index.ts';
import { movedShape } from './geometry.ts';
import { withComponentSync } from './sync.ts';

type Rec = Record<string, any>;

const PAD = { p1: 12, p2: 12, p3: 12, p4: 12 };
const flex = (dir: 'row' | 'column', extra: Rec = {}): Rec => ({
  layout: 'flex',
  layoutFlexDir: dir,
  layoutGap: { rowGap: 8, columnGap: 8 },
  layoutGapType: 'multiple',
  layoutPadding: PAD,
  layoutPaddingType: 'multiple',
  layoutAlignItems: 'start',
  layoutJustifyContent: 'start',
  layoutWrapType: 'nowrap',
  ...extra,
});

function plan(changes: Change[]): WritePlan {
  return { changes, inverse: [], preconditions: [], diff: [], warnings: [], rootIds: [] };
}

const set = (pageId: Uuid, id: Uuid, attrs: Rec): Change =>
  ({
    type: 'mod-obj',
    pageId,
    id,
    operations: Object.entries(attrs).map(([attr, val]) => ({ type: 'set', attr, val })),
  }) as Change;

/** An open polyline path (absolute page coordinates, as Penpot stores them). */
function pathGeometry(pts: Array<[number, number]>): Rec {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  const [x2, y2] = [Math.max(...xs), Math.max(...ys)];
  return {
    content: pts.map(([px, py], i) => `${i ? 'L' : 'M'}${px},${py}`).join(' '),
    selrect: { x, y, width: x2 - x, height: y2 - y, x1: x, y1: y, x2, y2 },
    points: [
      { x, y },
      { x: x2, y },
      { x: x2, y: y2 },
      { x, y: y2 },
    ],
  };
}

function pathShape(name: string, pts: Array<[number, number]>): Shape {
  const g = pathGeometry(pts);
  const s: Rec = {
    ...rect({
      name,
      x: g['selrect'].x,
      y: g['selrect'].y,
      width: g['selrect'].width,
      height: g['selrect'].height,
    }),
    type: 'path',
    ...g,
    fills: [],
  };
  for (const k of ['r1', 'r2', 'r3', 'r4', 'proportion', 'proportionLock']) delete s[k];
  return s as unknown as Shape;
}

/** A live-like session: every step goes through executeWrite (layout + sync). */
function session(file: ReplicaFile) {
  const client = new FakePenpotClient([file]);
  const store = new ReplicaStore(client);
  const now = () => client.server(file.id);
  const write = async (p: WritePlan | ((f: ReplicaFile) => WritePlan)) => {
    const res = await executeWrite({
      client,
      store,
      fileId: file.id,
      plan: typeof p === 'function' ? p(now()) : p,
      journal: null,
      lock: false,
    });
    expect(res.status).toBe('written');
    return res;
  };
  return { now, write, o: (pageId: Uuid) => objectsOf(now(), pageId) as Record<string, Rec> };
}

const sr = (s: Rec) => s['selrect'] as { x: number; y: number; width: number; height: number };
const rel = (o: Record<string, Rec>, id: Uuid) => {
  const s = o[id]!;
  const p = o[s['parentId']]!;
  return { x: sr(s).x - sr(p).x, y: sr(s).y - sr(p).y, w: sr(s).width };
};

/**
 * Page "Kit": Sparkline variants Rising / Falling (120×24 boards holding a
 * "Line"), a Stat card main (flex column, 260 wide) holding a Rising copy
 * "Trend" set to fill its width, and a "Row" (flex row, space-between) with
 * a 60×16 "Mini" artwork board holding a "Path". Page "Screen": a 388 wide
 * flex row with two Stat card copies filling it (172 wide each).
 */
async function kit() {
  const file = makeFile();
  const kitPage = file.pageId;
  const screenPage = uuid();
  file.data.pages.push(screenPage);
  file.data.pagesIndex[screenPage] = {
    id: screenPage,
    name: 'Screen',
    objects: structuredClone(file.data.pagesIndex[kitPage]!.objects),
  } as never;
  withTokens(
    file,
    {
      Light: { 'color.raised': ['color', '#FFFFFF'] },
      Dark: { 'color.raised': ['color', '#1D2B2C'] },
    },
    { themes: { 'mode/Light': ['Light'], 'mode/Dark': ['Dark'] }, activeThemes: ['mode/Light'] },
  );
  const spark = (name: string, x: number) => {
    const f = frame({ name, x, y: 0, width: 120, height: 24, fills: [] });
    const line = rect({ name: 'Line', x, y: 0, width: 120, height: 24, parentId: f.id });
    (line as Rec)['frameId'] = f.id;
    return [f, line] as Shape[];
  };
  const rising = spark('Sparkline / Rising', 400);
  const falling = spark('Sparkline / Falling', 560);
  seed(file, kitPage, [...rising, ...falling]);
  const s = session(file);

  const ids: Record<string, Uuid> = {};
  await s.write((f) => {
    const p = planCreateComponent(f, { pageId: kitPage, shapeIds: [rising[0]!.id] });
    ids['rising'] = p.componentId;
    return p;
  });
  await s.write((f) => {
    const p = planCreateComponent(f, { pageId: kitPage, shapeIds: [falling[0]!.id] });
    ids['falling'] = p.componentId;
    return p;
  });
  await s.write((f) =>
    planCombineAsVariants(f, {
      pageId: kitPage,
      mainIds: [rising[0]!.id, falling[0]!.id],
      name: 'Sparkline',
      properties: ['Shape'],
    }),
  );

  // Stat card main
  const card = frame({
    name: 'Stat card',
    x: 0,
    y: 200,
    width: 260,
    height: 96,
    ...flex('column'),
  });
  const row = frame({
    name: 'Row',
    x: 12,
    y: 244,
    width: 236,
    height: 16,
    parentId: card.id,
    fills: [],
    ...flex('row', { layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 } }),
    layoutJustifyContent: 'space-between',
    layoutItemHSizing: 'fill',
  });
  (row as Rec)['frameId'] = card.id;
  const dot = rect({ name: 'Dot', x: 12, y: 244, width: 16, height: 16, parentId: row.id });
  (dot as Rec)['frameId'] = row.id;
  const mini = frame({
    name: 'Mini',
    x: 188,
    y: 244,
    width: 60,
    height: 16,
    parentId: row.id,
    fills: [],
  });
  (mini as Rec)['frameId'] = row.id;
  const path = pathShape('Path', [
    [188, 258],
    [218, 250],
    [248, 246],
  ]);
  Object.assign(path, { parentId: mini.id, frameId: mini.id });
  await s.write(() => {
    const f = structuredClone(s.now());
    seed(f, kitPage, [card, row, mini, path, dot]);
    return plan(
      [card, row, mini, path, dot].map(
        (x) =>
          ({
            type: 'add-obj',
            pageId: kitPage,
            id: x.id,
            obj: f.data.pagesIndex[kitPage]!.objects[x.id],
            parentId: x.parentId,
            frameId: x.frameId,
          }) as Change,
      ),
    );
  });
  // the nested Trend (Rising), first in the card, filling its width
  await s.write((f) => {
    const p = planInstantiate(f, null, ids['rising']!, {
      pageId: kitPage,
      parentId: card.id,
      x: 12,
      y: 212,
      index: 0,
    });
    ids['mainTrend'] = p.copyId;
    return p;
  });
  await s.write((f) =>
    planOverride(f, ids['mainTrend']!, { layoutItemHSizing: 'fill', name: 'Trend' }),
  );
  await s.write((f) => {
    const p = planCreateComponent(f, { pageId: kitPage, shapeIds: [card.id] });
    ids['card'] = p.componentId;
    return p;
  });

  // Screen: a row the copies fill
  const screen = frame({ name: 'Screen', x: 0, y: 0, width: 388, height: 140, ...flex('row') });
  await s.write(
    plan([
      {
        type: 'add-obj',
        pageId: screenPage,
        id: screen.id,
        obj: screen,
        parentId: screen.parentId,
        frameId: screen.frameId,
      } as Change,
    ]),
  );
  for (const k of ['a', 'b']) {
    await s.write((f) => {
      const p = planInstantiate(f, null, ids['card']!, {
        pageId: screenPage,
        parentId: screen.id,
        x: 12,
        y: 12,
      });
      ids[k] = p.copyId;
      return p;
    });
    await s.write((f) => planOverride(f, ids[k]!, { layoutItemHSizing: 'fill' }));
  }
  const find = (copy: Uuid, name: string) => {
    const o = s.o(screenPage);
    const walk = (id: Uuid): Uuid | undefined => {
      for (const c of (o[id]?.['shapes'] as Uuid[]) ?? []) {
        if (o[c]?.['name'] === name) return c;
        const r = walk(c);
        if (r) return r;
      }
      return undefined;
    };
    return walk(copy)!;
  };
  return { s, kitPage, screenPage, ids, card, mini, path, rising, falling, find };
}

describe('copy geometry through component sync', () => {
  it('fixture: the copies fill the screen row and their Trend fills the card', async () => {
    const k = await kit();
    const o = k.s.o(k.screenPage);
    expect(sr(o[k.ids['a']!]!).width).toBeCloseTo(178, 0);
    const trend = k.find(k.ids['a']!, 'Trend');
    expect(o[trend]!['layoutItemHSizing']).toBe('fill');
    expect(sr(o[trend]!).width).toBeCloseTo(154, 0);
    expect(rel(o, k.find(k.ids['a']!, 'Mini')).x).toBeCloseTo(94, 0);
  });

  it('a switched nested copy keeps the fill sizing of its slot when the variant mains change', async () => {
    const k = await kit();
    await k.s.write((f) =>
      planSwitchVariant(f, [f], k.find(k.ids['b']!, 'Trend'), {
        property: 'Shape',
        value: 'Falling',
      }),
    );
    const trendB = k.find(k.ids['b']!, 'Trend');
    let o = k.s.o(k.screenPage);
    expect(o[trendB]!['componentId']).toBe(k.ids['falling']);
    expect(o[trendB]!['layoutItemHSizing']).toBe('fill');
    expect(sr(o[trendB]!).width).toBeCloseTo(154, 0);

    // edit both variant mains' Line: Sparkline copies sync, the Stat card main
    // (holding one) changes, and its copies sync next
    const kitO = k.s.o(k.kitPage);
    const lines = Object.values(kitO).filter(
      (s) => s['name'] === 'Line' && s['parentId'] !== k.ids['mainTrend'],
    );
    const res = await k.s.write(plan(lines.map((l) => set(k.kitPage, l['id'], { opacity: 0.5 }))));
    o = k.s.o(k.screenPage);
    expect(o[trendB]!['layoutItemHSizing']).toBe('fill');
    expect(sr(o[trendB]!).width).toBeCloseTo(154, 0);
    expect(res.plan.warnings.filter((w) => w.startsWith('layout:'))).toEqual([]);
    // and the Line inside it took the main's edit
    const lineB = k.find(trendB, 'Line');
    expect(o[lineB]!['opacity']).toBe(0.5);

    // overrides of its own (min / max, align-self) are touched and kept too
    await k.s.write((f) =>
      planOverride(f, trendB, { layoutItemMaxW: 100, layoutItemAlignSelf: 'center' }),
    );
    await k.s.write(plan(lines.map((l) => set(k.kitPage, l['id'], { opacity: 0.7 }))));
    o = k.s.o(k.screenPage);
    expect(o[trendB]!['layoutItemMaxW']).toBe(100);
    expect(o[trendB]!['layoutItemAlignSelf']).toBe('center');
    expect(o[trendB]!['layoutItemHSizing']).toBe('fill');
    expect(sr(o[trendB]!).width).toBeCloseTo(100, 0);
  });

  it('a moved shape inside a copy stays where it was put through main edits', async () => {
    const k = await kit();
    const pathA = k.find(k.ids['a']!, 'Path');
    await k.s.write((f) =>
      planOverride(f, pathA, { x: sr(objectsOf(f, k.screenPage)[pathA] as Rec).x + 6 }),
    );
    let o = k.s.o(k.screenPage);
    expect(o[pathA]!['touched']).toContain('geometry-group');
    const placed = rel(o, pathA);
    expect(placed.x).toBeCloseTo(6, 3);

    for (let i = 0; i < 3; i++) {
      await k.s.write(plan([set(k.kitPage, k.card.id, { opacity: i % 2 ? 1 : 0.9 })]));
      o = k.s.o(k.screenPage);
      expect(rel(o, pathA)).toEqual({
        x: expect.closeTo(placed.x, 3),
        y: expect.closeTo(placed.y, 3),
        w: expect.closeTo(placed.w, 3),
      });
      expect(rel(o, k.find(k.ids['a']!, 'Mini')).x).toBeCloseTo(94, 0);
    }
  });

  it('a reshaped path inside a copy keeps its place through theme switches (other page)', async () => {
    const k = await kit();
    // a colour token on the card main's fill, Light / Dark themes
    await k.s.write(
      plan([
        set(k.kitPage, k.card.id, {
          appliedTokens: { fill: 'color.raised' },
          fills: [{ fillColor: '#FFFFFF', fillOpacity: 1 }],
        }),
      ]),
    );
    const pathA = k.find(k.ids['a']!, 'Path');
    // reshape it in place, as a write_markup patch of its `d` does: content,
    // selrect and points set without ignoreTouched
    {
      const s = k.s.o(k.screenPage)[pathA]!;
      const { x, y } = sr(s);
      await k.s.write(
        plan([
          set(
            k.screenPage,
            pathA,
            pathGeometry([
              [x, y + 10],
              [x + 20, y + 4],
              [x + 40, y + 6],
            ]),
          ),
        ]),
      );
    }
    let o = k.s.o(k.screenPage);
    expect(o[pathA]!['touched']).toEqual(['geometry-group']);
    const placed = rel(o, pathA);
    for (const theme of ['mode/Dark', 'mode/Light', 'mode/Dark']) {
      const res = await k.s.write((f) => planTokens(f, { op: 'activate-theme', theme }));
      o = k.s.o(k.screenPage);
      expect(rel(o, pathA)).toEqual({
        x: expect.closeTo(placed.x, 3),
        y: expect.closeTo(placed.y, 3),
        w: expect.closeTo(placed.w, 3),
      });
      expect(res.plan.warnings.filter((w) => w.startsWith('layout:'))).toEqual([]);
    }
    expect(o[k.ids['a']!]!['fills'][0].fillColor).toBe('#1d2b2c');
  });

  it('a swapped copy inside a copy follows its parent to the slot place', () => {
    // unit level: a copy moved by the sync carries its swapped child along
    const file = makeFile();
    const pageId = file.pageId;
    const a = frame({ name: 'A', x: 500, y: 0, width: 20, height: 20 });
    const b2 = frame({ name: 'B', x: 600, y: 0, width: 20, height: 20 });
    const box = frame({ name: 'Box', x: 0, y: 0, width: 100, height: 60 });
    const inner = frame({ name: 'Inner', x: 10, y: 10, width: 60, height: 40, parentId: box.id });
    (inner as Rec)['frameId'] = box.id;
    seed(file, pageId, [a, b2, box, inner]);
    let f: ReplicaFile = file;
    const step = (p: WritePlan) => {
      const post = structuredClone(f);
      applyChanges(post, p.changes);
      f = post;
    };
    const ca = planCreateComponent(f, { pageId, shapeIds: [a.id] });
    step(ca);
    const cb = planCreateComponent(f, { pageId, shapeIds: [b2.id] });
    step(cb);
    const nested = planInstantiate(f, null, ca.componentId, {
      pageId,
      parentId: inner.id,
      x: 20,
      y: 20,
    });
    step(nested);
    const cbox = planCreateComponent(f, { pageId, shapeIds: [box.id] });
    step(cbox);
    const copy = planInstantiate(f, null, cbox.componentId, { pageId, x: 0, y: 200 });
    step(copy);
    const o0 = objectsOf(f, pageId) as Record<string, Rec>;
    const copyInner = (o0[copy.copyId]!['shapes'] as Uuid[])[0]!;
    const slotCopy = (o0[copyInner]!['shapes'] as Uuid[])[0]!;
    step(planSwap(f, [f], slotCopy, cb.componentId));
    // a layout-like move of the copy's Inner and all it holds (not an override)
    const o1 = objectsOf(f, pageId) as Record<string, Rec>;
    const moved = [copyInner, slotCopy, ...((o1[slotCopy]!['shapes'] as Uuid[]) ?? [])];
    applyChanges(
      f,
      moved.map((id) => {
        const m = movedShape(o1[id] as never, 30, 0) as Rec;
        return {
          type: 'mod-obj',
          pageId,
          id,
          operations: ['x', 'selrect', 'points'].map((attr) => ({
            type: 'set',
            attr,
            val: m[attr],
            ignoreTouched: true,
          })),
        } as Change;
      }),
    );
    expect(sr(objectsOf(f, pageId)[slotCopy] as Rec).x).toBeCloseTo(50, 3);
    // a main edit that leaves Inner's place alone: the copy's Inner is not
    // moved (nothing to take there; a layout would keep it where it is)
    const kept = withComponentSync(f, [set(pageId, inner.id, { opacity: 0.8 })]);
    const k = structuredClone(f);
    applyChanges(k, kept.changes);
    const ok = objectsOf(k, pageId) as Record<string, Rec>;
    expect(sr(ok[copyInner]!).x).toBeCloseTo(40, 3);
    expect(sr(ok[slotCopy]!).x).toBeCloseTo(50, 3);
    expect(ok[copyInner]!['opacity']).toBe(0.8);
    // a main edit that moves Inner (5 px right in the main): the copy's Inner
    // goes to its main place, the swapped child with it
    const om = objectsOf(f, pageId) as Record<string, Rec>;
    const mainMove = [inner.id, ...((om[inner.id]!['shapes'] as Uuid[]) ?? [])].flatMap((id) => [
      id,
      ...((om[id]!['shapes'] as Uuid[]) ?? []),
    ]);
    const res = withComponentSync(
      f,
      [...new Set(mainMove)].map((id) => {
        const m = movedShape(om[id] as never, 5, 0) as Rec;
        return set(pageId, id, { x: m['x'], selrect: m['selrect'], points: m['points'] });
      }),
    );
    const post = structuredClone(f);
    applyChanges(post, res.changes);
    const o = objectsOf(post, pageId) as Record<string, Rec>;
    expect(sr(o[copyInner]!).x).toBeCloseTo(15, 3);
    expect(sr(o[slotCopy]!).x).toBeCloseTo(25, 3);
    expect(sr(o[slotCopy]!).y).toBeCloseTo(220, 3);
  });
});

describe('swap in a grid', () => {
  const C1 = '11111111-1111-4111-8111-111111111111';
  const C2 = '22222222-2222-4222-8222-222222222222';
  const cell = (id: string, column: number, shapes: Uuid[]) => ({
    id,
    row: 1,
    rowSpan: 1,
    column,
    columnSpan: 1,
    position: 'auto',
    shapes,
  });

  /** Components A and B; a 2-column grid with two A copies (one per cell, or none). */
  async function gridKit(assign: boolean) {
    const file = makeFile();
    const pageId = file.pageId;
    const a = frame({ name: 'A', x: 500, y: 0, width: 40, height: 40 });
    const b2 = frame({ name: 'B', x: 600, y: 0, width: 40, height: 40 });
    seed(file, pageId, [a, b2]);
    const s = session(file);
    const ids: Record<string, Uuid> = {};
    await s.write((f) => {
      const p = planCreateComponent(f, { pageId, shapeIds: [a.id] });
      ids['a'] = p.componentId;
      return p;
    });
    await s.write((f) => {
      const p = planCreateComponent(f, { pageId, shapeIds: [b2.id] });
      ids['b'] = p.componentId;
      return p;
    });
    const grid = frame({
      name: 'Grid',
      x: 0,
      y: 0,
      width: 200,
      height: 60,
      layout: 'grid',
      layoutGridDir: 'row',
      layoutGridRows: [{ type: 'flex', value: 1 }],
      layoutGridColumns: [
        { type: 'flex', value: 1 },
        { type: 'flex', value: 1 },
      ],
      layoutGridCells: {},
    });
    await s.write(
      plan([
        {
          type: 'add-obj',
          pageId,
          id: grid.id,
          obj: grid,
          parentId: grid.parentId,
          frameId: grid.frameId,
        } as Change,
      ]),
    );
    const copies: Uuid[] = [];
    for (const x of [0, 100]) {
      await s.write((f) => {
        const p = planInstantiate(f, null, ids['a']!, { pageId, parentId: grid.id, x, y: 0 });
        copies.push(p.copyId);
        return p;
      });
    }
    await s.write(
      plan([
        set(pageId, grid.id, {
          layoutGridCells: {
            [C1]: cell(C1, 1, assign ? [copies[0]!] : []),
            [C2]: cell(C2, 2, assign ? [copies[1]!] : []),
          },
        }),
      ]),
    );
    return { s, pageId, grid, copies, ids };
  }

  it('the new copy keeps the old one’s cell, and nothing is warned', async () => {
    const k = await gridKit(true);
    const before = k.s.o(k.pageId);
    const res = await k.s.write((f) => planSwap(f, [f], k.copies[1]!, k.ids['b']!));
    expect(res.plan.warnings.filter((w) => /grid/.test(w))).toEqual([]);
    const o = k.s.o(k.pageId);
    expect(o[k.copies[1]!]!['componentId']).toBe(k.ids['b']);
    const cells = o[k.grid.id]!['layoutGridCells'] as Record<string, Rec>;
    expect(cells[C2]!['shapes']).toEqual([k.copies[1]]);
    expect(cells[C1]!['shapes']).toEqual([k.copies[0]]);
    expect(sr(o[k.copies[1]!]!)).toEqual(sr(before[k.copies[1]!]!));
  });

  it('a copy left without a cell is the one case warned', async () => {
    const k = await gridKit(false);
    const res = await k.s.write((f) => planSwap(f, [f], k.copies[1]!, k.ids['b']!));
    expect(res.plan.warnings.filter((w) => /grid/.test(w))).toEqual([
      '"B" is in no cell of grid "Grid" (nor was the copy it replaced): Penpot assigns one the next time the grid is laid out in the editor',
    ]);
  });
});
