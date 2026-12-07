/**
 * Penpot links as targets: `fileId` takes the workspace / view-mode / "Copy
 * link" URL, and its page and boards fill the tool's own arguments.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { frame, makeFile, seed } from '@penpot-tools/penpot-edit/testing';
import { looksLikeUrl, parsePenpotUrl } from './penpot-url.ts';
import { recipeFile } from './testing/fixture.ts';
import { createTestServer, type TestServer } from './testing/test-server.ts';

const F = '9a1b2c3d-0000-4000-8000-000000000001';
const P = '9a1b2c3d-0000-4000-8000-000000000002';
const B1 = '9a1b2c3d-0000-4000-8000-000000000003';
const B2 = '9a1b2c3d-0000-4000-8000-000000000004';
const T = '9a1b2c3d-0000-4000-8000-000000000005';
const PR = '9a1b2c3d-0000-4000-8000-000000000006';

describe('parsePenpotUrl', () => {
  it('reads every shape of link Penpot makes', () => {
    // query routes (Copy link with two boards selected: board-id repeated)
    expect(
      parsePenpotUrl(
        `https://penpot.example.com/?screen=workspace&team-id=${T}&file-id=${F}&page-id=${P}&board-id=${B1}&board-id=${B2}`,
      ),
    ).toEqual({
      fileId: F,
      pageId: P,
      boardIds: [B1, B2],
      origin: 'https://penpot.example.com',
    });
    // Penpot 2.x hash routes, board ids comma-separated too
    expect(
      parsePenpotUrl(
        `https://design.penpot.app/#/workspace?team-id=${T}&file-id=${F}&page-id=${P}&board-id=${B1},${B2}`,
      ),
    ).toMatchObject({ fileId: F, pageId: P, boardIds: [B1, B2] });
    // view mode: frame-id is the board; an index alone is not resolved
    expect(
      parsePenpotUrl(
        `https://design.penpot.app/#/view?file-id=${F}&page-id=${P}&section=interactions&frame-id=${B1}&index=0`,
      ),
    ).toMatchObject({ fileId: F, pageId: P, boardIds: [B1] });
    expect(
      parsePenpotUrl(`http://localhost:3449/?screen=viewer&file-id=${F}&page-id=${P}&index=2`),
    ).toMatchObject({ fileId: F, pageId: P, boardIds: [], viewIndex: '2' });
    // legacy hash paths
    expect(parsePenpotUrl(`https://x.org/#/workspace/${PR}/${F}?page-id=${P}`)).toMatchObject({
      fileId: F,
      pageId: P,
    });
    expect(parsePenpotUrl(`https://x.org/#/view/${F}?page-id=${P}&index=0`)).toMatchObject({
      fileId: F,
      pageId: P,
    });
    // a bare query fragment
    expect(parsePenpotUrl(`?file-id=${F}`)).toMatchObject({ fileId: F, boardIds: [] });
  });

  it('refuses a link without a file', () => {
    expect(() => parsePenpotUrl(`https://design.penpot.app/#/dashboard?team-id=${T}`)).toThrow(
      /this link names no file/,
    );
    expect(looksLikeUrl(F)).toBe(false);
    // only http(s) links (or a bare ?… / #… fragment)
    for (const bad of [
      `javascript:alert(1)//?file-id=${F}`,
      `file:///etc/passwd?file-id=${F}`,
      `data:text/html,?file-id=${F}`,
    ]) {
      expect(looksLikeUrl(bad), bad).toBe(true);
      expect(() => parsePenpotUrl(bad), bad).toThrow(/is not a Penpot link/);
    }
    expect(parsePenpotUrl(`#/workspace?file-id=${F}`)).toMatchObject({ fileId: F });
    expect(looksLikeUrl(`https://design.penpot.app/#/view?file-id=${F}`)).toBe(true);
  });
});

let h: TestServer | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('a link passed as fileId', () => {
  async function setup() {
    const r = recipeFile();
    const other = makeFile();
    other.name = 'Other';
    const a = frame({ name: 'Board A', x: 0, y: 0, width: 100, height: 100 });
    const b = frame({ name: 'Board B', x: 200, y: 0, width: 100, height: 100 });
    seed(other, other.pageId, [a, b]);
    h = await createTestServer({ files: [r.file, other] });
    const link = (q: string) =>
      `${h!.penpot.url}/#/workspace?team-id=${T}&file-id=${other.id}&page-id=${other.pageId}${q}`;
    return { r, other, a, b, link };
  }

  it("targets the link's file and page (not the viewer's), like an explicit fileId", async () => {
    const { other, link } = await setup();
    const res = await h!.callTool('find', { fileId: link(''), selector: { type: 'frame' } });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toContain('find: 2 match(es) · page "Page 1"');
    expect(res.text).toContain('Board A');
    const ov = await h!.callTool('get_page_overview', { fileId: link('') });
    expect(ov.text).toContain(other.id);
  });

  it('its board fills shapeId / shapeIds; several boards: lint all, get_html the first', async () => {
    const { a, b, link } = await setup();
    const one = await h!.callTool('get_html', { fileId: link(`&board-id=${a.id}`) });
    expect(one.isError, one.text).toBe(false);
    expect(one.text).toContain('Shape "Board A"');
    const lint = await h!.callTool('lint', { fileId: link(`&board-id=${a.id}&board-id=${b.id}`) });
    expect(lint.text).toContain('2 subtree(s)');
    const two = await h!.callTool('get_html', {
      fileId: link(`&board-id=${a.id}&board-id=${b.id}`),
    });
    expect(two.text).toContain('Shape "Board A"');
    expect(two.text).toContain(
      `the link names 2 boards (${a.id}, ${b.id}): get_html read the first`,
    );
    // an explicit shapeId wins, and says so
    const mine = await h!.callTool('get_html', {
      fileId: link(`&board-id=${a.id}`),
      shapeId: b.id,
    });
    expect(mine.text).toContain('Shape "Board B"');
    expect(mine.text).toContain(`shapeId given: the link's board(s) ${a.id} not used.`);
  });

  it('a tool whose ids live in its ops says so; another host is named', async () => {
    const { a, other } = await setup();
    const res = await h!.callTool('edit', {
      fileId: `https://design.penpot.app/#/workspace?file-id=${other.id}&page-id=${other.pageId}&board-id=${a.id}`,
      ops: [{ op: 'rename', ids: a.id, name: 'Renamed' }],
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toContain(
      `the link names board(s) ${a.id}: edit does not take them from a link; use them as ids in its ops.`,
    );
    expect(res.text).toContain('the link is on https://design.penpot.app; this server reads');
    // same host, another port (`:3450` vs `:34500`): another instance, not a prefix match
    const u = new URL(h!.penpot.url);
    const elsewhere = `${u.protocol}//${u.hostname}:${u.port.slice(0, 4)}`;
    const port = await h!.callTool('find', {
      fileId: `${elsewhere}/#/workspace?file-id=${other.id}`,
      selector: { type: 'frame' },
    });
    expect(port.text).toContain(`the link is on ${elsewhere};`);
    const same = await h!.callTool('find', {
      fileId: `${h!.penpot.url}/#/workspace?file-id=${other.id}`,
      selector: { type: 'frame' },
    });
    expect(same.text).not.toContain('the link is on');
    expect(res.text).toContain(`target: file "Other" ${other.id}`);
  });

  it("list_files consumersOf / versionsOf take a file's link too", async () => {
    const { other, link } = await setup();
    const res = await h!.callTool('list_files', { versionsOf: link('') });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toContain(other.id);
  });

  it('a link without a file is refused', async () => {
    await setup();
    const res = await h!.callTool('find', {
      fileId: 'https://design.penpot.app/#/dashboard/recent',
      selector: { type: 'frame' },
    });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('this link names no file');
  });
});
