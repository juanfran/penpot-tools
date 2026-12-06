/**
 * The file ops of `pages`: delete (confirmed by name, forced for the viewer's
 * file or a used library) / restore from the trash, duplicate, move, and
 * saved versions (save, list via list_files versionsOf, restore with
 * confirm, rename, delete). None is in the undo journal; each says so.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/penpot-edit';
import { frame, makeFile, seed } from '@penpot-tools/penpot-edit/testing';
import { createTestServer, type TestServer } from '../../testing/test-server.ts';

const TEAM = '22222222-2222-4222-8222-222222222222';
const DRAFTS = '33333333-3333-4333-8333-333333333333';
const DESIGN = '44444444-4444-4444-8444-444444444444';

let h: TestServer | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

function named(name: string) {
  const f = makeFile();
  f.name = name;
  f.projectId = DESIGN as Uuid;
  f.teamId = TEAM as Uuid;
  seed(f, f.pageId, [frame({ name: 'Hero', x: 0, y: 0, width: 100, height: 50 })]);
  return f;
}

async function setup(opts: { selectSecond?: boolean } = {}) {
  const viewer = named('Viewer file');
  const work = named('Scratch');
  h = await createTestServer({
    files: [viewer, work],
    selection: opts.selectSecond ? { fileId: work.id, pageId: work.pageId } : undefined,
  });
  h.penpotClient.teams = [{ id: TEAM, name: 'Kitchen' }];
  h.penpotClient.projects = [
    { id: DESIGN, name: 'Design', teamId: TEAM },
    { id: DRAFTS, name: 'Drafts', teamId: TEAM, isDefault: true },
  ];
  return { viewer, work };
}

const pages = (args: Record<string, unknown>) => h!.callTool('pages', args);

describe('pages file ops', () => {
  it('delete-file needs the exact name, force for the viewer file; restore-file brings it back', async () => {
    const { viewer, work } = await setup();
    const unconfirmed = await pages({ fileId: work.id, ops: [{ op: 'delete-file' }] });
    expect(unconfirmed.isError).toBe(true);
    expect(unconfirmed.text).toContain(`send confirm: "Scratch"`);
    expect(unconfirmed.text).toContain('Not in the undo journal');
    const wrong = await pages({
      fileId: work.id,
      ops: [{ op: 'delete-file', confirm: 'scratch' }],
    });
    expect(wrong.isError).toBe(true);
    expect(wrong.text).toContain('got "scratch"');

    const open = await pages({
      fileId: viewer.id,
      ops: [{ op: 'delete-file', confirm: 'Viewer file' }],
    });
    expect(open.isError).toBe(true);
    expect(open.text).toContain('it is the file open in the viewer');
    expect(open.text).toContain('force: true');

    const dry = await pages({
      fileId: work.id,
      dryRun: true,
      ops: [{ op: 'delete-file', confirm: 'Scratch' }],
    });
    expect(dry.text).toContain('dry run: would move file "Scratch"');
    expect(h!.penpotClient.trash.size).toBe(0);

    const del = await pages({ fileId: work.id, ops: [{ op: 'delete-file', confirm: 'Scratch' }] });
    expect(del.isError, del.text).toBe(false);
    expect(del.text).toContain(
      `deleted file "Scratch" ${work.id}: in the team's trash until 2026-12-13 10:00 UTC`,
    );
    expect(del.text).toContain(`pages({fileId:"${work.id}", ops:[{op:"restore-file"}]})`);
    const gone = await h!.callTool('get_page_overview', { fileId: work.id });
    expect(gone.isError).toBe(true);

    const noId = await pages({ ops: [{ op: 'restore-file' }] });
    expect(noId.isError).toBe(true);
    expect(noId.text).toContain('restore-file needs fileId');
    h!.penpot.on('restore-deleted-team-files', (rec) => {
      const body = rec.body as { teamId: string; ids: string[] };
      expect(body.teamId).toBe(TEAM);
      for (const id of body.ids) h!.penpotClient.restoreFromTrash(id);
      return {
        status: 200,
        contentType: 'text/event-stream;charset=UTF-8',
        body: `event: progress\ndata: {"index":1}\n\nevent: end\ndata: ${JSON.stringify(body.ids)}\n\n`,
      };
    });
    const back = await pages({ fileId: work.id, ops: [{ op: 'restore-file' }] });
    expect(back.isError, back.text).toBe(false);
    expect(back.text).toContain(`restored file "Scratch" ${work.id} into project ${DESIGN}`);
    expect(h!.penpot.calls('restore-deleted-team-files')[0]!.headers['x-client']).toMatch(
      /^penpot-tools-mcp\//,
    );
    const again = await h!.callTool('get_page_overview', { fileId: work.id });
    expect(again.isError, again.text).toBe(false);
  });

  it('delete-file of a library other files use needs force', async () => {
    const { work, viewer } = await setup();
    h!.penpotClient.link(viewer.id, work.id);
    const res = await pages({ fileId: work.id, ops: [{ op: 'delete-file', confirm: 'Scratch' }] });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('it is a library 1 file(s) use ("Viewer file")');
    const forced = await pages({
      fileId: work.id,
      ops: [{ op: 'delete-file', confirm: 'Scratch', force: true }],
    });
    expect(forced.isError, forced.text).toBe(false);
  });

  it('duplicate-file and move-file', async () => {
    const { work } = await setup();
    const dup = await pages({
      fileId: work.id,
      ops: [{ op: 'duplicate-file', name: 'Scratch v2' }],
    });
    expect(dup.isError, dup.text).toBe(false);
    const copyId = /→ "Scratch v2" ([0-9a-f-]{36})/.exec(dup.text)![1]!;
    expect(h!.penpotClient.server(copyId as Uuid).name).toBe('Scratch v2');
    expect(dup.text).toContain(`pass fileId:"${copyId}" to work on the copy`);

    const same = await pages({ fileId: work.id, ops: [{ op: 'move-file', projectId: DESIGN }] });
    expect(same.isError).toBe(true);
    expect(same.text).toContain('already in project');
    const moved = await pages({ fileId: work.id, ops: [{ op: 'move-file', projectId: DRAFTS }] });
    expect(moved.isError, moved.text).toBe(false);
    expect(moved.text).toContain(`to project "Drafts" ${DRAFTS}`);
    expect(moved.text).toContain(`move-file with projectId "${DESIGN}" moves it back`);
    expect(h!.penpotClient.server(work.id).projectId).toBe(DRAFTS);
  });

  it('file ops go alone', async () => {
    const { work } = await setup();
    const res = await pages({
      fileId: work.id,
      ops: [
        { op: 'create', name: 'P2' },
        { op: 'save-version', label: 'x' },
      ],
    });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('save-version must be the only op of the call');
  });
});

describe('saved versions', () => {
  it('save, list, restore (confirm), rename and delete', async () => {
    const { work } = await setup();
    const saved = await pages({
      fileId: work.id,
      ops: [{ op: 'save-version', label: 'Before redesign' }],
    });
    expect(saved.isError, saved.text).toBe(false);
    const vid = /saved version "Before redesign" ([0-9a-f-]{36})/.exec(saved.text)![1]!;

    // change the file after the version
    const before = Object.keys(
      h!.penpotClient.server(work.id).data.pagesIndex[work.pageId]!.objects,
    ).length;
    const added = await h!.callTool('edit', {
      fileId: work.id,
      ops: [{ op: 'duplicate', selector: { name: 'Hero' }, name: 'Hero copy' }],
    });
    expect(added.isError, added.text).toBe(false);
    const objectsNow = () =>
      Object.keys(h!.penpotClient.server(work.id).data.pagesIndex[work.pageId]!.objects).length;
    expect(objectsNow()).toBeGreaterThan(before);

    const list = await h!.callTool('list_files', { versionsOf: work.id });
    expect(list.isError, list.text).toBe(false);
    expect(list.text).toContain(`# Versions of file ${work.id}: 1 saved, 0 automatic`);
    expect(list.text).toMatch(new RegExp(`"Before redesign" ${vid} · .* · saved`));

    const unconfirmed = await pages({
      fileId: work.id,
      ops: [{ op: 'restore-version', id: 'Before redesign' }],
    });
    expect(unconfirmed.isError).toBe(true);
    expect(unconfirmed.text).toContain('replaces the whole content of file "Scratch"');
    expect(unconfirmed.text).toContain('run save-version first');
    expect(unconfirmed.text).toContain('Send confirm: true');

    const restored = await pages({
      fileId: work.id,
      ops: [{ op: 'restore-version', id: 'Before redesign', confirm: true }],
    });
    expect(restored.isError, restored.text).toBe(false);
    expect(restored.text).toContain(
      `restored file "Scratch" ${work.id} to version "Before redesign"`,
    );
    expect(restored.text).toMatch(
      /The state before it is the automatic version "Automatic backup"/,
    );
    expect(objectsNow()).toBe(before);
    // the replica follows: a read shows the restored content
    const overview = await h!.callTool('get_page_overview', { fileId: work.id });
    expect(overview.text).not.toContain('Hero copy');

    const renamed = await pages({
      fileId: work.id,
      ops: [{ op: 'rename-version', id: vid, label: 'v1' }],
    });
    expect(renamed.text).toContain(`renamed version ${vid} "Before redesign" → "v1"`);
    const auto = await h!.callTool('list_files', { versionsOf: work.id });
    const autoId = /"Automatic backup" ([0-9a-f-]{36})/.exec(auto.text)![1]!;
    const noAuto = await pages({ fileId: work.id, ops: [{ op: 'delete-version', id: autoId }] });
    expect(noAuto.isError).toBe(true);
    expect(noAuto.text).toContain('is automatic');
    const del = await pages({ fileId: work.id, ops: [{ op: 'delete-version', id: 'v1' }] });
    expect(del.isError, del.text).toBe(false);
    const missing = await pages({ fileId: work.id, ops: [{ op: 'delete-version', id: 'v1' }] });
    expect(missing.text).toContain('no version "v1"');
  });
});
