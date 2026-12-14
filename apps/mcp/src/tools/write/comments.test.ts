/**
 * The `comments` tool through the real server, against the fake Penpot's
 * comment RPCs (`testing/fake-penpot.ts`).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { blockRpcRoute, CLOUDFLARE_CHALLENGE } from '../../testing/cloudflare.ts';
import { recipeFile, type RecipeFixture } from '../../testing/fixture.ts';
import { createTestServer, type TestServer } from '../../testing/test-server.ts';
import { footer, matchMember, placeMention, previousBody } from './comments.ts';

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

  it('`at` with x/y, or without a layer: the point given wins, warned', async () => {
    await setup();
    const res = await h!.callTool('comments', {
      ops: [
        { op: 'create', shapeId: fx.ids.card, at: 'center', x: 4, y: 6, text: 'offset' },
        { op: 'create', at: 'center', x: 30, y: 40, text: 'page point' },
      ],
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/warning: op #0: at ignored: x\/y \(px from the layer's top-left\)/);
    expect(res.text).toMatch(/warning: op #1: at ignored: without a layer x\/y are the page point/);
    const [, page] = sent('create-comment-thread');
    expect(page!.body).toMatchObject({ position: { x: 30, y: 40 } });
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
    // results name the old text: a #N.n may have shifted since the read
    expect(edit.text).toMatch(/comment #1\.2 [0-9a-f-]{36} edited \(was "Not yet"\)/);
    expect(edit.text).toMatch(
      /comment #2\.2 [0-9a-f-]{36} deleted \(was "checking"; cannot be restored\)/,
    );

    // a delete after an edit in the same call quotes the edited text
    const twice = await h!.callTool('comments', {
      ops: [
        { op: 'edit', comment: '#1.2', text: 'Final answer' },
        { op: 'delete', comment: '#1.2' },
      ],
    });
    expect(twice.text).toMatch(/edited \(was "Not yet, waiting on legal"\)/);
    expect(twice.text).toMatch(/deleted \(was "Final answer"; cannot be restored\)/);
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

  it('the take-back of a created thread is just its delete-thread', async () => {
    await setup();
    const res = await h!.callTool('comments', {
      ops: [
        { op: 'create', shapeId: fx.ids.card, text: 'a' },
        { op: 'reply', thread: '$0', text: 'b' },
        { op: 'resolve', thread: '$0' },
      ],
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toContain('to take back: comments({ops: [{op: "delete-thread", thread: 1}]})');
  });

  it('edits a comment with mentions; its take-back puts the mentions back', async () => {
    await setup();
    const ana = h!.penpot.comments.members[1]!;
    const made = await h!.callTool('comments', {
      ops: [{ op: 'create', shapeId: fx.ids.card, text: '@Ana thoughts?', mentions: ['Ana'] }],
    });
    expect(made.isError, made.text).toBe(false);
    const edit = await h!.callTool('comments', {
      ops: [{ op: 'edit', comment: '#1.1', text: 'never mind' }],
    });
    expect(edit.isError, edit.text).toBe(false);
    const back = /to take back: comments\(\{ops: \[(.*)\]\}\)/.exec(edit.text)![1]!;
    expect(back).toContain('text: "@Ana García thoughts?"');
    expect(back).toContain(`mentions: ["${ana.id}"]`);
    // running it restores the markup and the mention
    const undo = await h!.callTool('comments', {
      ops: [{ op: 'edit', comment: '#1.1', text: '@Ana García thoughts?', mentions: [ana.id] }],
    });
    expect(undo.isError, undo.text).toBe(false);
    const c = h!.penpot.comments.comments[0]!;
    expect(c.content).toBe(`@[Ana García](${ana.id}) thoughts?`);
    expect(sent('update-comment').at(-1)!.body).toMatchObject({ mentions: [ana.id] });
  });

  it('finds a comment by the short id get_comments prints; an ambiguous one is refused', async () => {
    await setup();
    const t = h!.penpot.comments.addThread({ content: 'theirs' });
    h!.penpot.comments.addThread({ content: 'other' });
    await h!.callTool('comments', { ops: [{ op: 'reply', thread: 2, text: 'mine' }] });
    const mine = h!.penpot.comments.comments.find((c) => c.content === 'mine')!;
    // a short id of only digits is still an id, not thread #20261205
    mine.id = `${mine.id.slice(0, -8)}20261205`;
    const read = await h!.callTool('get_comments', {});
    expect(read.text).toContain(`  - #2.2 (id …${mine.id.slice(-8)}) Fake Designer`);
    const res = await h!.callTool('comments', {
      ops: [{ op: 'edit', comment: `…${mine.id.slice(-8)}`, text: 'mine, edited' }],
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toContain('comment #2.2');
    expect(mine.content).toBe('mine, edited');

    // two comments ending alike: pass the full id
    const first = h!.penpot.comments.comments.find((c) => c.threadId === t.id)!;
    const tail = mine.id.slice(-8);
    first.id = `${first.id.slice(0, -8)}${tail}`;
    const amb = await h!.callTool('comments', {
      ops: [{ op: 'edit', comment: tail, text: 'x' }],
    });
    expect(amb.isError).toBe(true);
    expect(amb.text).toMatch(/matches #1\.1, #2\.2: pass the full id/);
  });

  it('a reply names the page of the thread it answers', async () => {
    fx = recipeFile();
    const other = '6a1b2c3d-0000-4000-8000-000000000002';
    const first = fx.file.data.pagesIndex[fx.file.pageId]!;
    fx.file.data.pages.push(other as never);
    (fx.file.data.pagesIndex as Record<string, unknown>)[other] = {
      id: other,
      name: 'Checkout',
      objects: { [ROOT]: structuredClone((first.objects as Record<string, unknown>)[ROOT]) },
    };
    h = await createTestServer({ files: [fx.file] });
    h.penpot.comments.addThread({ content: 'theirs', pageId: other });
    const res = await h.callTool('comments', { ops: [{ op: 'reply', thread: 1, text: 'ok' }] });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/target: file "Recipe app" \S+ · page "Checkout" /);
  });

  it('warns that "@Name" without mentions notifies nobody; skips inactive members', async () => {
    await setup();
    h!.penpot.comments.members.push({
      id: '0d1e2f3a-0000-4000-8000-000000000009',
      email: 'old@example.test',
      fullname: 'Ana Old',
      isActive: false,
    });
    const res = await h!.callTool('comments', {
      ops: [
        { op: 'create', shapeId: fx.ids.card, text: '@Bo is this final? mail x@y.test' },
        { op: 'reply', thread: '$0', text: 'cc @Ana', mentions: ['Ana'] },
      ],
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toContain(
      'warning: op #0: the text has "@…" but no mentions: nobody is notified',
    );
    expect(res.text).not.toContain('warning: op #1');
    // "Ana" is a unique prefix once the inactive "Ana Old" is left out
    expect(res.text).toContain('mentions @Ana García');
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

  it('comments when a CDN challenges only the rpc get-profile route (design.penpot.app)', async () => {
    await setup();
    blockRpcRoute(h!.penpot, 'get-profile');
    const res = await h!.callTool('comments', { ops: [{ op: 'create', x: 1, y: 2, text: 'hi' }] });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toContain('as "Fake Designer"');
    expect(h!.penpot.comments.threads).toHaveLength(1);
  });

  it('a CDN challenge on every route is explained as such, not as the x-client header', async () => {
    await setup();
    h!.penpot.on('get-profile', () => CLOUDFLARE_CHALLENGE);
    const res = await h!.callTool('comments', { ops: [{ op: 'create', x: 1, y: 2, text: 'hi' }] });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/not from Penpot/);
    expect(res.text).toMatch(/Cloudflare/);
    expect(res.text).not.toMatch(/x-client/);
    expect(h!.penpot.comments.threads).toHaveLength(0);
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

describe('placeMention', () => {
  const ana = '@[Ana García](a1)';
  it("replaces '@<full name>' first, then '@<what was passed>', whole words only", () => {
    // the full name wins over a shorter "mentions" entry: no leftover "García"
    expect(placeMention('@Ana García can you check?', ['Ana García', 'Ana'], ana)).toBe(
      `${ana} can you check?`,
    );
    expect(placeMention('hey @ana, check', ['Ana García', 'ana'], ana)).toBe(`hey ${ana}, check`);
    // an email passed in mentions, the text names the person
    expect(
      placeMention('@test 0 nested: ok?', ['test 0 nested', 'test0@x.test'], '@[test 0 nested](t)'),
    ).toBe('@[test 0 nested](t): ok?');
    // "@Anabel" is not "@Ana": the markup goes first instead
    expect(placeMention('@Anabel said so', ['Ana García', 'Ana'], ana)).toBe(
      `${ana} @Anabel said so`,
    );
    expect(placeMention('cc @ANA GARCÍA.', ['Ana García'], ana)).toBe(`cc ${ana}.`);
    expect(placeMention('no tag here', ['Ana García'], ana)).toBe(`${ana} no tag here`);
  });
});

describe('the take-back', () => {
  it('previousBody turns markup back into "@Name" text and mention ids', () => {
    expect(previousBody('@[Ana García](a1) and @[Bo](b2), @[Ana García](a1)')).toEqual({
      text: '@Ana García and @Bo, @Ana García',
      mentions: ['a1', 'b2'],
    });
  });
  it('drops ops on threads deleted by it or by the call, newest first', () => {
    const u = [
      { text: 'A', threadId: 't1', deletesThread: true },
      { text: 'B', threadId: 't1', commentId: 'c2' },
      { text: 'C', threadId: 't2', commentId: 'c3' },
      { text: 'D', threadId: 't3' },
    ];
    expect(footer(u, new Set(['t3']))).toContain('comments({ops: [C, A]})');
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
