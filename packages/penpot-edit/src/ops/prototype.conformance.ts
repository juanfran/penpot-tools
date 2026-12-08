/**
 * Interactions, flows and export presets against the Penpot editor (`pnpm
 * test:conformance --only ops`; imported by conformance.test.ts; dev frontend
 * build, the oracle of components/conformance/oracle.ts).
 *
 * Twin pages with the same layer ids: ours is changed by `planEdit` +
 * `executeWrite`, theirs by the editor's own events (`add-interaction`,
 * `remove-interaction`, `add-flow`, `rename-flow`, `remove-flow`,
 * `update-shapes` as the exports menu does, `delete-shapes`). After each
 * step the two pages must hold the same interactions, export presets,
 * view-mode flags and flows (flow ids aside: both sides make new ones). Each
 * of our writes is also checked against the local result; at the end every
 * one of them is undone, newest first, and our page is back as it started.
 */
import { mkdtempSync, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { applyChanges } from '../apply/index.ts';
import { PenpotClient } from '../client/client.ts';
import { PenpotOracle } from '../components/conformance/oracle.ts';
import { compareReplicas } from '../conformance/compare.ts';
import { executeUndo, executeWrite } from '../execute.ts';
import { Journal } from '../journal.ts';
import { createFileInProject, planPages } from '../pages/pages.ts';
import { ReplicaStore } from '../replica.ts';
import { conformanceEnv, frontendInfo, resolveTeamId } from '../testing/conformance-env.ts';
import type { ReplicaFile, Shape, Uuid, WritePlan } from '../types.ts';
import { planEdit } from './plan.ts';
import { frame, rect } from './test-helpers.ts';

type Rec = Record<string, unknown>;

const CONF = conformanceEnv();
const devBuild = CONF.enabled && (await frontendInfo(CONF.baseUrl)).devBuild;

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

const raw = (changes: Change[]): WritePlan => ({
  changes,
  inverse: [],
  preconditions: [],
  diff: [],
  warnings: [],
  rootIds: [],
});

/**
 * An interaction without the fields its action does not read: the editor
 * keeps them stale on an action change (`set-action-type`), we drop them
 * (docs/penpot-deviations.md, "Fields of another action"); a null
 * `positionRelativeTo` is the absent one (auto).
 */
function liveFields(i: Rec): Rec {
  const action = String(i['actionType']);
  const overlay = action === 'open-overlay' || action === 'toggle-overlay';
  const uses: Record<string, boolean> = {
    destination: ['navigate', 'open-overlay', 'toggle-overlay', 'close-overlay'].includes(action),
    preserveScroll: action === 'navigate',
    url: action === 'open-url',
    overlayPosType: overlay,
    overlayPosition: overlay,
    positionRelativeTo: overlay && i['positionRelativeTo'] != null,
    closeClickOutside: overlay,
    backgroundOverlay: overlay,
  };
  return Object.fromEntries(Object.entries(i).filter(([k]) => uses[k] ?? true));
}

/** What the prototype ops write, per layer, and the page's flows (ids left out). */
function protoState(file: ReplicaFile, pageId: Uuid): Rec {
  const page = file.data.pagesIndex[pageId] as unknown as Rec;
  const objs = page['objects'] as Record<string, Rec>;
  const layers: Rec = {};
  for (const [id, s] of Object.entries(objs)) {
    const e: Rec = {};
    if (Array.isArray(s['interactions']) && (s['interactions'] as unknown[]).length)
      e['interactions'] = (s['interactions'] as Rec[]).map(liveFields);
    if (Array.isArray(s['exports']) && (s['exports'] as unknown[]).length)
      e['exports'] = s['exports'];
    // the editor writes the flag either way; absent = false
    if (s['hideInViewer'] !== undefined) e['hideInViewer'] = s['hideInViewer'];
    if (Object.keys(e).length) layers[`${String(s['name'])} ${id}`] = e;
  }
  const flows = Object.values((page['flows'] ?? {}) as Record<string, Rec>)
    .map((f) => `${String(f['name'])} → ${String(objs[f['startingFrame'] as string]?.['name'])}`)
    .sort();
  return { layers, flows, shapes: Object.keys(objs).sort() };
}

/** A stored interaction (camelCase JSON) as the JS expression of the editor's CLJS map. */
function cljInteraction(i: Rec): string {
  const KW = new Set([
    'eventType',
    'actionType',
    'overlayPosType',
    'animationType',
    'easing',
    'direction',
    'way',
  ]);
  const kebab = (k: string) => k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
  const val = (k: string, v: unknown): string => {
    if (v === null) return 'null';
    if (KW.has(k)) return `P.kw(${JSON.stringify(v)})`;
    if (k === 'destination' || k === 'positionRelativeTo') return `P.uuid(${JSON.stringify(v)})`;
    if (k === 'overlayPosition') {
      const p = v as Rec;
      return `P.pt(${Number(p['x'])}, ${Number(p['y'])})`;
    }
    if (v && typeof v === 'object') return map(v as Rec);
    return JSON.stringify(v);
  };
  const map = (o: Rec): string =>
    `P.map({${Object.entries(o)
      .map(([k, v]) => `${JSON.stringify(kebab(k))}: ${val(k, v)}`)
      .join(', ')}})`;
  return map(i);
}

describe.skipIf(!devBuild)('prototype and export settings vs the Penpot editor (oracle)', () => {
  let client: PenpotClient;
  let store: ReplicaStore;
  let oracle: PenpotOracle;
  let journal: Journal;
  let dir: string;
  let fileId: Uuid;
  /** ours / theirs: the same layers (ids kept by the page duplicate). */
  let ours: Uuid;
  let theirs: Uuid;
  let initial: Rec;
  const writes: string[] = [];
  const ids: Record<string, Uuid> = {};
  const INTER = `P.ns('app.main.data.workspace.interactions')`;
  const SHAPES = `P.ns('app.main.data.workspace.shapes')`;

  beforeAll(async () => {
    client = new PenpotClient({ baseUrl: CONF.baseUrl, token: CONF.token() });
    store = new ReplicaStore(client);
    dir = mkdtempSync(join(tmpdir(), 'penpot-proto-conf-'));
    journal = new Journal({ dir: join(dir, 'journal') });
    fileId = (
      await createFileInProject(
        client,
        CONF.projectId as Uuid,
        `ops-prototype-oracle-${new Date().toISOString()}`,
      )
    ).id;
    ours = (await store.get(fileId)).data.pages[0]!;
    const home = frame({ name: 'Home', x: 0, y: 0, width: 360, height: 640 });
    const checkout = frame({ name: 'Checkout', x: 500, y: 0, width: 360, height: 640 });
    // shown in view mode explicitly (`false`): a link to it drops the flag
    const menu = frame({ name: 'Menu', x: 1000, y: 0, width: 240, height: 320 });
    (menu as unknown as Rec)['hideInViewer'] = false;
    const inHome = { parentId: home.id, frameId: home.id };
    const card = frame({ name: 'Card', ...inHome, x: 20, y: 20, width: 300, height: 200 });
    (card as unknown as Rec)['hideInViewer'] = true;
    const inCard = { parentId: card.id, frameId: card.id };
    const button = rect({ name: 'Buy', ...inHome, x: 20, y: 500, width: 120, height: 40 });
    const icon = rect({ name: 'Icon', ...inCard, x: 40, y: 40, width: 24, height: 24 });
    for (const s of [home, checkout, menu, card, button, icon]) ids[String(s.name)] = s.id;
    const seeded = await executeWrite({
      client,
      store,
      fileId,
      journal: null,
      lock: false,
      plan: raw(addAll(ours, [home, checkout, menu, card, button, icon])),
    });
    expect(seeded.status).toBe('written');
    const dup = planPages(await store.get(fileId), [
      { op: 'duplicate', pageId: ours, name: 'Theirs' },
    ]);
    const res = await executeWrite({
      client,
      store,
      fileId,
      journal: null,
      lock: false,
      plan: dup,
    });
    expect(res.status).toBe('written');
    theirs = dup.pages[0]!;
    initial = protoState(await client.getFile(fileId), ours);
    oracle = new PenpotOracle({
      baseUrl: CONF.baseUrl,
      token: CONF.token(),
      teamId: await resolveTeamId(CONF),
      timeoutMs: 40_000,
    });
    await oracle.start();
  }, 120_000);

  afterAll(async () => {
    await oracle?.stop();
    if (fileId) await client.deleteFile(fileId).catch(() => undefined);
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }, 60_000);

  /** Ours on our page (checked against the local result); theirs = the editor `events` on their page. */
  async function both(ops: unknown[], events: (file: ReplicaFile) => string[]) {
    const before = structuredClone(await store.get(fileId));
    const plan = planEdit(before, { pageId: ours, ops: ops as never });
    const res = await executeWrite({
      client,
      store,
      fileId,
      journal,
      lock: { dir: join(dir, 'locks') },
      plan,
    });
    expect(res.status, JSON.stringify(res.warnings)).toBe('written');
    writes.push(res.writeId!);
    const local = structuredClone(before);
    applyChanges(local, res.plan.changes);
    const server = await client.getFile(fileId);
    expect(compareReplicas(local, server)).toEqual([]);
    await oracle.open(fileId, theirs);
    for (const ev of events(server)) await oracle.emit(ev);
    expect(oracle.errors).toEqual([]);
    const after = await client.getFile(fileId);
    expect(protoState(after, ours)).toEqual(protoState(after, theirs));
    store.invalidate(fileId);
    return { plan, after };
  }

  const shapeOf = (id: Uuid) => `P.c.get(P.objects(), P.uuid('${id}'))`;
  const flowId = (f: ReplicaFile, page: Uuid, name: string) =>
    Object.values(
      ((f.data.pagesIndex[page] as unknown as Rec)['flows'] ?? {}) as Record<string, Rec>,
    ).find((x) => x['name'] === name)?.['id'] as string;

  it('add a navigate interaction (add-interaction: a flow starts at its board)', async () => {
    const { plan, after } = await both(
      [
        {
          op: 'add-interaction',
          ids: ids['Buy'],
          destination: ids['Checkout'],
          animation: { type: 'dissolve', duration: 250, easing: 'ease-out' },
        },
      ],
      (f) => {
        const i = (f.data.pagesIndex[ours]!.objects as unknown as Record<string, Rec>)[
          ids['Buy']!
        ]!['interactions'] as Rec[];
        return [
          `${INTER}.add_interaction(P.uuid('${theirs}'), P.uuid('${ids['Buy']}'), ${cljInteraction(i[0]!)})`,
        ];
      },
    );
    expect(plan.warnings.join('\n')).toMatch(/flow "Flow 1" now starts at "Home"/);
    expect(protoState(after, theirs)['flows']).toEqual(['Flow 1 → Home']);
  }, 180_000);

  it('add an overlay interaction (open-overlay: no second flow; the destination loses hideInViewer false)', async () => {
    await both(
      [
        {
          op: 'add-interaction',
          ids: ids['Icon'],
          action: 'open-overlay',
          destination: ids['Menu'],
          position: 'top-right',
          relativeTo: ids['Card'],
          closeOnClickOutside: true,
          backgroundOverlay: true,
          animation: { type: 'slide', direction: 'down' },
        },
        {
          op: 'add-interaction',
          ids: ids['Icon'],
          event: 'mouse-leave',
          action: 'close-overlay',
          destination: ids['Menu'],
        },
      ],
      (f) => {
        const i = (f.data.pagesIndex[ours]!.objects as unknown as Record<string, Rec>)[
          ids['Icon']!
        ]!['interactions'] as Rec[];
        return i.map(
          (x) =>
            `${INTER}.add_interaction(P.uuid('${theirs}'), P.uuid('${ids['Icon']}'), ${cljInteraction(x)})`,
        );
      },
    );
  }, 180_000);

  it('remove an interaction (remove-interaction by index)', async () => {
    await both([{ op: 'remove-interaction', ids: ids['Icon'], index: 1 }], () => [
      `${INTER}.remove_interaction(P.uuid('${theirs}'), ${shapeOf(ids['Icon']!)}, 1)`,
    ]);
  }, 180_000);

  it('flows: add, rename, remove (add-flow, rename-flow, remove-flow)', async () => {
    await both(
      [
        { op: 'add-flow', ids: ids['Checkout'], name: 'Buying' },
        { op: 'add-flow', ids: ids['Menu'] },
      ],
      () => [
        `${INTER}.add_flow(null, P.uuid('${theirs}'), 'Buying', P.uuid('${ids['Checkout']}'))`,
        `${INTER}.add_flow(null, P.uuid('${theirs}'), null, P.uuid('${ids['Menu']}'))`,
      ],
    );
    await both(
      [
        { op: 'rename-flow', ids: ids['Checkout'], name: 'Checkout flow' },
        { op: 'remove-flow', ids: ids['Menu'] },
      ],
      (f) => [
        `${INTER}.rename_flow(P.uuid('${flowId(f, theirs, 'Buying')}'), 'Checkout flow')`,
        `${INTER}.remove_flow(P.uuid('${theirs}'), P.uuid('${flowId(f, theirs, 'Flow 2')}'))`,
      ],
    );
  }, 180_000);

  it('export presets (the exports menu: + puts a png@1x first; set scale / suffix)', async () => {
    const set = (id: Uuid, js: string) =>
      `${SHAPES}.update_shapes(P.c.vector(P.uuid('${id}')), (s) => P.c.assoc(s, P.kw('exports'), ${js}))`;
    const png = (scale: number, suffix: string, type = 'png') =>
      `P.map({type: P.kw('${type}'), scale: ${scale}, suffix: ${JSON.stringify(suffix)}})`;
    await both(
      [
        { op: 'add-export', ids: ids['Icon'], type: 'svg' },
        { op: 'add-export', ids: ids['Icon'], scale: 2, suffix: '@2x' },
        { op: 'set', ids: ids['Home'], props: { exports: [{ type: 'pdf' }] } },
      ],
      () => [
        set(ids['Icon']!, `P.c.vector(${png(2, '@2x')}, ${png(1, '', 'svg')})`),
        set(ids['Home']!, `P.c.vector(${png(1, '', 'pdf')})`),
      ],
    );
    await both([{ op: 'remove-export', ids: ids['Icon'], index: 0 }], () => [
      set(ids['Icon']!, `P.c.vector(${png(1, '', 'svg')})`),
    ]);
  }, 180_000);

  it('change of action keeps the animation as set-action-type; manual overlay starts centred (set-overlay-pos-type)', async () => {
    const CTSI = `P.ns('app.common.types.shape.interactions')`;
    const upd = (index: number, fn: string) =>
      `${INTER}.update_interaction(${shapeOf(ids['Buy']!)}, ${index}, (i) => ${fn})`;
    // Buy #1 navigate with push, #2 navigate with a slide out + offset
    await both(
      [
        {
          op: 'add-interaction',
          ids: ids['Buy'],
          event: 'mouse-enter',
          destination: ids['Menu'],
          animation: { type: 'push', direction: 'up' },
        },
        {
          op: 'add-interaction',
          ids: ids['Buy'],
          event: 'mouse-leave',
          destination: ids['Menu'],
          animation: { type: 'slide', direction: 'left', way: 'out', offsetEffect: true },
        },
      ],
      (f) => {
        const i = (f.data.pagesIndex[ours]!.objects as unknown as Record<string, Rec>)[
          ids['Buy']!
        ]!['interactions'] as Rec[];
        return [1, 2].map(
          (k) =>
            `${INTER}.add_interaction(P.uuid('${theirs}'), P.uuid('${ids['Buy']}'), ${cljInteraction(i[k]!)})`,
        );
      },
    );
    // the editor's action select: `set-action-type` (push dropped, slide way / offset kept)
    const { plan } = await both(
      [
        { op: 'update-interaction', ids: ids['Buy'], index: 1, action: 'open-overlay' },
        { op: 'update-interaction', ids: ids['Buy'], index: 2, action: 'toggle-overlay' },
      ],
      () => [
        upd(1, `${CTSI}.set_action_type(i, P.kw('open-overlay'))`),
        upd(2, `${CTSI}.set_action_type(i, P.kw('toggle-overlay'))`),
      ],
    );
    expect(plan.warnings.join('\n')).toMatch(/animation push of "Buy" #1 dropped/);
    // the editor's position select → manual: centred over Buy's board, relative to Buy
    await both(
      [{ op: 'update-interaction', ids: ids['Buy'], index: 1, position: 'manual' }],
      () => [
        upd(
          1,
          `${CTSI}.set_overlay_pos_type(i, P.kw('manual'), ${shapeOf(ids['Buy']!)}, P.objects())`,
        ),
        upd(1, `${CTSI}.set_position_relative_to(i, P.uuid('${ids['Buy']}'))`),
      ],
    );
  }, 240_000);

  it('delete a board an interaction and a flow point at (delete-shapes)', async () => {
    const { after } = await both([{ op: 'delete', ids: ids['Checkout'] }], () => [
      `${SHAPES}.delete_shapes(P.uuid('${theirs}'), P.set([P.uuid('${ids['Checkout']}')]))`,
    ]);
    const st = protoState(after, theirs);
    expect(st['flows']).toEqual(['Flow 1 → Home']);
    expect(JSON.stringify(st['layers'])).not.toContain(ids['Checkout']!);
  }, 180_000);

  it('every write above undoes, newest first, back to the start', async () => {
    for (const writeId of [...writes].reverse()) {
      const undo = await executeUndo({
        client,
        store,
        fileId,
        journal,
        lock: { dir: join(dir, 'locks') },
        writeId,
      });
      expect(undo.status, JSON.stringify(undo.warnings)).toBe('written');
    }
    expect(protoState(await client.getFile(fileId), ours)).toEqual(initial);
  }, 180_000);
});
