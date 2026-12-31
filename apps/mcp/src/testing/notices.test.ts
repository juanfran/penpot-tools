/**
 * Engine notices on tool results (unknown team features, client warnings),
 * the `x-client` header on the MCP's raw Penpot requests, `guard` on every
 * tool, and `selector.limit`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { makeFile, objectsOf, rect, seed } from '@penpot-tools/penpot-edit/testing';
import {
  noteClientUsed,
  noteClientWarning,
  takeCallNotices,
  withCallNotices,
} from '../call-notices.ts';
import { CLIENT_NAME } from '../client-name.ts';
import { parsePenpotLocation } from '../render/plan.ts';
import { rpc as renderRpc } from '../render/rpc.ts';
import { guard, ok } from '../tools/result.ts';
import { recipeFile, type RecipeFixture } from './fixture.ts';
import { createTestServer, type TestServer } from './test-server.ts';

let h: TestServer | undefined;
let fx: RecipeFixture;

afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function setup(opts: Parameters<typeof createTestServer>[0] = {}): Promise<TestServer> {
  fx = recipeFile();
  h = await createTestServer({ files: [fx.file], ...opts });
  return h;
}

const UNKNOWN =
  /^warning: file "Recipe app" \([0-9a-f-]+\): its Penpot team uses feature "shapes\/v9" unknown to penpot-tools .*may not be preserved by writes/m;

describe('unknown team features', () => {
  it('every read and write of the file says so, once per call', async () => {
    await setup();
    h!.penpotClient.unknownFeatureMap.set(fx.file.id, ['shapes/v9']);

    const overview = await h!.callTool('get_page_overview');
    expect(overview.isError, overview.text).toBe(false);
    // its own block, before the result
    expect(overview.content[0]!.text).toMatch(UNKNOWN);
    expect(overview.content[1]!.text).toMatch(/^# Page /);
    expect(overview.text.match(/shapes\/v9/g)).toHaveLength(1);

    const html = await h!.callTool('get_html', { editable: true });
    expect(html.content[0]!.text).toMatch(UNKNOWN);
    expect(html.content[1]!.text).toMatch(/^<!-- penpot|Editable markup/);

    const found = await h!.callTool('find', { selector: { type: 'text' } });
    expect(found.text).toMatch(UNKNOWN);

    // a write: in its warnings list, not a separate block
    const ed = await h!.callTool('edit', {
      ops: [{ op: 'rename', ids: fx.ids.title, name: 'Heading' }],
    });
    expect(ed.isError, ed.text).toBe(false);
    expect(ed.content[0]!.text).toMatch(/^edit: /);
    expect(ed.text).toMatch(/warnings \(\d+\):\n(- .*\n)*- file "Recipe app" .*"shapes\/v9"/);
    expect(ed.text.match(/shapes\/v9/g)).toHaveLength(1);

    // a refusal: after the error (it may explain it)
    const bad = await h!.callTool('find', { selector: { nmae: 'x' } });
    expect(bad.isError).toBe(true);
    expect(bad.content[0]!.text).toMatch(/^find: .*unknown key "nmae"/s);
    expect(bad.content[0]!.text).toMatch(UNKNOWN);
  });

  it('a file without unknown features gets no warning', async () => {
    await setup();
    const overview = await h!.callTool('get_page_overview');
    expect(overview.text).not.toMatch(/warning:/);
  });

  it('client warnings reach the call that raised them', async () => {
    await setup();
    const client = h!.penpotClient;
    const getFile = client.getFile.bind(client);
    client.getFile = async (fileId) => {
      client.onWarning!('Penpot backend has no partial saves (< 2.20): one commit per request.', {
        kind: 'no-partial-saves',
      });
      // the typed unknown-feature warning is told through the file's line
      client.onWarning!('raw unknown-feature message', {
        kind: 'unknown-feature',
        fileId,
        feature: 'shapes/v9',
      });
      return getFile(fileId);
    };
    const res = await h!.callTool('get_page_overview');
    expect(res.content[0]!.text).toBe(
      'warning: Penpot backend has no partial saves (< 2.20): one commit per request.',
    );
    expect(res.text).not.toContain('raw unknown-feature message');
    // told once: the next call (file cached, no fetch) has nothing to add
    client.getFile = getFile;
    const again = await h!.callTool('get_page_overview');
    expect(again.text).not.toMatch(/warning:/);
  });
});

describe('client notices without a test server', () => {
  const noFile = () => ({ unknownFeatures: () => undefined, name: () => undefined });

  it('an unknown feature the client cannot list is told as its raw message', async () => {
    const lines = await withCallNotices(async () => {
      noteClientWarning(
        'raw unknown-feature message',
        { kind: 'unknown-feature', fileId: 'f1' as never, feature: 'shapes/v9' },
        noFile,
        new Set(),
      );
      return takeCallNotices();
    });
    expect(lines).toEqual(['raw unknown-feature message']);
  });

  it('a warning raised outside any call waits for a call of the same client', async () => {
    const mine = new Set<string>();
    const other = new Set<string>();
    noteClientWarning('no partial saves', { kind: 'no-partial-saves' }, noFile, mine);
    // a call using another client does not get it
    expect(
      await withCallNotices(async () => {
        noteClientUsed(other);
        return takeCallNotices();
      }),
    ).toEqual([]);
    // the next call using this client does, once
    const take = () =>
      withCallNotices(async () => {
        noteClientUsed(mine);
        return takeCallNotices();
      });
    expect(await take()).toEqual(['no partial saves']);
    expect(await take()).toEqual([]);
  });
});

describe('raw Penpot requests', () => {
  it('comments and assets send the engine client name as x-client', async () => {
    await setup();
    const comments = await h!.callTool('get_comments');
    expect(comments.isError, comments.text).toBe(false);
    const threads = h!.penpot.calls('get-comment-threads');
    expect(threads.length).toBeGreaterThan(0);
    for (const r of threads) expect(r.headers['x-client']).toBe(CLIENT_NAME);

    await h!.callTool('download_asset', { id: '0b1c0de5-0000-4000-8000-000000000001' });
    const asset = h!.penpot.requests.find((r) => r.path.startsWith('/assets/'));
    expect(asset?.headers['x-client']).toBe(CLIENT_NAME);

    // the renderer's RPC reads
    await renderRpc(parsePenpotLocation(h!.penpot.url), h!.penpot.token, 'get-team', {
      fileId: fx.file.id,
    }).catch(() => undefined);
    expect(h!.penpot.calls('get-team')[0]?.headers['x-client']).toBe(CLIENT_NAME);
  });
});

describe('guard on every tool', () => {
  it('a tool registered without guard is refused at startup', async () => {
    await setup();
    const register = h!.server.registerTool.bind(h!.server) as (...a: unknown[]) => unknown;
    expect(() => register('bare_tool', { inputSchema: {} }, async () => ok('x'))).toThrow(
      /tool bare_tool: wrap its handler in guard\(\)/,
    );
    expect(() =>
      register(
        'guarded_tool',
        { inputSchema: {} },
        guard('guarded_tool', async () => ok('x')),
      ),
    ).not.toThrow();
  });

  it('list_assets and download_asset map errors like the other tools', async () => {
    await setup();
    const missing = await h!.callTool('list_assets', {
      fileId: '0b1c0de5-0000-4000-8000-0000000000ff',
    });
    expect(missing.isError).toBe(true);
    expect(missing.text).toMatch(/^list_assets: .*list_files lists the files/s);

    const asset = await h!.callTool('download_asset', {
      id: '0b1c0de5-0000-4000-8000-000000000001',
    });
    expect(asset.isError).toBe(true);
    expect(asset.text).toMatch(
      /^download_asset: 0 of 1 fetched\n.*Penpot asset fetch failed \(404\)/,
    );
  });
});

describe('selector.limit', () => {
  function manyRects(n: number) {
    const file = makeFile();
    file.name = 'Many';
    seed(
      file,
      file.pageId,
      Array.from({ length: n }, (_, i) => rect({ name: `r${i}`, x: i * 10, y: 0 })),
    );
    return file;
  }

  it('caps find below its default of 50', async () => {
    const file = manyRects(60);
    h = await createTestServer({ files: [file] });
    const def = await h.callTool('find', { selector: { type: 'rect' } });
    expect(def.text).toMatch(/^find: 60 match\(es\), showing 50 /);
    const capped = await h.callTool('find', { selector: { type: 'rect', limit: 5 } });
    expect(capped.text).toMatch(/^find: 60 match\(es\), showing 5 \(selector\.limit 5\) /);
    expect(capped.text.split('\n').filter((l) => / rect /.test(l))).toHaveLength(5);
    expect(capped.text).not.toMatch(/next: offset/);
    const above = await h.callTool('find', { selector: { type: 'rect', limit: 55 } });
    expect(above.text).toMatch(/showing 55 /);
    // the call's limit / offset page through the selector's first N
    const both = await h.callTool('find', { selector: { type: 'rect', limit: 5 }, limit: 3 });
    expect(both.text).toMatch(/showing 3 /);
    expect(both.text).toMatch(/next: offset 3$/);
    const rest = await h.callTool('find', {
      selector: { type: 'rect', limit: 5 },
      limit: 3,
      offset: 3,
    });
    expect(rest.text).toMatch(/showing 4–5 /);
    expect(rest.text).not.toMatch(/next: offset/);
    const tooMany = await h.callTool('find', { selector: { type: 'rect', limit: 501 } });
    expect(tooMany.isError).toBe(true);
    expect(tooMany.text).toMatch(/selector\.limit: at most 500/);
  });

  it('caps an edit op, and is refused inside a sub-selector', async () => {
    const file = manyRects(4);
    h = await createTestServer({ files: [file] });
    const ed = await h.callTool('edit', {
      ops: [{ op: 'set', selector: { type: 'rect', limit: 2 }, props: { opacity: 0.5 } }],
    });
    expect(ed.isError, ed.text).toBe(false);
    const objects = objectsOf(h.penpotClient.server(file.id), file.pageId);
    const dimmed = Object.values(objects).filter((s) => s['opacity'] === 0.5);
    expect(dimmed).toHaveLength(2);

    const nested = await h.callTool('find', { selector: { any: [{ type: 'rect', limit: 1 }] } });
    expect(nested.isError).toBe(true);
    expect(nested.text).toMatch(/selector\.any\[0\]\.limit: .*put it at the top level/);
  });
});
