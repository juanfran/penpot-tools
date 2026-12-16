/**
 * Undoing a page create / duplicate deletes the page: never with work done on
 * it since (designer-report verifier df29ad4, slice A, high). A layer of the
 * page changed since, or one added since, keeps the page; the answer says so.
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
import { frame, makeFile, objectsOf, rect, seed } from './testing/index.ts';
import type { Shape, Uuid } from './types.ts';

function setup() {
  const f = makeFile();
  const card = frame({ name: 'Card', x: 0, y: 0, width: 100, height: 40 });
  const bg = rect({ name: 'Bg', parentId: card.id, frameId: card.id });
  seed(f, f.pageId, [card as Shape, bg as Shape]);
  const client = new FakePenpotClient([f]);
  const store = new ReplicaStore(client);
  const journal = new Journal({ dir: join(mkdtempSync(join(tmpdir(), 'undo-page-')), 'j') });
  return {
    f,
    client,
    store,
    common: { client, store, fileId: f.id, journal, lock: false as const },
  };
}

const pagesOf = (c: FakePenpotClient, id: Uuid) => c.server(id).data.pages;

describe('undoing a page create / duplicate keeps work done on the page since', () => {
  it('duplicate → edit a layer of the copy → undo: the page and the edit are kept', async () => {
    const { f, client, store, common } = setup();
    const dup = planPages(await store.get(f.id), [{ op: 'duplicate', pageId: f.pageId }]);
    const w = await executeWrite({ ...common, plan: dup });
    expect(w.status, JSON.stringify(w.warnings)).toBe('written');
    const copy = pagesOf(client, f.id).find((p) => p !== f.pageId)!;
    const bgCopy = Object.values(objectsOf(client.server(f.id), copy)).find(
      (s) => s['name'] === 'Bg',
    )!;
    const edit = planEdit(await store.get(f.id), {
      pageId: copy,
      ops: [{ op: 'set', ids: [bgCopy['id'] as Uuid], props: { opacity: 0.5 } }],
    });
    expect((await executeWrite({ ...common, plan: edit })).status).toBe('written');

    const u = await executeUndo({ ...common, writeId: w.writeId });
    expect(pagesOf(client, f.id)).toContain(copy);
    expect(objectsOf(client.server(f.id), copy)[bgCopy['id'] as string]!['opacity']).toBe(0.5);
    expect((u.warnings ?? []).join('\n')).toMatch(/changed after write/);
  });

  it('create → add a layer to it → undo: the page and the layer are kept, said so', async () => {
    const { f, client, store, common } = setup();
    const create = planPages(await store.get(f.id), [{ op: 'create', name: 'New' }]);
    const w = await executeWrite({ ...common, plan: create });
    expect(w.status, JSON.stringify(w.warnings)).toBe('written');
    const page = pagesOf(client, f.id).find((p) => p !== f.pageId)!;
    const add = planEdit(await store.get(f.id), {
      pageId: f.pageId,
      ops: [
        {
          op: 'copy-to-page',
          ids: [
            Object.keys(objectsOf(client.server(f.id), f.pageId)).find(
              (id) => objectsOf(client.server(f.id), f.pageId)[id]!['name'] === 'Card',
            )! as Uuid,
          ],
          page,
        },
      ],
    } as never);
    expect((await executeWrite({ ...common, plan: add })).status).toBe('written');

    const u = await executeUndo({ ...common, writeId: w.writeId });
    expect(pagesOf(client, f.id)).toContain(page);
    expect(
      Object.values(objectsOf(client.server(f.id), page)).some((s) => s['name'] === 'Card'),
    ).toBe(true);
    expect((u.warnings ?? []).join('\n')).toMatch(
      /page "New" has 2 layer\(s\) added since \("Card", "Bg"\|"Bg", "Card"\)|page "New" has 2 layer\(s\) added since/,
    );
  });

  it('create → undo with nothing done on it: the page is deleted', async () => {
    const { f, client, store, common } = setup();
    const create = planPages(await store.get(f.id), [{ op: 'create', name: 'Empty' }]);
    const w = await executeWrite({ ...common, plan: create });
    const u = await executeUndo({ ...common, writeId: w.writeId });
    expect(u.status).toBe('written');
    expect(pagesOf(client, f.id)).toEqual([f.pageId]);
  });

  it('a duplicate the undo keeps stays where it is in the page list', async () => {
    const { f, client, store, common } = setup();
    expect(
      (
        await executeWrite({
          ...common,
          plan: planPages(await store.get(f.id), [{ op: 'create', name: 'Last' }]),
        })
      ).status,
    ).toBe('written');
    const dup = planPages(await store.get(f.id), [{ op: 'duplicate', pageId: f.pageId }]);
    const w = await executeWrite({ ...common, plan: dup });
    expect(w.status, JSON.stringify(w.warnings)).toBe('written');
    const order = [...pagesOf(client, f.id)];
    const copy = dup.pages[0]!;
    const bgCopy = Object.values(objectsOf(client.server(f.id), copy)).find(
      (s) => s['name'] === 'Bg',
    )!;
    const edit = planEdit(await store.get(f.id), {
      pageId: copy,
      ops: [{ op: 'set', ids: [bgCopy['id'] as Uuid], props: { opacity: 0.5 } }],
    });
    expect((await executeWrite({ ...common, plan: edit })).status).toBe('written');
    await executeUndo({ ...common, writeId: w.writeId });
    expect(pagesOf(client, f.id)).toEqual(order);
  });

  it('duplicate → a guide added on a board of the copy → undo: the copy is kept whole, its guide where it was', async () => {
    const { f, client, store, common } = setup();
    const dup = planPages(await store.get(f.id), [{ op: 'duplicate', pageId: f.pageId }]);
    const w = await executeWrite({ ...common, plan: dup });
    expect(w.status, JSON.stringify(w.warnings)).toBe('written');
    const copy = dup.pages[0]!;
    const layers = Object.keys(objectsOf(client.server(f.id), copy)).sort();
    const card = Object.values(objectsOf(client.server(f.id), copy)).find(
      (s) => s['name'] === 'Card',
    )!;
    const G = '00000000-0000-4000-8000-0000000000c2' as Uuid;
    const add = planPages(await store.get(f.id), [
      { op: 'add-guide', pageId: copy, axis: 'x', position: 10, board: card['id'], id: G },
    ] as never);
    expect((await executeWrite({ ...common, plan: add })).status).toBe('written');

    await executeUndo({ ...common, writeId: w.writeId });
    const server = client.server(f.id);
    const guidesOf = (p: Uuid) =>
      ((server.data.pagesIndex[p] as unknown as Record<string, unknown>)['guides'] ?? {}) as Record<
        string,
        unknown
      >;
    // never an emptied page, never the guide moved to the original's board (same ids)
    expect(Object.keys(objectsOf(server, copy)).sort()).toEqual(layers);
    expect(guidesOf(copy)[G]).toMatchObject({ frameId: card['id'], position: 10 });
    expect(guidesOf(f.pageId)[G]).toBeUndefined();
  });
});
