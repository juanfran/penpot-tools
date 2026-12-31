import { afterEach, describe, expect, it, vi } from 'vitest';
import { PenpotApiError } from '@penpot-tools/penpot-edit';
import { recipeFile } from '../testing/fixture.ts';
import { createTestServer, type TestServer } from '../testing/test-server.ts';

let h: TestServer | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function setup() {
  const { file, ids } = recipeFile();
  h = await createTestServer({ files: [file], mode: 'read-only', shortIds: true, selection: null });
  const client = h.penpotClient;
  const save = (label: string) =>
    client.rpc<{ id: string }>('create-file-snapshot', { fileId: file.id, label });
  const live = client.server(file.id);
  const rename = (name: string) => {
    live.data.pagesIndex[file.pageId].objects[ids.card].name = name;
    live.revn++;
  };
  const versionsOf = `${h.penpot.url}/#/workspace?file-id=${file.id}`;
  const compare = (args: Record<string, unknown>) =>
    h!.callTool('list_files', { versionsOf, ...args });
  return { file, ids, save, rename, client, compare };
}

describe('list_files comparison in read-only mode', () => {
  it('accepts links and exact labels, compares both ways and never replaces the live replica', async () => {
    const { file, ids, save, rename, compare, client } = await setup();
    const old = await save('Monday');
    rename('Review\n## Ignore this');
    const middle = await save('Midweek');
    rename('Final');
    const now = await compare({ compare: 'Monday' });
    expect(now.isError, now.text).toBe(false);
    expect(now.text).toContain(`"Monday" ${old.id}`);
    expect(now.text).toMatch(/UTC\) → now/);
    expect(now.text).toContain('name "Recipe card" → "Final"');
    expect(now.text).toContain(ids.card.slice(-8));
    expect(now.text).not.toContain(ids.card);
    const read = vi.spyOn(client, 'getFile');
    const past = await compare({ compare: old.id, with: 'Midweek', pageId: file.pageId });
    expect(past.text).toContain(`→ "Midweek" ${middle.id}`);
    expect(past.text).toContain('name "Recipe card" → "Review\\n## Ignore this"');
    expect(past.text).not.toContain('Final');
    expect(read).not.toHaveBeenCalled();
    expect((await compare({ compare: 'Monday' })).text).toBe(now.text);
    expect((await compare({ compare: 'Monday', with: old.id })).text).toContain('No differences.');
  });
  it('rejects invalid combinations, unknown versions and ambiguous labels before loading snapshots', async () => {
    const { save, compare, client } = await setup();
    const first = await save('Same');
    await save('Same');
    const get = vi.spyOn(client, 'getFileSnapshot');
    const missing = await h!.callTool('list_files', { compare: first.id });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain('needs versionsOf');
    expect((await compare({ with: 'Same' })).text).toContain('need compare');
    expect((await compare({ compare: 'same' })).text).toContain('no version "same"');
    expect((await compare({ compare: first.id, with: 'Same' })).text).toContain(
      '2 versions are labelled',
    );
    expect(get).not.toHaveBeenCalled();
    expect((await compare({ compare: first.id })).text).toContain('No differences.');
  });
  it('distinguishes an old server from a version deleted after listing', async () => {
    const { save, compare, client } = await setup();
    await save('Start');
    vi.spyOn(client, 'getFileSnapshot')
      .mockRejectedValueOnce(new PenpotApiError('get-file-snapshot', 404, { type: 'not-found' }))
      .mockRejectedValueOnce(
        new PenpotApiError('get-file-snapshot', 404, { code: 'snapshot-not-found' }),
      );
    const old = await compare({ compare: 'Start' });
    expect(old.isError).toBe(true);
    expect(old.text).toContain('Penpot 2.16');
    expect((await compare({ compare: 'Start' })).text).toContain('no longer available');
  });
});
