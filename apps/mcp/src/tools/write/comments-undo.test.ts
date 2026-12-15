/**
 * `undo({writeId})` of `comments` calls, through the real server against the
 * fake Penpot's comment RPCs: each op's inverse, refusals when someone
 * changed what it undoes, redo, and a fresh process reading the journal.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { configureRuntime } from '../../runtime.ts';
import { recipeFile, type RecipeFixture } from '../../testing/fixture.ts';
import { createTestServer, type TestServer } from '../../testing/test-server.ts';

let h: TestServer | undefined;
let fx: RecipeFixture;

afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function setup(): Promise<TestServer> {
  fx = recipeFile();
  h = await createTestServer({ files: [fx.file] });
  return h;
}

const writeIdOf = (text: string) => {
  const m = /writeId ([0-9a-f-]{36})/.exec(text);
  if (!m) throw new Error(`no writeId in:\n${text}`);
  return m[1]!;
};

async function comments(ops: unknown[]) {
  const res = await h!.callTool('comments', { ops });
  expect(res.isError, res.text).toBe(false);
  return { ...res, writeId: writeIdOf(res.text) };
}

async function undo(writeId: string, extra: Record<string, unknown> = {}) {
  return h!.callTool('undo', { writeId, ...extra });
}

const store = () => h!.penpot.comments;
const contents = () => store().comments.map((c) => c.content);

describe('undo of comments', () => {
  it('a comments call returns a writeId journaled with its file; the hint points to undo', async () => {
    await setup();
    const res = await comments([{ op: 'create', shapeId: fx.ids.card, text: 'a' }]);
    expect(res.text).toContain(`to take back: undo({writeId: "${res.writeId}"})`);
    expect(res.text).not.toMatch(/not in the undo journal/);
    const raw = await readFile(join(h!.journalDir, `${fx.file.id}.jsonl`), 'utf8');
    const entry = JSON.parse(raw.trim()) as Record<string, unknown>;
    expect(entry).toMatchObject({ writeId: res.writeId, fileId: fx.file.id, changes: [] });
    expect(entry['comments']).toMatchObject([{ op: 'delete-thread', seqn: 1 }]);
  });

  it('create → deletes the thread; undoing the undo posts it again at its pin', async () => {
    await setup();
    const res = await comments([
      { op: 'create', shapeId: fx.ids.card, text: 'Is this final?' },
      { op: 'reply', thread: '$0', text: 'checking' },
      { op: 'resolve', thread: '$0' },
    ]);
    const pin = { ...store().threads[0]!.position };
    const u = await undo(res.writeId);
    expect(u.isError, u.text).toBe(false);
    expect(u.text).toMatch(/^undo \S+: undone · writeId (\S+) \(undo it to redo\)/);
    expect(u.text).toContain('- thread #1 open');
    expect(u.text).toMatch(/- comment #1\.2 \S+ deleted \("checking"\)/);
    expect(u.text).toMatch(/- thread #1 \S+ deleted with its 1 comment/);
    expect(store().threads).toEqual([]);
    expect(store().comments).toEqual([]);

    // redo: a new thread at the same pin, its comments and resolved state
    const redo = await undo(writeIdOf(u.text));
    expect(redo.isError, redo.text).toBe(false);
    expect(redo.text).toMatch(
      /thread #1 posted again as thread #2 \S+ at \(312, 8\) with 1 comment/,
    );
    expect(redo.text).toMatch(/comment #2\.2 \S+ posted again \("checking"\)/);
    expect(redo.text).toContain('- thread #2 resolved');
    expect(redo.text).toMatch(/came back as a new thread/);
    expect(store().threads).toHaveLength(1);
    expect(store().threads[0]).toMatchObject({ seqn: 2, position: pin, isResolved: true });
    expect(contents()).toEqual(['Is this final?', 'checking']);

    // and undoing the redo deletes the new thread
    const again = await undo(writeIdOf(redo.text));
    expect(again.isError, again.text).toBe(false);
    expect(store().threads).toEqual([]);
  });

  it('reply → deletes it; resolve ↔ reopen; edit → the previous text with its mentions', async () => {
    await setup();
    const ana = store().members[1]!;
    store().addThread({ content: 'theirs' });
    const made = await comments([
      { op: 'reply', thread: 1, text: '@Ana thoughts?', mentions: ['Ana'] },
    ]);
    const res = await comments([
      { op: 'resolve', thread: 1 },
      { op: 'edit', comment: '#1.2', text: 'never mind' },
    ]);
    const u = await undo(res.writeId);
    expect(u.isError, u.text).toBe(false);
    expect(store().threads[0]!.isResolved).toBe(false);
    expect(contents()).toEqual(['theirs', `@[Ana García](${ana.id}) thoughts?`]);
    expect(store().comments[1]!.mentions).toEqual([ana.id]);
    expect(u.text).toMatch(/edited back to "@Ana García thoughts\?" \(was "never mind"\)/);

    const r = await undo(made.writeId);
    expect(r.isError, r.text).toBe(false);
    expect(contents()).toEqual(['theirs']);

    // redo of the resolve/edit undo
    const redo = await undo(writeIdOf(u.text));
    expect(redo.isError, redo.text).toBe(false);
    expect(redo.text).toMatch(/changed after write .*comment .*thoughts\?.* was deleted since/);
    expect(store().threads[0]!.isResolved).toBe(true);
    expect(redo.text).toMatch(/partly undone \(1 part\(s\) not undone/);
  });

  it('delete of a reply → posted again as a new comment, said so', async () => {
    await setup();
    store().addThread({ content: 'theirs' });
    await comments([{ op: 'reply', thread: 1, text: 'mine' }]);
    const del = await comments([{ op: 'delete', comment: '#1.2' }]);
    expect(contents()).toEqual(['theirs']);
    const u = await undo(del.writeId);
    expect(u.isError, u.text).toBe(false);
    expect(contents()).toEqual(['theirs', 'mine']);
    expect(u.text).toMatch(/- comment #1\.2 \S+ posted again \("mine"\)/);
    expect(u.text).toMatch(/came back as a new comment .*new id .*at the end of thread #1/);
    // redo deletes the new one
    const redo = await undo(writeIdOf(u.text));
    expect(redo.isError, redo.text).toBe(false);
    expect(contents()).toEqual(['theirs']);
  });

  it("delete-thread → a new thread with own comments; others' replies are quoted, not reposted", async () => {
    await setup();
    const made = await comments([
      { op: 'create', x: 40, y: 50, text: 'mine first' },
      { op: 'reply', thread: '$0', text: 'mine too' },
    ]);
    expect(made.isError).toBe(false);
    const ana = store().members[1]!;
    store().comments.push({
      id: '7b0c0000-0000-4000-8000-000000000001',
      threadId: store().threads[0]!.id,
      ownerId: ana.id,
      content: 'Ana says hi',
      createdAt: '2026-11-02T00:00:00Z',
      mentions: [],
    });
    const del = await comments([{ op: 'delete-thread', thread: 1 }]);
    const u = await undo(del.writeId);
    expect(u.isError, u.text).toBe(false);
    expect(store().threads[0]).toMatchObject({ seqn: 2, position: { x: 40, y: 50 } });
    expect(contents()).toEqual(['mine first', 'mine too']);
    expect(u.text).toMatch(
      /not posted again: 1 comment of thread #1 by other people .*Ana García: "Ana says hi"/,
    );
  });

  it('refuses what someone changed since, with old → new, and undoes the rest', async () => {
    await setup();
    const res = await comments([
      { op: 'create', x: 1, y: 2, text: 'pin' },
      { op: 'create', x: 3, y: 4, text: 'other' },
    ]);
    // someone replies on #1; #2 is untouched
    store().comments.push({
      id: '7b0c0000-0000-4000-8000-000000000002',
      threadId: store().threads[0]!.id,
      ownerId: store().members[1]!.id,
      content: 'a reply',
      createdAt: '2026-11-02T00:00:00Z',
      mentions: [],
    });
    const u = await undo(res.writeId);
    expect(u.isError, u.text).toBe(false);
    expect(u.text).toMatch(/partly undone \(1 part\(s\) not undone/);
    expect(u.text).toMatch(
      /changed after write \S+: thread #1: #1\.2 added by Ana García \("a reply"\): not deleted/,
    );
    expect(store().threads.map((t) => t.seqn)).toEqual([1]);
  });

  it('every part refused: not undone, isError, nothing sent', async () => {
    await setup();
    const res = await comments([{ op: 'create', x: 1, y: 2, text: 'v1' }]);
    store().comments[0]!.content = 'v2 by hand';
    store().threads[0]!.isResolved = true;
    const before = h!.penpot.requests.length;
    const u = await undo(res.writeId);
    expect(u.isError).toBe(true);
    expect(u.text).toMatch(/not undone \(refused, nothing sent/);
    expect(u.text).toMatch(
      /thread #1: open → resolved; #1\.1 edited: "v1" → "v2 by hand": not deleted/,
    );
    const writes = h!.penpot.requests
      .slice(before)
      .filter((r) => /^(create|update|delete)-comment/.test(r.command));
    expect(writes).toEqual([]);

    // an edited comment is not edited back over someone's change
    store().threads[0]!.isResolved = false;
    store().comments[0]!.content = 'v1';
    const ed = await comments([{ op: 'edit', comment: '#1.1', text: 'v3' }]);
    store().comments[0]!.content = 'v4';
    const u2 = await undo(ed.writeId);
    expect(u2.isError).toBe(true);
    expect(u2.text).toMatch(/comment #1\.1 was edited since: "v3" → "v4": not edited back/);
  });

  it('a thread deleted since: its parts are refused; resolve already undone is a no-op', async () => {
    await setup();
    store().addThread({ content: 'theirs' });
    const res = await comments([{ op: 'resolve', thread: 1 }]);
    store().threads[0]!.isResolved = false;
    const u = await undo(res.writeId);
    expect(u.text).toMatch(/thread #1 already open \(changed since the write\): nothing sent/);
    expect(u.text).toMatch(/nothing to undo/);
    expect(u.isError).toBe(false);
    store().threads = [];
    const gone = await undo(res.writeId);
    expect(gone.isError).toBe(true);
    expect(gone.text).toMatch(/thread #1 was deleted since: reopening thread #1 not undone/);
  });

  it('dryRun says what would be sent and sends nothing', async () => {
    await setup();
    const res = await comments([
      { op: 'create', x: 1, y: 2, text: 'a' },
      { op: 'delete-thread', thread: '$0' },
    ]);
    const before = h!.penpot.requests.length;
    const u = await undo(res.writeId, { dryRun: true });
    expect(u.isError, u.text).toBe(false);
    expect(u.text).toMatch(/dry-run/);
    expect(u.text).toMatch(/would send \(2\)/);
    expect(u.text).toMatch(/thread #1 posted again as a new thread/);
    expect(u.text).toMatch(/deleted with its 1 comment/);
    const writes = h!.penpot.requests
      .slice(before)
      .filter((r) => /^(create|update|delete)-comment/.test(r.command));
    expect(writes).toEqual([]);
    // for real: posted again, then deleted again (the call's net effect undone)
    const real = await undo(res.writeId);
    expect(real.isError, real.text).toBe(false);
    expect(store().threads).toEqual([]);
  });

  it('undoing in reverse order follows a thread an undo posted again (create, delete, undo, undo)', async () => {
    await setup();
    const made = await comments([
      { op: 'create', x: 4, y: 5, text: 'pin me' },
      { op: 'reply', thread: '$0', text: 'and me' },
    ]);
    const del = await comments([{ op: 'delete-thread', thread: 1 }]);
    const back = await undo(del.writeId);
    expect(back.isError, back.text).toBe(false);
    expect(store().threads).toMatchObject([{ seqn: 2 }]);
    // the journal names the ids that came back
    const raw = await readFile(join(h!.journalDir, `${fx.file.id}.jsonl`), 'utf8');
    const last = JSON.parse(raw.trim().split('\n').at(-1)!) as Record<string, unknown>;
    expect(Object.values(last['recreated'] as Record<string, string>)).toContain(
      store().threads[0]!.id,
    );

    // a fresh process: only the journal knows #1 is now #2
    const client = h!.penpotClient;
    configureRuntime({
      createClient: (_b, _t, hooks) => {
        client.onWarning = hooks.onWarning;
        return client;
      },
      journalDir: h!.journalDir,
      textMeasurement: false,
    });
    const u = await undo(made.writeId);
    expect(u.isError, u.text).toBe(false);
    expect(u.text).toMatch(/thread #1 was deleted and posted again as #2: this undo acts on #2/);
    expect(u.text).toMatch(/- comment #2\.2 \S+ deleted \("and me"\)/);
    expect(u.text).toMatch(/- thread #2 \S+ deleted with its 1 comment/);
    expect(store().threads).toEqual([]);
    expect(store().comments).toEqual([]);
  });

  it('a fresh process undoes it from the journal alone', async () => {
    await setup();
    const res = await comments([{ op: 'create', x: 1, y: 2, text: 'a' }]);
    // what a new process starts with: no in-memory write → file map
    const client = h!.penpotClient;
    configureRuntime({
      createClient: (_b, _t, hooks) => {
        client.onWarning = hooks.onWarning;
        return client;
      },
      journalDir: h!.journalDir,
      textMeasurement: false,
    });
    const u = await undo(res.writeId);
    expect(u.isError, u.text).toBe(false);
    expect(u.text).toContain(`(the file of write ${res.writeId})`);
    expect(store().threads).toEqual([]);
    // a second undo is refused (already gone) and says it was undone once
    const twice = await undo(res.writeId);
    expect(twice.isError).toBe(true);
    expect(twice.text).toMatch(/already undone once/);
  });
});
