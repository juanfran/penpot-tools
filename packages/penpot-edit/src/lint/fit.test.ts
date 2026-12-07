import { mkdtempSync, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { executeWrite } from '../execute.ts';
import { planEdit } from '../ops/index.ts';
import { ReplicaStore } from '../replica.ts';
import { FakePenpotClient } from '../testing/fake-client.ts';
import { frame, makeFile, rect, seed } from '../testing/fixtures.ts';
import type { Shape } from '../types.ts';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true });
});

function setup(shapes: (pageId: string) => Shape[]) {
  const f = makeFile();
  seed(f, f.pageId, shapes(f.pageId));
  const client = new FakePenpotClient([f]);
  const store = new ReplicaStore(client);
  const dir = mkdtempSync(join(tmpdir(), 'penpot-fit-'));
  dirs.push(dir);
  const write = (ops: Parameters<typeof planEdit>[1]['ops'], dryRun = false) =>
    executeWrite({
      client,
      store,
      fileId: f.id,
      plan: planEdit(f, { pageId: f.pageId, ops }),
      dryRun,
      journal: null,
      lock: { dir: join(dir, 'locks') },
    });
  return { f, write };
}

const layoutLines = (w: readonly string[] | undefined) =>
  (w ?? []).filter((l) => l.startsWith('layout:'));

describe('layout warnings on writes', () => {
  // Opus round 2: a card filling the height of a row that hugs it is sized by
  // its siblings; an 8th day row overflowed it and the write said nothing.
  function forecast() {
    const row = frame({
      name: 'Row',
      x: 0,
      y: 0,
      width: 300,
      height: 200,
      layout: 'flex',
      layoutFlexDir: 'row',
      layoutItemVSizing: 'auto',
    });
    const side = rect({ name: 'Side', x: 0, y: 0, width: 100, height: 200, parentId: row.id });
    const card = frame({
      name: 'Forecast',
      x: 100,
      y: 0,
      width: 150,
      height: 200,
      parentId: row.id,
      frameId: row.id,
      layout: 'flex',
      layoutFlexDir: 'column',
      layoutItemVSizing: 'fill',
    });
    const days = [0, 1, 2].map((i) =>
      rect({
        name: 'Day row',
        x: 100,
        y: i * 50,
        width: 150,
        height: 50,
        parentId: card.id,
        frameId: card.id,
      }),
    );
    return { row, side, card, days };
  }

  it('reports a child that the write pushes out of its layout board, with the fill/hug cause', async () => {
    const s = forecast();
    const { write } = setup(() => [s.row, s.side, s.card, ...s.days]);
    const quiet = await write([{ op: 'rename', ids: s.side.id, name: 'Sidebar' }]);
    expect(layoutLines(quiet.warnings)).toEqual([]);
    const res = await write([{ op: 'duplicate', ids: s.days[0]!.id, count: 3 }]);
    expect(res.status).toBe('written');
    // 6 rows of 50 in a card the 200px row gives it: two are out, one line.
    expect(layoutLines(res.warnings)).toEqual([
      'layout: 2 layers "Forecast / Day row" sticks out of layout board "Forecast" (up to 100px below): the overflow is clipped → "Forecast" fills height in "Row" that hugs: Penpot sizes it from its siblings, not its content; make it hug (auto) or fixed',
    ]);
  });

  it('dryRun resize previews the overflow without writing', async () => {
    const col = frame({
      name: 'Stack',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      layout: 'flex',
      layoutFlexDir: 'column',
    });
    const a = rect({ name: 'A', width: 100, height: 40, parentId: col.id, frameId: col.id });
    const b = rect({ name: 'B', y: 40, width: 100, height: 40, parentId: col.id, frameId: col.id });
    const { write } = setup(() => [col, a, b]);
    const res = await write([{ op: 'resize', ids: col.id, height: 60 }], true);
    expect(res.status).toBe('dry-run');
    expect(layoutLines(res.warnings)).toEqual([
      'layout: "Stack / A" sticks out of layout board "Stack" (20px below): the overflow is clipped → let it shrink (fill/auto sizing), or make the board hug or grow',
    ]);
  });

  it('an issue already there is not new after a rename or a few px more', async () => {
    const col = frame({
      name: 'Stack',
      x: 0,
      y: 0,
      width: 100,
      height: 60,
      layout: 'flex',
      layoutFlexDir: 'column',
    });
    const a = rect({ name: 'A', y: 40, width: 100, height: 40, parentId: col.id, frameId: col.id });
    const b = rect({ name: 'B', width: 100, height: 40, parentId: col.id, frameId: col.id });
    const { write } = setup(() => [col, a, b]);
    const renamed = await write([
      { op: 'rename', ids: col.id, name: 'Pile' },
      { op: 'rename', ids: a.id, name: 'First' },
      { op: 'set', ids: a.id, props: { opacity: 0.9 } },
    ]);
    expect(renamed.status).toBe('written');
    expect(layoutLines(renamed.warnings)).toEqual([]);
    const taller = await write([{ op: 'resize', ids: col.id, height: 56 }]);
    expect(taller.status).toBe('written');
    expect(layoutLines(taller.warnings)).toEqual([]);
  });

  it('edit set fill in a hugging parent fixes the parent (as the editor does): nothing collapses', async () => {
    const row = frame({
      name: 'Toolbar',
      x: 0,
      y: 0,
      width: 200,
      height: 40,
      layout: 'flex',
      layoutFlexDir: 'row',
      layoutItemHSizing: 'auto',
    });
    const btn = rect({ name: 'Button', width: 80, height: 40, parentId: row.id, frameId: row.id });
    const { write } = setup(() => [row, btn]);
    const res = await write([{ op: 'set', ids: btn.id, props: { layoutItemHSizing: 'fill' } }]);
    expect(layoutLines(res.warnings)).toEqual([]);
  });
});
