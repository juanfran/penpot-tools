import { mkdtempSync, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Change } from '@penpot-tools/penpot-model';
import { afterEach, describe, expect, it } from 'vitest';
import { executeUndo, executeWrite } from './execute.ts';
import { Journal } from './journal.ts';
import { ReplicaStore } from './replica.ts';
import { FakePenpotClient } from './testing/fake-client.ts';
import { frame, makeFile, objectsOf, rect, ROOT_ID, seed } from './testing/fixtures.ts';
import type { ReplicaFile, Shape, Uuid, WritePlan } from './types.ts';

// An undo whose layers changed since only in values the layout derives keeps
// those values, unless the undo itself restores what made them derived
// (fill / hug sizing, auto-width text, flow membership): then the old value
// is the layer's own again and is restored.

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true });
});

const mod = (p: Uuid, id: Uuid, attrs: Record<string, unknown>) =>
  ({
    type: 'mod-obj',
    pageId: p,
    id,
    operations: Object.entries(attrs).map(([attr, val]) => ({ type: 'set', attr, val })),
  }) as unknown as Change;
const plan = (changes: Change[]): WritePlan => ({
  changes,
  inverse: [],
  preconditions: [],
  diff: [],
  warnings: [],
  rootIds: [],
});
function resizeRect(s: Record<string, unknown>, w: number, h: number) {
  const x = Number(s['x']);
  const y = Number(s['y']);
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

const row = (o: Record<string, unknown> = {}) =>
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

function env(f: ReplicaFile & { pageId: Uuid }) {
  const client = new FakePenpotClient([f]);
  const store = new ReplicaStore(client);
  const dir = mkdtempSync(join(tmpdir(), 'penpot-undo-derived-'));
  dirs.push(dir);
  const journal = new Journal({ dir: join(dir, 'j') });
  const common = { client, store, fileId: f.id, journal, lock: { dir: join(dir, 'l') } };
  const objects = () => objectsOf(client.server(f.id), f.pageId);
  return { client, common, objects };
}

describe('undo with derived changes since the write', () => {
  it('fix → fill, then the row grows: undo restores the fixed width', async () => {
    const f = makeFile();
    const p = f.pageId;
    const board = row();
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
    seed(f, p, [board, b, a]);
    const { common, objects } = env(f);
    const w1 = await executeWrite({
      ...common,
      plan: plan([mod(p, a.id, { layoutItemHSizing: 'fill' })]),
    });
    expect(w1.status).toBe('written');
    const filled = Number(objects()[a.id]!['width']);
    expect(filled).toBeGreaterThan(40);
    await executeWrite({
      ...common,
      plan: plan([mod(p, board.id, resizeRect(objects()[board.id]!, 400, 60))]),
    });
    expect(Number(objects()[a.id]!['width'])).toBeGreaterThan(filled);
    const u = await executeUndo({ ...common, writeId: w1.writeId });
    expect(u.status).toBe('written');
    expect(u.refused).toEqual([]);
    const o = objects();
    expect(o[a.id]!['layoutItemHSizing'] ?? 'fix').toBe('fix');
    expect(o[a.id]!['width']).toBe(40);
    expect((o[a.id]!['selrect'] as { width: number }).width).toBe(40);
    expect(o[a.id]!['x']).toBe(10); // still laid out by the row
  });

  it('moved into a flex board, then a sibling reflows it: undo puts it back where it was', async () => {
    const f = makeFile();
    const p = f.pageId;
    const board = row();
    const a = rect({
      name: 'A',
      x: 10,
      y: 10,
      width: 40,
      height: 40,
      parentId: board.id,
      frameId: board.id,
    });
    const r = rect({ name: 'R', x: 500, y: 500, width: 40, height: 40 });
    seed(f, p, [board, a, r]);
    const { common, objects } = env(f);
    const move = { type: 'mov-objects', pageId: p, parentId: board.id, shapes: [r.id], index: 0 };
    const w1 = await executeWrite({ ...common, plan: plan([move as unknown as Change]) });
    expect(w1.status).toBe('written');
    expect(objects()[r.id]!['parentId']).toBe(board.id);
    const x1 = objects()[r.id]!['x'];
    await executeWrite({
      ...common,
      plan: plan([mod(p, a.id, resizeRect(objects()[a.id]!, 100, 40))]),
    });
    expect(objects()[r.id]!['x']).not.toBe(x1); // the sibling pushed it
    const u = await executeUndo({ ...common, writeId: w1.writeId });
    expect(u.status).toBe('written');
    expect(u.refused).toEqual([]);
    const o = objects();
    expect(o[r.id]!['parentId']).toBe(ROOT_ID);
    expect(o[r.id]!['x']).toBe(500);
    expect(o[r.id]!['y']).toBe(500);
    expect((o[r.id]!['selrect'] as { x: number }).x).toBe(500);
  });

  it('fix → hug, then a child grows: undo restores the board size', async () => {
    const f = makeFile();
    const p = f.pageId;
    const board = row();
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
    seed(f, p, [board, b, a]);
    const { common, objects } = env(f);
    const w1 = await executeWrite({
      ...common,
      plan: plan([mod(p, board.id, { layoutItemHSizing: 'auto' })]),
    });
    expect(w1.status).toBe('written');
    expect(objects()[board.id]!['width']).toBeCloseTo(110, 6);
    await executeWrite({
      ...common,
      plan: plan([mod(p, a.id, resizeRect(objects()[a.id]!, 100, 40))]),
    });
    expect(objects()[board.id]!['width']).toBeCloseTo(170, 6);
    const u = await executeUndo({ ...common, writeId: w1.writeId });
    expect(u.status).toBe('written');
    const o = objects();
    expect(o[board.id]!['layoutItemHSizing'] ?? 'fix').toBe('fix');
    expect(o[board.id]!['width']).toBe(300);
    expect(o[a.id]!['width']).toBe(100); // the later write is kept
  });

  it('fixed → auto-width text, then re-measured: undo restores the fixed width', async () => {
    const f = makeFile();
    const p = f.pageId;
    const t = {
      ...rect({ name: 'T', x: 20, y: 20, width: 200, height: 20 }),
      type: 'text',
      growType: 'fixed',
      content: { type: 'root', children: [] },
      positionData: [{ x: 20, y: 20, width: 60, height: 20, text: 'hello' }],
    } as unknown as Shape;
    seed(f, p, [t]);
    const { common, objects } = env(f);
    const w1 = await executeWrite({
      ...common,
      plan: plan([
        mod(p, t.id, { growType: 'auto-width', ...resizeRect(objects()[t.id]!, 60, 20) }),
      ]),
    });
    expect(w1.status).toBe('written');
    // a later re-measure (a font that loaded since, say) widens it
    await executeWrite({
      ...common,
      plan: plan([mod(p, t.id, resizeRect(objects()[t.id]!, 64, 20))]),
    });
    const u = await executeUndo({ ...common, writeId: w1.writeId });
    expect(u.status).toBe('written');
    expect(u.refused).toEqual([]);
    const o = objects();
    expect(o[t.id]!['growType']).toBe('fixed');
    expect(o[t.id]!['width']).toBe(200);
    expect((o[t.id]!['selrect'] as { width: number }).width).toBe(200);
  });

  it('a value still derived after the undo keeps the layout one', async () => {
    const f = makeFile();
    const p = f.pageId;
    const board = row();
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
    seed(f, p, [board, b, a]);
    const { common, objects } = env(f);
    // W1 fills B; W2 grows A, which narrows B and moves it; undo W1
    const w1 = await executeWrite({
      ...common,
      plan: plan([mod(p, b.id, { layoutItemHSizing: 'fill' })]),
    });
    await executeWrite({
      ...common,
      plan: plan([mod(p, a.id, resizeRect(objects()[a.id]!, 100, 40))]),
    });
    const u = await executeUndo({ ...common, writeId: w1.writeId });
    expect(u.status).toBe('written');
    const o = objects();
    expect(o[b.id]!['width']).toBe(40); // its own fixed width again
    expect(o[b.id]!['x']).toBe(120); // placed after the grown A, not at its old x
  });
});
