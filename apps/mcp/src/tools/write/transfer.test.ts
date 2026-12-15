/**
 * `edit` move-to-page / copy-to-page / copy-to-file through the tool: the
 * result names the page the layers landed on, a move lists as `moved` (not
 * a delete plus a create, and not counted by the bulk guard), and a copy
 * into another file clones its images there (`clone-file-media-object`)
 * just before the write and is undone in that file.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ReplicaFile, Uuid } from '@penpot-tools/penpot-edit';
import {
  frame,
  makeFile,
  objectsOf,
  rect,
  ROOT_ID,
  seed,
  uuid,
} from '@penpot-tools/penpot-edit/testing';
import { createTestServer, type TestServer } from '../../testing/test-server.ts';

type Rec = Record<string, any>;

const TEAM = '22222222-2222-4222-8222-222222222222';
const MEDIA = '77777777-7777-4777-8777-777777777777';

let h: TestServer | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

function addPage(f: ReplicaFile, name: string): Uuid {
  const id = uuid();
  f.data.pages.push(id);
  const root = structuredClone(objectsOf(f, f.data.pages[0] as Uuid)[ROOT_ID]) as Rec;
  root['shapes'] = [];
  (f.data.pagesIndex as Rec)[id] = { id, name, objects: { [ROOT_ID]: root } };
  return id;
}

function source() {
  const f = makeFile();
  f.name = 'Source';
  f.teamId = TEAM as Uuid;
  const card = frame({ name: 'Card', x: 0, y: 0, width: 200, height: 100 });
  const pic = rect({
    name: 'Pic',
    parentId: card.id,
    frameId: card.id,
    x: 10,
    y: 10,
    width: 40,
    height: 40,
  });
  (pic as Rec)['fills'] = [
    { fillOpacity: 1, fillImage: { id: MEDIA, width: 1, height: 1, mtype: 'image/png' } },
  ];
  seed(f, f.pageId, [card, pic]);
  const second = addPage(f, 'Second');
  return { f, card, pic, second };
}

function target() {
  const f = makeFile();
  f.name = 'Target';
  f.teamId = TEAM as Uuid;
  (f.data as Rec)['components'] = {};
  return f;
}

describe('edit between pages and files', () => {
  it('move-to-page: lands on the page with the same ids, listed as moved; undone', async () => {
    const s = source();
    h = await createTestServer({ files: [s.f] });
    const res = await h.callTool('edit', {
      ops: [{ op: 'move-to-page', ids: s.card.id, page: 'Second', x: 50, y: 60 }],
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/moved to page "Second"/);
    expect(res.text).not.toMatch(/^- /m);
    const served = await h.penpotClient.getFile(s.f.id);
    expect(objectsOf(served, s.f.pageId)[s.card.id]).toBeUndefined();
    expect(objectsOf(served, s.second)[s.card.id]).toMatchObject({ x: 50, y: 60 });
    expect(objectsOf(served, s.second)[s.pic.id]).toMatchObject({ x: 60, y: 70 });
    const writeId = /writeId (\S+)/.exec(res.text)![1]!;
    const undo = await h.callTool('undo', { writeId });
    expect(undo.isError, undo.text).toBe(false);
    const back = await h.penpotClient.getFile(s.f.id);
    expect(objectsOf(back, s.f.pageId)[s.card.id]).toMatchObject({ x: 0, y: 0 });
    expect(objectsOf(back, s.second)[s.card.id]).toBeUndefined();
    // the session goes on where the layers went back, not on the move's destination
    expect(undo.text).toMatch(new RegExp(`page "Page 1" ${s.f.pageId}`));
    const next = await h.callTool('edit', {
      ops: [{ op: 'set', ids: s.card.id, props: { opacity: 0.5 } }],
    });
    expect(next.isError, next.text).toBe(false);
    expect(objectsOf(await h.penpotClient.getFile(s.f.id), s.f.pageId)[s.card.id]).toMatchObject({
      opacity: 0.5,
    });
  });

  it('copy-to-file: images cloned into the target as the write goes; undone there', async () => {
    const s = source();
    const t = target();
    h = await createTestServer({ files: [s.f, t] });
    const dry = await h.callTool('edit', {
      ops: [{ op: 'copy-to-file', ids: s.card.id, file: t.id }],
      dryRun: true,
    });
    expect(dry.isError, dry.text).toBe(false);
    expect(dry.text).toMatch(/target: file "Target" .* · copied from file "Source"/);
    expect(h.penpotClient.clonedMedia).toEqual([]);
    const res = await h.callTool('edit', {
      ops: [{ op: 'copy-to-file', ids: s.card.id, file: t.id }],
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/created .* on page "Page 1"/);
    expect(res.text).toMatch(new RegExp(`pass fileId:"${t.id}"`));
    expect(h.penpotClient.clonedMedia).toHaveLength(1);
    const { id, fileId, clone } = h.penpotClient.clonedMedia[0]!;
    expect({ id, fileId }).toEqual({ id: MEDIA, fileId: t.id });
    const stored = await h.penpotClient.getFile(t.id);
    const pic = Object.values(objectsOf(stored, t.pageId)).find((o) => o.name === 'Pic') as Rec;
    expect(pic['fills'][0].fillImage.id).toBe(clone);
    // the source is untouched
    expect(objectsOf(await h.penpotClient.getFile(s.f.id), s.f.pageId)[s.card.id]).toBeDefined();
    // the session stays on the source file: calls without fileId act there
    expect(res.text).toMatch(new RegExp(`calls without fileId stay on file ${s.f.id}`));
    const here = await h.callTool('edit', {
      ops: [{ op: 'rename', ids: s.card.id, name: 'Card A' }],
    });
    expect(here.isError, here.text).toBe(false);
    const writeId = /writeId (\S+)/.exec(res.text)![1]!;
    // undo given the source file: the journal says where the write went
    const wrong = await h.callTool('undo', { writeId, fileId: s.f.id, dryRun: true });
    expect(wrong.isError).toBe(true);
    expect(wrong.text).toMatch(new RegExp(`was made on file ${t.id}, not ${s.f.id}`));
    const undo = await h.callTool('undo', { writeId });
    expect(undo.isError, undo.text).toBe(false);
    const back = await h.penpotClient.getFile(t.id);
    expect(Object.values(objectsOf(back, t.pageId)).some((o) => o.name === 'Pic')).toBe(false);
  });

  it('copy-to-page: the session stays on the source page; a layer missing from it hints pageId', async () => {
    const s = source();
    h = await createTestServer({ files: [s.f] });
    const res = await h.callTool('edit', {
      ops: [{ op: 'copy-to-page', ids: s.card.id, page: 'Second' }],
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(
      new RegExp(
        `calls without pageId stay on page "Page 1" ${s.f.pageId}; pass pageId:"${s.second}"`,
      ),
    );
    // no pageId: still the source page, where the original is
    const next = await h.callTool('edit', {
      ops: [{ op: 'set', ids: s.card.id, props: { opacity: 0.5 } }],
    });
    expect(next.isError, next.text).toBe(false);
    expect(objectsOf(await h.penpotClient.getFile(s.f.id), s.f.pageId)[s.card.id]).toMatchObject({
      opacity: 0.5,
    });
    const copy = Object.values(objectsOf(await h.penpotClient.getFile(s.f.id), s.second)).find(
      (o) => o.name === 'Card',
    ) as Rec;
    const missing = await h.callTool('edit', {
      fileId: s.f.id,
      ops: [{ op: 'set', ids: copy['id'], props: { opacity: 0.5 } }],
    });
    expect(missing.isError).toBe(true);
    expect(missing.text).toMatch(/pass pageId \(or fileId\) for another/);
  });

  it('copy-to-file goes alone in its call', async () => {
    const s = source();
    const t = target();
    h = await createTestServer({ files: [s.f, t] });
    const res = await h.callTool('edit', {
      ops: [
        { op: 'copy-to-file', ids: s.card.id, file: t.id },
        { op: 'rename', ids: s.card.id, name: 'X' },
      ],
    });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/goes alone/);
  });
});
