import { afterEach, describe, expect, it } from 'vitest';
import type { ReplicaFile, Uuid } from '@penpot-tools/penpot-edit';
import { frame, makeFile, objectsOf, seed } from '@penpot-tools/penpot-edit/testing';
import { expandShortIds, hasShortIds, shortenIds } from './short-ids.ts';
import { recipeFile } from './testing/fixture.ts';
import { createTestServer, type TestServer } from './testing/test-server.ts';

const short = (id: string) => id.slice(-8);

/** A file with the given layer ids on its page. */
function fileWith(...ids: string[]): ReplicaFile & { pageId: Uuid } {
  const file = makeFile();
  seed(
    file,
    file.pageId,
    ids.map((id) => frame({ id: id as Uuid, name: id, x: 0, y: 0, width: 10, height: 10 })),
  );
  return file;
}

const A = '11111111-1111-4111-8111-1111aaaa0001';
const B = '22222222-2222-4222-8222-2222aaaa0002';
/** Ends as A. */
const A2 = '33333333-3333-4333-8333-3333aaaa0001';

describe('short ids', () => {
  it('cuts the ids of the file, not other ids nor links', () => {
    const f = fileWith(A, B);
    const text = `<div data-id="${A}"> id ${B}, (main ${A}); file ${f.id} http://p/?board-id=${A} /x/${A}`;
    expect(shortenIds(text, [f])).toBe(
      `<div data-id="aaaa0001"> id aaaa0002, (main aaaa0001); file ${f.id} http://p/?board-id=${A} /x/${A}`,
    );
    expect(shortenIds(text, [])).toBe(text);
  });

  it('two layers that end the same keep their whole ids, and the short one names neither', () => {
    const f = fileWith(A, B, A2);
    expect(shortenIds(`${A} ${A2} ${B}`, [f])).toBe(`${A} ${A2} aaaa0002`);
    const args = { shapeId: 'aaaa0001' };
    expandShortIds(args, f);
    expect(args.shapeId).toBe('aaaa0001');
  });

  it('follows the file as it changes', () => {
    const f = fileWith(A);
    expect(shortenIds(A, [f])).toBe('aaaa0001');
    seed(f, f.pageId, [frame({ id: A2 as Uuid, name: 'x', x: 0, y: 0, width: 1, height: 1 })]);
    f.revn++;
    expect(shortenIds(A, [f])).toBe(A);
  });

  it('expands only where a layer is named', () => {
    const f = fileWith(A, B);
    const args = {
      shapeId: 'aaaa0001',
      ops: [
        { op: 'reparent', ids: ['aaaa0001', '$0', 'cccc0003'], parent: 'aaaa0002' },
        {
          op: 'set',
          selector: { within: { ids: ['aaaa0002'] }, text: 'aaaa0001', fill: '#aaaa0001' },
          props: { text: 'aaaa0001', name: 'aaaa0002' },
        },
      ],
      markup:
        '<div data-id="aaaa0001" style="color:#aaaa0002">aaaa0002<p data-component=\'aaaa0002\'></p></div>',
    };
    expect(hasShortIds(args)).toBe(true);
    expandShortIds(args, f);
    expect(args).toEqual({
      shapeId: A,
      ops: [
        { op: 'reparent', ids: [A, '$0', 'cccc0003'], parent: B },
        {
          op: 'set',
          selector: { within: { ids: [B] }, text: 'aaaa0001', fill: '#aaaa0001' },
          props: { text: 'aaaa0001', name: 'aaaa0002' },
        },
      ],
      markup: `<div data-id="${A}" style="color:#aaaa0002">aaaa0002<p data-component='${B}'></p></div>`,
    });
    expect(hasShortIds({ shapeId: A, props: { text: 'aaaa0001' } })).toBe(false);
  });
});

describe('short ids through the server', () => {
  let h: TestServer | undefined;
  afterEach(async () => {
    await h?.close();
    h = undefined;
  });

  it('what a read shows works in the next calls, by itself or after a restart', async () => {
    const fx = recipeFile();
    const card = short(fx.ids.card);
    h = await createTestServer({ files: [fx.file], shortIds: true });
    const over = await h.callTool('get_page_overview', {});
    expect(over.text).toContain(card);
    expect(over.text).not.toContain(fx.ids.card);
    expect(over.text).toContain(fx.file.id);

    const markup = await h.callTool('get_html', { shapeId: card, editable: true });
    expect(markup.text).toContain(`data-id="${short(fx.ids.title)}"`);
    const patched = await h.callTool('write_markup', {
      markup: markup.text.replace('Lemon risotto', 'Lime risotto'),
    });
    expect(patched.isError, patched.text).toBe(false);
    const set = await h.callTool('edit', {
      ops: [{ op: 'set', ids: [card], props: { opacity: 0.5 } }],
    });
    expect(set.isError, set.text).toBe(false);
    const now = objectsOf(h.penpotClient.server(fx.file.id), fx.file.pageId);
    expect(now[fx.ids.card]!['opacity']).toBe(0.5);
    expect(JSON.stringify(now[fx.ids.title]!['content'])).toContain('Lime risotto');
    // a new layer's id is cut too
    const dup = await h.callTool('edit', { ops: [{ op: 'duplicate', ids: card }] });
    expect(dup.text).toMatch(/→ created [0-9a-f]{8} at/);
    await h.close();

    // a server that never printed it
    h = await createTestServer({ files: [fx.file], shortIds: true, selection: null });
    const again = await h.callTool('get_html', { fileId: fx.file.id, shapeId: card });
    expect(again.isError, again.text).toBe(false);
    expect(again.text).toContain('Lemon risotto');
  });

  it('one the file does not have is not found', async () => {
    const fx = recipeFile();
    h = await createTestServer({ files: [fx.file], shortIds: true });
    const res = await h.callTool('edit', { ops: [{ op: 'delete', ids: '0badc0de' }] });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/0badc0de.*not found/);
  });

  it('without a selection nor a write, a call without fileId uses the last file named', async () => {
    const fx = recipeFile();
    h = await createTestServer({ files: [fx.file], shortIds: true, selection: null });
    const none = await h.callTool('find', { selector: { name: 'Title' } });
    expect(none.isError).toBe(true);
    expect(none.text).toContain('No file given');
    await h.callTool('get_page_overview', { fileId: fx.file.id });
    const found = await h.callTool('find', { selector: { name: 'Title' } });
    expect(found.isError, found.text).toBe(false);
    const set = await h.callTool('edit', {
      ops: [{ op: 'set', ids: short(fx.ids.card), props: { opacity: 0.4 } }],
    });
    expect(set.isError, set.text).toBe(false);
    expect(set.text).toContain('the last file this session named');
  });
});
