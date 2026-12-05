/**
 * The `comments` tool through the real server, against the fake Penpot's
 * comment RPCs (`testing/fake-penpot.ts`).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { recipeFile, type RecipeFixture } from '../../testing/fixture.ts';
import { createTestServer, type TestServer } from '../../testing/test-server.ts';
import { matchMember } from './comments.ts';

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

const ROOT = '00000000-0000-0000-0000-000000000000';
const sent = (command: string) => h!.penpot.calls(command);

describe('comments tool', () => {
  it('creates a thread pinned on a nested layer, filed under its top-level board', async () => {
    await setup();
    const res = await h!.callTool('comments', {
      ops: [{ op: 'create', shapeId: fx.ids.button, text: 'Should this be disabled until valid?' }],
    });
    expect(res.isError, res.text).toBe(false);
    const [call] = sent('create-comment-thread');
    expect(call!.headers['x-client']).toMatch(/^penpot-tools-mcp\//);
    expect(call!.body).toMatchObject({
      fileId: fx.file.id,
      pageId: fx.file.pageId,
      position: { x: 132, y: 116 },
      frameId: fx.ids.card,
      content: 'Should this be disabled until valid?',
      mentions: [],
    });
    const thread = h!.penpot.comments.threads[0]!;
    expect(res.text).toContain(`thread #1 ${thread.id} · comment #1.1`);
    expect(res.text).toContain('"Recipe card > Cook button"');
    expect(res.text).toContain('filed under board "Recipe card"');
    expect(res.text).toContain('as "Fake Designer"');
    expect(res.text).toMatch(/not in the undo journal/);
    expect(res.text).toContain('comments({ops: [{op: "delete-thread", thread: 1}]})');

    // get_comments lists it under the layer, with its number, id and comment ref
    const read = await h!.callTool('get_comments', { shapeId: fx.ids.button });
    expect(read.text).toContain(`- #1 · open · thread ${thread.id} · on "Cook button"`);
    expect(read.text).toContain('  - #1.1 Fake Designer');
  });

  it('pins by selector, at a page point, or at an offset from the layer', async () => {
    await setup();
    const res = await h!.callTool('comments', {
      ops: [
        { op: 'create', selector: { name: 'Note' }, at: 'center', text: 'a' },
        { op: 'create', x: 2000, y: 2000, text: 'b' },
        { op: 'create', shapeId: fx.ids.card, x: 10, y: 4, text: 'c' },
      ],
    });
    expect(res.isError, res.text).toBe(false);
    const bodies = sent('create-comment-thread').map((c) => c.body as Record<string, unknown>);
    expect(bodies.map((b) => [b['position'], b['frameId']])).toEqual([
      [{ x: 520, y: 60 }, fx.ids.note],
      [{ x: 2000, y: 2000 }, ROOT],
      [{ x: 10, y: 4 }, fx.ids.card],
    ]);
    expect(res.text).toContain('on the canvas, filed under the canvas');
  });

  it('replies, resolves and reopens by #number, id or $N; edits and deletes own comments', async () => {
    await setup();
    const theirs = h!.penpot.comments.addThread({ content: 'Is the copy final?' });
    const res = await h!.callTool('comments', {
      ops: [
        { op: 'reply', thread: '#1', text: 'Not yet' },
        { op: 'resolve', thread: theirs.id },
        { op: 'create', shapeId: fx.ids.title, text: 'Title too long on mobile?' },
        { op: 'reply', thread: '$2', text: 'checking' },
        { op: 'resolve', thread: 1 },
      ],
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/op #0 reply: comment #1\.2 [0-9a-f-]{36} on thread #1/);
    expect(res.text).toContain('op #1 resolve: thread #1 resolved');
    expect(res.text).toContain('op #3 reply: comment #2.2');
    expect(res.text).toContain('op #4 resolve: thread #1 already resolved: nothing sent');
    expect(sent('update-comment-thread')).toHaveLength(1);
    expect(h!.penpot.comments.threads[0]!.isResolved).toBe(true);

    const edit = await h!.callTool('comments', {
      ops: [
        { op: 'edit', comment: '#1.2', text: 'Not yet, waiting on legal' },
        { op: 'delete', comment: '#2.2' },
        { op: 'reopen', thread: '#1' },
      ],
    });
    expect(edit.isError, edit.text).toBe(false);
    expect(h!.penpot.comments.comments.find((c) => c.content.startsWith('Not yet'))!.content).toBe(
      'Not yet, waiting on legal',
    );
    expect(edit.text).toContain('{op: "edit", comment: ');
    expect(edit.text).toContain('text: "Not yet"');
    expect(edit.text).toContain('comment #2.2 deleted (cannot be restored)');
    expect(h!.penpot.comments.threads[0]!.isResolved).toBe(false);
  });

  it("refuses others' comments, a first comment, bad refs and long text before sending anything", async () => {
    await setup();
    h!.penpot.comments.addThread({ content: 'theirs' });
    for (const [ops, msg] of [
      [[{ op: 'edit', comment: '#1.1', text: 'x' }], /written by someone else/],
      [[{ op: 'delete-thread', thread: 1 }], /written by someone else/],
      [[{ op: 'delete', comment: '#1' }], /first comment of thread #1: delete-thread/],
      [[{ op: 'reply', thread: '#9', text: 'x' }], /no thread #9 in file "Recipe app"/],
      [[{ op: 'reply', thread: '$0', text: 'x' }], /earlier create op/],
      [[{ op: 'create', shapeId: fx.ids.card, text: 'x'.repeat(751) }], /at most 750/],
      [[{ op: 'create', text: 'x' }], /needs shapeId or selector .* or x and y/],
      [[{ op: 'create', x: 1, text: 'x' }], /give both x and y/],
      [[{ op: 'create', shapeId: fx.ids.card, text: '@[Ana](1)' }], /mentions/],
      [[{ op: 'reply', thread: 1, text: 'x', mentions: ['Zed'] }], /not a member.*Ana García/],
      [[{ op: 'reply', thread: 1 }], /missing text/],
    ] as const) {
      const before = h!.penpot.requests.length;
      const res = await h!.callTool('comments', {
        ops: [{ op: 'reply', thread: 1, text: 'ok' }, ...ops],
      });
      expect(res.isError, JSON.stringify(ops)).toBe(true);
      expect(res.text).toMatch(msg);
      const writes = h!.penpot.requests
        .slice(before)
        .filter((r) => /^(create|update|delete)-comment/.test(r.command));
      expect(writes, JSON.stringify(ops)).toEqual([]);
    }
  });

  it('turns mentions into Penpot mention markup and sends their ids', async () => {
    await setup();
    const ana = h!.penpot.comments.members[1]!;
    const res = await h!.callTool('comments', {
      ops: [
        {
          op: 'create',
          shapeId: fx.ids.title,
          text: '@ana can you check the copy? cc',
          mentions: ['Ana', 'bo@example.test'],
        },
      ],
    });
    expect(res.isError, res.text).toBe(false);
    const body = sent('create-comment-thread')[0]!.body as { content: string; mentions: string[] };
    const bo = h!.penpot.comments.members[2]!;
    expect(body.content).toBe(
      `@[Bo Chen](${bo.id}) @[Ana García](${ana.id}) can you check the copy? cc`,
    );
    expect(body.mentions).toEqual([ana.id, bo.id]);
    expect(res.text).toContain('mentions @Ana García @Bo Chen');
    const read = await h!.callTool('get_comments', {});
    expect(read.text).toContain('> @Bo Chen @Ana García can you check the copy? cc');
  });

  it('$N threads are named by their number once made; the take-back skips what the call deleted', async () => {
    await setup();
    const res = await h!.callTool('comments', {
      ops: [
        { op: 'create', shapeId: fx.ids.card, text: 'a' },
        { op: 'reply', thread: '$0', text: 'b' },
        { op: 'resolve', thread: '$0' },
        { op: 'create', shapeId: fx.ids.note, text: 'c' },
        { op: 'delete-thread', thread: '$0' },
      ],
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toContain('op #2 resolve: thread #1 resolved');
    expect(res.text).toContain('op #4 delete-thread: thread #1 deleted with its 2 comments');
    expect(res.text).toContain('to take back: comments({ops: [{op: "delete-thread", thread: 2}]})');
    expect(h!.penpot.comments.threads.map((t) => t.seqn)).toEqual([2]);
  });

  it('dryRun resolves everything and sends nothing', async () => {
    await setup();
    const res = await h!.callTool('comments', {
      dryRun: true,
      ops: [{ op: 'create', shapeId: fx.ids.chips, text: 'spacing?' }],
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/dry run, nothing sent/);
    expect(res.text).toContain('op #0 create: would create a thread on page "Page 1"');
    expect(sent('create-comment-thread')).toHaveLength(0);
  });

  it('a failure after the first op says which ops were sent', async () => {
    await setup();
    h!.penpot.on('create-comment', () => ({ status: 500, body: { type: 'internal' } }));
    const res = await h!.callTool('comments', {
      ops: [
        { op: 'create', shapeId: fx.ids.card, text: 'a' },
        { op: 'reply', thread: '$0', text: 'b' },
      ],
    });
    expect(res.isError).toBe(false);
    expect(res.text).toContain('op #1 reply: FAILED');
    expect(res.text).toContain('stopped: ops before #1 were sent');
    expect(res.text).toContain('{op: "delete-thread", thread: 1}');
  });

  it('refuses a read-only token; Viewer role can comment (as in Penpot); read-only mode has no tool', async () => {
    await setup({ env: { PENPOT_TOKEN_KIND: 'read-only' } });
    const ro = await h!.callTool('comments', {
      ops: [{ op: 'create', shapeId: fx.ids.card, text: 'a' }],
    });
    expect(ro.isError).toBe(true);
    expect(ro.text).toMatch(/declared read-only/);
    await h!.close();

    await setup({ penpot: { canEdit: false } });
    const viewer = await h!.callTool('comments', {
      ops: [{ op: 'create', shapeId: fx.ids.card, text: 'a' }],
    });
    expect(viewer.isError, viewer.text).toBe(false);
    await h!.close();

    await setup({ mode: 'read-only' });
    expect(await h!.listToolNames()).not.toContain('comments');
  });
});

describe('matchMember', () => {
  const members = [
    { id: 'a1', fullname: 'Ana García', email: 'ana@x.test' },
    { id: 'a2', fullname: 'Ana Gómez', email: 'ag@x.test' },
    { id: 'b1', fullname: 'Bo Chen', email: 'bo@x.test' },
  ];
  it('matches id, email, whole name, then a unique prefix', () => {
    expect(matchMember(members, 'b1').member?.id).toBe('b1');
    expect(matchMember(members, 'AG@x.test').member?.id).toBe('a2');
    expect(matchMember(members, '@ana garcía').member?.id).toBe('a1');
    expect(matchMember(members, 'bo').member?.id).toBe('b1');
    expect(matchMember(members, 'Ana').why).toMatch(/matches 2/);
    expect(matchMember(members, 'Zoe').why).toMatch(/not a member/);
  });
});
