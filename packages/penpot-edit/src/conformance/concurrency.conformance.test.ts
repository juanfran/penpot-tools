/**
 * Concurrent edits against a real backend:
 *
 * - one `update-file` is all or nothing: a change Penpot fails on saves none
 *   of the others of the request (why every tool call is one request);
 * - a write `basedOn` the revision the caller read is refused when another
 *   session changed an attribute it touches since, and written over changes
 *   to other attributes, whether the replica learnt them by refetching or
 *   from the `lagged` rows of our own previous write.
 *
 * Skipped unless PENPOT_CONFORMANCE=1 (`pnpm test:conformance --only concurrency`).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { PenpotClient } from '../client/client.ts';
import { executeWrite } from '../execute.ts';
import { planEdit } from '../ops/plan.ts';
import { frame, rect } from '../ops/test-helpers.ts';
import { createFileInProject } from '../pages/pages.ts';
import { ReplicaStore } from '../replica.ts';
import { conformanceEnv } from '../testing/conformance-env.ts';
import type { EditOp } from '../ops/types.ts';
import type { Shape, Uuid, WritePlan } from '../types.ts';

const CONF = conformanceEnv();
type Rec = Record<string, unknown>;

const addObj = (pageId: Uuid, s: Shape): Change => {
  const sh = structuredClone(s) as unknown as Rec;
  for (const k of Object.keys(sh)) if (sh[k] === undefined) delete sh[k];
  return {
    type: 'add-obj',
    pageId,
    id: sh['id'],
    obj: sh,
    parentId: sh['parentId'],
    frameId: sh['frameId'],
  } as unknown as Change;
};

describe.skipIf(!CONF.enabled)('concurrent edits (real backend)', () => {
  let client: PenpotClient;
  let store: ReplicaStore;
  let fileId: Uuid;
  let pageId: Uuid;
  let board: Shape;
  let a: Shape;
  let b: Shape;

  const name = async (id: Uuid) =>
    ((await client.getFile(fileId)).data.pagesIndex[pageId]!.objects[id] as unknown as Rec)['name'];
  const fillOf = async (id: Uuid) =>
    (
      ((await client.getFile(fileId)).data.pagesIndex[pageId]!.objects[id] as unknown as Rec)[
        'fills'
      ] as Array<{ fillColor: string }>
    )[0]!.fillColor;
  /** Another session (a designer in the editor) saves `changes`. */
  const otherSession = async (changes: Change[]) => {
    const rev = await client.getRevision(fileId);
    await client.updateFile({
      fileId,
      revn: rev.revn,
      vern: rev.vern,
      features: store.peek(fileId)!.features,
      sessionId: randomUUID(),
      changes,
    });
  };
  const setFill = (id: Uuid, color: string) =>
    ({
      type: 'mod-obj',
      pageId,
      id,
      operations: [{ type: 'set', attr: 'fills', val: [{ fillColor: color, fillOpacity: 1 }] }],
    }) as unknown as Change;
  const edit = async (ops: EditOp[]) => planEdit(await store.get(fileId), { pageId, ops });
  const write = (plan: WritePlan, basedOn?: number, c: PenpotClient = client) =>
    executeWrite({
      client: c,
      store,
      fileId,
      plan,
      journal: null,
      lock: false,
      ...(basedOn !== undefined ? { basedOn } : {}),
    });

  beforeAll(async () => {
    client = new PenpotClient({ baseUrl: CONF.baseUrl, token: CONF.token() });
    store = new ReplicaStore(client);
    const created = await createFileInProject(
      client,
      CONF.projectId as Uuid,
      `concurrency-conformance-${new Date().toISOString()}`,
    );
    fileId = created.id;
    pageId = (await store.get(fileId)).data.pages[0]!;
    board = frame({ name: 'Board', x: 0, y: 0, width: 400, height: 300 });
    const inBoard = { parentId: board.id, frameId: board.id };
    a = rect({
      name: 'A',
      x: 10,
      y: 10,
      fills: [{ fillColor: '#aaaaaa', fillOpacity: 1 }],
      ...inBoard,
    });
    b = rect({
      name: 'B',
      x: 200,
      y: 10,
      fills: [{ fillColor: '#bbbbbb', fillOpacity: 1 }],
      ...inBoard,
    });
    const seeded = await executeWrite({
      client,
      store,
      fileId,
      journal: null,
      lock: false,
      plan: {
        changes: [board, a, b].map((s) => addObj(pageId, s)),
        inverse: [],
        preconditions: [],
        diff: [],
        warnings: [],
        rootIds: [],
      },
    });
    expect(seeded.status, JSON.stringify(seeded.warnings)).toBe('written');
  }, 60_000);

  afterAll(async () => {
    if (fileId) await client.deleteFile(fileId).catch(() => undefined);
  }, 30_000);

  it('one update-file is all or nothing: a change Penpot fails on saves none of the others', async () => {
    const before = await client.getRevision(fileId);
    const rename = {
      type: 'mod-obj',
      pageId,
      id: a.id,
      operations: [{ type: 'set', attr: 'name', val: 'Half written' }],
    } as unknown as Change;
    // over the JSON wire a record-typed attr is an invalid shape on every backend
    const invalid = {
      type: 'mod-obj',
      pageId,
      id: b.id,
      operations: [
        {
          type: 'set',
          attr: 'selrect',
          val: { x: 1, y: 1, width: 2, height: 2, x1: 1, y1: 1, x2: 3, y2: 3 },
        },
      ],
    } as unknown as Change;
    await expect(
      client.updateFile({
        fileId,
        revn: before.revn,
        vern: before.vern,
        features: store.peek(fileId)!.features,
        changes: [rename, invalid],
        wire: 'json',
        validate: false,
      }),
    ).rejects.toThrow();
    expect(await client.getRevision(fileId)).toEqual(before);
    expect(await name(a.id)).toBe('A');
  }, 60_000);

  it('refetch path: refuses an attribute another session changed since the read, writes over others', async () => {
    const readRevn = (await store.get(fileId)).revn;
    await otherSession([setFill(a.id, '#ff0000')]);
    // planned on the fresh file (the replica refetches here and logs the change)
    const recolour = await edit([
      { op: 'set', ids: [a.id], props: { fills: [{ fillColor: '#00ff00' }] } },
    ]);
    const refused = await write(recolour, readRevn);
    expect(refused.status).toBe('refused');
    expect(refused.failedPreconditions[0]!.reason).toMatch(
      /\(A\) was changed by someone else since your read at revn \d+: fills: #aaaaaa → #ff0000/,
    );
    expect(await fillOf(a.id)).toBe('#ff0000');
    const rename = await edit([{ op: 'rename', ids: [a.id], name: 'A mine' }]);
    const written = await write(rename, readRevn);
    expect(written.status, JSON.stringify(written.warnings)).toBe('written');
    expect(written.since?.others).toBeDefined();
    expect(await name(a.id)).toBe('A mine');
    expect(await fillOf(a.id)).toBe('#ff0000');
  }, 60_000);

  it('lagged path: a change saved while our previous write was in flight counts too', async () => {
    const readRevn = (await store.get(fileId)).revn;
    const racing = Object.create(client) as PenpotClient;
    racing.updateFile = async (args) => {
      await otherSession([setFill(b.id, '#0000ff')]);
      return client.updateFile(args);
    };
    const first = await write(
      await edit([{ op: 'rename', ids: [a.id], name: 'A again' }]),
      undefined,
      racing,
    );
    expect(first.status, JSON.stringify(first.warnings)).toBe('written');
    const fetches = store.fetches;
    const recolour = await edit([
      { op: 'set', ids: [b.id], props: { fills: [{ fillColor: '#00ff00' }] } },
    ]);
    expect(store.fetches).toBe(fetches); // the lagged row was replayed, not refetched
    const res = await write(recolour, readRevn);
    expect(res.status).toBe('refused');
    expect(res.failedPreconditions[0]!.reason).toMatch(/\(B\) .*fills: #bbbbbb → #0000ff/);
    expect(await fillOf(b.id)).toBe('#0000ff');
  }, 60_000);

  it('plugin data: a key another session set since the read refuses the write, other keys merge (layer, page, file)', async () => {
    const NS = 'shared/conformance';
    const scopes = [
      { objectType: 'shape', objectId: a.id, pageId },
      { objectType: 'page', objectId: pageId },
      { objectType: 'file' },
    ] as const;
    const pd = (s: (typeof scopes)[number], key: string, value: string) =>
      ({ type: 'set-plugin-data', ...s, namespace: NS, key, value }) as unknown as Change;
    const stored = async () => {
      const f = await client.getFile(fileId);
      const of = (o: unknown) => (o as Rec)['pluginData'] as Record<string, Rec> | undefined;
      return [
        of(f.data.pagesIndex[pageId]!.objects[a.id])?.[NS],
        of(f.data.pagesIndex[pageId])?.[NS],
        of(f.data)?.[NS],
      ];
    };
    await otherSession(scopes.flatMap((s) => [pd(s, 'status', 'orig'), pd(s, 'other', 'orig')]));
    const readRevn = (await store.get(fileId)).revn;
    await otherSession(scopes.flatMap((s) => [pd(s, 'status', 'B'), pd(s, 'other', 'B')]));
    const file = await store.get(fileId);
    const { planPages } = await import('../pages/pages.ts');
    const mine = (key: string) => [
      planEdit(file, {
        pageId,
        ops: [{ op: 'set', ids: [a.id], props: { pluginData: { conformance: { [key]: 'A' } } } }],
      }),
      planPages(file, [
        { op: 'set-plugin-data', pageId, pluginData: { conformance: { [key]: 'A' } } },
      ]),
      planPages(file, [
        { op: 'set-plugin-data', scope: 'file', pluginData: { conformance: { [key]: 'A' } } },
      ]),
    ];
    for (const [i, plan] of mine('status').entries()) {
      const res = await write(plan, readRevn);
      expect(res.status, `scope ${scopes[i]!.objectType}`).toBe('refused');
      expect(res.failedPreconditions[0]!.reason).toMatch(
        /changed by someone else since your read at revn \d+: plugin data conformance\.status: "orig" → "B"/,
      );
    }
    expect(await stored()).toEqual([
      { status: 'B', other: 'B' },
      { status: 'B', other: 'B' },
      { status: 'B', other: 'B' },
    ]);
    // a key nobody else set since the read: written, theirs kept
    for (const [i, plan] of mine('fresh').entries()) {
      const res = await write(plan, readRevn);
      expect(
        res.status,
        `scope ${scopes[i]!.objectType}: ${JSON.stringify(res.failedPreconditions)}`,
      ).toBe('written');
    }
    expect(await stored()).toEqual([
      { status: 'B', other: 'B', fresh: 'A' },
      { status: 'B', other: 'B', fresh: 'A' },
      { status: 'B', other: 'B', fresh: 'A' },
    ]);
  }, 60_000);
});
