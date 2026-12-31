/** `components` replace: drawn layers → copies, through the tool. */
import { afterEach, describe, expect, it } from 'vitest';
import { applyChanges, planCreateComponent } from '@penpot-tools/penpot-edit';
import { frame, group, makeFile, objectsOf, rect, seed } from '@penpot-tools/penpot-edit/testing';
import { textShape } from '../../testing/fixture.ts';
import { createTestServer, type TestServer } from '../../testing/test-server.ts';

let h: TestServer | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

function screen(n: number) {
  const f = makeFile();
  const btn = frame({ name: 'Button', x: 1000, y: 0, width: 120, height: 40 });
  const label = textShape({
    name: 'Label',
    text: 'Save',
    parentId: btn.id,
    x: 1010,
    y: 10,
    width: 60,
    height: 20,
  } as never);
  seed(f, f.pageId, [btn, label]);
  applyChanges(f, planCreateComponent(f, { pageId: f.pageId, shapeIds: [btn.id] }).changes);
  const ids = Array.from({ length: n }, (_, i) => {
    const y = i * 60;
    const g = group({ name: `btn ${i}`, x: 0, y, width: 120, height: 40 });
    const inside = { parentId: g.id };
    seed(f, f.pageId, [
      g,
      rect({ name: 'bg', x: 0, y, width: 120, height: 40, ...inside }),
      {
        ...textShape({
          name: 't',
          text: `Go ${i}`,
          x: 10,
          y: y + 10,
          width: 60,
          height: 20,
          ...inside,
        } as never),
        frameId: '00000000-0000-0000-0000-000000000000',
      } as never,
    ]);
    return g.id;
  });
  return { f, ids };
}

describe('components replace', () => {
  it('30 drawn buttons in one op, no confirm; undo puts them back', async () => {
    const { f, ids } = screen(30);
    h = await createTestServer({ files: [f] });
    const shapes = () => objectsOf(h!.penpotClient.server(f.id), f.pageId) as Record<string, any>;
    const res = await h.callTool('components', {
      ops: [{ op: 'replace', selector: { name: 'btn *' }, component: 'Button', expect: 30 }],
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toContain('30 layers replaced by copies · 30 texts carried over');
    const copy = shapes()[ids[7]!];
    expect(copy).toMatchObject({
      type: 'frame',
      name: 'Button',
      componentRoot: true,
      x: 0,
      y: 420,
    });
    expect(JSON.stringify(shapes()[copy.shapes[0]].content)).toContain('Go 7');
    const undo = await h.callTool('undo', { writeId: /writeId (\S+)/.exec(res.text)![1]! });
    expect(undo.isError, undo.text).toBe(false);
    expect(shapes()[ids[7]!]).toMatchObject({ type: 'group', name: 'btn 7' });
  });

  it('a whole screen of over 50 layers needs confirm', async () => {
    const { f, ids } = screen(20);
    const board = frame({ name: 'Screen', x: 0, y: 0, width: 400, height: 1300 });
    const o = objectsOf(f, f.pageId) as Record<string, any>;
    const root = o['00000000-0000-0000-0000-000000000000'];
    seed(f, f.pageId, [board]);
    root.shapes = root.shapes.filter((id: string) => !(ids as string[]).includes(id));
    o[board.id].shapes = ids;
    for (const id of ids) {
      o[id].parentId = board.id;
      for (const s of [id, ...o[id].shapes]) o[s].frameId = board.id;
    }
    h = await createTestServer({ files: [f] });
    const run = (confirm: boolean) =>
      h!.callTool('components', {
        ops: [{ op: 'replace', ids: [board.id], component: 'Button', ...(confirm && { confirm }) }],
      });
    const refused = await run(false);
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/removes 6\d layers \(over 50\), by op #0 replace/);
    const done = await run(true);
    expect(done.isError, done.text).toBe(false);
  });

  it('swap on a drawn layer points at it; `$N` is the copies', async () => {
    const { f, ids } = screen(2);
    h = await createTestServer({ files: [f] });
    const swap = await h.callTool('components', {
      ops: [{ op: 'swap', id: ids[0], component: 'Button' }],
    });
    expect(swap.text).toMatch(/a drawn layer: use replace/);
    const res = await h.callTool('components', {
      ops: [
        { op: 'replace', ids, component: 'Button' },
        { op: 'override', id: '$0.1', layer: 'Label', props: { text: 'Later' } },
      ],
    });
    expect(res.isError, res.text).toBe(false);
    expect(JSON.stringify(objectsOf(h.penpotClient.server(f.id), f.pageId))).toContain('Later');
  });
});
