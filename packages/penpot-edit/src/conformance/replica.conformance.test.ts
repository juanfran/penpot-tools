/**
 * The replica we keep after our own writes must hash like a fresh
 * `get-file`, attribute by attribute; otherwise a precondition captured on
 * it fails against the backend's copy for no reason (and undo refuses).
 * Also: lagged changes from another session are ingested locally (not
 * refetched) and our own write is not applied twice. Skipped unless
 * PENPOT_CONFORMANCE=1.
 *
 *   PENPOT_CONFORMANCE=1 npx vitest run src/conformance/replica.conformance.test.ts
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { PenpotClient } from '../client/client.ts';
import { executeWrite } from '../execute.ts';
import { planEdit } from '../ops/plan.ts';
import { frame, path, rect, rotatedRect, text } from '../ops/test-helpers.ts';
import { createFileInProject } from '../pages/pages.ts';
import { hashShape } from '../preconditions.ts';
import { ReplicaStore } from '../replica.ts';
import { conformanceEnv } from '../testing/conformance-env.ts';
import type { ReplicaFile, Shape, Uuid, WritePlan } from '../types.ts';
import { compareReplicas } from './compare.ts';

const CONF = conformanceEnv();
type Rec = Record<string, unknown>;

const plan = (changes: Change[]): WritePlan => ({
  changes,
  inverse: [],
  preconditions: [],
  diff: [],
  warnings: [],
  rootIds: [],
});

/** Attributes whose hash differs between the two copies of every shape of `ids` (all when omitted). */
function hashDiffs(local: ReplicaFile, server: ReplicaFile, pageId: Uuid): string[] {
  const lo = local.data.pagesIndex[pageId]!.objects as unknown as Record<string, Rec>;
  const so = server.data.pagesIndex[pageId]!.objects as unknown as Record<string, Rec>;
  const out: string[] = [];
  for (const id of new Set([...Object.keys(lo), ...Object.keys(so)])) {
    const l = lo[id];
    const s = so[id];
    if (!l || !s) {
      out.push(`${id}: only ${l ? 'local' : 'server'}`);
      continue;
    }
    for (const a of new Set([...Object.keys(l), ...Object.keys(s)])) {
      if (hashShape(l, [a]) !== hashShape(s, [a])) {
        out.push(
          `${String(s['name'])}.${a}: ${JSON.stringify(l[a])?.slice(0, 80)} ≠ ${JSON.stringify(s[a])?.slice(0, 80)}`,
        );
      }
    }
    if (hashShape(l) !== hashShape(s)) out.push(`${String(s['name'])}: whole-shape hash`);
  }
  return out;
}

describe.skipIf(!CONF.enabled)('replica after our writes vs fresh get-file (real backend)', () => {
  let client: PenpotClient;
  let store: ReplicaStore;
  let fileId: Uuid;
  let pageId: Uuid;
  const s: Record<string, Shape> = {};

  const write = async (p: WritePlan, label: string) => {
    const res = await executeWrite({ client, store, fileId, plan: p, journal: null, lock: false });
    expect(res.status, `${label}: ${JSON.stringify(res.warnings)}`).toBe('written');
    return res;
  };
  const check = async (label: string) => {
    const local = store.peek(fileId)!;
    const server = await client.getFile(fileId);
    expect(hashDiffs(local, server, pageId), label).toEqual([]);
  };

  beforeAll(async () => {
    client = new PenpotClient({ baseUrl: CONF.baseUrl, token: CONF.token() });
    store = new ReplicaStore(client);
    const created = await createFileInProject(
      client,
      CONF.projectId as Uuid,
      `replica-conformance-${new Date().toISOString()}`,
    );
    fileId = created.id;
    pageId = (await store.get(fileId)).data.pages[0]!;
  }, 30_000);

  afterAll(async () => {
    if (fileId) await client.deleteFile(fileId).catch(() => undefined);
  }, 30_000);

  it('every attribute of every written shape hashes like the stored one', async () => {
    s['board'] = frame({
      name: 'Board',
      x: 0,
      y: 0,
      width: 500,
      height: 400,
      fills: [{ fillColor: '#FFAA00', fillOpacity: 1 }],
      layoutGridCells: undefined,
    });
    const b = s['board'].id;
    s['rect'] = rect({
      name: 'Rect',
      parentId: b,
      frameId: b,
      x: 10,
      y: 10,
      width: 100.123456789,
      height: 33.3333333,
      fills: [{ fillColor: '#AbCdEf', fillOpacity: 0.3 }],
      strokes: [],
      shadow: [],
      flipX: false,
    });
    s['rot'] = rotatedRect({
      name: 'Rot',
      parentId: b,
      frameId: b,
      x: 200,
      y: 40,
      width: 60,
      height: 30,
      rotation: 30,
    });
    s['tri'] = path({ name: 'Tri', parentId: b, frameId: b, d: 'M20,200 L80,200 L50,250 Z' });
    s['curve'] = path({
      name: 'Curve',
      parentId: b,
      frameId: b,
      d: 'M100,300C110.1,280.7,150.33,280,160.000001,300L100.5,320.25Z',
    });
    s['title'] = text({
      name: 'Title',
      text: 'Hello',
      parentId: b,
      frameId: b,
      x: 300,
      y: 200,
      width: 120,
      height: 20,
    });
    const order = ['board', 'rect', 'rot', 'tri', 'curve', 'title'];
    await write(
      plan(
        order.map((k) => {
          const sh = structuredClone(s[k]!) as unknown as Rec;
          for (const key of Object.keys(sh)) if (sh[key] === undefined) delete sh[key];
          return {
            type: 'add-obj',
            pageId,
            id: sh['id'],
            obj: sh,
            parentId: sh['parentId'],
            frameId: sh['frameId'],
          } as unknown as Change;
        }),
      ),
      'seed',
    );
    await check('after add-obj');

    // mod-obj with values in the forms planners use (string paths, mixed-case colours, [] lists)
    await write(
      plan([
        {
          type: 'mod-obj',
          pageId,
          id: s['tri']!.id,
          operations: [{ type: 'set', attr: 'content', val: 'M20,210L90,210L55,260Z' }],
        },
        {
          type: 'mod-obj',
          pageId,
          id: s['curve']!.id,
          operations: [
            {
              type: 'set',
              attr: 'content',
              val: [
                { command: 'move-to', params: { x: 100.1, y: 300.7 } },
                { command: 'line-to', params: { x: 160.3333333, y: 300 } },
                { command: 'close-path', params: {} },
              ],
            },
          ],
        },
        {
          type: 'mod-obj',
          pageId,
          id: s['rect']!.id,
          operations: [
            { type: 'set', attr: 'fills', val: [{ fillColor: '#00FF7F', fillOpacity: 0.5 }] },
            { type: 'set', attr: 'strokes', val: [] },
            { type: 'set', attr: 'opacity', val: 0.7 },
            { type: 'set', attr: 'hidden', val: false },
          ],
        },
      ] as Change[]),
      'mod-obj',
    );
    await check('after mod-obj');

    // a planner batch: geometry of rotated shapes, paths and text
    const f = await store.get(fileId);
    await write(
      planEdit(f, {
        pageId,
        ops: [
          { op: 'move', ids: s['board']!.id, dx: 13.37, dy: -2.5 },
          { op: 'rotate', ids: s['tri']!.id, by: 33 },
          { op: 'resize', ids: s['rot']!.id, width: 77.7, anchor: 'center' },
          { op: 'resize', ids: s['curve']!.id, width: 90.5, height: 41 },
          { op: 'set', ids: s['title']!.id, props: { text: 'Hello\nWorld', opacity: 0.9 } },
          { op: 'set', ids: s['rect']!.id, props: { radius: [1, 2, 3, 4], blendMode: 'multiply' } },
        ],
      }),
      'planEdit',
    );
    await check('after planEdit');
  }, 120_000);

  it('ingests another session’s lagged changes without refetching or double-applying ours', async () => {
    const before = await store.get(fileId);
    const fetches = store.fetches;
    // Another session saves between our revision check and our update-file.
    const other = randomUUID();
    s['extra'] = rect({ name: 'Extra', x: 900, y: 900 });
    const racing = Object.create(client) as PenpotClient;
    racing.updateFile = async (args) => {
      await client.updateFile({
        fileId,
        revn: before.revn,
        vern: before.vern,
        features: before.features,
        sessionId: other,
        changes: [
          {
            type: 'mod-obj',
            pageId,
            id: s['rect']!.id,
            operations: [{ type: 'set', attr: 'name', val: 'Renamed elsewhere' }],
          },
          {
            type: 'add-obj',
            pageId,
            id: s['extra']!.id,
            obj: s['extra'],
            parentId: s['board']!.parentId!,
            frameId: s['board']!.frameId!,
          },
        ] as Change[],
      });
      return client.updateFile(args);
    };
    s['mine'] = rect({ name: 'Mine', x: 1000, y: 900 });
    const res = await executeWrite({
      client: racing,
      store,
      fileId,
      journal: null,
      lock: false,
      plan: plan([
        {
          type: 'mod-obj',
          pageId,
          id: s['tri']!.id,
          operations: [{ type: 'set', attr: 'opacity', val: 0.4 }],
        },
        {
          type: 'add-obj',
          pageId,
          id: s['mine']!.id,
          obj: s['mine'],
          parentId: s['board']!.parentId!,
          frameId: s['board']!.frameId!,
        },
      ] as Change[]),
    });
    expect(res.status, JSON.stringify(res.warnings)).toBe('written');
    const local = store.peek(fileId)!;
    const server = await client.getFile(fileId);
    expect(store.fetches).toBe(fetches);
    expect(local.revn).toBe(server.revn);
    expect(res.revn).toBe(server.revn);
    // ours once, theirs once
    const root = local.data.pagesIndex[pageId]!.objects[s['board']!.parentId!] as unknown as Rec;
    const top = root['shapes'] as Uuid[];
    expect(top.filter((x) => x === s['mine']!.id)).toHaveLength(1);
    expect(top.filter((x) => x === s['extra']!.id)).toHaveLength(1);
    const name = (f: ReplicaFile, id: Uuid) =>
      (f.data.pagesIndex[pageId]!.objects[id] as unknown as Rec)['name'];
    expect(name(local, s['rect']!.id)).toBe('Renamed elsewhere');
    // every attribute of every shape as the backend has it (compareReplicas would
    // also flag the float32 form of path content, which hashShape normalises)
    expect(hashDiffs(local, server, pageId)).toEqual([]);
    expect(compareReplicas(local, server).filter((d) => !/\.content: /.test(d))).toEqual([]);
  }, 60_000);
});
