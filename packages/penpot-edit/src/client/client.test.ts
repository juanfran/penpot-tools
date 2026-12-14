import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  InvalidChangesError,
  JSON_COMPAT,
  parse,
  ROOT_ID,
  type Change,
} from '@penpot-tools/penpot-model';
import type { Uuid } from '@penpot-tools/converter/types';
import { group, rect } from '../testing/fixtures.ts';
import { PenpotClient, REPAIR_SESSION_ID } from './client.ts';
import { PenpotApiError, PenpotUndecodedDataError } from './errors.ts';
import { featuresFromError, KNOWN_FEATURES } from './features.ts';
import { sniffImageType } from './media.ts';

const FILE = '08e7d139-0000-4000-8000-000000000001' as Uuid;
const PROJECT = '08e7d139-0000-4000-8000-000000000002' as Uuid;
const PAGE = '08e7d139-0000-4000-8000-000000000003' as Uuid;
const SHAPE = '08e7d139-0000-4000-8000-000000000004' as Uuid;

interface Call {
  method: string;
  headers: Headers;
  body: unknown;
  raw: BodyInit | null | undefined;
}

type Reply = {
  status?: number;
  body?: unknown;
  transit?: string;
  headers?: Record<string, string>;
};

/** Fake fetch: `routes[method]` returns replies in order (last one repeats). */
function fakeFetch(routes: Record<string, Reply[] | ((call: Call) => Reply)>) {
  const calls: Call[] = [];
  const seen: Record<string, number> = {};
  const impl = (async (url: string | URL, init?: RequestInit) => {
    const method = String(url).split('/api/rpc/command/')[1]!;
    const headers = new Headers(init?.headers);
    const raw = init?.body;
    let body: unknown = raw;
    // Transit bodies are decoded JSON-style, so assertions read the same for both wires.
    if (typeof raw === 'string')
      body = headers.get('content-type')?.includes('transit')
        ? parse(raw, JSON_COMPAT)
        : JSON.parse(raw);
    const call = { method, headers, body, raw };
    calls.push(call);
    const route = routes[method];
    if (!route)
      return new Response(JSON.stringify({ type: 'not-found', code: 'no-route' }), { status: 404 });
    let reply: Reply;
    if (typeof route === 'function') reply = route(call);
    else {
      const i = seen[method] ?? 0;
      seen[method] = i + 1;
      reply = route[Math.min(i, route.length - 1)]!;
    }
    const isTransit = reply.transit !== undefined;
    return new Response(
      reply.status === 304 ? null : isTransit ? reply.transit! : JSON.stringify(reply.body ?? null),
      {
        status: reply.status ?? 200,
        headers: {
          'content-type': isTransit ? 'application/transit+json' : 'application/json',
          ...reply.headers,
        },
      },
    );
  }) as typeof fetch;
  return { impl, calls };
}

function client(routes: Parameters<typeof fakeFetch>[0], warnings: string[] = []) {
  const f = fakeFetch(routes);
  const c = new PenpotClient({
    baseUrl: 'http://penpot.test/',
    token: 'secret',
    fetch: f.impl,
    onWarning: (m) => warnings.push(m),
  });
  return { c, calls: f.calls };
}

/** Minimal Transit get-file answer, in the verbose form Penpot sends. */
function transitFile(revn = 3) {
  return JSON.stringify({
    '~:id': `~u${FILE}`,
    '~:name': 'Demo',
    '~:revn': revn,
    '~:vern': 0,
    '~:project-id': `~u${PROJECT}`,
    '~:team-id': '~u08e7d139-0000-4000-8000-0000000000ff',
    '~:features': { '~#set': ['components/v2', 'fdata/objects-map'] },
    '~:data': {
      '~:pages': [`~u${PAGE}`],
      '~:pages-index': {
        [`~u${PAGE}`]: { '~:id': `~u${PAGE}`, '~:name': 'Page 1', '~:objects': {} },
      },
      '~:tokens-lib': {
        '~#penpot/tokens-lib': {
          '~:sets': {
            '~#ordered-map': [
              [
                'S-Core',
                {
                  '~#penpot/token-set': {
                    '~:id': '~u11111111-0000-4000-8000-000000000001',
                    '~:name': 'Core',
                    '~:description': '',
                    '~:tokens': {
                      '~#ordered-map': [
                        [
                          'radius.m',
                          {
                            '~#penpot/token': {
                              '~:id': '~u11111111-0000-4000-8000-000000000002',
                              '~:name': 'radius.m',
                              '~:type': '~:border-radius',
                              '~:value': '8',
                            },
                          },
                        ],
                      ],
                    },
                  },
                },
              ],
            ],
          },
          '~:themes': {
            '~#ordered-map': [
              [
                'Mode',
                {
                  '~#ordered-map': [
                    [
                      'Dark',
                      {
                        '~#penpot/token-theme': {
                          '~:id': '~u11111111-0000-4000-8000-000000000003',
                          '~:name': 'Dark',
                          '~:group': 'Mode',
                          '~:is-source': false,
                          '~:external-id': 'ext-1',
                          '~:sets': { '~#set': ['Core'] },
                        },
                      },
                    ],
                  ],
                },
              ],
            ],
          },
          '~:active-themes': { '~#set': ['Mode/Dark'] },
        },
      },
      '~:tokens-status': {
        '~#penpot/tokens-status': {
          '~:active-theme-ids': { '~#set': ['~u11111111-0000-4000-8000-000000000003'] },
          '~:active-set-ids': { '~#set': [] },
        },
      },
    },
  });
}

const rectChange = (): Change =>
  ({
    type: 'mod-obj',
    id: SHAPE,
    pageId: PAGE,
    operations: [{ type: 'set', attr: 'r1', val: 4 }],
  }) as Change;

describe('PenpotClient: requests', () => {
  it('sends auth, x-client and JSON on every call', async () => {
    const { c, calls } = client({ 'get-font-variants': [{ body: [] }] });
    await c.getFontVariants('t' as Uuid);
    expect(calls[0]!.method).toBe('get-font-variants');
    expect(calls[0]!.headers.get('authorization')).toBe('Token secret');
    expect(calls[0]!.headers.get('x-client')).toBe('penpot-tools/0.1.0');
    expect(calls[0]!.headers.get('content-type')).toBe('application/json');
    expect(calls[0]!.body).toEqual({ teamId: 't' });
  });

  it('turns error bodies into PenpotApiError (JSON and Transit)', async () => {
    const { c } = client({
      'rename-file': [
        { status: 404, body: { type: 'not-found', code: 'object-not-found', hint: 'not found' } },
      ],
      'delete-file': [
        {
          status: 400,
          transit: JSON.stringify({ '~:type': '~:validation', '~:code': '~:params-validation' }),
        },
      ],
    });
    const e1 = await c.renameFile(FILE, 'x').catch((e: unknown) => e);
    expect(e1).toBeInstanceOf(PenpotApiError);
    expect(e1).toMatchObject({
      status: 404,
      type: 'not-found',
      code: 'object-not-found',
      method: 'rename-file',
    });
    expect((e1 as Error).message).toContain(
      'Penpot rename-file failed (404 not-found/object-not-found): not found',
    );
    const e2 = await c.deleteFile(FILE).catch((e: unknown) => e);
    expect(e2).toMatchObject({ status: 400, type: 'validation', code: 'params-validation' });
  });

  it('can send and receive Transit through rpc()', async () => {
    const { c, calls } = client({
      'get-file-info': [{ transit: JSON.stringify({ '~:id': `~u${FILE}` }) }],
    });
    const out = await c.rpc('get-file-info', { id: FILE }, { transit: true });
    expect(calls[0]!.headers.get('content-type')).toBe('application/transit+json');
    expect(calls[0]!.raw).toBe(`["^ ","~:id","${FILE}"]`);
    expect(out).toEqual({ id: FILE });
  });
});

describe('PenpotClient.getFile: storage encodings (fdata/objects-map, pointer-map)', () => {
  const fixture = (name: string) =>
    readFileSync(
      new URL(`../../../penpot-model/src/__fixtures__/${name}`, import.meta.url),
      'utf8',
    );

  it('reads a file stored with fdata/objects-map as plain objects (Penpot ≥ 2.20 sends it)', async () => {
    const raw = fixture('get-file.objects-map.transit.json');
    const json = JSON.parse(fixture('get-file.objects-map.json')) as { data: unknown };
    const { c } = client({ 'get-file': [{ transit: raw }] });
    const f = await c.getFile('bbbbbbbb-0000-4000-8000-000000000002' as Uuid);
    expect(f.data).toEqual(json.data);
    const page = Object.values(f.data.pagesIndex)[0]!;
    expect(Object.keys(page.objects)).toHaveLength(5);
  });

  it('refuses a page left as an unresolved pointer instead of reading it as empty', async () => {
    const raw = JSON.parse(transitFile()) as Record<string, any>;
    raw['~:data']['~:pages-index'][`~u${PAGE}`] = {
      '~#penpot/pointer': [`~u${SHAPE}`, { '~:created-at': '~m1' }],
    };
    const { c } = client({ 'get-file': [{ transit: JSON.stringify(raw) }] });
    const err = await c.getFile(FILE).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PenpotUndecodedDataError);
    expect(err).toMatchObject({ path: `pagesIndex.${PAGE}`, tag: 'penpot/pointer' });
  });

  it('refuses objects or shapes left in an unknown encoding', async () => {
    const raw = JSON.parse(transitFile()) as Record<string, any>;
    const page = raw['~:data']['~:pages-index'][`~u${PAGE}`];
    page['~:objects'] = { '~#penpot/objects-map/v9': { [`~u${SHAPE}`]: 'x' } };
    const { c } = client({ 'get-file': [{ transit: JSON.stringify(raw) }] });
    await expect(c.getFile(FILE)).rejects.toThrow(
      /objects arrived as Transit tag 'penpot\/objects-map\/v9'/,
    );

    page['~:objects'] = { [`~u${SHAPE}`]: { '~#shape/v2': {} } };
    const { c: c2 } = client({ 'get-file': [{ transit: JSON.stringify(raw) }] });
    await expect(c2.getFile(FILE)).rejects.toMatchObject({
      path: `pagesIndex.${PAGE}.objects.${SHAPE}`,
      tag: 'shape/v2',
    });
  });
});

describe('PenpotClient.getFile', () => {
  it('reads Transit once and returns JSON-shaped data + tokens with ids', async () => {
    const { c, calls } = client({
      'get-file': [{ transit: transitFile(), headers: { etag: 'W/"e1"' } }],
    });
    const f = await c.getFile(FILE);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.headers.get('accept')).toBe('application/transit+json');
    const declared = (calls[0]!.body as { features: string[] }).features;
    expect(declared).toEqual([...KNOWN_FEATURES]);
    expect(declared).not.toContain('fdata/objects-map');
    expect(f).toMatchObject({ id: FILE, name: 'Demo', revn: 3, vern: 0, projectId: PROJECT });
    expect(Object.keys(f.data.pagesIndex)).toEqual([PAGE]);
    expect(f.tokens).toEqual({
      sets: [
        {
          id: '11111111-0000-4000-8000-000000000001',
          name: 'Core',
          description: '',
          tokens: [
            {
              id: '11111111-0000-4000-8000-000000000002',
              name: 'radius.m',
              type: 'border-radius',
              value: '8',
            },
          ],
        },
      ],
      themes: [
        {
          id: '11111111-0000-4000-8000-000000000003',
          name: 'Dark',
          group: 'Mode',
          isSource: false,
          externalId: 'ext-1',
          sets: ['Core'],
        },
      ],
      activeThemes: ['Mode/Dark'],
    });
    expect((f.data as unknown as Record<string, unknown>)['tokensLib']).toBeUndefined();
    expect((f.data as unknown as Record<string, unknown>)['tokensStatus']).toEqual({
      activeThemeIds: ['11111111-0000-4000-8000-000000000003'],
      activeSetIds: [],
    });
    expect(c.fileFeatures(FILE)).toEqual(['components/v2', 'fdata/objects-map']);
    expect(c.lastEtag(FILE)).toBe('W/"e1"');
  });

  it('adds the DTCG export on demand', async () => {
    const { c } = client({
      'get-file': [{ transit: transitFile() }],
      'get-file-tokens': [{ body: { Core: {} } }],
    });
    const f = await c.getFile(FILE, { dtcg: true });
    expect((f.data as unknown as Record<string, unknown>)['tokensLib']).toEqual({ Core: {} });
  });

  it('builds the DTCG export itself when the backend has no get-file-tokens (< 2.20)', async () => {
    const { c, calls } = client({
      'get-file': [{ transit: transitFile() }],
      // Unknown command: 404 without a code.
      'get-file-tokens': [{ status: 404, body: { type: 'not-found' } }],
    });
    const f = await c.getFile(FILE, { dtcg: true });
    expect((f.data as unknown as Record<string, unknown>)['tokensLib']).toEqual({
      Core: { radius: { m: { $value: '8', $type: 'borderRadius', $description: '' } } },
      $themes: [
        {
          name: 'Dark',
          selectedTokenSets: { Core: 'enabled' },
          id: 'ext-1',
          group: 'Mode',
          description: '',
          isSource: false,
        },
      ],
      $metadata: { tokenSetOrder: ['Core'], activeThemes: ['Mode/Dark'], activeSets: [] },
    });
    // Learned: the next export does not ask again.
    await c.getFile(FILE, { dtcg: true });
    expect(calls.filter((x) => x.method === 'get-file-tokens')).toHaveLength(1);
  });

  it('keeps a missing file a missing file for get-file-tokens', async () => {
    const { c } = client({
      'get-file-tokens': [{ status: 404, body: { type: 'not-found', code: 'object-not-found' } }],
    });
    await expect(c.getFileTokensDtcg(FILE)).rejects.toMatchObject({ code: 'object-not-found' });
  });

  it('negotiates features from feature-not-supported and reuses them for writes', async () => {
    const warnings: string[] = [];
    const notSupported = {
      status: 400,
      body: {
        type: 'restriction',
        code: 'feature-not-supported',
        feature: 'render-wasm/v2',
        hint: "client declares no support for 'render-wasm/v2,fancy/v1' features",
      },
    };
    const { c, calls } = client(
      {
        'get-file': [notSupported, { transit: transitFile() }],
        'update-file': [{ body: { revn: 3, lagged: [] } }],
      },
      warnings,
    );
    const f = await c.getFile(FILE);
    const second = (calls[1]!.body as { features: string[] }).features;
    expect(second).toEqual([...KNOWN_FEATURES, 'render-wasm/v2', 'fancy/v1']);
    expect(f.features).toEqual(second);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatch(/uses feature "render-wasm\/v2"/);
    await c.updateFile({ fileId: FILE, revn: 3, vern: 0, features: [], changes: [rectChange()] });
    expect((calls[2]!.body as { features: string[] }).features).toEqual(second);
  });

  it('lists the unknown features of a file and of its team', async () => {
    const OTHER = '08e7d139-0000-4000-8000-000000000009' as Uuid;
    /** transitFile with another id and stored features. */
    const variant = (id: Uuid, features: string[]) => {
      const raw = JSON.parse(transitFile()) as Record<string, unknown>;
      raw['~:id'] = `~u${id}`;
      raw['~:features'] = { '~#set': features };
      return JSON.stringify(raw);
    };
    const warnings: string[] = [];
    const kinds: unknown[] = [];
    const f = fakeFetch({
      'get-file': (call) => {
        const { id, features } = call.body as { id: string; features: string[] };
        if (id === FILE && !features.includes('shapes/v9'))
          return {
            status: 400,
            body: { type: 'restriction', code: 'feature-not-supported', feature: 'shapes/v9' },
          };
        return {
          transit:
            id === FILE
              ? variant(FILE, ['components/v2', 'text-editor/v2'])
              : variant(OTHER, ['components/v2', 'fdata/pointer-map', 'grids/v3']),
        };
      },
    });
    const c = new PenpotClient({
      baseUrl: 'http://penpot.test/',
      token: 'secret',
      fetch: f.impl,
      onWarning: (m, w) => {
        warnings.push(m);
        kinds.push(w);
      },
    });
    expect(c.unknownFeatures(FILE)).toEqual([]);
    await c.getFile(FILE);
    // demanded by the backend; text-editor/v2 is frontend-only (data-neutral)
    expect(c.unknownFeatures(FILE)).toEqual(['shapes/v9']);
    expect(kinds).toEqual([{ kind: 'unknown-feature', fileId: FILE, feature: 'shapes/v9' }]);
    // Same team: declared from the start (no warning), still reported for it.
    await c.getFile(OTHER);
    expect(warnings).toHaveLength(1);
    expect(c.unknownFeatures(OTHER)).toEqual(['grids/v3', 'shapes/v9']);
  });

  it('gives up when the error names nothing new', async () => {
    const err = {
      status: 400,
      body: { type: 'restriction', code: 'feature-not-supported', feature: 'components/v2' },
    };
    const { c, calls } = client({ 'get-file': [err] });
    await expect(c.getFile(FILE)).rejects.toMatchObject({ code: 'feature-not-supported' });
    expect(calls).toHaveLength(1);
  });

  it('getFileIfChanged sends the ETag and returns null on 304', async () => {
    const { c, calls } = client({
      'get-file': [{ transit: transitFile(), headers: { etag: 'W/"e1"' } }, { status: 304 }],
    });
    await c.getFile(FILE);
    expect(await c.getFileIfChanged(FILE)).toBeNull();
    expect(calls[1]!.headers.get('if-none-match')).toBe('W/"e1"');
  });
});

describe('PenpotClient.getRevision', () => {
  it('uses get-project-files once the project is known', async () => {
    const { c, calls } = client({
      'get-file': [{ transit: transitFile(3) }],
      'get-project-files': [
        { body: [{ id: FILE, name: 'Demo', revn: 9, vern: 1, projectId: PROJECT }] },
      ],
    });
    await c.getFile(FILE);
    expect(await c.getRevision(FILE)).toEqual({ revn: 9, vern: 1 });
    expect(calls.map((x) => x.method)).toEqual(['get-file', 'get-project-files']);
    expect(calls[1]!.body).toEqual({ projectId: PROJECT });
  });

  it('falls back to a conditional get-file, then a full one', async () => {
    const { c, calls } = client({ 'get-file': [{ transit: transitFile(4) }] });
    expect(await c.getRevision(FILE)).toEqual({ revn: 4, vern: 0 });
    expect(calls.map((x) => x.method)).toEqual(['get-file']);
  });
});

describe('PenpotClient.updateFile', () => {
  it('tracks type changes and deletes it saved: later writes validate against the new types', async () => {
    const { c } = client({
      'get-file': [{ transit: transitFile(3) }],
      'update-file': [{ body: { revn: 3, lagged: [] } }],
    });
    await c.getFile(FILE);
    const g = group({ id: SHAPE, name: 'G' });
    const r = rect({ name: 'R', parentId: SHAPE });
    const send = (changes: unknown[]) =>
      c.updateFile({ fileId: FILE, revn: 3, vern: 0, features: [], changes: changes as Change[] });
    const mod = (id: string, ops: Array<[string, unknown]>) => ({
      type: 'mod-obj',
      id,
      pageId: PAGE,
      operations: ops.map(([attr, val]) => ({ type: 'set', attr, val })),
    });
    const add = (o: Record<string, unknown>) => ({
      type: 'add-obj',
      id: o['id'],
      pageId: PAGE,
      parentId: o['parentId'],
      frameId: o['frameId'],
      obj: o,
    });
    const d = 'M0,0L10,0L10,10Z';
    await send([add({ ...g, shapes: [] }), add(r as unknown as Record<string, unknown>)]);
    // group → bool (boolean), then flatten, then the undo of both: one session, no re-read
    await send([
      mod(SHAPE, [
        ['type', 'bool'],
        ['boolType', 'union'],
        ['content', d],
      ]),
    ]);
    await send([
      mod(SHAPE, [
        ['type', 'path'],
        ['boolType', null],
        ['content', d],
      ]),
    ]);
    await send([
      mod(SHAPE, [
        ['type', 'bool'],
        ['boolType', 'union'],
        ['content', d],
      ]),
    ]);
    await send([
      mod(SHAPE, [
        ['type', 'group'],
        ['boolType', null],
        ['content', null],
      ]),
    ]);
    await expect(send([mod(SHAPE, [['content', d]])])).rejects.toThrow(/content/);
    await send([
      mod(r.id, [
        ['type', 'path'],
        ['content', d],
        ['x', null],
      ]),
    ]);
    await send([
      mod(r.id, [
        ['type', 'rect'],
        ['content', null],
        ['x', 0],
      ]),
    ]);
    // deleted: its type is forgotten (an unknown shape's type cannot change)
    await send([{ type: 'del-obj', id: r.id, pageId: PAGE }]);
    await expect(send([mod(r.id, [['type', 'path']])])).rejects.toThrow(/type cannot be changed/);
    // a deleted page takes its shapes' types with it
    await send([
      mod(SHAPE, [
        ['type', 'bool'],
        ['boolType', 'union'],
        ['content', d],
      ]),
    ]);
    await send([{ type: 'del-page', id: PAGE }]);
    await expect(send([mod(SHAPE, [['type', 'group']])])).rejects.toThrow(/type cannot be changed/);
  });

  it('validates before sending', async () => {
    const { c, calls } = client({});
    const bad = {
      type: 'mod-obj',
      id: SHAPE,
      pageId: PAGE,
      operations: [{ type: 'set', attr: 'layoutFlexDir', val: 'rows' }],
    };
    await expect(
      c.updateFile({ fileId: FILE, revn: 0, vern: 0, features: [], changes: [bad as Change] }),
    ).rejects.toThrow(InvalidChangesError);
    await expect(
      c.updateFile({ fileId: FILE, revn: 0, vern: 0, features: [], changes: [bad as Change] }),
    ).rejects.toThrow(
      /change #0 \(mod-obj [^)]+\): attr layoutFlexDir: expected one of row\|row-reverse/,
    );
    expect(calls).toHaveLength(0);
  });

  it('computes the new revn and separates lagged changes of other sessions', async () => {
    const other = {
      id: 'a',
      revn: 6,
      fileId: FILE,
      sessionId: 'someone-else',
      changes: [rectChange()],
    };
    const { c, calls } = client({
      'update-file': ({ body }) => ({
        body: {
          revn: 6,
          lagged: [
            other,
            {
              id: 'b',
              revn: 7,
              fileId: FILE,
              sessionId: (body as { sessionId: string }).sessionId,
              changes: [],
            },
          ],
        },
      }),
    });
    const r = await c.updateFile({
      fileId: FILE,
      revn: 5,
      vern: 0,
      features: ['components/v2'],
      changes: [rectChange()],
    });
    expect(r).toMatchObject({
      revn: 7,
      previousRevn: 6,
      saved: true,
      repaired: false,
      lagged: [other],
    });
    expect(r.allLagged).toHaveLength(2);
    const sent = calls[0]!.body as Record<string, unknown>;
    expect(sent).toMatchObject({
      id: FILE,
      revn: 5,
      vern: 0,
      features: ['components/v2'],
      changes: [rectChange()],
    });
    expect(typeof sent['sessionId']).toBe('string');
  });

  it('flags Penpot auto-repairs', async () => {
    const repair = { id: 'r', revn: 4, fileId: FILE, sessionId: REPAIR_SESSION_ID, changes: [] };
    const { c } = client({ 'update-file': [{ body: { revn: 3, lagged: [repair] } }] });
    const r = await c.updateFile({
      fileId: FILE,
      revn: 3,
      vern: 0,
      features: [],
      changes: [rectChange()],
      sessionId: 's',
    });
    expect(r).toMatchObject({ repaired: true, revn: 4, lagged: [repair] });
  });

  it('sends commits as changes-with-metadata and reports the rejected suffix', async () => {
    const { c, calls } = client({
      'update-file': ({ body }) => {
        const ids = (
          body as { changesWithMetadata: Array<{ commitId: string }> }
        ).changesWithMetadata.map((x) => x.commitId);
        return {
          body: {
            revn: 2,
            lagged: [{ id: 'x', revn: 3, fileId: FILE, sessionId: 's', changes: [] }],
            rejected: {
              commitIds: ids.slice(1),
              failedCommitId: ids[1],
              error: { type: 'validation', code: 'referential-integrity', hint: 'bad parent' },
            },
          },
        };
      },
    });
    const r = await c.updateFile({
      fileId: FILE,
      revn: 2,
      vern: 0,
      features: [],
      changes: [],
      sessionId: 's',
      commits: [
        { changes: [rectChange()], commitId: 'c1' as Uuid },
        { changes: [rectChange()] },
        { changes: [rectChange()] },
      ],
    });
    const sent = calls[0]!.body as {
      changesWithMetadata: Array<{ commitId: string }>;
      changes?: unknown;
    };
    expect(sent.changes).toBeUndefined();
    expect(sent.changesWithMetadata[0]!.commitId).toBe('c1');
    expect(r.acceptedCommitIds).toEqual(['c1']);
    expect(r.saved).toBe(true);
    expect(r.revn).toBe(3);
    expect(r.rejected).toMatchObject({
      failedCommitId: sent.changesWithMetadata[1]!.commitId,
      error: { code: 'referential-integrity' },
    });
  });

  it('reports nothing saved when the first commit is rejected', async () => {
    const { c } = client({
      'update-file': ({ body }) => {
        const ids = (
          body as { changesWithMetadata: Array<{ commitId: string }> }
        ).changesWithMetadata.map((x) => x.commitId);
        return {
          body: {
            revn: 2,
            lagged: [],
            rejected: { commitIds: ids, failedCommitId: ids[0], error: { type: 'validation' } },
          },
        };
      },
    });
    const r = await c.updateFile({
      fileId: FILE,
      revn: 2,
      vern: 0,
      features: [],
      changes: [],
      commits: [{ changes: [rectChange()] }],
    });
    expect(r).toMatchObject({ saved: false, revn: 2, acceptedCommitIds: [] });
  });

  it('emulates the prefix save on a backend without partial saves (< 2.20)', async () => {
    const warnings: string[] = [];
    const sent: string[][] = [];
    let stored = 2;
    const { c, calls } = client(
      {
        'update-file': ({ body }) => {
          const b = body as {
            id: string;
            revn: number;
            changesWithMetadata?: Array<{ commitId: string; changes: Change[] }>;
          };
          // The probe: a random file with a malformed commit-id.
          if (b.id !== FILE)
            return { status: 404, body: { type: 'not-found', code: 'object-not-found' } };
          const ids = b.changesWithMetadata!.map((x) => x.commitId);
          sent.push(ids);
          if (ids.includes('bad'))
            return {
              status: 400,
              body: {
                type: 'validation',
                code: 'referential-integrity',
                hint: 'bad parent',
                details: [1],
              },
            };
          stored++;
          return {
            body: {
              revn: stored - 1,
              lagged: [
                { id: `row-${stored}`, revn: stored, fileId: FILE, sessionId: 's', changes: [] },
              ],
            },
          };
        },
      },
      warnings,
    );
    const r = await c.updateFile({
      fileId: FILE,
      revn: 2,
      vern: 0,
      features: [],
      changes: [],
      sessionId: 's',
      commits: [
        { changes: [rectChange()], commitId: 'c1' as Uuid },
        { changes: [rectChange()], commitId: 'c2' as Uuid },
        { changes: [rectChange()], commitId: 'bad' as Uuid },
        { changes: [rectChange()], commitId: 'c4' as Uuid },
      ],
    });
    // atomic try, probe (not recorded in `sent`), then c1, c2, bad.
    expect(sent).toEqual([['c1', 'c2', 'bad', 'c4'], ['c1'], ['c2'], ['bad']]);
    expect(calls.filter((x) => x.method === 'update-file')).toHaveLength(5);
    expect(r).toMatchObject({
      saved: true,
      emulatedCommits: true,
      previousRevn: 2,
      revn: 4,
      acceptedCommitIds: ['c1', 'c2'],
      rejected: {
        commitIds: ['bad', 'c4'],
        failedCommitId: 'bad',
        error: {
          type: 'validation',
          code: 'referential-integrity',
          hint: 'bad parent',
          details: [1],
        },
      },
    });
    expect(r.lagged).toEqual([]);
    expect(warnings.join('\n')).toMatch(/no partial saves/);

    // Probed once: a second failing save goes straight to one-by-one.
    sent.length = 0;
    const r2 = await c.updateFile({
      fileId: FILE,
      revn: 4,
      vern: 0,
      features: [],
      changes: [],
      sessionId: 's',
      commits: [{ changes: [rectChange()], commitId: 'bad' as Uuid }],
    });
    expect(sent).toEqual([['bad']]);
    expect(r2).toMatchObject({
      saved: false,
      revn: 4,
      acceptedCommitIds: [],
      emulatedCommits: true,
    });
  });

  it('rethrows a failing multi-commit save when the backend has partial saves', async () => {
    const { c } = client({
      'update-file': ({ body }) =>
        (body as { id: string }).id !== FILE
          ? { status: 400, body: { type: 'validation', code: 'params-validation' } }
          : { status: 500, body: { type: 'internal', code: 'boom' } },
    });
    await expect(
      c.updateFile({
        fileId: FILE,
        revn: 2,
        vern: 0,
        features: [],
        changes: [],
        commits: [{ changes: [rectChange()] }, { changes: [rectChange()] }],
      }),
    ).rejects.toMatchObject({ status: 500, code: 'boom' });
  });

  it('never emulates around conflicts', async () => {
    const { c, calls } = client({
      'update-file': [{ status: 400, body: { type: 'validation', code: 'revn-conflict' } }],
    });
    await expect(
      c.updateFile({
        fileId: FILE,
        revn: 9,
        vern: 0,
        features: [],
        changes: [],
        commits: [{ changes: [rectChange()] }, { changes: [rectChange()] }],
      }),
    ).rejects.toMatchObject({ code: 'revn-conflict' });
    expect(calls).toHaveLength(1);
  });

  it('surfaces revn/vern conflicts as typed errors', async () => {
    const { c } = client({
      'update-file': [
        {
          status: 400,
          body: {
            type: 'validation',
            code: 'revn-conflict',
            hint: 'The incoming revision number is greater that stored version.',
          },
        },
        {
          status: 409,
          body: {
            type: 'validation',
            code: 'vern-conflict',
            hint: 'A different version has been restored for the file.',
          },
        },
      ],
    });
    const args = { fileId: FILE, revn: 99, vern: 0, features: [], changes: [rectChange()] };
    await expect(c.updateFile(args)).rejects.toMatchObject({ status: 400, code: 'revn-conflict' });
    await expect(c.updateFile(args)).rejects.toMatchObject({ status: 409, code: 'vern-conflict' });
  });
});

describe('PenpotClient.updateFile wire', () => {
  const movAndSet: Change[] = [
    { type: 'mov-objects', pageId: PAGE, parentId: ROOT_ID, shapes: [SHAPE], index: 0 },
    {
      type: 'mod-obj',
      id: SHAPE,
      pageId: PAGE,
      operations: [{ type: 'set', attr: 'appliedTokens', val: { r1: 'radius.m' } }],
    },
  ];

  it('sends typed Transit by default', async () => {
    const { c, calls } = client({ 'update-file': [{ body: { revn: 0, lagged: [] } }] });
    await c.updateFile({ fileId: FILE, revn: 0, vern: 0, features: [], changes: movAndSet });
    const call = calls[0]!;
    expect(call.headers.get('content-type')).toBe('application/transit+json');
    expect(call.headers.get('accept')).toBe('application/json');
    const raw = call.raw as string;
    expect(raw).toContain(`"~u${SHAPE}"`);
    expect(raw).toContain('"~:mov-objects"');
    expect(raw).toContain('"~:applied-tokens"');
    // Decoded back JSON-style: `attr` is a keyword value, so it stays kebab.
    expect(call.body).toMatchObject({
      id: FILE,
      revn: 0,
      changes: [
        movAndSet[0],
        {
          ...movAndSet[1],
          operations: [{ type: 'set', attr: 'applied-tokens', val: { r1: 'radius.m' } }],
        },
      ],
    });
  });

  it('keeps a JSON fallback (attrs kebab-cased), per client or per call', async () => {
    const f = fakeFetch({ 'update-file': [{ body: { revn: 0, lagged: [] } }] });
    const c = new PenpotClient({
      baseUrl: 'http://penpot.test',
      token: 't',
      fetch: f.impl,
      wire: 'json',
    });
    await c.updateFile({ fileId: FILE, revn: 0, vern: 0, features: [], changes: movAndSet });
    expect(f.calls[0]!.headers.get('content-type')).toBe('application/json');
    const sent = f.calls[0]!.body as { changes: Array<{ operations?: Array<{ attr: string }> }> };
    expect(sent.changes[1]!.operations![0]!.attr).toBe('applied-tokens');
    await c.updateFile({
      fileId: FILE,
      revn: 0,
      vern: 0,
      features: [],
      changes: movAndSet,
      wire: 'transit',
    });
    expect(f.calls[1]!.headers.get('content-type')).toBe('application/transit+json');
  });

  it('rejects skipUndelete only over JSON', async () => {
    const { c, calls } = client({ 'update-file': [{ body: { revn: 0, lagged: [] } }] });
    const del = [{ type: 'del-component', id: SHAPE, skipUndelete: true }] as Change[];
    await expect(
      c.updateFile({ fileId: FILE, revn: 0, vern: 0, features: [], changes: del, wire: 'json' }),
    ).rejects.toThrow(/skipUndelete cannot be sent over JSON/);
    await c.updateFile({ fileId: FILE, revn: 0, vern: 0, features: [], changes: del });
    expect(calls[0]!.raw).toContain('"~:skip-undelete?",true');
  });

  it('types content with the shape types of the last read', async () => {
    const pathId = '08e7d139-0000-4000-8000-0000000000aa';
    const file = JSON.parse(transitFile()) as Record<string, any>;
    file['~:data']['~:pages-index'][`~u${PAGE}`]['~:objects'] = {
      [`~u${pathId}`]: { '~:id': `~u${pathId}`, '~:type': '~:path', '~:name': 'p' },
    };
    const { c, calls } = client({
      'get-file': [{ transit: JSON.stringify(file) }],
      'update-file': [{ body: { revn: 3, lagged: [] } }],
    });
    await c.getFile(FILE);
    await c.updateFile({
      fileId: FILE,
      revn: 3,
      vern: 0,
      features: [],
      changes: [
        {
          type: 'mod-obj',
          id: pathId as Uuid,
          pageId: PAGE,
          operations: [{ type: 'set', attr: 'content', val: 'M0,0L1,1' }],
        },
      ],
    });
    expect(calls[1]!.raw).toContain('"~#penpot/path-data"');
  });
});

describe('PenpotClient: files and media', () => {
  it('creates files without declaring features', async () => {
    const { c, calls } = client({
      'create-file': [
        {
          body: {
            id: FILE,
            name: 'New',
            revn: 0,
            vern: 0,
            projectId: PROJECT,
            features: ['components/v2'],
          },
        },
      ],
      'get-project-files': [
        { body: [{ id: FILE, name: 'New', revn: 0, vern: 0, projectId: PROJECT }] },
      ],
    });
    const f = await c.createFile(PROJECT, 'New');
    expect(calls[0]!.body).toEqual({ name: 'New', projectId: PROJECT });
    expect(f).toMatchObject({ id: FILE, projectId: PROJECT, fileFeatures: ['components/v2'] });
    // Project now known: revision is one cheap call.
    expect(await c.getRevision(FILE)).toEqual({ revn: 0, vern: 0 });
  });

  it('uploads media typed by its bytes', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const { c, calls } = client({
      'upload-file-media-object': [
        { body: { id: SHAPE, name: 'a.jpg', width: 1, height: 1, mtype: 'image/png' } },
      ],
    });
    await expect(c.uploadMedia(FILE, png, 'a.png', 'image/jpeg')).rejects.toThrow(
      /declared image\/jpeg but its bytes are image\/png/,
    );
    await expect(c.uploadMedia(FILE, new TextEncoder().encode('hello'), 'a.png')).rejects.toThrow(
      /not a PNG/,
    );
    expect(calls).toHaveLength(0);
    const m = await c.uploadMedia(FILE, png, 'a.jpg');
    expect(m.mtype).toBe('image/png');
    const form = calls[0]!.raw as FormData;
    expect(form.get('file-id')).toBe(FILE);
    expect(form.get('is-local')).toBe('true');
    expect((form.get('content') as Blob).type).toBe('image/png');
    expect(calls[0]!.headers.get('content-type')).toBeNull();
  });

  it('uploads a font variant in upload sessions, then names them by type in create-font-variant', async () => {
    const SESSION = '5e551011-0000-4000-8000-000000000001';
    const { c, calls } = client({
      'create-upload-session': [{ body: { sessionId: SESSION } }],
      'upload-chunk': [{ body: { sessionId: SESSION, index: 0 } }],
      'create-font-variant': [{ body: { id: SHAPE, fontId: PAGE, fontFamily: 'Brand' } }],
    });
    const bytes = Uint8Array.from([0, 1, 0, 0, 9, 9]);
    await c.uploadFontVariant({
      teamId: PROJECT,
      fontId: PAGE,
      fontFamily: 'Brand',
      fontWeight: 700,
      fontStyle: 'italic',
      files: { 'font/ttf': bytes },
    });
    expect(calls.map((x) => x.method)).toEqual([
      'create-upload-session',
      'upload-chunk',
      'create-font-variant',
    ]);
    expect(calls[0]!.body).toEqual({ totalChunks: 1 });
    const form = calls[1]!.raw as FormData;
    expect(form.get('session-id')).toBe(SESSION);
    expect(form.get('index')).toBe('0');
    expect((form.get('content') as Blob).type).toBe('font/ttf');
    expect((form.get('content') as Blob).size).toBe(6);
    // transit: the type stays a string key (a keyword `:font/ttf` would lose its namespace)
    expect(calls[2]!.headers.get('content-type')).toContain('transit');
    expect(calls[2]!.raw).toContain('"font/ttf"');
    expect(calls[2]!.raw).not.toContain('~:font/ttf');
    expect(calls[2]!.body).toMatchObject({
      teamId: PROJECT,
      fontId: PAGE,
      fontFamily: 'Brand',
      fontWeight: 700,
      fontStyle: 'italic',
    });
  });

  it('builds getPage requests', async () => {
    const { c, calls } = client({ 'get-page': [{ body: { id: PAGE, objects: {} } }] });
    await c.getPage(FILE, PAGE, { objectId: ROOT_ID });
    expect(calls[0]!.body).toMatchObject({ fileId: FILE, pageId: PAGE, objectId: ROOT_ID });
  });
});

describe('helpers', () => {
  it('parses feature errors', () => {
    expect(
      featuresFromError({
        feature: 'a/v1',
        hint: "client declares no support for 'a/v1,b/v2' features",
      }),
    ).toEqual(['a/v1', 'b/v2']);
  });

  it('sniffs image types', () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    expect(sniffImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffImageType(enc('GIF89a....'))).toBe('image/gif');
    expect(sniffImageType(enc('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(
      sniffImageType(
        enc('﻿<?xml version="1.0"?>\n<!-- x --><svg xmlns="http://www.w3.org/2000/svg"/>'),
      ),
    ).toBe('image/svg+xml');
    expect(sniffImageType(enc('<html><svg/></html>'))).toBeUndefined();
  });
});
