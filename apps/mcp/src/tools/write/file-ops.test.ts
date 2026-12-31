/**
 * The file ops of `pages`: delete (confirmed by name, forced for the viewer's
 * file or a used library) / restore from the trash (watching Penpot's
 * background delete job), duplicate (Penpot's copy names), move (forced
 * across teams for a used library), and saved versions (save, list via
 * list_files versionsOf, restore with confirm, rename, lock, delete). None
 * is in the undo journal; each says so.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/penpot-edit';
import { frame, makeFile, seed } from '@penpot-tools/penpot-edit/testing';
import { createTestServer, type TestServer } from '../../testing/test-server.ts';
import { RESTORE_WATCH } from './file-ops.ts';

const TEAM = '22222222-2222-4222-8222-222222222222';
const DRAFTS = '33333333-3333-4333-8333-333333333333';
const DESIGN = '44444444-4444-4444-8444-444444444444';
const OTHER_TEAM = '55555555-5555-4555-8555-555555555555';
const OTHER_PROJECT = '66666666-6666-4666-8666-666666666666';

const watch = { ...RESTORE_WATCH };
let h: TestServer | undefined;
beforeEach(() => {
  // a fake delete job runs in ms: watch at that scale
  Object.assign(RESTORE_WATCH, {
    expectMs: 300,
    watchMs: 600,
    settleMs: 900,
    pollMs: 40,
    confirmMs: 120,
  });
});
afterEach(async () => {
  Object.assign(RESTORE_WATCH, watch);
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
  const other = named('Other');
  h = await createTestServer({
    files: [viewer, work, other],
    selection: opts.selectSecond ? { fileId: work.id, pageId: work.pageId } : undefined,
  });
  h.penpotClient.teams = [
    { id: TEAM, name: 'Kitchen' },
    { id: OTHER_TEAM, name: 'Garden' },
  ];
  h.penpotClient.projects = [
    { id: DESIGN, name: 'Design', teamId: TEAM },
    { id: DRAFTS, name: 'Drafts', teamId: TEAM, isDefault: true },
    { id: OTHER_PROJECT, name: 'Beds', teamId: OTHER_TEAM },
  ];
  // Penpot's SSE restore: the file is served again
  h.penpot.on('restore-deleted-team-files', (rec) => {
    const body = rec.body as { teamId: string; ids: string[] };
    expect(body.teamId).toBe(TEAM);
    for (const id of body.ids) h!.penpotClient.restoreFromTrash(id);
    return {
      status: 200,
      contentType: 'text/event-stream;charset=UTF-8',
      body: `event: progress\ndata: {"index":1}\n\nevent: end\ndata: ${JSON.stringify(body.ids)}\n\n`,
    };
  });
  return { viewer, work, other };
}

const pages = (args: Record<string, unknown>) => h!.callTool('pages', args);
const served = (id: string) => h!.callTool('get_page_overview', { fileId: id, maxChars: 200 });

/** Penpot answers these commands with an error from now on. */
function failing(...methods: string[]) {
  const c = h!.penpotClient;
  const rpc = c.rpc.bind(c);
  c.rpc = async <T>(method: string, body?: Record<string, unknown>) => {
    if (methods.includes(method)) throw new Error(`${method}: HTTP 500`);
    return rpc<T>(method, body);
  };
}

/** `lib` shared, used by `users`. */
function library(lib: string, ...users: string[]) {
  h!.penpotClient.shared.add(lib);
  for (const u of users) h!.penpotClient.link(u, lib);
}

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

    // a dry run needs neither: it says what the call will need
    const dry = await pages({ fileId: viewer.id, dryRun: true, ops: [{ op: 'delete-file' }] });
    expect(dry.isError, dry.text).toBe(false);
    expect(dry.text).toContain('dry run: delete-file: it moves file "Viewer file"');
    expect(dry.text).toContain('Needs force: true (it is the file open in the viewer)');
    expect(dry.text).toContain('Needs confirm: "Viewer file"');
    const dryOk = await pages({
      fileId: work.id,
      dryRun: true,
      ops: [{ op: 'delete-file', confirm: 'Scratch' }],
    });
    expect(dryOk.text).not.toContain('Needs');
    expect(h!.penpotClient.trash.size).toBe(0);

    const del = await pages({ fileId: work.id, ops: [{ op: 'delete-file', confirm: 'Scratch' }] });
    expect(del.isError, del.text).toBe(false);
    expect(del.text).toMatch(
      new RegExp(
        `deleted file "Scratch" ${work.id}: in the team's trash until \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d UTC`,
      ),
    );
    expect(del.text).not.toContain('shared library');
    expect(del.text).toContain(`pages({fileId:"${work.id}", ops:[{op:"restore-file"}]})`);
    expect((await served(work.id)).isError).toBe(true);

    const noId = await pages({ ops: [{ op: 'restore-file' }] });
    expect(noId.isError).toBe(true);
    expect(noId.text).toContain('restore-file needs fileId');
    const back = await pages({ fileId: work.id, ops: [{ op: 'restore-file' }] });
    expect(back.isError, back.text).toBe(false);
    expect(back.text).toContain(`restored file "Scratch" ${work.id} into project ${DESIGN}`);
    // no delete job ran within the watch: said, not claimed confirmed
    expect(back.text).toContain(
      "Penpot's background delete job (usually within 5 s of a delete) could not be confirmed",
    );
    expect(h!.penpot.calls('restore-deleted-team-files')[0]!.headers['x-client']).toMatch(
      /^penpot-tools-mcp\//,
    );
    expect((await served(work.id)).isError).toBe(false);

    // the session's last write deleted and restored: no "no longer exists" afterwards
    await h!.callTool('edit', {
      fileId: work.id,
      ops: [{ op: 'rename', selector: { name: 'Hero' }, name: 'Hero 2' }],
    });
    await pages({ fileId: work.id, ops: [{ op: 'delete-file', confirm: 'Scratch' }] });
    const restored = await pages({ fileId: work.id, ops: [{ op: 'restore-file' }] });
    expect(restored.text).not.toContain('no longer exists');
    const next = await h!.callTool('find', { fileId: viewer.id, selector: { name: 'Hero' } });
    expect(next.text).not.toContain('no longer exists');
  });

  it("restore-file right after delete-file waits out Penpot's delete job and restores again", async () => {
    const { work } = await setup();
    h!.penpotClient.deleteJobMs = 150;
    await pages({ fileId: work.id, ops: [{ op: 'delete-file', confirm: 'Scratch' }] });
    const back = await pages({ fileId: work.id, ops: [{ op: 'restore-file' }] });
    expect(back.isError, back.text).toBe(false);
    expect(back.text).toContain(
      "Penpot's background delete job then moved it back to the trash, so it was restored a second time",
    );
    expect(h!.penpot.calls('restore-deleted-team-files')).toHaveLength(2);
    await new Promise((r) => setTimeout(r, 300));
    expect(h!.penpotClient.trash.has(work.id)).toBe(false);
    expect((await served(work.id)).isError).toBe(false);

    // past the job's usual delay: one check, which catches a late job
    h!.penpotClient.deleteJobMs = 400;
    await pages({ fileId: work.id, ops: [{ op: 'delete-file', confirm: 'Scratch' }] });
    await new Promise((r) => setTimeout(r, 350));
    const late = await pages({ fileId: work.id, ops: [{ op: 'restore-file' }] });
    expect(late.text).toContain('restored a second time');
    expect(h!.penpot.calls('restore-deleted-team-files')).toHaveLength(4);

    // long after the deletion (here: past the watch) one restore is enough, no wait, no warning
    await pages({ fileId: work.id, ops: [{ op: 'delete-file', confirm: 'Scratch' }] });
    await new Promise((r) => setTimeout(r, 950));
    const t0 = Date.now();
    const later = await pages({ fileId: work.id, ops: [{ op: 'restore-file' }] });
    expect(Date.now() - t0).toBeLessThan(300);
    expect(later.text).not.toContain('second time');
    expect(later.text).not.toMatch(/warning|could not be confirmed/);
    expect(h!.penpot.calls('restore-deleted-team-files')).toHaveLength(5);

    // deleted elsewhere (the editor, another session): its age is read off willBeDeletedAt
    await h!.penpotClient.rpc('delete-file', { id: work.id });
    const elsewhere = await pages({ fileId: work.id, ops: [{ op: 'restore-file' }] });
    expect(elsewhere.isError, elsewhere.text).toBe(false);
    expect(elsewhere.text).toContain('restored a second time');
    expect(h!.penpot.calls('restore-deleted-team-files')).toHaveLength(7);
  });

  it('a shared library: consumers absorb it, live ones count, restore says it comes back unshared', async () => {
    const { work, viewer, other } = await setup();
    library(work.id, viewer.id, other.id);
    // a consumer in the trash is not counted
    await pages({ fileId: other.id, ops: [{ op: 'delete-file', confirm: 'Other' }] });
    const res = await pages({ fileId: work.id, ops: [{ op: 'delete-file', confirm: 'Scratch' }] });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('it is a library 1 file(s) use ("Viewer file")');
    expect(res.text).toContain(
      'Penpot copies the components, colours and typographies each of the 1 file(s) using it ("Viewer file") (and the 1 in the trash) uses from it into that file as local assets, unlinks them, and unshares it',
    );
    h!.penpotClient.deleteJobMs = 20;
    const forced = await pages({
      fileId: work.id,
      ops: [{ op: 'delete-file', confirm: 'Scratch', force: true }],
    });
    expect(forced.isError, forced.text).toBe(false);
    expect(forced.text).toContain('It was a shared library');
    expect(forced.text).toContain('a restore brings it back unshared and unlinked');
    const back = await pages({ fileId: work.id, ops: [{ op: 'restore-file' }] });
    expect(back.isError, back.text).toBe(false);
    expect(back.text).toContain(
      'It was a shared library: it comes back unshared and the 1 file(s) that used it keep local copies of the assets they used, unlinked',
    );
    expect(h!.penpotClient.shared.has(work.id)).toBe(false);
  });

  it('duplicate-file: a given name, else Penpot\'s "(copy)", "(copy 2)" unused in the project', async () => {
    const { work } = await setup();
    const dup = await pages({
      fileId: work.id,
      ops: [{ op: 'duplicate-file', name: 'Scratch v2' }],
    });
    expect(dup.isError, dup.text).toBe(false);
    const copyId = /→ "Scratch v2" ([0-9a-f-]{36})/.exec(dup.text)![1]!;
    expect(h!.penpotClient.server(copyId as Uuid).name).toBe('Scratch v2');
    expect(dup.text).toContain(`pass fileId:"${copyId}" to work on the copy`);

    const dry = await pages({ fileId: work.id, dryRun: true, ops: [{ op: 'duplicate-file' }] });
    expect(dry.text).toContain('as "Scratch (copy)"');
    const first = await pages({ fileId: work.id, ops: [{ op: 'duplicate-file' }] });
    expect(first.text).toContain('→ "Scratch (copy)"');
    const second = await pages({ fileId: work.id, ops: [{ op: 'duplicate-file' }] });
    expect(second.text).toContain('→ "Scratch (copy 2)"');
    // the name is cut so the copy's fits Penpot's 250 characters
    const long = 'L'.repeat(248);
    await pages({ fileId: work.id, ops: [{ op: 'rename-file', name: long }] });
    const cut = await pages({ fileId: work.id, ops: [{ op: 'duplicate-file' }] });
    const copyName = /→ "([^"]+)"/.exec(cut.text)![1]!;
    expect(copyName).toBe(`${'L'.repeat(243)} (copy)`);
    expect(copyName.length).toBe(250);
    await pages({ fileId: work.id, ops: [{ op: 'rename-file', name: 'Scratch' }] });
    const names = (
      await h!.penpotClient.rpc<Array<{ name: string }>>('get-project-files', {
        projectId: DESIGN,
      })
    ).map((f) => f.name);
    expect(names.filter((n) => n.startsWith('Scratch (copy'))).toEqual([
      'Scratch (copy)',
      'Scratch (copy 2)',
    ]);
  });

  it('delete-file: when Penpot fails to say who uses it, it needs force', async () => {
    const { work, viewer } = await setup();
    library(work.id, viewer.id);
    failing('get-library-file-references');
    const del = (extra = {}, args = {}) =>
      pages({
        fileId: work.id,
        ops: [{ op: 'delete-file', confirm: 'Scratch', ...extra }],
        ...args,
      });
    const dry = await del({}, { dryRun: true });
    expect(dry.text).toMatch(/Needs force: true \(.*could not be checked/);
    const refused = await del();
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(
      /failed to say which files use it.*could not be checked.*force: true/,
    );
    expect(refused.text).not.toContain('Penpot unshares it');
    expect(h!.penpotClient.trash.has(work.id)).toBe(false);
    const forced = await del({ force: true });
    expect(forced.isError, forced.text).toBe(false);
    expect(forced.text).toContain('which files use it could not be checked');
    expect(h!.penpotClient.trash.has(work.id)).toBe(true);
  });

  it('delete-file: when Penpot fails to say whether it is shared, its users are still asked for', async () => {
    const { work, viewer, other } = await setup();
    library(work.id, viewer.id);
    failing('get-team-shared-files');
    const used = await pages({ fileId: work.id, ops: [{ op: 'delete-file', confirm: 'Scratch' }] });
    expect(used.isError).toBe(true);
    expect(used.text).toContain('it is a library 1 file(s) use ("Viewer file")');
    // nobody uses this one: nothing to force
    const free = await pages({ fileId: other.id, ops: [{ op: 'delete-file', confirm: 'Other' }] });
    expect(free.isError, free.text).toBe(false);
    failing('get-library-file-references');
    const unknown = await pages({
      fileId: work.id,
      ops: [{ op: 'delete-file', confirm: 'Scratch' }],
    });
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toMatch(/could not be checked.*force: true/);
  });

  it('move-file to another team: who uses it unknown needs force', async () => {
    const { work, viewer } = await setup();
    library(work.id, viewer.id);
    failing('get-library-file-references');
    const move = (extra = {}) =>
      pages({
        fileId: work.id,
        ops: [{ op: 'move-file', projectId: OTHER_PROJECT, ...extra }],
      });
    const refused = await move();
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(
      /which files use it as a library could not be checked.*force: true/,
    );
    const forced = await move({ force: true });
    expect(forced.isError, forced.text).toBe(false);
  });

  it('move-file: same project is a no-op; another team drops links (force for a used library)', async () => {
    const { work, viewer, other } = await setup();
    const same = await pages({ fileId: work.id, ops: [{ op: 'move-file', projectId: DESIGN }] });
    expect(same.isError, same.text).toBe(false);
    expect(same.text).toContain('already in project');
    expect(same.text).toContain('nothing moved');
    const moved = await pages({ fileId: work.id, ops: [{ op: 'move-file', projectId: DRAFTS }] });
    expect(moved.isError, moved.text).toBe(false);
    expect(moved.text).toContain(`to project "Drafts" ${DRAFTS}`);
    expect(moved.text).toContain(`move-file with projectId "${DESIGN}" moves it back.`);
    expect(h!.penpotClient.server(work.id).projectId).toBe(DRAFTS);

    // the library now lives in Drafts: a user there loses its link, one in Design keeps it
    h!.penpotClient.server(other.id).projectId = DRAFTS as Uuid;
    library(work.id, viewer.id, other.id);
    const away = await pages({
      fileId: work.id,
      ops: [{ op: 'move-file', projectId: OTHER_PROJECT }],
    });
    expect(away.isError).toBe(true);
    expect(away.text).toContain('goes to another team');
    expect(away.text).toContain(
      'the links of the 1 file(s) of its old project using it as a library ("Other")',
    );
    expect(away.text).toContain(
      `the 1 file(s) of the old team's other projects using it ("Viewer file") keep their link`,
    );
    expect(away.text).toContain('Moving it back does not relink what was dropped');
    expect(away.text).toContain('force: true');
    const dry = await pages({
      fileId: work.id,
      dryRun: true,
      ops: [{ op: 'move-file', projectId: OTHER_PROJECT }],
    });
    expect(dry.text).toContain('dry run: would move');
    const forced = await pages({
      fileId: work.id,
      ops: [{ op: 'move-file', projectId: OTHER_PROJECT, force: true }],
    });
    expect(forced.isError, forced.text).toBe(false);
    expect(forced.text).toContain('moves it back (without the dropped links)');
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
  it('restore-version on Penpot 2.21, which keeps no copy, saves the current state first', async () => {
    const { work } = await setup();
    h!.penpotClient.server(work.id).migrations = ['0045-convert-component-overrides'];
    await pages({ fileId: work.id, ops: [{ op: 'save-version', label: 'Good' }] });
    await h!.callTool('edit', {
      fileId: work.id,
      ops: [{ op: 'duplicate', selector: { name: 'Hero' }, name: 'Hero copy' }],
    });
    const restore = (id: string) =>
      pages({ fileId: work.id, ops: [{ op: 'restore-version', id, confirm: true }] });
    const restored = await restore('Good');
    expect(restored.isError, restored.text).toBe(false);
    const kept = /The state before it is the saved version "Before restoring Good" (\S+)/.exec(
      restored.text,
    )![1]!;
    const names = () => JSON.stringify(h!.penpotClient.server(work.id).data);
    expect(names()).not.toContain('Hero copy');
    await restore(kept);
    expect(names()).toContain('Hero copy');
  });

  it('save, list, restore (confirm), rename, lock and delete', async () => {
    const { work } = await setup();
    const saved = await pages({
      fileId: work.id,
      ops: [{ op: 'save-version', label: 'Before redesign' }],
    });
    expect(saved.isError, saved.text).toBe(false);
    expect(saved.text).toContain('Not in the undo journal');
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

    // a dry run says what it would do and what it needs, as delete-file's
    const dry = await pages({
      fileId: work.id,
      dryRun: true,
      ops: [{ op: 'restore-version', id: 'Before redesign' }],
    });
    expect(dry.isError, dry.text).toBe(false);
    expect(dry.text).toContain('dry run: restore-version replaces the whole content');
    expect(dry.text).toContain('Needs confirm: true.');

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
    expect(renamed.text).toContain('Not in the undo journal');

    const locked = await pages({ fileId: work.id, ops: [{ op: 'lock-version', id: 'v1' }] });
    expect(locked.isError, locked.text).toBe(false);
    expect(locked.text).toContain(`locked version ${vid} "v1"`);
    expect((await h!.callTool('list_files', { versionsOf: work.id })).text).toMatch(
      /"v1" .* · saved · locked/,
    );
    const twice = await pages({ fileId: work.id, ops: [{ op: 'lock-version', id: 'v1' }] });
    expect(twice.text).toContain('is already locked');
    const unlocked = await pages({ fileId: work.id, ops: [{ op: 'unlock-version', id: vid }] });
    expect(unlocked.text).toContain(`unlocked version ${vid} "v1"`);

    const auto = await h!.callTool('list_files', { versionsOf: work.id });
    const autoId = /"Automatic backup" ([0-9a-f-]{36})/.exec(auto.text)![1]!;
    const noAuto = await pages({ fileId: work.id, ops: [{ op: 'delete-version', id: autoId }] });
    expect(noAuto.isError).toBe(true);
    expect(noAuto.text).toContain('is automatic');
    const noLock = await pages({ fileId: work.id, ops: [{ op: 'lock-version', id: autoId }] });
    expect(noLock.isError).toBe(true);
    expect(noLock.text).toContain('only saved versions lock');
    const del = await pages({ fileId: work.id, ops: [{ op: 'delete-version', id: 'v1' }] });
    expect(del.isError, del.text).toBe(false);
    const missing = await pages({ fileId: work.id, ops: [{ op: 'delete-version', id: 'v1' }] });
    expect(missing.text).toContain('no version "v1"');
  });
});

describe('pages project and team ops', () => {
  it('create-project defaults to the current file team; rename; delete needs the exact name, trashes its files', async () => {
    const { work } = await setup();
    const dry = await pages({ ops: [{ op: 'create-project', name: 'Campaign' }], dryRun: true });
    expect(dry.text).toMatch(/would create project "Campaign" in team "Kitchen"/);
    const made = await pages({ ops: [{ op: 'create-project', name: 'Campaign' }] });
    expect(made.isError, made.text).toBe(false);
    const p = h!.penpotClient.projects.find((x) => x.name === 'Campaign')!;
    expect(p.teamId).toBe(TEAM);
    expect(made.text).toMatch(new RegExp(`created project "Campaign" ${p.id}`));
    expect(made.text).toMatch(/delete-project .*confirm:"Campaign"/);

    const renamed = await pages({
      ops: [{ op: 'rename-project', projectId: p.id, name: 'Launch' }],
    });
    expect(renamed.isError, renamed.text).toBe(false);
    expect(p.name).toBe('Launch');
    const drafts = await pages({
      ops: [{ op: 'rename-project', projectId: DRAFTS, name: 'Mine' }],
    });
    expect(drafts.text).toMatch(/default project: Penpot's dashboard shows it as "Drafts"/);

    // a file in it, then delete
    await pages({ ops: [{ op: 'move-file', projectId: p.id }], fileId: work.id });
    const refused = await pages({ ops: [{ op: 'delete-project', projectId: p.id }] });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/1 file\(s\) \("Scratch"\) to the team's trash/);
    expect(refused.text).toMatch(/confirm: "Launch"/);
    const done = await pages({
      ops: [{ op: 'delete-project', projectId: p.id, confirm: 'Launch' }],
    });
    expect(done.isError, done.text).toBe(false);
    expect(h!.penpotClient.trash.has(work.id)).toBe(true);
    expect(done.text).toMatch(new RegExp(`fileId:"${work.id}", ops:\\[\\{op:"restore-file"\\}\\]`));
    expect(done.text).toContain(`{op:"restore-project", projectId:"${p.id}"}`);
    // in the trash: not "a project with that name", not renamed again
    const again = await pages({ ops: [{ op: 'create-project', name: 'Launch' }] });
    expect(again.text).not.toMatch(/has that name already/);
    const trashed = await pages({ ops: [{ op: 'rename-project', projectId: p.id, name: 'X' }] });
    expect(trashed.isError).toBe(true);
    expect(trashed.text).toMatch(/or in the trash/);
    const def = await pages({
      ops: [{ op: 'delete-project', projectId: DRAFTS, confirm: 'Mine' }],
    });
    expect(def.isError).toBe(true);
    expect(def.text).toMatch(/default project \(Drafts\): Penpot cannot delete it/);
  });

  it('list_files trashOf lists a deleted project; restore-project brings it back with its files', async () => {
    const { work, other } = await setup();
    const made = await pages({ ops: [{ op: 'create-project', name: 'Old' }] });
    expect(made.isError, made.text).toBe(false);
    const p = h!.penpotClient.projects.find((x) => x.name === 'Old')!;
    await pages({ ops: [{ op: 'move-file', projectId: p.id }], fileId: work.id });
    await pages({ ops: [{ op: 'move-file', projectId: p.id }], fileId: other.id });
    await pages({ ops: [{ op: 'delete-project', projectId: p.id, confirm: 'Old' }] });
    const trash = await h!.callTool('list_files', { trashOf: TEAM });
    expect(trash.isError, trash.text).toBe(false);
    expect(trash.text).toMatch(
      new RegExp(`project "Old" ${p.id} · deleted \\(purged [^)]+\\) · 2 file\\(s\\)`),
    );
    expect(trash.text).toMatch(/restore-project", projectId\}\]\}\)/);
    expect(trash.text).toContain('"Scratch"');
    const dry = await pages({ ops: [{ op: 'restore-project', projectId: p.id }], dryRun: true });
    expect(dry.text).toMatch(/would restore project "Old" .* and its 2 trashed file\(s\)/);
    expect(h!.penpotClient.trash.has(work.id)).toBe(true);
    const done = await pages({ ops: [{ op: 'restore-project', projectId: p.id }] });
    expect(done.isError, done.text).toBe(false);
    expect(h!.penpotClient.trash.size).toBe(0);
    expect(p.deletedAt).toBeUndefined();
    const nothing = await pages({ ops: [{ op: 'restore-project', projectId: p.id }] });
    expect(nothing.text).toMatch(/is not deleted and none of its files is in the trash/);
    expect((await h!.callTool('list_files', { trashOf: TEAM })).text).toMatch(/\(empty\)/);
  });

  it.each(['restore-project', 'restore-file'])(
    "%s right after delete-project outlasts Penpot's delete job",
    async (op) => {
      const { work } = await setup();
      await pages({ ops: [{ op: 'create-project', name: 'Old' }] });
      const p = h!.penpotClient.projects.find((x) => x.name === 'Old')!;
      await pages({ ops: [{ op: 'move-file', projectId: p.id }], fileId: work.id });
      h!.penpotClient.deleteJobMs = 150;
      await pages({ ops: [{ op: 'delete-project', projectId: p.id, confirm: 'Old' }] });
      const done = await (op === 'restore-file'
        ? pages({ ops: [{ op }], fileId: work.id })
        : pages({ ops: [{ op, projectId: p.id }] }));
      expect(done.isError, done.text).toBe(false);
      expect(done.text).toMatch(/restored a second time/);
      expect(h!.penpotClient.trash.size).toBe(0);
      expect(p.deletedAt).toBeUndefined();
    },
  );

  it('a projectId that is not an id is refused before Penpot is asked, with where to find one', async () => {
    await setup();
    const extra: Record<string, Record<string, string>> = {
      'rename-project': { name: 'x' },
      'delete-project': { confirm: 'x' },
    };
    for (const op of [
      'pin-project',
      'unpin-project',
      'restore-project',
      'rename-project',
      'delete-project',
      'move-file',
    ]) {
      const res = await pages({ ops: [{ op, projectId: 'Design', ...extra[op] }] });
      expect(res.isError, `${op}: ${res.text}`).toBe(true);
      expect(res.text, op).toMatch(/projectId "Design" is not a project id: list_files lists them/);
      expect(res.text, op).not.toMatch(/HTTP 400|params-validation/);
    }
  });

  it('create-file and list_files refuse a projectId that is not an id too (no raw HTTP 400, no dry-run promise)', async () => {
    await setup();
    for (const dryRun of [true, false]) {
      const res = await pages({
        ops: [{ op: 'create-file', name: 'X', projectId: 'Design' }],
        dryRun,
      });
      expect(res.isError, res.text).toBe(true);
      expect(res.text).toMatch(/projectId "Design" is not a project id: list_files lists them/);
    }
    const list = await h!.callTool('list_files', { projectId: 'Design' });
    expect(list.isError).toBe(true);
    expect(list.text).toMatch(/projectId "Design" is not a project id/);
    expect(list.text).not.toMatch(/HTTP 400|params-validation/);
  });

  it('pin-project / unpin-project (Penpot update-project-pin)', async () => {
    await setup();
    const pin = await pages({ ops: [{ op: 'pin-project', projectId: DESIGN }] });
    expect(pin.isError, pin.text).toBe(false);
    expect(h!.penpotClient.projects.find((x) => x.id === DESIGN)!.isPinned).toBe(true);
    expect((await h!.callTool('list_files', { teamId: TEAM })).text).toMatch(
      /project "Design" \S+ · pinned/,
    );
    const twice = await pages({ ops: [{ op: 'pin-project', projectId: DESIGN }] });
    expect(twice.text).toMatch(/already pinned/);
    const unpin = await pages({ ops: [{ op: 'unpin-project', projectId: DESIGN }] });
    expect(unpin.isError, unpin.text).toBe(false);
    expect(h!.penpotClient.projects.find((x) => x.id === DESIGN)!.isPinned).toBe(false);
  });

  it('delete-project holding the viewer file needs force', async () => {
    const { viewer } = await setup();
    const res = await pages({
      ops: [{ op: 'delete-project', projectId: DESIGN, confirm: 'Design' }],
    });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/holds the file open in the viewer.*force: true/);
    const forced = await pages({
      ops: [{ op: 'delete-project', projectId: DESIGN, confirm: 'Design', force: true }],
    });
    expect(forced.isError, forced.text).toBe(false);
    expect(h!.penpotClient.trash.has(viewer.id)).toBe(true);
  });

  it('delete-project / delete-team: files Penpot fails to list are not counted as none', async () => {
    const { work } = await setup();
    failing('get-project-files');
    const project = (extra = {}, args = {}) =>
      pages({
        ops: [{ op: 'delete-project', projectId: DESIGN, confirm: 'Design', ...extra }],
        ...args,
      });
    const dry = await project({}, { dryRun: true });
    expect(dry.text).toMatch(/its files \(they could not be listed\).*Needs force: true/);
    expect(dry.text).not.toMatch(/0 file/);
    const refused = await project();
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/failed to list its files.*could not be checked.*force: true/);
    const team = await pages({ ops: [{ op: 'delete-team', teamId: TEAM, confirm: 'Kitchen' }] });
    expect(team.isError).toBe(true);
    expect(team.text).toMatch(/failed to list some of its files.*force: true/);
    expect(h!.penpotClient.trash.has(work.id)).toBe(false);
    const forced = await project({ force: true });
    expect(forced.isError, forced.text).toBe(false);
    expect(forced.text).toContain('it and its files (they could not be listed) are in');
    expect(forced.text).toMatch(/restore-project.*brings it back with its files, if it had any/);
    expect(h!.penpotClient.trash.has(work.id)).toBe(true);
  });

  it('delete-project: a library whose users Penpot fails to say needs force', async () => {
    const { work, other } = await setup();
    h!.penpotClient.server(other.id).projectId = DRAFTS as Uuid;
    library(work.id, other.id);
    failing('get-library-file-references');
    const res = await pages({
      ops: [{ op: 'delete-project', projectId: DESIGN, confirm: 'Design' }],
    });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/which files elsewhere use "Scratch" as a library.*force: true/);
  });

  it('create-team with its Drafts; rename-team; delete-team needs the exact name, never the default team', async () => {
    await setup();
    h!.penpotClient.teams[0]!.isDefault = true;
    const made = await pages({ ops: [{ op: 'create-team', name: 'Studio' }] });
    expect(made.isError, made.text).toBe(false);
    const t = h!.penpotClient.teams.find((x) => x.name === 'Studio')!;
    const drafts = h!.penpotClient.projects.find((p) => p.teamId === t.id && p.isDefault)!;
    expect(made.text).toMatch(
      new RegExp(`created team "Studio" ${t.id} .*Drafts\\): ${drafts.id}`),
    );

    const renamed = await pages({ ops: [{ op: 'rename-team', teamId: t.id, name: 'Studio B' }] });
    expect(renamed.isError, renamed.text).toBe(false);
    expect(t.name).toBe('Studio B');

    const dry = await pages({ ops: [{ op: 'delete-team', teamId: t.id }], dryRun: true });
    expect(dry.text).toMatch(
      /its 1 project\(s\) and 0 file\(s\).*no way back.*confirm: "Studio B"/,
    );
    const refused = await pages({ ops: [{ op: 'delete-team', teamId: t.id, confirm: 'Studio' }] });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/got "Studio"/);
    const done = await pages({ ops: [{ op: 'delete-team', teamId: t.id, confirm: 'Studio B' }] });
    expect(done.isError, done.text).toBe(false);
    expect(h!.penpotClient.teams.some((x) => x.id === t.id)).toBe(false);

    const def = await pages({ ops: [{ op: 'delete-team', teamId: TEAM, confirm: 'Kitchen' }] });
    expect(def.isError).toBe(true);
    expect(def.text).toMatch(/your default team: Penpot cannot delete it/);
    const unknown = await pages({ ops: [{ op: 'rename-team', teamId: OTHER_PROJECT, name: 'X' }] });
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toMatch(/not found among your teams/);
  });
  it("delete-team counts the projects and files in the team's trash it destroys", async () => {
    await setup();
    await pages({ ops: [{ op: 'create-team', name: 'Studio' }] });
    const t = h!.penpotClient.teams.find((x) => x.name === 'Studio')!;
    await pages({ ops: [{ op: 'create-project', name: 'Old', teamId: t.id }] });
    const p = h!.penpotClient.projects.find((x) => x.name === 'Old')!;
    const f = await pages({ ops: [{ op: 'create-file', name: 'Kept', projectId: p.id }] });
    expect(f.isError, f.text).toBe(false);
    const gone = await pages({ ops: [{ op: 'delete-project', projectId: p.id, confirm: 'Old' }] });
    expect(gone.isError, gone.text).toBe(false);
    const dry = await pages({ ops: [{ op: 'delete-team', teamId: t.id }], dryRun: true });
    expect(dry.text).toMatch(
      /its 1 project\(s\) and 0 file\(s\), the 1 project\(s\) and 1 file\(s\) in its trash \(no longer restorable\)/,
    );
    const done = await pages({ ops: [{ op: 'delete-team', teamId: t.id, confirm: 'Studio' }] });
    expect(done.text).toMatch(/1 file\(s\) in its trash/);
  });
});
