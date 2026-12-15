/**
 * Live conformance of planEdit / planPages against a real Penpot. Skipped
 * unless PENPOT_CONFORMANCE=1.
 *
 *   PENPOT_CONFORMANCE=1 npx vitest run src/ops/conformance.test.ts
 *
 * PENPOT_BASE_URL (default http://localhost:3450), PENPOT_TOKEN or the
 * `token` of ~/.config/penpot-tools/state.json, PENPOT_TEST_PROJECT_ID
 * (default: the devenv test team's Drafts). Creates one throwaway file,
 * seeds a scene, runs a batch with every op through `executeWrite`, re-reads
 * the file and compares it with the local result, undoes it with
 * `executeUndo` and checks the file is back. Deletes the file at the end.
 */
import { mkdtempSync, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conformanceEnv } from '../testing/conformance-env.ts';
import type { Change } from '@penpot-tools/penpot-model';
import { parsePathContent } from '@penpot-tools/penpot-geom';
import { applyChanges } from '../apply/index.ts';
import { PenpotClient } from '../client/client.ts';
import { compareReplicas } from '../conformance/compare.ts';
import { executeUndo, executeWrite } from '../execute.ts';
import { Journal } from '../journal.ts';
import { ReplicaStore } from '../replica.ts';
import { planPages, createFileInProject } from '../pages/pages.ts';
import type { ReplicaFile, Shape, Uuid } from '../types.ts';
import { planEdit } from './plan.ts';
import { frame, groupOf, path, rect, rotatedRect, ROOT_ID, text } from './test-helpers.ts';

const CONF = conformanceEnv();
const enabled = CONF.enabled;
const BASE = CONF.baseUrl;
const PROJECT = CONF.projectId as Uuid;

function readToken(): string {
  return CONF.token();
}

type Rec = Record<string, unknown>;

/** Path content as rounded segments: the backend stores float32 and its own string form. */
function normalizePaths(f: ReplicaFile): ReplicaFile {
  const c = structuredClone(f);
  for (const p of Object.values(c.data.pagesIndex)) {
    for (const s of Object.values(p.objects) as unknown as Rec[]) {
      if ((s['type'] === 'path' || s['type'] === 'bool') && s['content'] != null) {
        s['content'] = parsePathContent(s['content'] as never).map((seg) => {
          const params = Object.fromEntries(
            Object.entries((seg as unknown as Rec)['params'] ?? {}).map(([k, v]) => [
              k,
              Math.round((v as number) * 1000) / 1000,
            ]),
          );
          return { command: seg.command, params };
        });
      }
    }
  }
  return c;
}

function diff(local: ReplicaFile, server: ReplicaFile): string[] {
  return compareReplicas(normalizePaths(local), normalizePaths(server));
}

describe.skipIf(!enabled)('ops conformance (real backend)', () => {
  let client: PenpotClient;
  let fileId: Uuid;
  let pageId: Uuid;
  let store: ReplicaStore;
  let journal: Journal;
  let dir: string;
  const s: Record<string, Shape> = {};

  beforeAll(async () => {
    client = new PenpotClient({ baseUrl: BASE, token: readToken() });
    const created = await createFileInProject(
      client,
      PROJECT,
      `ops-conformance-${new Date().toISOString()}`,
    );
    fileId = created.id;
    dir = mkdtempSync(join(tmpdir(), 'penpot-ops-conf-'));
    journal = new Journal({ dir: join(dir, 'journal') });
    store = new ReplicaStore(client);
    const file = await store.get(fileId);
    pageId = file.data.pages[0]!;

    // scene
    s['card'] = frame({ name: 'Card', x: 0, y: 0, width: 400, height: 300 });
    const card = s['card'].id;
    s['inner'] = frame({
      name: 'Inner',
      parentId: card,
      frameId: card,
      x: 20,
      y: 20,
      width: 120,
      height: 80,
    });
    s['deep'] = rect({
      name: 'Deep',
      parentId: s['inner'].id,
      frameId: s['inner'].id,
      x: 30,
      y: 30,
      width: 20,
      height: 20,
    });
    s['rot'] = rotatedRect({
      name: 'Rot',
      parentId: card,
      frameId: card,
      x: 200,
      y: 40,
      width: 60,
      height: 30,
      rotation: 30,
    });
    s['path'] = path({ name: 'Tri', parentId: card, frameId: card, d: 'M20,200L80,200L50,250Z' });
    s['title'] = text({
      name: 'Title',
      text: 'Team Apple',
      parentId: card,
      frameId: card,
      x: 160,
      y: 200,
      width: 120,
      height: 20,
    });
    s['ga'] = rect({
      name: 'GA',
      parentId: card,
      frameId: card,
      x: 300,
      y: 150,
      width: 20,
      height: 20,
    });
    s['gb'] = rect({
      name: 'GB',
      parentId: card,
      frameId: card,
      x: 340,
      y: 190,
      width: 20,
      height: 20,
    });
    s['g'] = groupOf([s['ga'], s['gb']], { name: 'G', parentId: card, frameId: card });
    s['ga'].parentId = s['g'].id;
    s['gb'].parentId = s['g'].id;
    s['row'] = frame({
      name: 'Row',
      x: 500,
      y: 0,
      width: 300,
      height: 60,
      layout: 'flex',
      layoutFlexDir: 'row',
      layoutGap: { rowGap: 0, columnGap: 10 },
      layoutGapType: 'multiple',
      layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
      layoutPaddingType: 'simple',
      layoutJustifyContent: 'start',
      layoutAlignItems: 'start',
      layoutAlignContent: 'stretch',
      layoutWrapType: 'nowrap',
    });
    s['c'] = rect({
      name: 'C',
      parentId: s['row'].id,
      frameId: s['row'].id,
      x: 620,
      y: 0,
      width: 50,
      height: 50,
    });
    s['b'] = rect({
      name: 'B',
      parentId: s['row'].id,
      frameId: s['row'].id,
      x: 560,
      y: 0,
      width: 50,
      height: 50,
    });
    s['a'] = rect({
      name: 'A',
      parentId: s['row'].id,
      frameId: s['row'].id,
      x: 500,
      y: 0,
      width: 50,
      height: 50,
    });
    const order = [
      'card',
      'inner',
      'deep',
      'rot',
      'path',
      'title',
      'g',
      'ga',
      'gb',
      'row',
      'c',
      'b',
      'a',
    ];
    const seed: Change[] = order.map((k) => {
      const sh = structuredClone(s[k]!) as unknown as Rec;
      if (Array.isArray(sh['shapes'])) sh['shapes'] = [];
      return {
        type: 'add-obj',
        pageId,
        id: sh['id'],
        obj: sh,
        parentId: sh['parentId'],
        frameId: sh['frameId'],
      } as unknown as Change;
    });
    seed.push({ type: 'reg-objects', pageId, shapes: [s['g'].id] } as Change);
    const res = await executeWrite({
      client,
      store,
      fileId,
      journal: null,
      lock: false,
      plan: { changes: seed, inverse: [], preconditions: [], diff: [], warnings: [], rootIds: [] },
    });
    expect(res.status, JSON.stringify(res.warnings)).toBe('written');
  }, 60_000);

  afterAll(async () => {
    if (fileId) await client.deleteFile(fileId).catch(() => undefined);
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }, 30_000);

  async function fresh(): Promise<ReplicaFile> {
    return client.getFile(fileId);
  }

  /** What the MCP plans from: the store's replica (local forms after our own writes). */
  async function replica(): Promise<ReplicaFile> {
    return structuredClone(await store.get(fileId));
  }

  async function writeAndCheck(
    plan: Parameters<typeof executeWrite>[0]['plan'],
    before: ReplicaFile,
  ) {
    const res = await executeWrite({
      client,
      store,
      fileId,
      journal,
      lock: { dir: join(dir, 'locks') },
      plan,
    });
    expect(res.status, JSON.stringify({ w: res.warnings, r: res.rejected })).toBe('written');
    const local = structuredClone(before);
    applyChanges(local, res.plan.changes);
    const after = await fresh();
    expect(diff(local, after)).toEqual([]);
    const undo = await executeUndo({
      client,
      store,
      fileId,
      journal,
      lock: { dir: join(dir, 'locks') },
      writeId: res.writeId,
    });
    expect(undo.status, JSON.stringify(undo.warnings)).toBe('written');
    const back = await fresh();
    expect(diff(before, back)).toEqual([]);
    return { res, after };
  }

  it('a batch of every edit op is stored as planned and undone', async () => {
    const before = await replica();
    const plan = planEdit(before, {
      pageId,
      ops: [
        { op: 'move', ids: s['card']!.id, dx: 10, dy: 5 },
        { op: 'move', ids: s['a']!.id, dx: 90 }, // flex: becomes a reorder
        { op: 'resize', ids: s['inner']!.id, width: 160, height: 100 },
        { op: 'resize', ids: s['rot']!.id, width: 80, anchor: 'center' },
        { op: 'rotate', ids: s['path']!.id, by: 45 },
        { op: 'rotate', ids: s['deep']!.id, to: 15 },
        { op: 'duplicate', ids: s['inner']!.id, dx: 0, dy: 120, count: 2, name: '{name} {index}' },
        { op: 'rename', ids: s['title']!.id, name: '{text} label' },
        { op: 'set', ids: s['title']!.id, props: { text: 'Team Pear\nSecond line', opacity: 0.9 } },
        {
          op: 'set',
          selector: { type: 'rect', within: s['row']!.id },
          props: { radius: 6, fills: [{ fillColor: '#3366FF', fillOpacity: 1 }] },
        },
        {
          op: 'set',
          ids: s['row']!.id,
          props: { layoutGap: { rowGap: 0, columnGap: 16 }, layoutJustifyContent: 'center' },
        },
        { op: 'hide', ids: s['gb']!.id },
        { op: 'lock', ids: s['inner']!.id },
        { op: 'group', ids: [s['rot']!.id, s['path']!.id], name: 'Pair' },
        {
          op: 'wrap-in-board',
          ids: s['title']!.id,
          name: 'Label box',
          layout: 'flex',
          props: { layoutPadding: { p1: 4, p2: 8, p3: 4, p4: 8 } },
        },
        { op: 'reorder', ids: '$13', to: 'back' },
        { op: 'reparent', ids: s['deep']!.id, parent: s['row']!.id },
        { op: 'reparent', ids: s['ga']!.id, parent: 'root' },
        { op: 'ungroup', ids: '$13' },
        { op: 'delete', ids: '$6.1' },
      ],
    });
    expect(plan.changes.length).toBeGreaterThan(20);
    const { after } = await writeAndCheck(plan, before);
    const objs = after.data.pagesIndex[pageId]!.objects as unknown as Record<string, Rec>;
    expect(objs[s['deep']!.id]).toMatchObject({ parentId: s['row']!.id, frameId: s['row']!.id });
    // reparent into a flex row with no placement: last in the visual order,
    // i.e. first of `shapes` (Penpot lays a row out from the end of `shapes`)
    expect((objs[s['row']!.id]!['shapes'] as Uuid[]).slice(0, 4)).toEqual([
      s['deep']!.id,
      s['c']!.id,
      s['a']!.id,
      s['b']!.id,
    ]);
    expect(objs[ROOT_ID]!['shapes']).toContain(s['ga']!.id);
  }, 120_000);

  it('flip, flipX/flipY, layout grids, plugin data and ruler guides are stored as planned and undone', async () => {
    // the namespaces exist first: removing a key (undo) leaves its map, as Penpot's dissoc
    const seedNs = await executeWrite({
      client,
      store,
      fileId,
      journal: null,
      lock: false,
      plan: planPages(await replica(), [
        { op: 'set-plugin-data', pageId, pluginData: { 'pt-test': { seed: '1' } } },
        { op: 'set-plugin-data', scope: 'file', pluginData: { 'pt-test': { seed: '1' } } },
      ]),
    });
    expect(seedNs.status).toBe('written');
    const seeded = await replica();
    const seedShapes = planEdit(seeded, {
      pageId,
      ops: [
        {
          op: 'set',
          ids: [s['card']!.id, s['title']!.id],
          props: { pluginData: { 'pt-test': { seed: '1' } } },
        },
      ],
    });
    expect(
      (await executeWrite({ client, store, fileId, journal: null, lock: false, plan: seedShapes }))
        .status,
    ).toBe('written');

    // guides: one free, one on the card (relative to it), then the edit ops move / flip the card
    const before0 = await replica();
    const guides = planPages(before0, [
      { op: 'add-guide', pageId, axis: 'x', position: 640 },
      { op: 'add-guide', pageId, axis: 'y', position: 24, board: s['card']!.id, color: '#FF00AA' },
      { op: 'set-plugin-data', pageId, pluginData: { 'pt-test': { page: 'yes' } } },
      { op: 'set-plugin-data', scope: 'file', pluginData: { 'pt-test': { file: '{"a":1}' } } },
    ]);
    const g = await writeAndCheck(guides, before0);
    expect(Object.values(g.after.data.pagesIndex[pageId]!['guides' as never] as Rec)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ axis: 'x', position: 640 }),
        expect.objectContaining({
          axis: 'y',
          position: 24,
          frameId: s['card']!.id,
          color: '#FF00AA',
        }),
      ]),
    );
    expect((g.after.data as unknown as Rec)['pluginData']).toEqual({
      'shared/pt-test': { seed: '1', file: '{"a":1}' },
    });

    // keep the guides for the edit batch below (writeAndCheck undid them)
    expect(
      (await executeWrite({ client, store, fileId, journal: null, lock: false, plan: guides }))
        .status,
    ).toBe('written');
    const before = await replica();
    const plan = planEdit(before, {
      pageId,
      ops: [
        { op: 'flip', ids: s['card']!.id, axis: 'horizontal' },
        { op: 'flip', ids: [s['rot']!.id, s['path']!.id], axis: 'vertical' },
        { op: 'set', ids: s['title']!.id, props: { flipX: true } },
        {
          op: 'set',
          ids: s['card']!.id,
          props: {
            grids: [
              { type: 'column', size: 4, gutter: 16, margin: 24, color: '#0000FF' },
              { type: 'square', size: 8, display: false },
            ],
            pluginData: { 'pt-test': { role: 'card', seed: null } },
          },
        },
        { op: 'set', ids: s['title']!.id, props: { pluginData: { 'pt-test': { role: 'title' } } } },
        { op: 'move', ids: s['card']!.id, dx: 30, dy: 10 },
      ],
    });
    const { after } = await writeAndCheck(plan, before);
    const objs = after.data.pagesIndex[pageId]!.objects as unknown as Record<string, Rec>;
    expect(objs[s['card']!.id]).toMatchObject({ flipX: true });
    expect(objs[s['card']!.id]!['grids']).toHaveLength(2);
    expect(objs[s['card']!.id]!['pluginData']).toEqual({ 'shared/pt-test': { role: 'card' } });
    expect(objs[s['title']!.id]!['pluginData']).toEqual({
      'shared/pt-test': { seed: '1', role: 'title' },
    });
    // the card's guide followed its move (board-relative 24 stays 24 + the card's y)
    const cardGuide = Object.values(
      after.data.pagesIndex[pageId]!['guides' as never] as Record<string, Rec>,
    ).find((x) => x['frameId'] === s['card']!.id)!;
    expect(cardGuide['position']).toBe(
      24 + ((objs[s['card']!.id]!['selrect'] as Rec)['y'] as number),
    );
  }, 180_000);

  it('delete with force on a main instance, and copies of it via duplicate', async () => {
    // make Inner a main component through the components-free path: add-component + attrs
    const before = await fresh();
    const comp = crypto.randomUUID() as Uuid;
    const mk: Change[] = [
      {
        type: 'add-component',
        id: comp,
        name: 'Inner',
        path: '',
        mainInstanceId: s['inner']!.id,
        mainInstancePage: pageId,
      } as Change,
      {
        type: 'mod-obj',
        pageId,
        id: s['inner']!.id,
        operations: [
          { type: 'set', attr: 'componentId', val: comp },
          { type: 'set', attr: 'componentFile', val: fileId },
          { type: 'set', attr: 'componentRoot', val: true },
          { type: 'set', attr: 'mainInstance', val: true },
        ],
      } as Change,
    ];
    const made = await executeWrite({
      client,
      store,
      fileId,
      journal: null,
      lock: false,
      plan: { changes: mk, inverse: [], preconditions: [], diff: [], warnings: [], rootIds: [] },
    });
    expect(made.status, JSON.stringify(made.warnings)).toBe('written');
    const withMain = await replica();
    void before;
    const dup = planEdit(withMain, {
      pageId,
      ops: [{ op: 'duplicate', ids: s['inner']!.id, dx: 0, dy: 150 }],
    });
    const { after } = await writeAndCheck(dup, withMain);
    const copy = (after.data.pagesIndex[pageId]!.objects as unknown as Record<string, Rec>)[
      dup.results[0]!.created[0]!
    ]!;
    expect(copy).toMatchObject({
      componentId: comp,
      componentRoot: true,
      shapeRef: s['inner']!.id,
    });
    expect(() =>
      planEdit(withMain, { pageId, ops: [{ op: 'delete', ids: s['card']!.id }] }),
    ).toThrow(/force/);
    const del = planEdit(withMain, {
      pageId,
      ops: [{ op: 'delete', ids: s['card']!.id, force: true }],
    });
    const res = await executeWrite({
      client,
      store,
      fileId,
      journal,
      lock: { dir: join(dir, 'locks') },
      plan: del,
    });
    expect(res.status, JSON.stringify(res.warnings)).toBe('written');
    const local = structuredClone(withMain);
    applyChanges(local, res.plan.changes);
    expect(diff(local, await fresh())).toEqual([]);
    // Undo = re-add the shapes + restore-component (Penpot's own undo of a soft delete).
    expect(res.plan.inverse).toContainEqual({ type: 'restore-component', id: comp, pageId });
    const undo = await executeUndo({
      client,
      store,
      fileId,
      journal,
      lock: { dir: join(dir, 'locks') },
      writeId: res.writeId,
    });
    expect(undo.status, JSON.stringify(undo.warnings)).toBe('written');
    expect(diff(withMain, await fresh())).toEqual([]);
  }, 120_000);

  it('layer order: mov-objects index semantics, reorder and reparent up/down/top/bottom', async () => {
    // Two boards with four rects each; Penpot lists children bottom → top.
    const mk = (name: string, x: number) => frame({ name, x, y: 2000, width: 300, height: 100 });
    const p1 = mk('P1', 0);
    const p2 = mk('P2', 400);
    const kids = (p: Shape, pre: string) =>
      ['0', '1', '2', '3'].map((n, i) =>
        rect({
          name: `${pre}${n}`,
          parentId: p.id,
          frameId: p.id,
          x: (p.x ?? 0) + i * 60,
          y: 2010,
        }),
      );
    const k1 = kids(p1, 'a');
    const k2 = kids(p2, 'b');
    const add = (sh: Shape) =>
      ({
        type: 'add-obj',
        pageId,
        id: sh.id,
        obj: sh.type === 'frame' ? { ...sh, shapes: [] } : sh,
        parentId: sh.parentId,
        frameId: sh.frameId,
      }) as unknown as Change;
    const seeded = await executeWrite({
      client,
      store,
      fileId,
      journal: null,
      lock: false,
      plan: {
        changes: [p1, p2, ...k1, ...k2].map(add),
        inverse: [],
        preconditions: [],
        diff: [],
        warnings: [],
        rootIds: [],
      },
    });
    expect(seeded.status, JSON.stringify(seeded.warnings)).toBe('written');
    const names = (f: ReplicaFile, p: Shape) =>
      ((f.data.pagesIndex[pageId]!.objects[p.id] as unknown as Rec)['shapes'] as Uuid[]).map((id) =>
        String((f.data.pagesIndex[pageId]!.objects[id] as unknown as Rec)['name']),
      );
    const id = (n: string) => [...k1, ...k2].find((x) => x.name === n)!.id;

    // Raw mov-objects, same parent: index counts the list BEFORE the move, moved shape included.
    const raw = async (changes: Change[], expected: [string[], string[]]) => {
      const before = await replica();
      const res = await executeWrite({
        client,
        store,
        fileId,
        journal: null,
        lock: false,
        plan: { changes, inverse: [], preconditions: [], diff: [], warnings: [], rootIds: [] },
      });
      expect(res.status, JSON.stringify(res.warnings)).toBe('written');
      const local = structuredClone(before);
      applyChanges(local, changes);
      const after = await fresh();
      expect(diff(local, after)).toEqual([]);
      expect([names(after, p1), names(after, p2)]).toEqual(expected);
    };
    const mov = (shape: string, parent: Shape, index: number) =>
      ({ type: 'mov-objects', pageId, parentId: parent.id, shapes: [id(shape)], index }) as Change;
    const B = ['b0', 'b1', 'b2', 'b3'];
    await raw([mov('a0', p1, 4)], [['a1', 'a2', 'a3', 'a0'], B]); // index = length → top
    await raw([mov('a1', p1, 3)], [['a2', 'a3', 'a1', 'a0'], B]); // length - 1 → just below the top
    await raw([mov('a0', p1, 3)], [['a2', 'a3', 'a1', 'a0'], B]); // the top one at length - 1 stays
    await raw([mov('a3', p1, 0)], [['a3', 'a2', 'a1', 'a0'], B]); // 0 → bottom
    await raw([mov('a1', p1, 2)], [['a3', 'a2', 'a1', 'a0'], B]); // its own index: no-op
    await raw(
      [mov('b0', p1, 1)],
      [
        ['a3', 'b0', 'a2', 'a1', 'a0'],
        ['b1', 'b2', 'b3'],
      ],
    ); // across
    await raw(
      [mov('b0', p2, 3)],
      [
        ['a3', 'a2', 'a1', 'a0'],
        ['b1', 'b2', 'b3', 'b0'],
      ],
    ); // back, top

    // Planner ops (each written, compared with the local result, undone, compared back).
    const op = async (ops: unknown[], expected: [string[], string[]]) => {
      const before = await replica();
      const plan = planEdit(before, { pageId, ops: ops as never });
      const { after } = await writeAndCheck(plan, before);
      expect([names(after, p1), names(after, p2)]).toEqual(expected);
      return plan;
    };
    const P2 = ['b1', 'b2', 'b3', 'b0'];
    // each op starts from the state the previous one left (undo, then the ops' own result is redone below)
    const steps: Array<[unknown, [string[], string[]]]> = [
      [{ op: 'reorder', ids: id('a2'), to: 'forward' }, [['a3', 'a1', 'a2', 'a0'], P2]],
      [{ op: 'reorder', ids: id('a1'), to: 'backward' }, [['a1', 'a3', 'a2', 'a0'], P2]],
      [{ op: 'reorder', ids: id('a3'), to: 'front' }, [['a1', 'a2', 'a0', 'a3'], P2]],
      [{ op: 'reorder', ids: id('a0'), to: 'back' }, [['a0', 'a1', 'a2', 'a3'], P2]],
      [{ op: 'reorder', ids: id('a3'), index: 2 }, [['a0', 'a1', 'a3', 'a2'], P2]],
      [{ op: 'reorder', ids: id('a3'), above: id('a2') }, [['a0', 'a1', 'a2', 'a3'], P2]],
      [
        { op: 'reparent', ids: id('b0'), parent: p1.id, below: id('a2') },
        [
          ['a0', 'a1', 'b0', 'a2', 'a3'],
          ['b1', 'b2', 'b3'],
        ],
      ],
      [
        { op: 'reparent', ids: id('a1'), parent: p2.id },
        [
          ['a0', 'b0', 'a2', 'a3'],
          ['b1', 'b2', 'b3', 'a1'],
        ],
      ],
      [
        { op: 'reparent', ids: id('a0'), parent: p2.id, index: 0 },
        [
          ['b0', 'a2', 'a3'],
          ['a0', 'b1', 'b2', 'b3', 'a1'],
        ],
      ],
    ];
    for (const [o, expected] of steps) {
      const plan = await op([o], expected);
      // writeAndCheck undid it: redo so the next step builds on it
      const redo = await executeWrite({ client, store, fileId, journal: null, lock: false, plan });
      expect(redo.status, JSON.stringify(redo.warnings)).toBe('written');
      const now = await fresh();
      expect([names(now, p1), names(now, p2)]).toEqual(expected);
    }
  }, 180_000);

  it('page ops: create, rename, background, duplicate, move, delete — and undo', async () => {
    const before = await replica();
    const plan = planPages(before, [
      { op: 'create', name: 'Scratch' },
      { op: 'rename', pageId, name: 'Main page' },
      { op: 'set-background', pageId, color: '#F4F4F4' },
      { op: 'duplicate', pageId },
      { op: 'move', pageId, index: -1 },
    ]);
    const { after } = await writeAndCheck(plan, before);
    expect(after.data.pages).toHaveLength(3);
    expect(after.data.pagesIndex[pageId]).toMatchObject({
      name: 'Main page',
      background: '#F4F4F4',
    });
    const dupPage = plan.pages[3]!;
    expect(Object.keys(after.data.pagesIndex[dupPage]!.objects).length).toBe(
      Object.keys(after.data.pagesIndex[pageId]!.objects).length,
    );
    // delete (needs a second page); undo of del-page re-adds the whole page
    const two = await replica();
    const scratch = planPages(two, [{ op: 'create', name: 'To delete' }]);
    const w = await executeWrite({
      client,
      store,
      fileId,
      journal: null,
      lock: false,
      plan: scratch,
    });
    expect(w.status).toBe('written');
    const three = await replica();
    const del = planPages(three, [{ op: 'delete', pageId: scratch.pages[0]! }]);
    await writeAndCheck(del, three);
  }, 120_000);
});

// `set` on texts compared with the editor (same suite: `--only ops`).
import './text.conformance.ts';
// booleans, masks and flatten vs the backend and the editor (same suite).
import './bool.conformance.ts';
// interactions, flows and export presets vs the editor (same suite).
import './prototype.conformance.ts';
import './transfer.conformance.ts';
