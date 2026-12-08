/**
 * `list_assets({kind:"components"})`: the file's components and its linked
 * libraries' in one call — variant sets with their properties and variants,
 * ids, main size, annotation — filtered by query and paged.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/penpot-edit';
import { frame, makeFile, seed } from '@penpot-tools/penpot-edit/testing';
import { createTestServer, type TestServer } from '../testing/test-server.ts';

let h: TestServer | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

function files() {
  const app = makeFile();
  app.name = 'App';
  const a = frame({ name: 'A', x: 0, y: 0, width: 100, height: 40 });
  const b = frame({ name: 'B', x: 150, y: 0, width: 120, height: 40 });
  const card = frame({ name: 'Card', x: 0, y: 200, width: 200, height: 100 });
  seed(app, app.pageId, [a, b, card]);
  const lib = makeFile();
  lib.name = 'DS';
  const star = frame({ name: 'Star', x: 0, y: 0, width: 24, height: 24 });
  seed(lib, lib.pageId, [star]);
  return { app, lib, ids: { a: a.id, b: b.id, card: card.id, star: star.id } };
}

async function setup() {
  const f = files();
  h = await createTestServer({ files: [f.app, f.lib] });
  const local = await h.callTool('components', {
    ops: [
      { op: 'create', ids: f.ids.a, name: 'Primary' },
      { op: 'create', ids: f.ids.b, name: 'Secondary' },
      { op: 'combine-as-variants', ids: ['$0', '$1'], name: 'Buttons / Button' },
      { op: 'create', ids: f.ids.card, name: 'Cards / Card' },
    ],
  });
  expect(local.isError, local.text).toBe(false);
  const libRes = await h.callTool('components', {
    fileId: f.lib.id,
    ops: [{ op: 'create', ids: f.ids.star, name: 'Icons / Star' }],
  });
  expect(libRes.isError, libRes.text).toBe(false);
  const starId = /component ([0-9a-f-]{36})/.exec(libRes.text)![1]!;
  h.penpotClient.externalEdit(f.lib.id, [
    { type: 'mod-component', id: starId as Uuid, annotation: 'Rating star, filled when active' },
  ] as never);
  h.penpotClient.link(f.app.id, f.lib.id);
  return f;
}

describe('list_assets kind components', () => {
  it('lists local components, variant sets with their variants, and linked library components', async () => {
    const f = await setup();
    const res = await h!.callTool('list_assets', { kind: 'components', fileId: f.app.id });
    expect(res.isError, res.text).toBe(false);
    const t = res.text;
    expect(t).toContain(`# Components — file "App" ${f.app.id} (2) · library "DS" ${f.lib.id} (1)`);
    expect(t).toContain('3 entries');
    expect(t).toMatch(
      /Buttons \/ Button · variant set [0-9a-f-]{36} · 2 variant\(s\): Property 1=Primary\|Secondary/,
    );
    expect(t).toMatch(/\n {2}Property 1=Primary · [0-9a-f-]{36} · main [0-9a-f-]{36} 100×40/);
    expect(t).toMatch(/\n {2}Property 1=Secondary · [0-9a-f-]{36} · main [0-9a-f-]{36} 120×40/);
    expect(t).toMatch(/\nCards \/ Card · [0-9a-f-]{36} · main [0-9a-f-]{36} 200×100/);
    expect(t).toContain(`## library "DS" ${f.lib.id}`);
    expect(t).toMatch(/Icons \/ Star · .* 24×24 — "Rating star, filled when active"/);
    // local first, then the library
    expect(t.indexOf('(local)')).toBeLessThan(t.indexOf('## library'));
    expect(t).toContain('Use: components instantiate');
  });

  it('query matches names, variant values and annotations; limit/offset page entries', async () => {
    const { app } = await setup();
    const list = (args: Record<string, unknown>) =>
      h!.callTool('list_assets', { kind: 'components', fileId: app.id, ...args });
    const sec = await list({ query: 'button secondary' });
    expect(sec.text).toContain('1 match(es) for "button secondary"');
    expect(sec.text).toContain('Property 1=Secondary');
    expect(sec.text).not.toContain('Property 1=Primary ·');
    const ann = await list({ query: 'RATING' });
    expect(ann.text).toContain('Icons / Star');
    expect(ann.text).not.toContain('Cards / Card');
    const none = await list({ query: 'zebra' });
    expect(none.text).toContain('Nothing matches');
    const p1 = await list({ limit: 2 });
    expect(p1.text).toContain('showing 1–2');
    expect(p1.text).toContain('next: offset 2');
    const p2 = await list({ limit: 2, offset: 2 });
    expect(p2.text).toContain('showing 3–3');
    expect(p2.text).toContain('Icons / Star');
    expect(p2.text).not.toContain('next:');
  });

  it('copies of an unlinked library: counted with their library, not "0 entries" alone', async () => {
    const f = await setup();
    const inst = await h!.callTool('components', {
      fileId: f.app.id,
      ops: [
        { op: 'instantiate', component: 'Icons / Star', x: 500, y: 0 },
        { op: 'instantiate', component: 'Icons / Star', x: 600, y: 0 },
      ],
    });
    expect(inst.isError, inst.text).toBe(false);
    h!.penpotClient.libraryLinks.get(f.app.id)!.delete(f.lib.id);
    const res = await h!.callTool('list_assets', { kind: 'components', fileId: f.app.id });
    expect(res.text).toContain(
      `2 copies of 1 component(s) whose library can't be read (unlinked or deleted): ${f.lib.id}.`,
    );
    expect(res.text).toContain('Buttons / Button');
  });

  it('a query without kind searches every kind; a file without components says how to make them', async () => {
    h = await createTestServer({ files: [makeFile()] });
    const all = await h.callTool('list_assets', { query: 'x' });
    expect(all.isError, all.text).toBe(false);
    expect(all.text).toMatch(/^note: no kind: searched images, components and fonts/);
    expect(all.text).toMatch(/# Assets — page ".*" \(0 match\(es\) for "x"\)/);
    expect(all.text).toContain('No components.');
    expect(all.text).toContain('# Fonts — file');
    const empty = await h.callTool('list_assets', { kind: 'components' });
    expect(empty.text).toContain('No components.');
  });
});
