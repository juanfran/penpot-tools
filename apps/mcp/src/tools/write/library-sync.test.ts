/**
 * `library` consumers / sync-consumers / pull-updates: a library (Primary
 * colour, a Button main whose Bg uses it) and two files linking it: A has a
 * copy of Button and a rect in Primary, B uses nothing of it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyChanges,
  planCreateComponent,
  planInstantiate,
  planLibrary,
  type ReplicaFile,
  type Uuid,
} from '@penpot-tools/penpot-edit';
import { frame, makeFile, objectsOf, rect, seed } from '@penpot-tools/penpot-edit/testing';
import { createTestServer, type TestServer } from '../../testing/test-server.ts';

type Rec = Record<string, any>;

let h: TestServer | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

function step(file: ReplicaFile, plan: { changes: unknown[] }): ReplicaFile {
  const next = structuredClone(file);
  applyChanges(next, plan.changes as never);
  return next;
}

function kit() {
  let lib: ReplicaFile = makeFile();
  lib.name = 'Lib';
  const lp = lib.data.pages[0]!;
  lib = step(lib, planLibrary(lib, [{ op: 'add-color', name: 'Primary', color: '#3366ff' }]));
  const primary = Object.values((lib.data as Rec)['colors'] as Rec)[0]!['id'] as Uuid;
  const btn = frame({ name: 'Button', width: 120, height: 40 });
  const bg = rect({
    name: 'Bg',
    width: 120,
    height: 40,
    parentId: btn.id,
    frameId: btn.id,
    fills: [
      { fillColor: '#3366ff', fillOpacity: 1, fillColorRefId: primary, fillColorRefFile: lib.id },
    ],
  });
  seed(lib, lp, [btn, bg]);
  const c = planCreateComponent(lib, { pageId: lp, shapeIds: [btn.id] });
  lib = step(lib, c);

  let a: ReplicaFile = makeFile();
  a.name = 'App';
  const ap = a.data.pages[0]!;
  const copy = planInstantiate(a, lib, c.componentId, { pageId: ap, x: 0, y: 0 });
  a = step(a, copy);
  const loose = rect({
    name: 'Loose',
    x: 300,
    width: 40,
    height: 40,
    fills: [
      { fillColor: '#3366ff', fillOpacity: 1, fillColorRefId: primary, fillColorRefFile: lib.id },
    ],
  });
  seed(a, ap, [loose]);
  const b: ReplicaFile = makeFile();
  b.name = 'Other';
  return { lib, lp, a, ap, b, bg: bg.id, primary, copyId: copy.copyId, loose: loose.id };
}

async function serve(
  k: ReturnType<typeof kit>,
  opts: Omit<Parameters<typeof createTestServer>[0], 'files'> = {},
) {
  h = await createTestServer({ files: [k.lib, k.a, k.b], ...opts });
  const past = '2026-11-01T00:00:00.000Z';
  h.penpotClient.link(k.a.id, k.lib.id, past);
  h.penpotClient.link(k.b.id, k.lib.id, past);
  return h;
}

/** The library after: Primary red (its main too), Bg radius 6. */
async function editLibrary(h: TestServer, k: ReturnType<typeof kit>) {
  const r = await h.callTool('library', {
    fileId: k.lib.id,
    ops: [{ op: 'update-color', color: 'Primary', value: '#ff0000' }],
  });
  expect(r.isError, r.text).toBe(false);
  const e = await h.callTool('edit', {
    fileId: k.lib.id,
    ops: [{ op: 'set', ids: [k.bg], props: { r1: 6, r2: 6, r3: 6, r4: 6 } }],
  });
  expect(e.isError, e.text).toBe(false);
}

const shapes = (h: TestServer, f: ReplicaFile, p: Uuid) =>
  objectsOf(h.penpotClient.server(f.id), p) as Record<string, Rec>;

describe('library sync across files', () => {
  it('consumers: files linking the library, their sync date and what changed since', async () => {
    const k = kit();
    await serve(k);
    await editLibrary(h!, k);
    const r = await h!.callTool('library', { fileId: k.lib.id, ops: [{ op: 'consumers' }] });
    expect(r.isError, r.text).toBe(false);
    expect(r.text).toContain('2 files link it');
    // the component's date (touch-component); the colour's is the backend's (none in the fake)
    expect(r.text).toMatch(
      /"App" .* synced 2026-11-01T00:00:00.000Z · 1 library asset changed since: "Button"/,
    );
    const c = await h!.callTool('library', {
      fileId: k.lib.id,
      ops: [{ op: 'consumers', check: true }],
    });
    expect(c.text).toMatch(
      /"App"[^\n]*\n {2}to sync from "Lib": 1 copy of "Button" · 1 colour use/,
    );
    expect(c.text).toMatch(/"Other"[^\n]*\n {2}nothing to sync from "Lib": up to date/);
    expect(c.text).toContain('1 file to sync.');
  });

  it('sync-consumers: dry run per file, then one write per file, marked synced, undoable', async () => {
    const k = kit();
    await serve(k);
    await editLibrary(h!, k);
    const before = h!.penpotClient.server(k.a.id).revn;
    const dry = await h!.callTool('library', {
      fileId: k.lib.id,
      ops: [{ op: 'sync-consumers' }],
      dryRun: true,
    });
    expect(dry.isError, dry.text).toBe(false);
    expect(dry.text).toContain('dry run on 2 files');
    expect(dry.text).toContain('## "App"');
    expect(dry.text).toMatch(/synced from "Button"/);
    expect(h!.penpotClient.server(k.a.id).revn).toBe(before);
    expect(h!.penpotClient.syncMarks).toEqual([]);

    const r = await h!.callTool('library', { fileId: k.lib.id, ops: [{ op: 'sync-consumers' }] });
    expect(r.isError, r.text).toBe(false);
    expect(r.text).toMatch(/→ 2 files: 1 written, 1 up to date/);
    expect(r.text).toContain('marked synced');
    const o = shapes(h!, k.a, k.ap);
    const bg = o[o[k.copyId]!['shapes'][0]]!;
    expect(bg['r1']).toBe(6);
    expect(bg['fills'][0]['fillColor']).toBe('#ff0000');
    expect(o[k.loose]!['fills'][0]['fillColor']).toBe('#ff0000');
    expect(h!.penpotClient.syncMarks.map((m) => m.fileId).sort()).toEqual([k.a.id, k.b.id].sort());

    // again: nothing left
    const again = await h!.callTool('library', {
      fileId: k.lib.id,
      ops: [{ op: 'sync-consumers', files: [k.a.id] }],
    });
    expect(again.text).toMatch(/→ 1 file: 0 written, 1 up to date/);

    // undo the App write
    const writeId = /writeId ([0-9a-f-]{36})/.exec(r.text)![1]!;
    const u = await h!.callTool('undo', { writeId });
    expect(u.isError, u.text).toBe(false);
    const back = shapes(h!, k.a, k.ap);
    expect(back[back[k.copyId]!['shapes'][0]]!['fills'][0]['fillColor']).toBe('#3366ff');
  });

  it('sync-consumers does not make a consumer the session file: calls without fileId stay on the library', async () => {
    const k = kit();
    await serve(k);
    await editLibrary(h!, k);
    const r = await h!.callTool('library', { fileId: k.lib.id, ops: [{ op: 'sync-consumers' }] });
    expect(r.isError, r.text).toBe(false);
    expect(r.text).toMatch(/1 written/);
    const sel = await h!.callTool('get_current_selection', {});
    expect(sel.text).toContain(`session file: file ${k.lib.id}`);
    const next = await h!.callTool('edit', {
      ops: [{ op: 'set', ids: [k.bg], props: { opacity: 0.9 } }],
      dryRun: true,
    });
    expect(next.isError, next.text).toBe(false);
    expect(next.text).toMatch(new RegExp(`^target: file "Lib" ${k.lib.id}`, 'm'));
  });

  it('sync-consumers refuses a file that does not link the library; ops go alone', async () => {
    const k = kit();
    await serve(k);
    const bad = await h!.callTool('library', {
      fileId: k.lib.id,
      ops: [{ op: 'sync-consumers', files: [k.lib.id] }],
    });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain('does not link');
    const mixed = await h!.callTool('library', {
      fileId: k.lib.id,
      ops: [{ op: 'consumers' }, { op: 'delete-color', color: 'Primary' }],
    });
    expect(mixed.isError).toBe(true);
    expect(mixed.text).toContain('must be the only op');
  });

  it("pull-updates: the consumer takes its libraries' updates in one write", async () => {
    const k = kit();
    await serve(k);
    await editLibrary(h!, k);
    const r = await h!.callTool('library', { fileId: k.a.id, ops: [{ op: 'pull-updates' }] });
    expect(r.isError, r.text).toBe(false);
    expect(r.text).toMatch(/library pull-updates: written/);
    // the copy's Bg took the main's colour in the component pass: one colour use left
    expect(r.text).toContain('from "Lib": 1 copy of "Button" · 1 colour use');
    expect(h!.penpotClient.syncMarks).toEqual([{ fileId: k.a.id, libraryId: k.lib.id }]);
    const nothing = await h!.callTool('library', {
      fileId: k.a.id,
      ops: [{ op: 'pull-updates', library: 'Lib' }],
    });
    expect(nothing.text).toContain('nothing to update');
    const unknown = await h!.callTool('library', {
      fileId: k.a.id,
      ops: [{ op: 'pull-updates', library: 'Nope' }],
    });
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toContain('not a library of this file');
  });

  it('undoing a sync says the file stays marked synced', async () => {
    const k = kit();
    await serve(k);
    await editLibrary(h!, k);
    const r = await h!.callTool('library', { fileId: k.a.id, ops: [{ op: 'pull-updates' }] });
    const writeId = /writeId ([0-9a-f-]{36})/.exec(r.text)![1]!;
    const u = await h!.callTool('undo', { writeId });
    expect(u.isError, u.text).toBe(false);
    expect(u.text).toContain('stays marked synced');
    expect(u.text).toContain("op:'pull-updates'");
  });

  it('a library changed while syncing: the file is written but not marked synced', async () => {
    const k = kit();
    await serve(k);
    await editLibrary(h!, k);
    const c = h!.penpotClient;
    const write = c.updateFile.bind(c);
    c.updateFile = async (args) => {
      const res = await write(args);
      if (args.fileId !== k.lib.id) c.server(k.lib.id).revn++;
      return res;
    };
    const r = await h!.callTool('library', {
      fileId: k.lib.id,
      ops: [{ op: 'sync-consumers', files: [k.a.id] }],
    });
    expect(r.text).toMatch(/1 written/);
    expect(r.text).toMatch(
      /not marked synced with "Lib": it changed while this ran \(revn \d+ → \d+\)/,
    );
    expect(r.text).not.toContain('marked synced: its library-update notice is gone');
    expect(c.syncMarks).toEqual([]);
  });

  it('a library the token cannot edit: refused once, before any file', async () => {
    const k = kit();
    await serve(k, { penpot: { canEdit: false } });
    const r = await h!.callTool('library', { fileId: k.lib.id, ops: [{ op: 'sync-consumers' }] });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('cannot edit file');
    expect(r.text).not.toContain('## ');
  });

  it('read-only mode: list_files consumersOf', async () => {
    const k = kit();
    await serve(k, { mode: 'read-only' });
    expect(await h!.listToolNames()).not.toContain('library');
    const r = await h!.callTool('list_files', { consumersOf: k.lib.id });
    expect(r.isError, r.text).toBe(false);
    expect(r.text).toContain('2 files link it');
    expect(r.text).toContain('"App"');
  });

  it('publish / link / unlink / unpublish', async () => {
    const k = kit();
    h = await createTestServer({ files: [k.lib, k.a, k.b] });
    const c = h.penpotClient;
    const lib = (ops: unknown[], fileId: string, extra = {}) =>
      h!.callTool('library', { fileId, ops, ...extra });
    let r = await lib([{ op: 'link', library: 'Lib' }], k.a.id);
    expect(r.isError).toBe(true);
    expect(r.text).toContain('no shared library of the team is named "Lib"');
    // by id too: a file that is not shared is no library
    r = await lib([{ op: 'link', library: k.lib.id }], k.a.id);
    expect(r.isError).toBe(true);
    expect(r.text).toContain(`no shared library of the team has the id "${k.lib.id}"`);
    expect(c.libraryLinks.get(k.a.id)?.has(k.lib.id) ?? false).toBe(false);
    r = await lib([{ op: 'unpublish' }], k.lib.id);
    expect(r.isError, r.text).toBe(false);
    expect(r.text).toContain('is not a shared library: nothing to unpublish');
    r = await lib([{ op: 'publish' }], k.lib.id);
    expect(r.text).toContain('is a shared library');
    r = await lib([{ op: 'link', library: 'Lib' }], k.a.id);
    expect(r.isError, r.text).toBe(false);
    expect(c.libraryLinks.get(k.a.id)?.has(k.lib.id)).toBe(true);
    r = await lib([{ op: 'link', library: k.lib.id }], k.b.id);
    expect(r.text).toMatch(/library link: "Lib" [0-9a-f-]{36} linked to "Other"/);
    expect(c.libraryLinks.get(k.b.id)?.has(k.lib.id)).toBe(true);
    // A uses it (a copy of Button, whose Bg is Primary, and Loose): unlinking keeps them
    r = await lib([{ op: 'unlink', library: 'Lib' }], k.a.id, { dryRun: true });
    expect(r.text).toContain(
      'What uses it stays (1 copy of its components, 1 layer with its colours / typographies)',
    );
    r = await lib([{ op: 'unlink', library: 'Lib' }], k.a.id);
    expect(c.libraryLinks.get(k.a.id)?.has(k.lib.id)).toBe(false);
    // B still links it: unpublishing needs force, and is not undoable
    r = await lib([{ op: 'unpublish' }], k.lib.id, { dryRun: true });
    expect(r.text).toContain('cannot be undone (not in the undo journal)');
    r = await lib([{ op: 'unpublish' }], k.lib.id);
    expect(r.isError).toBe(true);
    expect(r.text).toContain('"Other"');
    expect(r.text).toContain('force:true');
    expect(r.text).toContain('cannot be undone (not in the undo journal)');
    r = await lib([{ op: 'unpublish', force: true }], k.lib.id);
    expect(r.isError, r.text).toBe(false);
    expect(r.text).toContain('1 file absorbed its assets and was unlinked (not undoable)');
    expect(c.shared.has(k.lib.id)).toBe(false);
    expect(c.libraryLinks.get(k.b.id)?.has(k.lib.id)).toBe(false);
  });
});
