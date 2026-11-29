/**
 * planEdit / planPages through the real write path (`executeWrite` +
 * `executeUndo`) against the in-memory fake backend; plus grid layouts.
 */
import { mkdtempSync, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { executeUndo, executeWrite } from '../execute.ts';
import { Journal } from '../journal.ts';
import { ReplicaStore } from '../replica.ts';
import { FakePenpotClient } from '../testing/fake-client.ts';
import { planPages } from '../pages/pages.ts';
import { planEdit } from './plan.ts';
import {
  frame,
  groupOf,
  makeFile,
  normalize,
  obj,
  rect,
  roundTrip,
  seed,
  text,
} from './test-helpers.ts';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true });
});

function setup() {
  const f = makeFile();
  const p = f.pageId;
  const board = frame({ name: 'Board', x: 0, y: 0, width: 300, height: 300 });
  const a = rect({
    name: 'A',
    parentId: board.id,
    frameId: board.id,
    x: 10,
    y: 10,
    width: 20,
    height: 20,
  });
  const b = rect({
    name: 'B',
    parentId: board.id,
    frameId: board.id,
    x: 50,
    y: 10,
    width: 20,
    height: 20,
  });
  const t = text({
    name: 'T',
    text: 'Hi',
    parentId: board.id,
    frameId: board.id,
    x: 10,
    y: 50,
    width: 50,
    height: 20,
  });
  const gx = rect({
    name: 'gx',
    parentId: board.id,
    frameId: board.id,
    x: 100,
    y: 100,
    width: 20,
    height: 20,
  });
  const g = groupOf([gx], { name: 'G', parentId: board.id, frameId: board.id });
  gx.parentId = g.id;
  seed(f, p, [board, a, b, t, g, gx]);
  const client = new FakePenpotClient([f]);
  const store = new ReplicaStore(client);
  const dir = mkdtempSync(join(tmpdir(), 'penpot-ops-'));
  dirs.push(dir);
  const journal = new Journal({ dir: join(dir, 'journal') });
  const common = { client, store, fileId: f.id, journal, lock: { dir: join(dir, 'locks') } };
  return { f, p, board, a, b, t, g, gx, client, common };
}

describe('through executeWrite / executeUndo', () => {
  it('a batch of every op is written, then undone back to the original', async () => {
    const s = setup();
    const file = await s.common.store.get(s.f.id);
    const plan = planEdit(file, {
      pageId: s.p,
      ops: [
        { op: 'move', ids: s.a.id, dx: 5, dy: 5 },
        { op: 'resize', ids: s.b.id, width: 40 },
        { op: 'rotate', ids: s.b.id, by: 15 },
        { op: 'duplicate', ids: s.a.id, dx: 0, dy: 40 },
        { op: 'rename', ids: '$3', name: '{name} copy' },
        { op: 'set', ids: s.t.id, props: { text: 'Hello there', opacity: 0.5 } },
        { op: 'group', ids: [s.a.id, '$3'], name: 'Pair' },
        { op: 'wrap-in-board', ids: s.b.id, name: 'Wrap', layout: 'flex' },
        { op: 'reorder', ids: '$6', to: 'back' },
        { op: 'reparent', ids: s.gx.id, parent: 'root' },
        { op: 'lock', ids: '$7' },
        { op: 'hide', ids: s.t.id },
        { op: 'ungroup', ids: '$6' },
        { op: 'delete', ids: '$3' },
      ],
    });
    const res = await executeWrite({ ...s.common, plan });
    expect(res.status).toBe('written');
    const server = s.client.server(s.f.id);
    expect(obj(server, s.p, s.g.id)).toBeUndefined(); // emptied by the reparent
    expect(obj(server, s.p, s.gx.id).parentId).toBe('00000000-0000-0000-0000-000000000000');
    expect(obj(server, s.p, s.t.id)).toMatchObject({ hidden: true, opacity: 0.5 });
    const undo = await executeUndo({ ...s.common, writeId: res.writeId });
    expect(undo.status).toBe('written');
    expect(normalize({ ...s.client.server(s.f.id), revn: 0 })).toEqual(
      normalize({ ...s.f, revn: 0 }),
    );
  });

  it('a precondition failure refuses a tree edit as a whole (atomic)', async () => {
    const s = setup();
    const file = await s.common.store.get(s.f.id);
    const plan = planEdit(file, {
      pageId: s.p,
      ops: [
        { op: 'group', ids: [s.a.id, s.b.id] },
        { op: 'set', ids: s.t.id, props: { opacity: 0.2 } },
      ],
    });
    // someone moves A meanwhile
    s.client.externalEdit(s.f.id, [
      {
        type: 'mov-objects',
        pageId: s.p,
        parentId: '00000000-0000-0000-0000-000000000000',
        shapes: [s.a.id],
      } as never,
    ]);
    const res = await executeWrite({ ...s.common, plan });
    expect(res.status).toBe('refused');
    expect(res.warnings?.join('\n')).toMatch(/plan is atomic/);
  });

  it('pages too', async () => {
    const s = setup();
    const file = await s.common.store.get(s.f.id);
    const plan = planPages(file, [
      { op: 'duplicate', pageId: s.p, name: 'Copy' },
      { op: 'create', name: 'Empty', index: 0 },
    ]);
    const res = await executeWrite({ ...s.common, plan });
    expect(res.status).toBe('written');
    expect(s.client.server(s.f.id).data.pages).toHaveLength(3);
    const undo = await executeUndo({ ...s.common, writeId: res.writeId });
    expect(undo.status).toBe('written');
    expect(s.client.server(s.f.id).data.pages).toEqual([s.p]);
  });
});

describe('grid layouts', () => {
  it('reparent into a grid takes the first free auto cell; delete frees it', () => {
    const s = setup();
    const objs = s.f.data.pagesIndex[s.p]!.objects as unknown as Record<
      string,
      Record<string, unknown>
    >;
    const grid = frame({
      name: 'Grid',
      x: 400,
      y: 0,
      width: 200,
      height: 100,
      layout: 'grid',
      layoutGridRows: [{ type: 'flex', value: 1 }],
      layoutGridColumns: [
        { type: 'flex', value: 1 },
        { type: 'flex', value: 1 },
      ],
      layoutGridCells: {
        c1: {
          id: '11111111-1111-4111-8111-111111111111',
          row: 1,
          rowSpan: 1,
          column: 1,
          columnSpan: 1,
          position: 'auto',
          shapes: [],
        },
        c2: {
          id: '22222222-2222-4222-8222-222222222222',
          row: 1,
          rowSpan: 1,
          column: 2,
          columnSpan: 1,
          position: 'auto',
          shapes: [],
        },
      },
    });
    // cells are keyed by their id
    const cells = grid['layoutGridCells' as never] as Record<string, Record<string, unknown>>;
    (grid as any).layoutGridCells = Object.fromEntries(
      Object.values(cells).map((c) => [c['id'], c]),
    );
    seed(s.f, s.p, [grid]);
    void objs;
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'reparent', ids: [s.a.id, s.b.id], parent: grid.id }],
    });
    const post = roundTrip(s.f, plan);
    const got = Object.values(obj(post, s.p, grid.id).layoutGridCells as Record<string, any>).map(
      (c) => c.shapes,
    );
    expect(got).toEqual([[s.a.id], [s.b.id]]);
    const del = planEdit(post, { pageId: s.p, ops: [{ op: 'delete', ids: s.a.id }] });
    const after = roundTrip(post, del);
    expect(
      Object.values(obj(after, s.p, grid.id).layoutGridCells as Record<string, any>).map(
        (c) => c.shapes,
      ),
    ).toEqual([[], [s.b.id]]);
    const mv = planEdit(post, { pageId: s.p, ops: [{ op: 'move', ids: s.a.id, dx: 10 }] });
    expect(mv.changes).toEqual([]);
    expect(mv.warnings.join('\n')).toMatch(/position comes from its cell/);
  });
});
