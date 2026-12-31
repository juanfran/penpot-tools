import { describe, expect, it } from 'vitest';
import { kw, stringify, uuid, type Change } from '@penpot-tools/penpot-model';
import type { Uuid } from '@penpot-tools/converter/types';
import { FakeSaveV2, type FakeSaveV2Options } from '../testing/fake-save-v2.ts';
import { rawSave } from '../testing/raw-save.ts';
import { PenpotClient, REPAIR_SESSION_ID } from './client.ts';
import { PenpotApiError } from './errors.ts';
import { PenpotTooNewError, PenpotUpgradedError } from './save-command.ts';

const FILE = '08e7d139-0000-4000-8000-000000000001' as Uuid;
const PAGE = '08e7d139-0000-4000-8000-000000000003' as Uuid;
const SHAPE = '08e7d139-0000-4000-8000-000000000004' as Uuid;
const SESSION = '08e7d139-0000-4000-8000-000000000005';
const COMMIT = '08e7d139-0000-4000-8000-000000000006' as Uuid;

const rename = (val: string): Change =>
  ({
    type: 'mod-obj',
    pageId: PAGE,
    id: SHAPE,
    operations: [{ type: 'set', attr: 'name', val }],
  }) as Change;
const mov: Change = {
  type: 'mov-objects',
  pageId: PAGE,
  parentId: '00000000-0000-0000-0000-000000000000',
  shapes: [SHAPE],
  index: 0,
} as unknown as Change;

const args = { fileId: FILE, revn: 0, vern: 0, features: ['components/v2'], sessionId: SESSION };

/** A client of a 2.21 instance (`server.handle` can be replaced to change what it answers). */
function v221(opts: FakeSaveV2Options & { migrations?: string[] } = {}) {
  const server = new FakeSaveV2(opts);
  const state = { migrations: opts.migrations ?? ['0045-convert-component-overrides'] };
  const c = new PenpotClient({
    baseUrl: 'http://penpot.test',
    token: 't',
    fetch: (async (url: string | URL, init?: RequestInit) => {
      const method = String(url).split('/api/rpc/command/')[1]!;
      if (method === 'get-file')
        return new Response(
          JSON.stringify({
            '~:id': `~u${FILE}`,
            '~:name': 'Demo',
            '~:revn': server.revn,
            '~:vern': server.vern,
            '~:features': { '~#set': ['components/v2'] },
            '~:migrations': { '~#ordered-set': state.migrations },
            '~:data': { '~:pages': [], '~:pages-index': {} },
          }),
          { headers: { 'content-type': 'application/transit+json' } },
        );
      return server.handle(method, String(init?.body));
    }) as typeof fetch,
  });
  return { c, server, state, methods: () => server.calls.map((x) => x.method) };
}

describe('Penpot 2.19 / 2.20 (update-file)', () => {
  it('sends the same bytes as before update-file-v2', async () => {
    const sent: Array<[string, string]> = [];
    const c = new PenpotClient({
      baseUrl: 'http://penpot.test',
      token: 't',
      fetch: (async (url: string | URL, init?: RequestInit) => {
        sent.push([String(url), String(init?.body)]);
        return new Response(JSON.stringify({ revn: 0, lagged: [] }), {
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch,
    });
    await c.updateFile({ ...args, changes: [rename('A'), mov] });
    await c.updateFile({
      ...args,
      changes: [],
      commits: [{ commitId: COMMIT, changes: [rename('A')] }],
    });
    await c.updateFile({ ...args, changes: [rename('A')], wire: 'json' });
    // recorded from the client before it knew update-file-v2
    expect(sent).toMatchInlineSnapshot(`
      [
        [
          "http://penpot.test/api/rpc/command/update-file",
          "["^ ","~:id","~u08e7d139-0000-4000-8000-000000000001","~:session-id","~u08e7d139-0000-4000-8000-000000000005","~:revn",0,"~:vern",0,"~:features",["~#set",["components/v2"]],"~:changes",[["^ ","~:type","~:mod-obj","~:page-id","~u08e7d139-0000-4000-8000-000000000003","^0","~u08e7d139-0000-4000-8000-000000000004","~:operations",[["^ ","^7","~:set","~:attr","~:name","~:val","A"]]],["^ ","^7","~:mov-objects","^9","~u08e7d139-0000-4000-8000-000000000003","~:parent-id","~u00000000-0000-0000-0000-000000000000","~:shapes",["~u08e7d139-0000-4000-8000-000000000004"],"~:index",0]]]",
        ],
        [
          "http://penpot.test/api/rpc/command/update-file",
          "["^ ","~:id","~u08e7d139-0000-4000-8000-000000000001","~:session-id","~u08e7d139-0000-4000-8000-000000000005","~:revn",0,"~:vern",0,"~:features",["~#set",["components/v2"]],"~:changes-with-metadata",[["^ ","~:changes",[["^ ","~:type","~:mod-obj","~:page-id","~u08e7d139-0000-4000-8000-000000000003","^0","~u08e7d139-0000-4000-8000-000000000004","~:operations",[["^ ","^8","~:set","~:attr","~:name","~:val","A"]]]],"~:commit-id","~u08e7d139-0000-4000-8000-000000000006"]]]",
        ],
        [
          "http://penpot.test/api/rpc/command/update-file",
          "{"id":"08e7d139-0000-4000-8000-000000000001","revn":0,"vern":0,"sessionId":"08e7d139-0000-4000-8000-000000000005","features":["components/v2"],"changes":[{"type":"mod-obj","pageId":"08e7d139-0000-4000-8000-000000000003","id":"08e7d139-0000-4000-8000-000000000004","operations":[{"type":"set","attr":"name","val":"A"}]}]}",
        ],
      ]
    `);
  });

  it('a 404 page of a wrong address is still that error', async () => {
    const c = new PenpotClient({
      baseUrl: 'http://penpot.test',
      token: 't',
      fetch: (async () => new Response('Not Found', { status: 404 })) as typeof fetch,
    });
    await expect(c.updateFile({ ...args, changes: [rename('A')] })).rejects.toMatchObject({
      name: 'PenpotApiError',
      method: 'update-file',
      status: 404,
    });
  });
});

describe('Penpot 2.21 (update-file-v2)', () => {
  it('a file read from it is saved with update-file-v2 at once, as one commit', async () => {
    const { c, server, methods } = v221({ revn: 4 });
    await c.getFile(FILE);
    const r = await c.updateFile({ ...args, revn: 4, changes: [rename('A'), mov] });
    expect(methods()).toEqual(['update-file-v2']);
    expect(server.calls[0]!.params).toEqual({
      id: FILE,
      sessionId: SESSION,
      revn: 4,
      vern: 0,
      features: ['components/v2'],
      commits: [
        {
          commitId: expect.any(String),
          baseRevn: 4,
          undoGroup: null,
          tags: [],
          changes: [rename('A'), mov],
        },
      ],
    });
    expect(r).toMatchObject({ revn: 5, previousRevn: 4, saved: true, lagged: [], repaired: false });
    expect(r.unlisted).toBeUndefined();
  });

  it('the JSON wire fits its schema too', async () => {
    const { c, server } = v221();
    await c.getFile(FILE);
    let body: unknown;
    server.handle = (_method, raw) => {
      body = JSON.parse(raw);
      return new Response(
        JSON.stringify({ revn: 0, vern: 0, written: [{ id: COMMIT, revn: 1, kind: 'edit' }] }),
        { headers: { 'content-type': 'application/json' } },
      );
    };
    await c.updateFile({ ...args, changes: [rename('A')], wire: 'json' });
    expect(body).toMatchObject({
      commits: [{ baseRevn: 0, undoGroup: null, tags: [], changes: [rename('A')] }],
    });
    expect(Object.keys(body as object).sort()).toEqual(
      ['commits', 'features', 'id', 'revn', 'sessionId', 'vern'].sort(),
    );
  });

  it('a file never read learns the command from the refusal, once', async () => {
    const { c, methods } = v221();
    await c.updateFile({ ...args, changes: [rename('A')] });
    await c.updateFile({ ...args, revn: 1, changes: [rename('B')] });
    expect(methods()).toEqual(['update-file', 'update-file-v2', 'update-file-v2']);
  });

  it('parallel saves that are both refused are both resent', async () => {
    const { c, server } = v221();
    const rs = await Promise.all(
      ['A', 'B'].map((n) => c.updateFile({ ...args, changes: [rename(n)] })),
    );
    expect(rs.every((r) => r.saved)).toBe(true);
    expect(server.revn).toBe(2);
  });

  it('a change that fails throws, with nothing saved', async () => {
    const { c, server } = v221({
      reject: () => ({ type: 'validation', code: 'invalid-move', hint: 'parent not found' }),
    });
    await c.getFile(FILE);
    const err = await c.updateFile({ ...args, changes: [mov] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PenpotApiError);
    expect(err).toMatchObject({ code: 'invalid-move', status: 400, hint: 'parent not found' });
    expect(server.revn).toBe(0);
  });

  it('an answer that says nothing was written is not a success', async () => {
    const { c, server } = v221();
    await c.getFile(FILE);
    server.handle = () =>
      new Response(JSON.stringify({ revn: 0, vern: 0, written: [] }), {
        headers: { 'content-type': 'application/json' },
      });
    await expect(c.updateFile({ ...args, changes: [rename('A')] })).rejects.toThrow(
      /did not say it saved/,
    );
  });

  it('with commits, reports the rejected suffix', async () => {
    const { c, server } = v221({
      reject: (changes) =>
        changes[0]!.type === 'mov-objects'
          ? { type: 'validation', code: 'invalid-move' }
          : undefined,
    });
    await c.getFile(FILE);
    const r = await c.updateFile({
      ...args,
      changes: [],
      commits: [{ changes: [rename('A')] }, { changes: [mov] }, { changes: [rename('B')] }],
    });
    const ids = server.calls[0]!.params.commits.map((x) => x.commitId);
    expect(r).toMatchObject({
      revn: 1,
      saved: true,
      acceptedCommitIds: [ids[0]],
      rejected: {
        commitIds: ids.slice(1),
        failedCommitId: ids[1],
        error: { code: 'invalid-move' },
      },
    });
  });

  it('says which revisions others saved that the answer does not list', async () => {
    const { c } = v221({ revn: 6 });
    await c.getFile(FILE);
    const r = await c.updateFile({ ...args, revn: 4, changes: [rename('A')] });
    expect(r).toMatchObject({ revn: 7, previousRevn: 6, unlisted: [5, 6], lagged: [] });
  });

  it('reports a repair as a change of another session in the same revision', async () => {
    const { c } = v221({ revn: 2, repair: [rename('fixed')] });
    await c.getFile(FILE);
    const r = await c.updateFile({ ...args, revn: 2, changes: [rename('A')] });
    expect(r).toMatchObject({
      revn: 3,
      repaired: true,
      lagged: [{ revn: 3, sessionId: REPAIR_SESSION_ID, changes: [rename('fixed')] }],
    });
  });

  it('keeps the conflict errors', async () => {
    const { c } = v221({ revn: 2, vern: 1 });
    await c.getFile(FILE);
    await expect(c.updateFile({ ...args, changes: [rename('A')] })).rejects.toMatchObject({
      code: 'vern-conflict',
      status: 409,
    });
    await expect(
      c.updateFile({ ...args, revn: 9, vern: 1, changes: [rename('A')] }),
    ).rejects.toMatchObject({ code: 'revn-conflict', status: 400 });
  });
});

describe('an instance that changes version while in use', () => {
  it('upgraded after the file was read: nothing is saved until it is read again', async () => {
    const { c, state, methods } = v221({ migrations: ['0044-x'] });
    await c.getFile(FILE);
    for (let i = 0; i < 2; i++) {
      await expect(c.updateFile({ ...args, changes: [rename('A')] })).rejects.toThrow(
        PenpotUpgradedError,
      );
    }
    expect(methods()).toEqual(['update-file']);
    state.migrations = ['0044-x', '0045-convert-component-overrides'];
    await c.getFile(FILE);
    await expect(c.updateFile({ ...args, changes: [rename('A')] })).resolves.toMatchObject({
      saved: true,
    });
  });

  it('rolled back: a converted file is saved with update-file', async () => {
    const { c, server } = v221();
    await c.getFile(FILE);
    const seen: string[] = [];
    server.handle = (method) => {
      seen.push(method);
      return method === 'update-file'
        ? new Response(JSON.stringify({ revn: 0, lagged: [] }), {
            headers: { 'content-type': 'application/json' },
          })
        : new Response('', { status: 404 });
    };
    await c.updateFile({ ...args, changes: [rename('A')] });
    await c.updateFile({ ...args, revn: 1, changes: [rename('B')] });
    expect(seen).toEqual(['update-file-v2', 'update-file', 'update-file']);
  });

  it.each([
    [
      'asks for a later command',
      (method: string) => ({ code: `update-file-v${method === 'update-file' ? 2 : 3}-required` }),
    ],
    [
      'has no command we know',
      (method: string) => (method === 'update-file' ? { code: 'update-file-v2-required' } : {}),
    ],
    [
      'wants another envelope',
      (method: string) => ({
        code: method === 'update-file' ? 'update-file-v2-required' : 'params-validation',
      }),
    ],
  ])('too new, %s: says penpot-tools needs an update', async (_name, answer) => {
    const { c, server } = v221();
    server.handle = (method) => {
      const body = answer(method);
      return new Response(JSON.stringify({ type: 'validation', ...body }), {
        status: body.code ? 400 : 404,
        headers: { 'content-type': 'application/json' },
      });
    };
    const err = await c
      .updateFile({ ...args, changes: [rename('A')] })
      .catch((e: unknown) => e as Error);
    expect(err).toBeInstanceOf(PenpotTooNewError);
    expect((err as Error).message).toMatch(/^nothing was saved: .*penpot-tools needs an update/);
  });
});

it.each([
  ['commits', true],
  ['tags', true],
  ['base-revn', true],
  [undefined, true],
  ['fill-color', false],
  ['frame-id', false],
  ['changes', false],
])('params-validation on %s: too new is %s', async (name, tooNew) => {
  const { c, server } = v221();
  const hint = `invalid params for update-file-v2${name ? ` (${name})` : ''}`;
  server.handle = (method) =>
    new Response(
      JSON.stringify({
        type: 'validation',
        ...(method === 'update-file'
          ? { code: 'update-file-v2-required' }
          : { code: 'params-validation', hint }),
      }),
      { status: 400, headers: { 'content-type': 'application/json' } },
    );
  const err = (await c
    .updateFile({ ...args, changes: [rename('A')] })
    .catch((e: unknown) => e)) as Error;
  expect(err instanceof PenpotTooNewError).toBe(tooNew);
  expect(err.message).toContain(hint);
});

it('rawSave (live checks without the client) saves on 2.21, and throws a rejection', async () => {
  const save = (server: FakeSaveV2) =>
    rawSave(
      async (method, body) => {
        const res = server.handle(method, stringify(body));
        if (!res.ok) throw new Error(`${method} ${res.status}: ${await res.text()}`);
        return (await res.json()) as { revn: number; rejected?: unknown };
      },
      {
        id: uuid(FILE),
        sessionId: uuid(SESSION),
        revn: 0,
        vern: 0,
        changes: [{ type: kw('del-page'), id: uuid(PAGE) }],
      },
      uuid,
    );
  const server = new FakeSaveV2();
  await save(server);
  expect(server.revn).toBe(1);
  await expect(
    save(new FakeSaveV2({ reject: () => ({ type: 'validation', code: 'x' }) })),
  ).rejects.toThrow(/rejected.*"x"/);
});
