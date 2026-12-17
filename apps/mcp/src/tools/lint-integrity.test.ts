/** lint `integrity` checks the whole file unless the call narrows it. */
import { afterEach, describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/penpot-edit';
import { makeFile, rect, ROOT_ID } from '@penpot-tools/penpot-edit/testing';
import { createTestServer, type TestServer } from '../testing/test-server.ts';

let h: TestServer | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

function twoPages() {
  const f = makeFile();
  const p2 = 'eeeeeeee-0000-4000-8000-000000000002' as Uuid;
  const broken = rect({ name: 'Orphan', parentId: 'aaaaaaaa-0000-4000-8000-000000000000' as Uuid });
  (f.data.pages as Uuid[]).push(p2);
  (f.data.pagesIndex as Record<string, unknown>)[p2] = {
    id: p2,
    name: 'Second',
    objects: {
      [ROOT_ID]: {
        ...((f.data.pagesIndex[f.pageId]!.objects as Record<string, unknown>)[ROOT_ID] as object),
      },
      [broken.id]: broken,
    },
  };
  return { f, p2, broken };
}

describe('lint integrity across pages', () => {
  it('without pageId: every page, issues named by page', async () => {
    const k = twoPages();
    h = await createTestServer({ files: [k.f] });
    const res = await h.callTool('lint', { checks: ['integrity'] });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/parent-not-found/);
    expect(res.text).toMatch(/page "Second"/);
    expect(res.text).toMatch(/^lint: .* · 2 pages \(integrity/);
  });

  it('with pageId: that page only, and the note says so', async () => {
    const k = twoPages();
    h = await createTestServer({ files: [k.f] });
    const res = await h.callTool('lint', { checks: ['integrity'], pageId: k.f.pageId });
    expect(res.text).not.toMatch(/parent-not-found/);
    expect(res.text).toMatch(/integrity: this page only/);
  });
});
