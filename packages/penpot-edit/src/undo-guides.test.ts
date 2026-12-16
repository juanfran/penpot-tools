/**
 * Ruler guides are checked one by one (a `guide` precondition per guide),
 * not as the page's whole guides map: another guide changed since a write
 * does not block that write's guides, forward or on undo. A board guide's
 * undo goes with its board's: refused together when either changed since,
 * and the refusal names the guide and its board (designer-report verifier
 * df29ad4, slice D).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { executeUndo, executeWrite } from './execute.ts';
import { Journal } from './journal.ts';
import { planEdit } from './ops/plan.ts';
import { planPages } from './pages/pages.ts';
import { ReplicaStore } from './replica.ts';
import { FakePenpotClient } from './testing/fake-client.ts';
import { frame, makeFile, objectsOf, seed } from './testing/index.ts';
import type { ReplicaFile, Shape, Uuid } from './types.ts';

type Rec = Record<string, any>;

const BG = '00000000-0000-4000-8000-0000000000b1';
const FREE = '00000000-0000-4000-8000-0000000000f1';

/** Board Card at 0,0 with a horizontal guide 50 below its top; one free guide at x 400. */
async function setup() {
  const f = makeFile();
  const card = frame({ name: 'Card', x: 0, y: 0, width: 200, height: 100 });
  seed(f, f.pageId, [card as Shape]);
  (f.data.pagesIndex[f.pageId] as Rec)['guides'] = {
    [BG]: { id: BG, axis: 'y', position: 50, frameId: card.id },
    [FREE]: { id: FREE, axis: 'x', position: 400 },
  };
  const client = new FakePenpotClient([f]);
  const store = new ReplicaStore(client);
  const journal = new Journal({ dir: join(mkdtempSync(join(tmpdir(), 'undo-guides-')), 'j') });
  const common = { client, store, fileId: f.id, journal, lock: false as const };
  const server = () => client.server(f.id) as ReplicaFile;
  const guides = () => ((server().data.pagesIndex[f.pageId] as Rec)['guides'] ?? {}) as Rec;
  const cardAt = () => objectsOf(server(), f.pageId)[card.id]!['selrect'] as Rec;
  const write = async (plan: Parameters<typeof executeWrite>[0]['plan']) => {
    const w = await executeWrite({ ...common, plan });
    expect(w.status, JSON.stringify(w.warnings)).toBe('written');
    return w;
  };
  const moveCard = async (dy: number) =>
    write(
      planEdit(await store.get(f.id), {
        pageId: f.pageId,
        ops: [{ op: 'move', ids: [card.id], dx: dy, dy }],
      }),
    );
  return { f, card, common, store, guides, cardAt, write, moveCard };
}

describe('guide preconditions per guide', () => {
  it('move a board, change ANOTHER guide, undo the move: board and its guide go back', async () => {
    const s = await setup();
    const w = await s.moveCard(100);
    expect(s.guides()[BG].position).toBe(150);
    await s.write(
      planPages(await s.store.get(s.f.id), [
        { op: 'update-guide', pageId: s.f.pageId, id: FREE as Uuid, position: 420 },
      ]),
    );
    const u = await executeUndo({ ...s.common, writeId: w.writeId });
    expect(u.refused, (u.warnings ?? []).join('\n')).toEqual([]);
    expect(s.cardAt()['y']).toBe(0);
    expect(s.guides()[BG].position).toBe(50);
    expect(s.guides()[FREE].position).toBe(420);
  });

  it('the board guide itself changed since: board goes back, the guide keeps its change and follows the board', async () => {
    const s = await setup();
    const w = await s.moveCard(100);
    await s.write(
      planPages(await s.store.get(s.f.id), [
        { op: 'update-guide', pageId: s.f.pageId, id: BG as Uuid, position: 70 },
      ]),
    );
    const u = await executeUndo({ ...s.common, writeId: w.writeId });
    expect(s.cardAt()['y']).toBe(0);
    // 70 below the board's top, as the later write set it, with the board back at 0
    expect(s.guides()[BG].position).toBe(70);
    const text = (u.warnings ?? []).join('\n');
    expect(u.plan?.warnings.join('\n')).toMatch(/moved with its board \(-100 on y\)/);
    expect(text).toMatch(
      new RegExp(`guide ${BG} on board "Card" changed since it was read: position: 150 → 170`),
    );
    expect(text).toMatch(new RegExp(`not undoing set-guide \\(depends on guide ${BG} `));
  });

  it('the board moved again since: neither the board nor its guide goes back (they stay together)', async () => {
    const s = await setup();
    const w = await s.moveCard(100);
    await s.moveCard(10);
    expect(s.guides()[BG].position).toBe(160);
    await executeUndo({ ...s.common, writeId: w.writeId });
    expect(s.cardAt()['y']).toBe(110);
    expect(s.guides()[BG].position).toBe(160);
  });

  it('undo of add-guide after another guide changed removes it', async () => {
    const s = await setup();
    const add = await s.write(
      planPages(await s.store.get(s.f.id), [
        {
          op: 'add-guide',
          pageId: s.f.pageId,
          axis: 'x',
          position: 10,
          id: '00000000-0000-4000-8000-0000000000a9' as Uuid,
        },
      ]),
    );
    await s.write(
      planPages(await s.store.get(s.f.id), [
        { op: 'update-guide', pageId: s.f.pageId, id: FREE as Uuid, position: 500 },
      ]),
    );
    const u = await executeUndo({ ...s.common, writeId: add.writeId });
    expect(u.refused).toEqual([]);
    expect(Object.keys(s.guides()).sort()).toEqual([BG, FREE].sort());
    expect(s.guides()[FREE].position).toBe(500);
  });

  it('move-to-page, change another guide on the source page, undo: board and guide come back', async () => {
    const s = await setup();
    const p2 = planPages(await s.store.get(s.f.id), [{ op: 'create', name: 'Two' }]);
    await s.write(p2);
    const page2 = p2.pages[0]!;
    const w = await s.write(
      planEdit(await s.store.get(s.f.id), {
        pageId: s.f.pageId,
        ops: [{ op: 'move-to-page', ids: [s.card.id], page: 'Two' }],
      }),
    );
    expect(s.guides()[BG]).toBeUndefined();
    await s.write(
      planPages(await s.store.get(s.f.id), [
        { op: 'update-guide', pageId: s.f.pageId, id: FREE as Uuid, position: 480 },
      ]),
    );
    const u = await executeUndo({ ...s.common, writeId: w.writeId });
    expect(u.refused, (u.warnings ?? []).join('\n')).toEqual([]);
    expect(s.guides()[BG]).toMatchObject({ frameId: s.card.id, position: 50 });
    expect(s.guides()[FREE].position).toBe(480);
    const server = (await s.store.get(s.f.id)) as ReplicaFile;
    expect((server.data.pagesIndex[page2] as Rec)['guides'] ?? {}).toEqual({});
  });

  it('a write is not refused because another session changed another guide of the page', async () => {
    const s = await setup();
    const plan = planPages(await s.store.get(s.f.id), [
      { op: 'update-guide', pageId: s.f.pageId, id: BG as Uuid, position: 5 },
    ]);
    // someone else moves the free guide meanwhile
    const other = planPages(await s.store.get(s.f.id), [
      { op: 'update-guide', pageId: s.f.pageId, id: FREE as Uuid, position: 1 },
    ]);
    await s.write(other);
    const w = await executeWrite({ ...s.common, plan });
    expect(w.status, JSON.stringify(w.warnings)).toBe('written');
    expect(s.guides()[BG].position).toBe(5);
    expect(s.guides()[FREE].position).toBe(1);
  });

  it('move-to-page, the board guide changed on the new page, undo: one guide, back with its board', async () => {
    const s = await setup();
    const p2 = planPages(await s.store.get(s.f.id), [{ op: 'create', name: 'Two' }]);
    await s.write(p2);
    const page2 = p2.pages[0]!;
    const w = await s.write(
      planEdit(await s.store.get(s.f.id), {
        pageId: s.f.pageId,
        ops: [{ op: 'move-to-page', ids: [s.card.id], page: 'Two' }],
      }),
    );
    const guides2 = async () =>
      ((((await s.store.get(s.f.id)) as ReplicaFile).data.pagesIndex[page2] as Rec)['guides'] ??
        {}) as Rec;
    expect((await guides2())[BG]).toBeDefined();
    const cardOn2 = (
      objectsOf((await s.store.get(s.f.id)) as ReplicaFile, page2)[s.card.id]!['selrect'] as Rec
    )['y'] as number;
    await s.write(
      planPages(await s.store.get(s.f.id), [
        { op: 'update-guide', pageId: page2, id: BG as Uuid, position: cardOn2 + 30 },
      ]),
    );
    const u = await executeUndo({ ...s.common, writeId: w.writeId });
    expect(s.cardAt()['y']).toBe(0);
    expect((await guides2())[BG]).toBeUndefined();
    expect(s.guides()[BG]).toMatchObject({ frameId: s.card.id, position: 30 });
    expect([...(u.warnings ?? []), ...(u.plan?.warnings ?? [])].join('\n')).toMatch(
      /moved with its board to page/,
    );
  });

  it('undo of a write that made a board, after a guide was added to it: the guide goes with the board', async () => {
    const s = await setup();
    const dup = planEdit(await s.store.get(s.f.id), {
      pageId: s.f.pageId,
      ops: [{ op: 'duplicate', ids: [s.card.id] }],
    });
    const w = await s.write(dup);
    const copy = dup.results[0]!.created[0]!;
    const G = '00000000-0000-4000-8000-0000000000c1' as Uuid;
    await s.write(
      planPages(await s.store.get(s.f.id), [
        { op: 'add-guide', pageId: s.f.pageId, axis: 'x', position: 10, board: copy, id: G },
      ] as never),
    );
    expect(s.guides()[G]).toBeDefined();
    const u = await executeUndo({ ...s.common, writeId: w.writeId });
    expect(u.refused, (u.warnings ?? []).join('\n')).toEqual([]);
    expect(s.guides()[G]).toBeUndefined();
    expect([...(u.warnings ?? []), ...(u.plan?.warnings ?? [])].join('\n')).toMatch(
      /removed with its board/,
    );
  });
});
