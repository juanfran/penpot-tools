/** A page name where a page id goes, for reads and writes (`resolvePageNames`). */
import { afterEach, describe, expect, it } from 'vitest';
import { frame, makeFile, seed, uuid } from '@penpot-tools/penpot-edit/testing';
import { createTestServer, type TestServer } from '../testing/test-server.ts';

let h: TestServer | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function scene() {
  const f = makeFile();
  const add = (name: string, board: string) => {
    const id = uuid();
    f.data.pages.push(id);
    f.data.pagesIndex[id] = {
      ...structuredClone(f.data.pagesIndex[f.pageId]!),
      id,
      name,
    } as never;
    const b = frame({ name: board, x: 0, y: 0, width: 100, height: 100 });
    seed(f, id, [b]);
    return { id, board: b.id };
  };
  const two = add('Page 2', 'Second');
  add('Twin', 'TwinA');
  add('Twin', 'TwinB');
  h = await createTestServer({ files: [f] });
  return { f, two };
}

describe('pageId given as a page name', () => {
  it('get_page_overview, find and edit take it', async () => {
    const { f, two } = await scene();
    const read = await h!.callTool('get_page_overview', { fileId: f.id, pageId: 'Page 2' });
    expect(read.isError, read.text).toBe(false);
    expect(read.text).toContain('Second');
    const find = await h!.callTool('find', { fileId: f.id, page: 'Page 2', selector: 'Second' });
    expect(find.text).toContain(two.board);
    const edit = await h!.callTool('edit', {
      fileId: f.id,
      pageId: 'Page 2',
      dryRun: true,
      ops: [{ op: 'hide', ids: two.board }],
    });
    expect(edit.isError, edit.text).toBe(false);
  });

  it('in an op of pages too', async () => {
    const { f, two } = await scene();
    const r = await h!.callTool('pages', {
      fileId: f.id,
      dryRun: true,
      ops: [{ op: 'rename', pageId: 'Page 2', name: 'Home' }],
    });
    expect(r.isError, r.text).toBe(false);
    expect(r.text).toContain(`renamed page "Page 2" to "Home" ${two.id}`);
  });

  it('a name two pages have, or none, is refused with the pages', async () => {
    const { f, two } = await scene();
    for (const pageId of ['Twin', 'Nope']) {
      const read = await h!.callTool('find', { fileId: f.id, pageId, selector: {} });
      expect(read.isError).toBe(true);
      expect(read.text).toContain(`"Page 2" ${two.id}`);
      const op = await h!.callTool('pages', { fileId: f.id, ops: [{ op: 'delete', pageId }] });
      expect(op.isError).toBe(true);
      expect(op.text).toContain(`"Page 2" ${two.id}`);
    }
  });
});
