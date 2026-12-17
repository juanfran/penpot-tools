/**
 * A file whose tokens come from a linked library (`data.tokensSource`):
 * reads resolve the library's tokens with the file's own active themes /
 * sets, `tokens set-source` switches the source as the Penpot editor does,
 * and editing the library's tokens from the consumer is refused.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ReplicaFile, Uuid } from '@penpot-tools/penpot-edit';
import { makeFile, objectsOf, rect, seed } from '@penpot-tools/penpot-edit/testing';
import { withTokens } from '@penpot-tools/penpot-edit/testing';
import { createTestServer, type TestServer } from '../../testing/test-server.ts';

let h: TestServer | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const LIGHT = '#ffffff';
const DARK = '#111111';
const OWN = '#7b2222';

/**
 * A library with themes Mode/Light and Mode/Dark (Light active), and a
 * consumer linked to it with its own `bg` token (#7b2222) applied to a
 * rectangle's fill.
 */
function kit() {
  const lib = makeFile();
  lib.name = 'Brand DS';
  const libIds = withTokens(
    lib,
    { light: { bg: ['color', LIGHT] }, dark: { bg: ['color', DARK] } },
    {
      themes: { 'Mode/Light': ['light'], 'Mode/Dark': ['dark'] },
      activeThemes: ['Mode/Light'],
    },
  );
  const file = makeFile();
  file.name = 'App';
  const ownIds = withTokens(file, { local: { bg: ['color', OWN] } }, { activeSets: ['local'] });
  const r = rect({ name: 'Card', fills: [{ fillColor: OWN, fillOpacity: 1 }] });
  (r as unknown as Record<string, unknown>)['appliedTokens'] = { fill: 'bg' };
  seed(file, file.pageId, [r]);
  return { lib, file, libIds, ownIds, rectId: r.id };
}

/** `kit()` with the consumer already using the library as its source (stored as Penpot stores it). */
function usingLibrary(k: ReturnType<typeof kit>): void {
  const data = k.file.data as unknown as Record<string, unknown>;
  data['ownTokensStatus'] = structuredClone(data['tokensStatus']);
  data['tokensSource'] = k.lib.id;
  data['tokensStatus'] = structuredClone(
    (k.lib.data as unknown as Record<string, unknown>)['tokensStatus'],
  );
  // the value Penpot propagated when the source was set
  const card = objectsOf(k.file, k.file.pageId)[k.rectId]!;
  card['fills'] = [{ fillColor: LIGHT, fillOpacity: 1 }];
}

async function setup(k: ReturnType<typeof kit>): Promise<TestServer> {
  h = await createTestServer({ files: [k.file, k.lib] });
  h.penpotClient.link(k.file.id, k.lib.id);
  return h;
}

const fillOf = (f: ReplicaFile, pageId: Uuid, id: string) =>
  (objectsOf(f, pageId)[id]!['fills'] as Array<{ fillColor: string }>)[0]!.fillColor;

describe('reading a file whose tokens source is a linked library', () => {
  it('get_page_tokens lists the library tokens with the file active themes, and names the source', async () => {
    const k = kit();
    usingLibrary(k);
    await setup(k);
    const res = await h!.callTool('get_page_tokens', { fileId: k.file.id });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/tokens source: library "Brand DS"/);
    expect(res.text).toMatch(/theme Mode\/Light/);
    expect(res.text).toContain(LIGHT);
    expect(res.text).not.toContain('set "local"');
  });

  it('get_page_tokens says when the source library is no longer linked', async () => {
    const k = kit();
    usingLibrary(k);
    h = await createTestServer({ files: [k.file, k.lib] });
    const res = await h.callTool('get_page_tokens', { fileId: k.file.id });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/is not linked to this file any more/);
  });

  it('get_html resolves var(--bg) through the source library', async () => {
    const k = kit();
    usingLibrary(k);
    await setup(k);
    const res = await h!.callTool('get_html', { fileId: k.file.id, shapeId: k.rectId });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toContain(`--bg: ${LIGHT}`);
  });
});

const writeIdOf = (text: string) => /writeId ([0-9a-f-]{36})/.exec(text)?.[1];
const serverData = (k: ReturnType<typeof kit>) =>
  h!.penpotClient.server(k.file.id).data as unknown as Record<string, unknown>;

describe('tokens set-source', () => {
  it('switches to the library: its status, the own one kept aside, every layer re-resolved', async () => {
    const k = kit();
    await setup(k);
    const dry = await h!.callTool('tokens', {
      fileId: k.file.id,
      ops: [{ op: 'set-source', library: 'Brand DS' }],
      dryRun: true,
    });
    expect(dry.isError, dry.text).toBe(false);
    expect(serverData(k)['tokensSource']).toBeUndefined();
    const res = await h!.callTool('tokens', {
      fileId: k.file.id,
      ops: [{ op: 'set-source', library: 'Brand DS' }],
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/tokens source: this file → library "Brand DS"/);
    const data = serverData(k);
    expect(data['tokensSource']).toBe(k.lib.id);
    expect(data['tokensStatus']).toEqual({
      activeThemeIds: [k.libIds.themes['Mode/Light']],
      activeSetIds: [k.libIds.sets['light']],
    });
    expect(data['ownTokensStatus']).toEqual({
      activeThemeIds: [],
      activeSetIds: [k.ownIds.sets['local']],
    });
    expect(fillOf(h!.penpotClient.server(k.file.id), k.file.pageId, k.rectId)).toBe(LIGHT);
    // the library itself is untouched
    expect(h!.penpotClient.server(k.lib.id).revn).toBe(k.lib.revn);

    // Dark in the consumer: its status changes, the layers follow
    const dark = await h!.callTool('tokens', {
      fileId: k.file.id,
      ops: [{ op: 'activate-theme', theme: 'Mode/Dark' }],
    });
    expect(dark.isError, dark.text).toBe(false);
    expect(fillOf(h!.penpotClient.server(k.file.id), k.file.pageId, k.rectId)).toBe(DARK);
    expect(h!.penpotClient.server(k.lib.id).revn).toBe(k.lib.revn);

    // editing the library's tokens from here is refused, saying where
    const edit = await h!.callTool('tokens', {
      fileId: k.file.id,
      ops: [{ op: 'update-token', name: 'bg', value: '#000000' }],
    });
    expect(edit.isError).toBe(true);
    expect(edit.text).toContain(`fileId:"${k.lib.id}"`);

    // undo the theme switch, then the source switch
    const u1 = await h!.callTool('undo', { writeId: writeIdOf(dark.text) });
    expect(u1.isError, u1.text).toBe(false);
    expect(fillOf(h!.penpotClient.server(k.file.id), k.file.pageId, k.rectId)).toBe(LIGHT);
    const u2 = await h!.callTool('undo', { writeId: writeIdOf(res.text) });
    expect(u2.isError, u2.text).toBe(false);
    expect(u2.text).toMatch(/tokens source: library "Brand DS" .* → this file/);
    const back = serverData(k);
    expect(back['tokensSource']).toBeUndefined();
    expect(back['ownTokensStatus']).toBeUndefined();
    expect(back['tokensStatus']).toEqual({
      activeThemeIds: [],
      activeSetIds: [k.ownIds.sets['local']],
    });
    expect(fillOf(h!.penpotClient.server(k.file.id), k.file.pageId, k.rectId)).toBe(OWN);
  });

  it('back to the own tokens, and the undo of that brings the library back', async () => {
    const k = kit();
    usingLibrary(k);
    await setup(k);
    const res = await h!.callTool('tokens', {
      fileId: k.file.id,
      ops: [{ op: 'set-source', library: null }],
    });
    expect(res.isError, res.text).toBe(false);
    expect(serverData(k)['tokensSource']).toBeUndefined();
    expect(fillOf(h!.penpotClient.server(k.file.id), k.file.pageId, k.rectId)).toBe(OWN);
    const u = await h!.callTool('undo', { writeId: writeIdOf(res.text) });
    expect(u.isError, u.text).toBe(false);
    expect(serverData(k)['tokensSource']).toBe(k.lib.id);
    expect(fillOf(h!.penpotClient.server(k.file.id), k.file.pageId, k.rectId)).toBe(LIGHT);
  });

  it('refuses a library that is not linked', async () => {
    const k = kit();
    h = await createTestServer({ files: [k.file, k.lib] });
    const res = await h.callTool('tokens', {
      fileId: k.file.id,
      ops: [{ op: 'set-source', library: k.lib.id }],
    });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/is not linked to this file \(linked: none\)/);
  });

  it('is refused when someone else switched the active themes since the read', async () => {
    const k = kit();
    await setup(k);
    await h!.callTool('get_page_tokens', { fileId: k.file.id });
    h!.penpotClient.externalEdit(
      k.file.id as Uuid,
      [{ type: 'set-tokens-status', themeIds: [], setIds: [] }] as never,
    );
    const res = await h!.callTool('tokens', {
      fileId: k.file.id,
      ops: [{ op: 'set-source', library: 'Brand DS' }],
    });
    expect(res.isError, res.text).toBe(true);
    expect(res.text).toMatch(/changed by someone else since your read/);
    expect(serverData(k)['tokensSource']).toBeUndefined();
  });

  it('library unlink of the tokens source makes the file use its own tokens first', async () => {
    const k = kit();
    usingLibrary(k);
    await setup(k);
    const res = await h!.callTool('library', {
      fileId: k.file.id,
      ops: [{ op: 'unlink', library: 'Brand DS' }],
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/It was the file's tokens source: the file uses its own tokens again/);
    expect(serverData(k)['tokensSource']).toBeUndefined();
    expect(fillOf(h!.penpotClient.server(k.file.id), k.file.pageId, k.rectId)).toBe(OWN);
    expect(h!.penpotClient.libraryLinks.get(k.file.id)?.has(k.lib.id)).toBe(false);
    // undoing that switch makes an unlinked library the source again: said
    const u = await h!.callTool('undo', { writeId: writeIdOf(res.text) });
    expect(u.isError, u.text).toBe(false);
    expect(u.text).toMatch(
      /is not linked to this file any more: Penpot's editor shows no themes, sets or tokens .*library \{op:"link"/,
    );
    // a later token write on that file says it too: Penpot's editor shows no tokens for it
    const act = await h!.callTool('tokens', {
      fileId: k.file.id,
      ops: [{ op: 'activate-theme', theme: 'Mode/Dark' }],
    });
    expect(act.isError, act.text).toBe(false);
    expect(act.text).toMatch(/the tokens source, library .*, is not linked to this file any more/);
  });

  it('lint and the export read the library tokens', async () => {
    const k = kit();
    usingLibrary(k);
    await setup(k);
    const css = await h!.callTool('get_page_tokens', { fileId: k.file.id, format: 'css' });
    expect(css.isError, css.text).toBe(false);
    expect(css.text).toContain(`--bg: ${LIGHT}`);
    expect(css.text).toMatch(/tokens from library "Brand DS"/);
    const dtcg = await h!.callTool('get_page_tokens', { fileId: k.file.id, format: 'dtcg' });
    expect(dtcg.text).toContain('"light"');
    expect(dtcg.text).not.toContain('"local"');
    const lint = await h!.callTool('lint', { fileId: k.file.id });
    expect(lint.isError, lint.text).toBe(false);
    expect(lint.text).not.toMatch(/stale|not in the token library/);
  });
});

describe('a library linked only through another library', () => {
  it('set-source says how to link it; library link links it directly; then set-source works', async () => {
    const k = kit();
    h = await createTestServer({ files: [k.file, k.lib] });
    h.penpotClient.shared.add(k.lib.id);
    h.penpotClient.indirectLinks.set(k.file.id, new Set([k.lib.id]));
    const refused = await h.callTool('tokens', {
      fileId: k.file.id,
      ops: [{ op: 'set-source', library: 'Brand DS' }],
    });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(
      /only through another linked library: library \{op:"link", library:"[^"]+"\} links it directly/,
    );
    const link = await h.callTool('library', {
      fileId: k.file.id,
      ops: [{ op: 'link', library: 'Brand DS' }],
    });
    expect(link.isError, link.text).toBe(false);
    expect(h.penpotClient.libraryLinks.get(k.file.id)?.has(k.lib.id)).toBe(true);
    const ok = await h.callTool('tokens', {
      fileId: k.file.id,
      ops: [{ op: 'set-source', library: 'Brand DS' }],
    });
    expect(ok.isError, ok.text).toBe(false);
  });
});
