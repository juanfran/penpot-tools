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
  const bin = frame({ name: 'Bin', x: 2000, y: 0, width: 400, height: 400 });
  seed(file, file.pageId, [board, bin]);
  seed(
    file,
    file.pageId,
    [...kids, other].map((k) => ({ ...k, parentId: board.id, frameId: board.id })) as never,
  );
  (board as { shapes?: string[] }).shapes = [...kids, other].map((k) => k.id);
  h = await createTestServer({ files: [file] });
  const count = () =>
    Object.values(h!.penpotClient.server(file.id).data.pagesIndex[file.pageId]!.objects).length;
  return { file, board, bin, kids, count };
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
      'this call removes 60 layers (over 50), by op #0 delete: refused without confirm:true on the op that removes them',
    );
    expect(count()).toBe(before);
    const dry = await h!.callTool('edit', { ops: [del], dryRun: true });
    expect(dry.isError, dry.text).toBe(false);
    expect(dry.text).toContain(
      'this call removes 60 layers (over 50), by op #0 delete: the real write needs confirm:true',
    );
    const done = await h!.callTool('edit', { ops: [{ ...del, confirm: true, expect: 60 }] });
    expect(done.isError, done.text).toBe(false);
    expect(count()).toBe(before - 60);
  });

  it('a board with its content counts every layer it takes', async () => {
    const { board } = await setup(55);
    const res = await h!.callTool('edit', { ops: [{ op: 'delete', ids: board.id }] });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('this call removes 57 layers');
    // the diff counts the content removed with its parent
    const dry = await h!.callTool('edit', {
      ops: [{ op: 'delete', ids: board.id }],
      dryRun: true,
    });
    expect(dry.text).toContain('diff: 0 created · 0 modified · 57 deleted · 0 moved');
    const few = await setup(3);
    const ok = await h!.callTool('edit', { ops: [{ op: 'delete', ids: few.board.id }] });
    expect(ok.isError, ok.text).toBe(false);
  });
});

describe('an earlier op cannot launder a removal', () => {
  it('group the 60, then delete the group: counted on the whole plan', async () => {
    const { board, count } = await setup(60);
    const before = count();
    const ops = [
      { op: 'group', selector: { childOf: board.id, name: 'Dot *' } },
      { op: 'delete', ids: '$0' },
    ];
    const res = await h!.callTool('edit', { ops });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('this call removes 60 layers (over 50), by op #0 group, #1 delete');
    expect(count()).toBe(before);
    const dry = await h!.callTool('edit', { ops, dryRun: true });
    expect(dry.text).toMatch(/diff: 0 created · 0 modified · 60 deleted · 0 moved/);
    const ok = await h!.callTool('edit', {
      ops: [ops[0], { ...ops[1], confirm: true }],
    });
    expect(ok.isError, ok.text).toBe(false);
    expect(count()).toBe(before - 60);
  });

  it('reparent the 60 into another board, then delete that board', async () => {
    const { bin, count } = await setup(60);
    const before = count();
    const res = await h!.callTool('edit', {
      ops: [
        { op: 'reparent', selector: { name: 'Dot *' }, parent: bin.id },
        { op: 'delete', ids: bin.id },
      ],
    });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('this call removes 61 layers');
    expect(count()).toBe(before);
  });
});

describe('write_markup patch prune', () => {
  it('pruning more than 50 layers needs confirm; a dry run warns', async () => {
    const { board, count } = await setup(60);
    const before = count();
    const read = await h!.callTool('get_html', { shapeId: board.id, editable: true });
    const markup = read.text
      .split('\n')
      .filter((l) => !l.includes('data-name="Dot '))
      .join('\n');
    const refused = await h!.callTool('write_markup', { markup, prune: true });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain(
      'this call removes 60 layers (over 50): refused without confirm:true (write_markup confirm)',
    );
    expect(count()).toBe(before);
    const dry = await h!.callTool('write_markup', { markup, prune: true, dryRun: true });
    expect(dry.isError, dry.text).toBe(false);
    expect(dry.text).toContain('the real write needs confirm:true (write_markup confirm)');
    const ok = await h!.callTool('write_markup', { markup, prune: true, confirm: true });
    expect(ok.isError, ok.text).toBe(false);
    expect(count()).toBe(before - 60);
  });
});

describe('components expect', () => {
  it('an expect missed and a planner refusal are both said', async () => {
    await setup(3);
    const res = await h!.callTool('components', {
      ops: [{ op: 'reset', selector: { name: 'Dot *' }, expect: 2 }],
    });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/- op #0 reset: expect 2 layer\(s\), but its selector matched 3/);
    expect(res.text).toMatch(/- op #0 \(reset\): /);
  });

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
