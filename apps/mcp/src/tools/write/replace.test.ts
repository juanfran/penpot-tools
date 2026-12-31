/** `edit` replace-color / replace-text and find by font, through the tools. */
import { afterEach, describe, expect, it } from 'vitest';
import { applyChanges } from '@penpot-tools/penpot-edit';
import { frame, makeFile, objectsOf, rect, seed, uuid } from '@penpot-tools/penpot-edit/testing';
import { textShape } from '../../testing/fixture.ts';
import { createTestServer, type TestServer } from '../../testing/test-server.ts';

let h: TestServer | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const RED = [{ fillColor: '#ff0000', fillOpacity: 1 }];
const BLUE = [{ fillColor: '#0000ff', fillOpacity: 1 }];

/** Two pages: a red box and a text on each. */
function twoPages() {
  const f = makeFile();
  const second = uuid();
  applyChanges(f, [{ type: 'add-page', id: second, name: 'Checkout' }] as never);
  const page = (id: string, label: string) => {
    const board = frame({ name: `Board ${label}`, width: 300, height: 200 });
    const inside = { parentId: board.id, frameId: board.id };
    const box = rect({ name: 'Box', ...inside, fills: RED });
    const text = textShape({
      ...inside,
      name: 'Text',
      text: `Acme ${label}`,
      x: 10,
      y: 120,
      width: 80,
      height: 20,
    } as never);
    seed(f, id as never, [board, box, text]);
    return { box: box.id, text: text.id };
  };
  return { f, second, one: page(f.pageId, 'one'), two: page(second, 'two') };
}

describe('edit replace-color / replace-text', () => {
  it('the page without a target; every page with allPages; undo puts it back', async () => {
    const { f, second, one, two } = twoPages();
    h = await createTestServer({ files: [f] });
    const at = (page: string, id: string) =>
      (objectsOf(h!.penpotClient.server(f.id), page as never) as Record<string, any>)[id];
    const here = await h.callTool('edit', {
      dryRun: true,
      ops: [{ op: 'replace-color', from: '#f00', to: 'blue' }],
    });
    expect(here.isError, here.text).toBe(false);
    expect(here.text).toContain(
      'op #0 replace-color: #ff0000 → #0000ff: 1 fill in 1 layer · 1 more layer on other pages: allPages: true',
    );
    const all = await h.callTool('edit', {
      ops: [
        { op: 'replace-color', from: '#f00', to: 'blue', allPages: true, expect: 2 },
        { op: 'replace-text', find: 'acme', replace: 'Zeta', allPages: true },
      ],
    });
    expect(all.isError, all.text).toBe(false);
    expect(all.text).toMatch(/op #1 replace-text: "acme" → "Zeta": 2 times in 2 layers on 2 pages/);
    expect(at(f.pageId, one.box).fills).toEqual(BLUE);
    expect(at(second, two.box).fills).toEqual(BLUE);
    expect(JSON.stringify(at(second, two.text).content)).toContain('Zeta two');
    const undo = await h.callTool('undo', { writeId: /writeId (\S+)/.exec(all.text)![1]! });
    expect(undo.isError, undo.text).toBe(false);
    expect(at(second, two.box).fills).toEqual(RED);
    expect(JSON.stringify(at(f.pageId, one.text).content)).toContain('Acme one');
  });

  it('`expect` counts the layers changed; a missing field and an unknown one are refused', async () => {
    const { f } = twoPages();
    h = await createTestServer({ files: [f] });
    const edit = (op: Record<string, unknown>) => h!.callTool('edit', { ops: [op] });
    const more = await edit({ op: 'replace-color', from: '#f00', to: 'blue', expect: 2 });
    expect(more.isError).toBe(true);
    expect(more.text).toMatch(/expect 2 layer\(s\), but it reached 1/);
    expect((await edit({ op: 'replace-text', find: 'a' })).text).toMatch(/replace/);
    expect((await edit({ op: 'replace-text', find: 'a', replace: 'b', regex: true })).text).toMatch(
      /regex/,
    );
  });
});

describe('find by font', () => {
  it('on every page, and set then changes it', async () => {
    const { f, one, two } = twoPages();
    h = await createTestServer({ files: [f] });
    const found = await h.callTool('find', {
      allPages: true,
      selector: { font: 'inter', fontSize: 16 },
    });
    expect(found.text).toContain(one.text);
    expect(found.text).toContain(two.text);
    const set = await h.callTool('edit', {
      dryRun: true,
      ops: [{ op: 'set', selector: { font: 'Inter' }, props: { fontFamily: 'Roboto' } }],
    });
    expect(set.isError, set.text).toBe(false);
    expect(set.text).toContain('1 modified');
  });
});
