/**
 * `edit` duplicate through the tool: each copy says where it landed, and a
 * top-level board duplicated over other top-level boards (Penpot's place:
 * the original's width + 50 to the right, whatever is there) is warned with
 * a free spot.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { frame, makeFile, seed } from '@penpot-tools/penpot-edit/testing';
import { createTestServer, type TestServer } from '../../testing/test-server.ts';

let h: TestServer | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('edit duplicate', () => {
  it('the copy’s place is in the result; landing over another board is warned', async () => {
    const f = makeFile();
    const card = frame({ name: 'Card', x: 0, y: 0, width: 200, height: 100 });
    const side = frame({ name: 'Side', x: 260, y: 20, width: 100, height: 100 });
    seed(f, f.pageId, [card, side]);
    h = await createTestServer({ files: [f] });
    const res = await h.callTool('edit', { ops: [{ op: 'duplicate', ids: card.id }] });
    expect(res.isError, res.text).toBe(false);
    const id = /→ created ([0-9a-f-]{36})/.exec(res.text)![1]!;
    expect(res.text).toContain(`→ created ${id} at 250,0 200×100`);
    expect(res.text).toContain(
      `duplicate "Card" ${id} landed at 250,0 200×100, over top-level board "Side" ${side.id}`,
    );
    expect(res.text).toContain(`edit {op:"move", ids:"${id}", x:500, y:0, relativeTo:"page"}`);
  });
});
