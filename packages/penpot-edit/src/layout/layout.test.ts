import { mkdtempSync, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Change } from '@penpot-tools/penpot-model';
import { afterEach, describe, expect, it } from 'vitest';
import { executeUndo, executeWrite } from '../execute.ts';
import { Journal } from '../journal.ts';
import { ReplicaStore } from '../replica.ts';
import { FakePenpotClient } from '../testing/fake-client.ts';
import { frame, group, makeFile, objectsOf, rect, seed, uuid } from '../testing/fixtures.ts';
import type { Shape, Uuid, WritePlan } from '../types.ts';
import { flexOrder, solveFlex } from './flex.ts';
import { solveGrid } from './grid.ts';
import { containerProps, itemProps, type ContainerProps } from './props.ts';
import { mayAffectLayout, withLayout } from './engine.ts';

const props = (o: Partial<ContainerProps> = {}): ContainerProps => ({
  kind: 'flex',
  dir: 'row',
  rowGap: 0,
  columnGap: 0,
  padding: { top: 0, right: 0, bottom: 0, left: 0 },
  justifyContent: 'stretch',
  alignItems: 'start',
  alignContent: 'stretch',
  justifyItems: 'start',
  wrap: false,
  ...o,
});
const m0 = { top: 0, right: 0, bottom: 0, left: 0 };
const child = (id: string, w: number, h: number, o: Record<string, unknown> = {}) => ({
  id,
  box: { x: 0, y: 0, width: w, height: h },
  hFill: false,
  vFill: false,
  margin: m0,
  ...o,
});

describe('solveFlex (numbers recorded from the Penpot editor)', () => {
  it('row, center, uneven padding, fill child, align-self start falls back to align-items', () => {
    // shapes [A, B, C] → laid out C, B, A
    const res = solveFlex({
      box: { x: 100, y: 100, width: 400, height: 200 },
      props: props({
        columnGap: 10,
        padding: { top: 10, right: 20, bottom: 30, left: 40 },
        justifyContent: 'center',
        alignItems: 'center',
      }),
      autoW: false,
      autoH: false,
      children: flexOrder(
        [
          child('A', 50, 40),
          child('B', 60, 80, { hFill: true }),
          child('C', 30, 20, { alignSelf: 'start' }),
        ],
        false,
      ),
    });
    const by = Object.fromEntries(res.children.map((c) => [c.id, c]));
    expect(by['C']).toMatchObject({ x: 130, y: 180 });
    expect(by['B']!.x).toBeCloseTo(170, 6);
    expect(by['B']!.width).toBeCloseTo(240, 4);
    expect(by['B']!.y).toBeCloseTo(150, 6);
    expect(by['A']!.x).toBeCloseTo(420, 4);
    expect(by['A']!.y).toBeCloseTo(170, 6);
  });

  it('hugging column: size from children, gaps and paddings; align end', () => {
    const res = solveFlex({
      box: { x: 100, y: 400, width: 10, height: 10 },
      props: props({
        dir: 'column',
        rowGap: 8,
        padding: { top: 5, right: 5, bottom: 5, left: 5 },
        justifyContent: 'start',
        alignItems: 'end',
      }),
      autoW: true,
      autoH: true,
      children: flexOrder([child('H1', 50, 40), child('H2', 80, 20)], false),
    });
    expect(res.width).toBeCloseTo(90, 6);
    expect(res.height).toBeCloseTo(78, 6);
    const by = Object.fromEntries(res.children.map((c) => [c.id, c]));
    expect(by['H2']).toMatchObject({ x: 105, y: 405 });
    expect(by['H1']).toMatchObject({ x: 135, y: 433 });
  });

  it('wraps rows and stacks lines', () => {
    const res = solveFlex({
      box: { x: 0, y: 0, width: 100, height: 100 },
      props: props({ wrap: true, columnGap: 10, rowGap: 5, alignContent: 'start' }),
      autoW: false,
      autoH: false,
      children: [child('a', 40, 10), child('b', 40, 20), child('c', 40, 10)],
    });
    expect(res.children.map((c) => [c.id, c.x, c.y])).toEqual([
      ['a', 0, 0],
      ['b', 50, 0],
      ['c', 0, 25],
    ]);
  });

  it('fill children share the space, capped by max', () => {
    const res = solveFlex({
      box: { x: 0, y: 0, width: 300, height: 50 },
      props: props(),
      autoW: false,
      autoH: false,
      children: [
        child('a', 10, 10, { hFill: true, maxW: 50 }),
        child('b', 10, 10, { hFill: true }),
      ],
    });
    expect(res.children[0]!.width).toBeCloseTo(50, 3);
    expect(res.children[1]!.width).toBeCloseTo(250, 3);
  });

  it('space-between keeps the ends on the paddings', () => {
    const res = solveFlex({
      box: { x: 0, y: 0, width: 200, height: 20 },
      props: props({
        justifyContent: 'space-between',
        padding: { top: 0, right: 10, bottom: 0, left: 10 },
      }),
      autoW: false,
      autoH: false,
      children: [child('a', 20, 10), child('b', 20, 10), child('c', 20, 10)],
    });
    expect(res.children.map((c) => c.x)).toEqual([10, 90, 170]);
  });
});

describe('solveGrid', () => {
  it('fr, fixed and auto tracks; spans; hug', () => {
    const res = solveGrid({
      box: { x: 0, y: 0, width: 300, height: 100 },
      props: props({
        kind: 'grid',
        columnGap: 10,
        rowGap: 10,
        justifyContent: 'start',
        alignContent: 'start',
      }),
      autoW: false,
      autoH: true,
      columns: [
        { type: 'fixed', value: 50 },
        { type: 'flex', value: 1 },
        { type: 'auto', value: 1 },
      ],
      rows: [
        { type: 'auto', value: 1 },
        { type: 'fixed', value: 30 },
      ],
      cells: [
        { row: 1, column: 1, rowSpan: 1, columnSpan: 1, shape: 'a' },
        { row: 1, column: 3, rowSpan: 1, columnSpan: 1, shape: 'b' },
        { row: 2, column: 1, rowSpan: 1, columnSpan: 3, shape: 'c' },
      ],
      children: [child('a', 20, 40), child('b', 60, 20), child('c', 10, 10, { hFill: true })],
    });
    const by = Object.fromEntries(res.children.map((c) => [c.id, c]));
    // columns: 50 | 300-50-60-20 = 170 | 60
    expect(by['b']!.x).toBeCloseTo(240, 6);
    expect(by['c']!.y).toBeCloseTo(50, 6);
    expect(by['c']!.width).toBeCloseTo(300, 6);
    expect(res.height).toBeCloseTo(80, 6);
  });
});

// ---------------------------------------------------------------------------
// the pass

const rowBoard = (o: Record<string, unknown> = {}) =>
  frame({
    name: 'Row',
    x: 0,
    y: 0,
    width: 300,
    height: 60,
    layout: 'flex',
    layoutFlexDir: 'row',
    layoutGap: { rowGap: 0, columnGap: 10 },
    layoutPadding: { p1: 10, p2: 10, p3: 10, p4: 10 },
    layoutJustifyContent: 'start',
    layoutAlignItems: 'start',
    ...o,
  });

function laidOut() {
  const f = makeFile();
  const board = rowBoard();
  // stored as Penpot leaves them: shapes [c, b, a] → a, b, c from the left
  const a = rect({
    name: 'A',
    x: 10,
    y: 10,
    width: 40,
    height: 40,
    parentId: board.id,
    frameId: board.id,
  });
  const b = rect({
    name: 'B',
    x: 60,
    y: 10,
    width: 40,
    height: 40,
    parentId: board.id,
    frameId: board.id,
  });
  const c = rect({
    name: 'C',
    x: 110,
    y: 10,
    width: 40,
    height: 40,
    parentId: board.id,
    frameId: board.id,
  });
  seed(f, f.pageId, [board, c, b, a]);
  return { f, p: f.pageId, board, a, b, c };
}

const mod = (p: Uuid, id: Uuid, attrs: Record<string, unknown>) =>
  ({
    type: 'mod-obj',
    pageId: p,
    id,
    operations: Object.entries(attrs).map(([attr, val]) => ({ type: 'set', attr, val })),
  }) as unknown as Change;

function resizeRect(s: Shape, w: number, h: number): Record<string, unknown> {
  const x = Number(s['x' as never]);
  const y = Number(s['y' as never]);
  return {
    width: w,
    height: h,
    selrect: { x, y, width: w, height: h, x1: x, y1: y, x2: x + w, y2: y + h },
    points: [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ],
  };
}

describe('withLayout', () => {
  it('fast path: nothing layout-related returns the changes untouched', async () => {
    const { f, p, a } = laidOut();
    const changes = [mod(p, a.id, { name: 'X', fills: [] })];
    expect(mayAffectLayout(f, changes)).toBe(false);
    const res = await withLayout(f, changes);
    expect(res.added).toEqual([]);
  });

  it('an already laid-out board yields no changes', async () => {
    const { f, p, board } = laidOut();
    const res = await withLayout(f, [
      mod(p, board.id, { layoutGap: { rowGap: 0, columnGap: 10 } }),
    ]);
    expect(res.added).toEqual([]);
  });

  it('a wider child pushes its siblings; editor-like mod-objs with ignoreTouched', async () => {
    const { f, p, a, b, c } = laidOut();
    const res = await withLayout(f, [mod(p, a.id, resizeRect(a, 80, 40))]);
    const moved = res.added.filter((x) => x.type === 'mod-obj') as unknown as Array<{
      id: string;
      operations: Array<{ attr: string; val: unknown; ignoreTouched?: boolean }>;
    }>;
    expect(moved.map((m) => m.id).sort()).toEqual([b.id, c.id].sort());
    const bx = moved.find((m) => m.id === b.id)!.operations.find((o) => o.attr === 'x')!;
    expect(bx.val).toBe(100);
    expect(bx.ignoreTouched).toBe(true);
    expect(res.boards[0]!.items.length).toBe(2);
  });

  it('deleting a child closes the gap; hug board shrinks and its layout parent reflows', async () => {
    const f = makeFile();
    const outer = frame({
      name: 'Outer',
      x: 0,
      y: 0,
      width: 400,
      height: 100,
      layout: 'flex',
      layoutFlexDir: 'column',
      layoutGap: { rowGap: 5, columnGap: 0 },
      layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
    });
    const inner = rowBoard({
      name: 'Inner',
      x: 0,
      y: 0,
      width: 160,
      height: 60,
      parentId: outer.id,
      frameId: outer.id,
      layoutItemHSizing: 'auto',
      layoutItemVSizing: 'auto',
    });
    const after = rect({
      name: 'After',
      x: 0,
      y: 65,
      width: 30,
      height: 30,
      parentId: outer.id,
      frameId: outer.id,
    });
    const a = rect({
      name: 'A',
      x: 10,
      y: 10,
      width: 40,
      height: 40,
      parentId: inner.id,
      frameId: inner.id,
    });
    const b = rect({
      name: 'B',
      x: 60,
      y: 10,
      width: 40,
      height: 40,
      parentId: inner.id,
      frameId: inner.id,
    });
    const c = rect({
      name: 'C',
      x: 110,
      y: 10,
      width: 40,
      height: 40,
      parentId: inner.id,
      frameId: inner.id,
    });
    seed(f, f.pageId, [outer, after, inner, c, b, a]);
    const res = await withLayout(f, [
      { type: 'del-obj', pageId: f.pageId, id: a.id } as unknown as Change,
    ]);
    const b2 = new (await import('../components/builder.ts')).PlanBuilder(f);
    b2.emit(...res.changes);
    const o = objectsOf(b2.scratch, f.pageId);
    expect(o[b.id]!['x']).toBe(10);
    expect(o[c.id]!['x']).toBe(60);
    expect(o[inner.id]!['width']).toBe(110);
    // 'After' was below Inner before: Outer lays [Inner, After] last-first
    expect(res.boards.some((r) => r.boardId === inner.id && r.hug)).toBe(true);
  });

  it('a group in a flex row moves as a block and gets reg-objects', async () => {
    const { f, p, a } = laidOut();
    const g = group({
      name: 'G',
      x: 0,
      y: 0,
      width: 20,
      height: 20,
      parentId: objectsOf(f, p)[a.id]!['parentId'] as Uuid,
      frameId: a.parentId,
    });
    const r = rect({
      name: 'R',
      x: 0,
      y: 0,
      width: 20,
      height: 20,
      parentId: g.id,
      frameId: a.parentId,
    });
    const res = await withLayout(f, [
      {
        type: 'add-obj',
        pageId: p,
        id: g.id,
        obj: g,
        parentId: g.parentId,
        frameId: g.frameId,
        index: 0,
      } as unknown as Change,
      {
        type: 'add-obj',
        pageId: p,
        id: r.id,
        obj: r,
        parentId: g.id,
        frameId: g.frameId,
      } as unknown as Change,
    ]);
    const b = new (await import('../components/builder.ts')).PlanBuilder(f);
    b.emit(...res.changes);
    const o = objectsOf(b.scratch, p);
    // index 0 of shapes = last in the flow: after C (110 + 40 + 10)
    expect(o[r.id]!['x']).toBe(160);
    expect(o[r.id]!['y']).toBe(10);
    expect(res.added.some((c) => c.type === 'reg-objects')).toBe(true);
  });

  it('texts resized by the layout: measured when a measurer is given, else position-data cleared and warned', async () => {
    const f = makeFile();
    const col = rowBoard({ name: 'Col', layoutFlexDir: 'column', width: 200, height: 100 });
    const t = {
      ...rect({
        name: 'T',
        x: 10,
        y: 10,
        width: 50,
        height: 20,
        parentId: col.id,
        frameId: col.id,
      }),
      type: 'text',
      growType: 'auto-height',
      layoutItemHSizing: 'fill',
      content: { type: 'root', children: [] },
      positionData: [{ x: 10, y: 30, width: 40, height: 20, text: 'x' }],
    } as unknown as Shape;
    seed(f, f.pageId, [col, t]);
    const plain = await withLayout(f, [
      mod(f.pageId, col.id, { layoutPadding: { p1: 10, p2: 10, p3: 10, p4: 10 } }),
    ]);
    expect(plain.warnings.join()).toMatch(/not re-measured/);
    const measured = await withLayout(
      f,
      [mod(f.pageId, col.id, { layoutPadding: { p1: 10, p2: 10, p3: 10, p4: 10 } })],
      {
        measureText: async (inputs) =>
          inputs.map((i) => ({
            width: i.width ?? 0,
            height: 44,
            positionData: [{ x: i.x ?? 0, y: i.y ?? 0, width: 1, height: 1, text: 'x' }],
            warnings: [],
          })),
      },
    );
    const op = (
      measured.added[0] as unknown as { operations: Array<{ attr: string; val: unknown }> }
    ).operations;
    expect(op.find((o) => o.attr === 'width')!.val).toBe(180);
    expect(op.find((o) => o.attr === 'height')!.val).toBe(44);
    expect(op.find((o) => o.attr === 'positionData')!.val).toEqual([
      { x: 10, y: 10, width: 1, height: 1, text: 'x' },
    ]);
  });

  // a text in a team font measured with the fallback renders squeezed: the
  // measurer is told whose fonts the file may use
  it("the measurer gets the file's team (its own fonts)", async () => {
    const f = makeFile();
    (f as { teamId?: string }).teamId = 'team-1';
    const col = rowBoard({ name: 'Col', layoutFlexDir: 'column', width: 200, height: 100 });
    const t = {
      ...rect({
        name: 'T',
        x: 10,
        y: 10,
        width: 50,
        height: 20,
        parentId: col.id,
        frameId: col.id,
      }),
      type: 'text',
      growType: 'auto-height',
      layoutItemHSizing: 'fill',
      content: { type: 'root', children: [] },
      positionData: [{ x: 10, y: 30, width: 40, height: 20, text: 'x' }],
    } as unknown as Shape;
    seed(f, f.pageId, [col, t]);
    const seen: Array<string | undefined> = [];
    await withLayout(
      f,
      [mod(f.pageId, col.id, { layoutPadding: { p1: 10, p2: 10, p3: 10, p4: 10 } })],
      {
        measureText: async (inputs, o) => {
          seen.push(o?.teamId);
          return inputs.map((i) => ({
            width: i.width ?? 0,
            height: 20,
            positionData: [],
            warnings: [],
          }));
        },
      },
    );
    expect(seen).toEqual(['team-1']);
  });

  it('a text edit that keeps the size causes no reflow and keeps the measured position-data', async () => {
    const f = makeFile();
    const row = rowBoard();
    const t = {
      ...rect({
        name: 'T',
        x: 10,
        y: 10,
        width: 50,
        height: 20,
        parentId: row.id,
        frameId: row.id,
      }),
      type: 'text',
      growType: 'auto-width',
      content: { type: 'root', children: [] },
      positionData: [{ x: 10, y: 30, width: 40, height: 20, text: 'new' }],
    } as unknown as Shape;
    // a stale sibling: a text edit alone must not re-lay the board out
    const stale = rect({
      name: 'S',
      x: 200,
      y: 33,
      width: 10,
      height: 10,
      parentId: row.id,
      frameId: row.id,
    });
    seed(f, f.pageId, [row, stale, t]);
    const edit = mod(f.pageId, t.id, {
      content: { type: 'root', children: [{ type: 'paragraph-set', children: [] }] },
      positionData: [{ x: 10, y: 30, width: 40, height: 20, text: 'newer' }],
    });
    for (const opts of [{}, { measureText: async () => [] }]) {
      const res = await withLayout(f, [edit], opts);
      expect(res.added).toEqual([]);
      expect(res.warnings).toEqual([]);
    }
  });

  it('an auto-width text whose box was changed (e.g. by a sync) snaps back to its content width', async () => {
    const f = makeFile();
    const row = rowBoard({ layoutItemHSizing: 'auto', width: 120 });
    const t = {
      ...rect({
        name: 'T',
        x: 10,
        y: 10,
        width: 100,
        height: 20,
        parentId: row.id,
        frameId: row.id,
      }),
      type: 'text',
      growType: 'auto-width',
      content: { type: 'root', children: [] },
      positionData: [{ x: 10, y: 30, width: 100, height: 20, text: 'long' }],
    } as unknown as Shape;
    seed(f, f.pageId, [row, t]);
    const res = await withLayout(f, [mod(f.pageId, t.id, resizeRect(t, 32, 20))], {
      measureText: async (inputs) =>
        inputs.map((i) => ({
          width: 100,
          height: 20,
          positionData: [{ x: i.x ?? 0, y: i.y ?? 0, width: 100, height: 20, text: 'long' }],
          warnings: [],
        })),
    });
    const b = new (await import('../components/builder.ts')).PlanBuilder(f);
    b.emit(...res.changes);
    const o = objectsOf(b.scratch, f.pageId);
    expect(o[t.id]!['width']).toBe(100);
    expect(o[row.id]!['width']).toBe(120); // 10 + 100 + 10
  });

  it('reads board props like the editor (simple padding uses p1..p4 as stored)', () => {
    const p = containerProps(
      rowBoard({
        layoutPaddingType: 'simple',
        layoutPadding: { p1: 1, p2: 2, p3: 3, p4: 4 },
      }) as never,
    );
    expect(p.padding).toEqual({ top: 1, right: 2, bottom: 3, left: 4 });
    expect(p.justifyContent).toBe('start');
  });

  it('reads item margins like the editor (simple margin uses m1..m4 as stored)', () => {
    // the oracle: s1 / s2 of "simple margin with uneven stored m1..m4" (conformance)
    const m = itemProps(
      rect({
        layoutItemMarginType: 'simple',
        layoutItemMargin: { m1: 5, m2: 10, m3: 15, m4: 20 },
      }) as never,
    ).margin;
    expect(m).toEqual({ top: 5, right: 10, bottom: 15, left: 20 });
  });
});

describe('executeWrite runs the layout pass', () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true });
  });

  it('appends the reflow, folds it in the diff, guards it with preconditions, and undo restores', async () => {
    const { f, p, a, b, c } = laidOut();
    const client = new FakePenpotClient([f]);
    const store = new ReplicaStore(client);
    const dir = mkdtempSync(join(tmpdir(), 'penpot-layout-'));
    dirs.push(dir);
    const journal = new Journal({ dir: join(dir, 'j') });
    const common = { client, store, fileId: f.id, journal, lock: { dir: join(dir, 'l') } } as const;
    const plan: WritePlan = {
      changes: [mod(p, a.id, resizeRect(a, 80, 40))],
      inverse: [],
      preconditions: [],
      diff: [],
      warnings: [],
      rootIds: [],
    };
    const res = await executeWrite({ ...common, plan });
    expect(res.status).toBe('written');
    expect(res.plan.layout).toEqual({ boards: 1, layers: 2 });
    expect(res.plan.diff.some((d) => d.attrs?.includes('reflowed 2 layers'))).toBe(true);
    expect(res.plan.preconditions.some((x) => x.shapeId === b.id)).toBe(true);
    const o = objectsOf(client.server(f.id), p);
    expect(o[b.id]!['x']).toBe(100);
    expect(o[c.id]!['x']).toBe(150);
    const u = await executeUndo({ ...common, writeId: res.writeId });
    expect(u.status).toBe('written');
    const o2 = objectsOf(client.server(f.id), p);
    expect(o2[b.id]!['x']).toBe(60);
    expect(o2[a.id]!['width']).toBe(40);
  });

  it('lays out as the editor the client reports (svg: CLJS rules), PENPOT_EDITOR_RENDERER overrides', async () => {
    const run = async (renderer: 'wasm' | 'svg' | undefined, env?: string) => {
      const f = makeFile();
      const board = rowBoard({
        layoutJustifyContent: 'center',
        layoutPadding: { p1: 10, p2: 10, p3: 10, p4: 40 },
        layoutPaddingType: 'multiple',
      });
      const a = rect({
        name: 'A',
        x: 0,
        y: 10,
        width: 40,
        height: 40,
        parentId: board.id,
        frameId: board.id,
      });
      const b = rect({
        name: 'B',
        x: 0,
        y: 10,
        width: 40,
        height: 40,
        parentId: board.id,
        frameId: board.id,
      });
      seed(f, f.pageId, [board, b, a]);
      const client = new FakePenpotClient([f]);
      if (renderer)
        (client as unknown as Record<string, unknown>)['editorRenderer'] = async () => ({
          renderer,
          reason: 'test',
        });
      const saved = process.env['PENPOT_EDITOR_RENDERER'];
      if (env) process.env['PENPOT_EDITOR_RENDERER'] = env;
      try {
        const res = await executeWrite({
          client,
          store: new ReplicaStore(client),
          fileId: f.id,
          journal: null,
          lock: false,
          plan: {
            changes: [mod(f.pageId, a.id, resizeRect(a, 80, 40))],
            inverse: [],
            preconditions: [],
            diff: [],
            warnings: [],
            rootIds: [],
          },
        });
        return { x: objectsOf(client.server(f.id), f.pageId)[a.id]!['x'], layout: res.plan.layout };
      } finally {
        if (saved === undefined) delete process.env['PENPOT_EDITOR_RENDERER'];
        else process.env['PENPOT_EDITOR_RENDERER'] = saved;
      }
    };
    // line 80 + 10 + 40 = 130: WASM centres it in the board (300), CLJS in
    // the padded box (40..290)
    expect(await run(undefined)).toEqual({ x: 85, layout: { boards: 1, layers: 2 } });
    expect(await run('svg')).toEqual({ x: 100, layout: { boards: 1, layers: 2, renderer: 'svg' } });
    expect((await run('svg', 'wasm')).x).toBe(85);
    expect((await run(undefined, 'svg')).x).toBe(100);
  });

  it('layout: false keeps the plan as it is', async () => {
    const { f, p, a } = laidOut();
    const client = new FakePenpotClient([f]);
    const store = new ReplicaStore(client);
    const res = await executeWrite({
      client,
      store,
      fileId: f.id,
      journal: null,
      lock: false,
      layout: false,
      plan: {
        changes: [mod(p, a.id, resizeRect(a, 80, 40))],
        inverse: [],
        preconditions: [],
        diff: [],
        warnings: [],
        rootIds: [],
      },
    });
    expect(res.plan.changes.length).toBe(1);
    void uuid;
  });
});

describe('second independent run fixes', () => {
  it('calculateFlexParams: direction, gap and padding from the arrangement (front to back)', async () => {
    const { calculateFlexParams } = await import('./params.ts');
    const box = (x: number, y: number) => ({
      id: uuid(),
      selrect: { x, y, width: 32, height: 32 },
    });
    // front to back: rightmost first → the vector points left → row-reverse
    const p = calculateFlexParams([box(108, 40), box(64, 40), box(20, 40)], { x: 20, y: 40 })!;
    expect(p.layoutFlexDir).toBe('row-reverse');
    expect(p.layoutGap.columnGap).toBeCloseTo(12, 9);
    expect(p.layoutPadding).toEqual({ p1: 0, p2: 0, p3: 0, p4: 0 });
    expect(calculateFlexParams([box(0, 100), box(0, 50), box(0, 0)])!.layoutFlexDir).toBe(
      'column-reverse',
    );
  });

  it('pruneNoopChanges drops engine sets that end where they started, never the plan’s', async () => {
    const { pruneNoopChanges } = await import('./engine.ts');
    const { applyChanges } = await import('../apply/index.ts');
    const { f, p, a } = laidOut();
    const planned = mod(p, a.id, { name: 'X' });
    const there = mod(p, a.id, { width: 99 });
    const back = mod(p, a.id, { width: 40, opacity: 0.5 });
    const res = pruneNoopChanges(f, [planned, there, back], new Set([there, back]), applyChanges);
    expect(res.changes).toHaveLength(2);
    const kept = res.changes[1] as unknown as { operations: Array<{ attr: string }> };
    expect(kept.operations.map((o) => o.attr)).toEqual(['opacity']);
  });

  it('lays a rotated board out in its own frame', async () => {
    const G = await import('@penpot-tools/penpot-geom');
    const f = makeFile();
    const r = rowBoard({ width: 200, height: 60 });
    const a = rect({ name: 'A', x: 3, y: 3, width: 40, height: 40, parentId: r.id, frameId: r.id });
    const c = { x: 100, y: 30 };
    for (const s of [r, a]) Object.assign(s, G.transformShape(s as never, G.rotate(30, c)));
    seed(f, f.pageId, [r, a]);
    const { reflowBoards } = await import('./engine.ts');
    const res = await reflowBoards(f, f.pageId, [r.id]);
    expect(res.warnings).toEqual([]);
    const b = new (await import('../components/builder.ts')).PlanBuilder(f);
    b.emit(...res.changes);
    const o = objectsOf(b.scratch, f.pageId);
    // in the board's frame A sits at the padding (10, 10); in page space that is the board's corner turned 30°
    const local = G.applyToPoint(
      G.invert(G.shapeRenderMatrix(o[r.id] as never))!,
      (o[a.id]!['points'] as Array<{ x: number; y: number }>)[0]!,
    );
    expect(local.x).toBeCloseTo(10, 6);
    expect(local.y).toBeCloseTo(10, 6);
  });

  it('one skew warning per write, naming the dirty boards only', async () => {
    const f = makeFile();
    const skewed = (name: string) => {
      const s = rowBoard({ name }) as unknown as Record<string, unknown>;
      s['transform'] = { a: 1, b: 0, c: 0.5, d: 1, e: 0, f: 0 };
      return s as unknown as Shape;
    };
    const s1 = skewed('S1');
    const s2 = skewed('S2');
    const s3 = skewed('S3');
    seed(f, f.pageId, [s1, s2, s3]);
    const { reflowBoards } = await import('./engine.ts');
    const res = await reflowBoards(f, f.pageId, [s1.id, s2.id]);
    expect(res.warnings).toHaveLength(1);
    expect(res.warnings[0]).toMatch(/boards "S1", "S2" have a skewed transform/);
  });
});

describe('third independent run fixes', () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true });
  });
  function env(f: ReturnType<typeof makeFile>) {
    const client = new FakePenpotClient([f]);
    const store = new ReplicaStore(client);
    const dir = mkdtempSync(join(tmpdir(), 'penpot-layout3-'));
    dirs.push(dir);
    const journal = new Journal({ dir: join(dir, 'j') });
    return {
      client,
      store,
      journal,
      common: { client, store, fileId: f.id, journal, lock: { dir: join(dir, 'l') } },
    };
  }
  const plan = (changes: Change[]): WritePlan => ({
    changes,
    inverse: [],
    preconditions: [],
    diff: [],
    warnings: [],
    rootIds: [],
  });

  it('a fill auto-width text keeps its content width: no fill ↔ measure ping-pong', async () => {
    const f = makeFile();
    const col = rowBoard({
      name: 'Info',
      layoutFlexDir: 'column',
      width: 200,
      height: 40,
      layoutItemVSizing: 'auto',
    });
    const t = {
      ...rect({
        name: 'Status',
        x: 10,
        y: 10,
        width: 103,
        height: 15,
        parentId: col.id,
        frameId: col.id,
      }),
      type: 'text',
      growType: 'auto-width',
      layoutItemHSizing: 'fill',
      content: { type: 'root', children: [] },
      positionData: [{ x: 10, y: 25, width: 103, height: 15, text: 'x' }],
    } as unknown as Shape;
    seed(f, f.pageId, [col, t]);
    const { reflowBoards } = await import('./engine.ts');
    const res = await reflowBoards(f, f.pageId, [col.id], {
      measureText: async (inputs) =>
        inputs.map((i) => ({
          width: 103,
          height: 15,
          positionData: [{ x: i.x ?? 0, y: i.y ?? 0, width: 103, height: 15, text: 'x' }],
          warnings: [],
        })),
    });
    expect(res.warnings).toEqual([]);
    const b = new (await import('../components/builder.ts')).PlanBuilder(f);
    b.emit(...res.changes);
    expect(objectsOf(b.scratch, f.pageId)[t.id]!['width']).toBe(103);
  });

  it('undo: an exact undo adds no layout changes; an out-of-order one re-lays the board out', async () => {
    const { f, p, a, b, c } = laidOut();
    const { client, common } = env(f);
    const w1 = await executeWrite({ ...common, plan: plan([mod(p, a.id, resizeRect(a, 80, 40))]) });
    // exact, in order
    const u1 = await executeUndo({ ...common, writeId: w1.writeId });
    expect(u1.plan.layout).toBeUndefined();
    expect(u1.plan.changes.length).toBe(w1.plan.inverse.length);
    expect(objectsOf(client.server(f.id), p)[b.id]!['x']).toBe(60);
    // out of order: resize A, then C; undo the first one
    const w2 = await executeWrite({ ...common, plan: plan([mod(p, a.id, resizeRect(a, 80, 40))]) });
    const cNow = objectsOf(client.server(f.id), p)[c.id]! as unknown as Shape;
    await executeWrite({ ...common, plan: plan([mod(p, c.id, resizeRect(cNow, 20, 40))]) });
    const u2 = await executeUndo({ ...common, writeId: w2.writeId });
    expect(u2.status).toBe('written');
    const o = objectsOf(client.server(f.id), p);
    expect(o[a.id]!['width']).toBe(40);
    expect(o[b.id]!['x']).toBe(60);
    expect(o[c.id]!['x']).toBe(110); // re-laid out after the partial undo
    expect(o[c.id]!['width']).toBe(20); // the later write is kept
  });

  it('diff: no-op sets are dropped, create+delete nets out, unchanged attrs and duplicates go', async () => {
    const { f, p, a, b } = laidOut();
    const { common } = env(f);
    // `show` on a visible layer: nothing to write
    const noop = await executeWrite({
      ...common,
      plan: plan([mod(p, a.id, { hidden: false, name: 'A' })]),
    });
    expect(noop.status).toBe('noop');
    // group + ungroup in one plan: no created layer reported
    const { diffOf } = await import('../diff.ts');
    const { PlanBuilder } = await import('../components/builder.ts');
    const g = group({ name: '', parentId: a.parentId, frameId: a.parentId });
    const changes = [
      {
        type: 'add-obj',
        pageId: p,
        id: g.id,
        obj: g,
        parentId: g.parentId,
        frameId: g.frameId,
      } as unknown as Change,
      { type: 'del-obj', pageId: p, id: g.id } as unknown as Change,
      mod(p, b.id, { x: 60, name: 'B2' }),
    ];
    const pb = new PlanBuilder(f);
    pb.emit(...changes);
    const d = diffOf(f, pb.scratch, changes);
    expect(d.filter((e) => e.id === g.id)).toEqual([]);
    expect(d.find((e) => e.id === b.id)!.attrs).toEqual(['name']);
    const { mergeDiff } = await import('../diff.ts');
    const merged = mergeDiff([
      { kind: 'modified', id: b.id, name: 'B', path: 'B', attrs: ['x'] },
      { kind: 'modified', id: b.id, name: 'B', path: 'B', attrs: ['reflowed 1 layer'] },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.attrs).toEqual(['x', 'reflowed 1 layer']);
  });
});
