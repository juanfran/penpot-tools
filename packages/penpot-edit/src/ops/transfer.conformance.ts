/**
 * move-to-page / copy-to-page / copy-to-file against a real backend (`pnpm
 * test:conformance --only ops`; imported by conformance.test.ts; any
 * build). A throwaway file with two pages holds two linked boards (a flow
 * and a guide on one), a main component, a copy of it and an image. Each
 * write must be stored exactly as planned (applied locally vs read back)
 * and, within the file, undo must bring the file back. The copy into
 * another file clones its image with `clone-file-media-object` and makes
 * the main a new local component there.
 */
import { mkdtempSync, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { applyChanges } from '../apply/index.ts';
import { PenpotClient } from '../client/client.ts';
import { compareReplicas } from '../conformance/compare.ts';
import { executeUndo, executeWrite } from '../execute.ts';
import { Journal } from '../journal.ts';
import { createFileInProject, planPages } from '../pages/pages.ts';
import { ReplicaStore } from '../replica.ts';
import { conformanceEnv } from '../testing/conformance-env.ts';
import type { ReplicaFile, Shape, Uuid, WritePlan } from '../types.ts';
import { planEdit } from './plan.ts';
import { frame, rect } from './test-helpers.ts';

type Rec = Record<string, unknown>;

const CONF = conformanceEnv();

/** 1×1 red PNG. */
const PNG = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
    'base64',
  ),
);

const raw = (changes: Change[]): WritePlan => ({
  changes,
  inverse: [],
  preconditions: [],
  diff: [],
  warnings: [],
  rootIds: [],
});

function addAll(pageId: Uuid, shapes: Shape[]): Change[] {
  return shapes.map((sh) => {
    const o = structuredClone(sh) as unknown as Rec;
    if (Array.isArray(o['shapes'])) o['shapes'] = [];
    return {
      type: 'add-obj',
      pageId,
      id: o['id'],
      obj: o,
      parentId: o['parentId'],
      frameId: o['frameId'],
    } as unknown as Change;
  });
}

const objectsOf = (f: ReplicaFile, p: Uuid) =>
  f.data.pagesIndex[p]!.objects as unknown as Record<string, Rec>;

describe.skipIf(!CONF.enabled)('move / copy layers between pages and files (real backend)', () => {
  let client: PenpotClient;
  let store: ReplicaStore;
  let journal: Journal;
  let dir: string;
  let fileId: Uuid;
  let otherId: Uuid;
  let p1: Uuid;
  let p2: Uuid;
  let mediaId: string;
  const s: Record<string, Shape> = {};
  const comp = '0f00c0de-0000-4000-8000-00000000c0de' as Uuid;

  beforeAll(async () => {
    client = new PenpotClient({ baseUrl: CONF.baseUrl, token: CONF.token() });
    const stamp = new Date().toISOString();
    fileId = (await createFileInProject(client, CONF.projectId as Uuid, `transfer-conf-${stamp}`))
      .id;
    otherId = (
      await createFileInProject(client, CONF.projectId as Uuid, `transfer-conf-target-${stamp}`)
    ).id;
    dir = mkdtempSync(join(tmpdir(), 'penpot-transfer-conf-'));
    journal = new Journal({ dir: join(dir, 'journal') });
    store = new ReplicaStore(client);
    const file = await store.get(fileId);
    p1 = file.data.pages[0]!;
    const pages = planPages(file, [{ op: 'create', name: 'Second' }]);
    await executeWrite({ client, store, fileId, journal: null, lock: false, plan: pages });
    p2 = (await store.get(fileId)).data.pages[1]!;
    mediaId = (await client.uploadMedia(fileId, PNG, 'dot.png', 'image/png')).id;

    s['a'] = frame({ name: 'A', x: 0, y: 0, width: 200, height: 200 });
    s['r'] = rect({
      name: 'r',
      parentId: s['a'].id,
      frameId: s['a'].id,
      x: 10,
      y: 10,
      width: 20,
      height: 20,
    });
    s['b'] = frame({ name: 'B', x: 300, y: 0, width: 100, height: 100 });
    s['main'] = frame({ name: 'Button', x: 0, y: 300, width: 80, height: 30 });
    s['mr'] = rect({
      name: 'bg',
      parentId: s['main'].id,
      frameId: s['main'].id,
      x: 0,
      y: 300,
      width: 80,
      height: 30,
    });
    s['copy'] = frame({ name: 'Button', x: 200, y: 300, width: 80, height: 30 });
    s['cr'] = rect({
      name: 'bg',
      parentId: s['copy'].id,
      frameId: s['copy'].id,
      x: 200,
      y: 300,
      width: 80,
      height: 30,
    });
    s['img'] = rect({ name: 'img', x: 0, y: 400, width: 40, height: 40 });
    Object.assign(s['main'] as unknown as Rec, {
      componentId: comp,
      componentFile: fileId,
      componentRoot: true,
      mainInstance: true,
    });
    Object.assign(s['copy'] as unknown as Rec, {
      componentId: comp,
      componentFile: fileId,
      componentRoot: true,
      shapeRef: s['main'].id,
    });
    (s['cr'] as unknown as Rec)['shapeRef'] = s['mr'].id;
    (s['img'] as unknown as Rec)['fills'] = [
      {
        fillOpacity: 1,
        fillImage: { id: mediaId, width: 1, height: 1, mtype: 'image/png', keepAspectRatio: true },
      },
    ];
    (s['a'] as unknown as Rec)['interactions'] = [
      { eventType: 'click', actionType: 'navigate', destination: s['b'].id, preserveScroll: false },
    ];
    (s['b'] as unknown as Rec)['interactions'] = [
      { eventType: 'click', actionType: 'navigate', destination: s['a'].id, preserveScroll: false },
    ];
    const flow = '0f00f10f-0000-4000-8000-00000000f10f';
    const guide = '0f009d00-0000-4000-8000-000000009d00';
    const seed: Change[] = [
      ...addAll(p1, Object.values(s)),
      {
        type: 'add-component',
        id: comp,
        name: 'Button',
        path: '',
        mainInstanceId: s['main'].id,
        mainInstancePage: p1,
      } as unknown as Change,
      {
        type: 'set-flow',
        pageId: p1,
        id: flow,
        params: { id: flow, name: 'Main flow', startingFrame: s['a'].id },
      } as unknown as Change,
      {
        type: 'set-guide',
        pageId: p1,
        id: guide,
        params: { id: guide, axis: 'x', position: 50, frameId: s['a'].id },
      } as unknown as Change,
    ];
    const res = await executeWrite({
      client,
      store,
      fileId,
      journal: null,
      lock: false,
      plan: raw(seed),
    });
    expect(res.status, JSON.stringify(res.warnings)).toBe('written');
  }, 60_000);

  afterAll(async () => {
    for (const id of [fileId, otherId]) if (id) await client.deleteFile(id).catch(() => undefined);
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }, 30_000);

  async function writeAndCheck(file: Uuid, plan: WritePlan, before: ReplicaFile, opts: Rec = {}) {
    const res = await executeWrite({
      client,
      store,
      fileId: file,
      journal,
      lock: { dir: join(dir, 'locks') },
      plan,
      ...opts,
    });
    expect(res.status, JSON.stringify({ w: res.warnings, r: res.rejected })).toBe('written');
    const local = structuredClone(before);
    applyChanges(local, res.plan.changes);
    const after = await client.getFile(file);
    expect(compareReplicas(local, after)).toEqual([]);
    return { res, after };
  }

  async function undoAndCheck(writeId: string, before: ReplicaFile, id: Uuid = fileId) {
    const undo = await executeUndo({
      client,
      store,
      fileId: id,
      journal,
      lock: { dir: join(dir, 'locks') },
      writeId,
    });
    expect(undo.status, JSON.stringify(undo.warnings)).toBe('written');
    expect(compareReplicas(before, await client.getFile(id))).toEqual([]);
  }

  it('move-to-page: ids kept, the main stays the main, links and flow follow; undone', async () => {
    const before = structuredClone(await store.get(fileId));
    const plan = planEdit(before, {
      pageId: p1,
      ops: [{ op: 'move-to-page', ids: [s['a']!.id, s['main']!.id], page: 'Second' }],
    });
    const { res, after } = await writeAndCheck(fileId, plan, before);
    expect(objectsOf(after, p1)[s['a']!.id]).toBeUndefined();
    expect(objectsOf(after, p2)[s['a']!.id]).toMatchObject({ name: 'A', interactions: [] });
    expect(objectsOf(after, p2)[s['r']!.id]).toMatchObject({ parentId: s['a']!.id });
    expect(objectsOf(after, p1)[s['b']!.id]!['interactions']).toEqual([]);
    expect(objectsOf(after, p2)[s['main']!.id]).toMatchObject({
      mainInstance: true,
      componentId: comp,
    });
    expect((after.data.components as Rec)[comp]).toMatchObject({
      mainInstanceId: s['main']!.id,
      mainInstancePage: p2,
    });
    // the copy left on page 1 still has its main
    expect(objectsOf(after, p1)[s['copy']!.id]).toMatchObject({ shapeRef: s['main']!.id });
    const flows = Object.values((after.data.pagesIndex[p2] as unknown as Rec)['flows'] as Rec);
    expect(flows).toEqual([
      expect.objectContaining({ name: 'Main flow', startingFrame: s['a']!.id }),
    ]);
    await undoAndCheck(res.writeId, before);
  }, 60_000);

  it('copy-to-page: new ids, the main lands as a copy, the image keeps its media; undone', async () => {
    const before = structuredClone(await store.get(fileId));
    const plan = planEdit(before, {
      pageId: p1,
      ops: [
        {
          op: 'copy-to-page',
          ids: [s['a']!.id, s['b']!.id, s['main']!.id, s['img']!.id],
          page: p2,
          x: 1000,
          y: 0,
        },
      ],
    });
    const { res, after } = await writeAndCheck(fileId, plan, before);
    const [a2, b2, m2, i2] = plan.results[0]!.created;
    const o2 = objectsOf(after, p2);
    expect(o2[a2!]).toMatchObject({ x: 1000, y: 0 });
    expect((o2[a2!]!['interactions'] as Rec[])[0]!['destination']).toBe(b2);
    expect(o2[m2!]).toMatchObject({
      componentId: comp,
      shapeRef: s['main']!.id,
      componentRoot: true,
    });
    expect(o2[m2!]!['mainInstance']).toBeUndefined();
    expect(((o2[i2!]!['fills'] as Rec[])[0]!['fillImage'] as Rec)['id']).toBe(mediaId);
    expect(Object.keys(objectsOf(after, p1))).toContain(s['a']!.id);
    await undoAndCheck(res.writeId, before);
  }, 60_000);

  it('copy-to-file: the image is cloned, the main becomes a local component there; undone', async () => {
    const source = structuredClone(await store.get(fileId));
    const target = structuredClone(await store.get(otherId));
    const plan = planEdit(
      source,
      {
        pageId: p1,
        ops: [
          { op: 'copy-to-file', ids: [s['main']!.id, s['img']!.id, s['copy']!.id], file: otherId },
        ],
      },
      { copyTarget: { file: target, libraries: [] } },
    );
    const media = plan.target!.media;
    expect(Object.values(media)).toEqual([mediaId]);
    const beforeSend = async () => {
      const out: Record<string, string> = {};
      for (const [k, id] of Object.entries(media))
        out[k] = (
          await client.rpc<{ id: string }>('clone-file-media-object', {
            id,
            fileId: otherId,
            isLocal: true,
          })
        ).id;
      return out;
    };
    const { res, after } = await writeAndCheck(otherId, plan, target, { beforeSend });
    const page = after.data.pages[0]!;
    const o = objectsOf(after, page);
    const created = plan.results[0]!.created.map((id) => o[id]!);
    const i2 = created.find((x) => x['name'] === 'img')!['id'] as string;
    const m2 = created.find((x) => x['mainInstance'])!['id'] as string;
    const c2 = created.find((x) => x['name'] === 'Button' && !x['mainInstance'])!['id'] as string;
    const cloned = ((o[i2]!['fills'] as Rec[])[0]!['fillImage'] as Rec)['id'] as string;
    expect(cloned).not.toBe(mediaId);
    expect(Object.keys(media)).not.toContain(cloned);
    const newComp = o[m2]!['componentId'] as string;
    expect(newComp).not.toBe(comp);
    expect(o[m2]).toMatchObject({ mainInstance: true, componentFile: otherId });
    expect((after.data.components as Rec)[newComp]).toMatchObject({
      name: 'Button',
      mainInstanceId: m2,
      mainInstancePage: page,
    });
    // the copy copied along follows the new component
    expect(o[c2]).toMatchObject({ componentId: newComp, componentFile: otherId, shapeRef: m2 });
    expect(res.plan.warnings.join('\n')).toMatch(/became new local components/);
    // undone in the target (the cloned media rows stay, unused, as Penpot's undo of a paste)
    await undoAndCheck(res.writeId, target, otherId);
  }, 60_000);
});
