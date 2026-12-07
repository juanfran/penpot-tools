/**
 * Bulk selector safety: `expect: N` refuses a write whose op reached another
 * number of layers; an op removing more than 50 layers needs `confirm`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { frame, makeFile, rect, seed } from '@penpot-tools/penpot-edit/testing';
import { createTestServer, type TestServer } from '../../testing/test-server.ts';

let h: TestServer | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function setup(dots = 60) {
  const file = makeFile();
  const board = frame({ name: 'Board', x: 0, y: 0, width: 1000, height: 1000 });
  const kids = Array.from({ length: dots }, (_, i) =>
    rect({ name: `Dot ${i}`, x: (i % 30) * 30, y: Math.floor(i / 30) * 30, width: 10, height: 10 }),
  );
  const other = rect({ name: 'Keep', x: 0, y: 900, width: 10, height: 10 });
  seed(file, file.pageId, [board]);
  seed(
    file,
    file.pageId,
    [...kids, other].map((k) => ({ ...k, parentId: board.id, frameId: board.id })) as never,
  );
  (board as { shapes?: string[] }).shapes = [...kids, other].map((k) => k.id);
  h = await createTestServer({ files: [file] });
  const count = () =>
    Object.values(h!.penpotClient.server(file.id).data.pagesIndex[file.pageId]!.objects).length;
  return { file, board, kids, count };
}

describe('edit expect', () => {
  it('refuses the whole call when an op reaches another number of layers', async () => {
    const { kids, count } = await setup(4);
    const before = count();
    const res = await h!.callTool('edit', {
      ops: [
        { op: 'rename', ids: kids[0]!.id, name: 'First' },
        { op: 'hide', selector: { name: 'Dot *' }, expect: 4 },
      ],
      atomic: false,
    });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('refused (nothing written)');
    expect(res.text).toMatch(/op #1 hide: expect 4 layer\(s\), but its selector matched 3 \(/);
    expect(res.text).toContain('see: penpot://guide/edit');
    expect(count()).toBe(before);
    const ok = await h!.callTool('edit', {
      ops: [{ op: 'hide', selector: { name: 'Dot *' }, expect: 4 }],
    });
    expect(ok.isError, ok.text).toBe(false);
  });
});

describe('removing many layers', () => {
  it('more than 50 needs confirm; a dry run says so; confirm writes', async () => {
    const { count } = await setup(60);
    const before = count();
    const del = { op: 'delete', selector: { name: 'Dot *' } };
    const refused = await h!.callTool('edit', { ops: [del] });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain(
      'op #0 delete removes 60 layers (over 50): refused without confirm:true on the op',
    );
    expect(count()).toBe(before);
    const dry = await h!.callTool('edit', { ops: [del], dryRun: true });
    expect(dry.isError, dry.text).toBe(false);
    expect(dry.text).toContain(
      'op #0 delete removes 60 layers (over 50): the real write needs confirm:true',
    );
    const done = await h!.callTool('edit', { ops: [{ ...del, confirm: true, expect: 60 }] });
    expect(done.isError, done.text).toBe(false);
    expect(count()).toBe(before - 60);
  });

  it('a board with its content counts every layer it takes', async () => {
    const { board } = await setup(55);
    const res = await h!.callTool('edit', { ops: [{ op: 'delete', ids: board.id }] });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('op #0 delete removes 57 layers');
    const few = await setup(3);
    const ok = await h!.callTool('edit', { ops: [{ op: 'delete', ids: few.board.id }] });
    expect(ok.isError, ok.text).toBe(false);
  });
});

describe('components expect', () => {
  it('a selector op of components refuses another count', async () => {
    await setup(3);
    const res = await h!.callTool('components', {
      ops: [{ op: 'create', selector: { name: 'Dot *' }, name: 'Dot', expect: 2 }],
    });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/op #0 create: expect 2 layer\(s\), but its selector matched 3/);
    const ok = await h!.callTool('components', {
      ops: [{ op: 'create', selector: { name: 'Dot 1' }, name: 'Dot', expect: 1 }],
    });
    expect(ok.isError, ok.text).toBe(false);
  });
});
