/**
 * Booleans, masks and flatten against Penpot (`pnpm test:conformance --only
 * ops`; imported by conformance.test.ts).
 *
 * 1. The backend: bools added with a `reg-objects` (Penpot's own
 *    `update-bool-shape` on the JVM) over rects, rounded and rotated rects,
 *    ellipses and paths, every type. The stored content, selrect and points
 *    must equal penpot-geom's `boolShapeContent` / `pathShapeGeometry` (to
 *    float32 precision): the local replica is exact after a bool write.
 * 2. The editor (the oracle, components/conformance/oracle.ts): twin boards,
 *    one changed by `planEdit` + `executeWrite`, the other by the editor's own
 *    events (`create-bool`, `group-to-bool`, `change-bool-type`,
 *    `mask-group`, `unmask-group`, `convert-selected-to-path`). Their
 *    subtrees are compared attribute by attribute, relative to the board.
 *    The one attribute not compared exactly is a bool's / flattened path's
 *    `content`: the devenv editor computes it with its WASM renderer
 *    (`render-wasm` `math/bools.rs`, its own algorithm) where the backend and
 *    we use the CLJS one; their boxes must agree. Each of our writes is also
 *    checked against the local result and undone.
 */
import { mkdtempSync, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import {
  boolShapeContent,
  computeShapeGeometry,
  parsePathContent,
  pathSelrect,
  pathShapeGeometry,
} from '@penpot-tools/penpot-geom';
import { applyChanges } from '../apply/index.ts';
import { isPenpot221File, PenpotClient } from '../client/index.ts';
import { PenpotOracle } from '../components/conformance/oracle.ts';
import { compareReplicas } from '../conformance/compare.ts';
import { executeUndo, executeWrite } from '../execute.ts';
import { Journal } from '../journal.ts';
import { ReplicaStore } from '../replica.ts';
import { conformanceEnv, frontendInfo, resolveTeamId } from '../testing/conformance-env.ts';
import type { ReplicaFile, Shape, Uuid } from '../types.ts';
import { planEdit } from './plan.ts';
import { circle, frame, groupOf, path, rect, rotatedRect, ROOT_ID } from './test-helpers.ts';
import { barePlan } from '../testing/fixtures.ts';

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

const raw = barePlan;

const r3 = (n: number) => Math.round(n * 1000) / 1000;

function segs(content: unknown) {
  return parsePathContent(content as never).map((sg) =>
    sg.command === 'close-path'
      ? 'Z'
      : `${sg.command[0]}${Object.values(sg.params)
          .map((v) => r3(v as number))
          .join(',')}`,
  );
}

/** Path / bool content as rounded segments (the seed sends `M1,2`, a read returns `M1.0,2.0`). */
function pathsAsSegments(f: ReplicaFile): ReplicaFile {
  const c = structuredClone(f);
  for (const p of Object.values(c.data.pagesIndex))
    for (const s of Object.values(p.objects) as unknown as Rec[])
      if ((s['type'] === 'path' || s['type'] === 'bool') && s['content'] != null)
        s['content'] = segs(s['content']);
  return c;
}

describe.skipIf(!CONF.enabled)('bool content: penpot-geom vs the backend (reg-objects)', () => {
  let client: PenpotClient;
  let fileId: Uuid;

  beforeAll(async () => {
    client = new PenpotClient({ baseUrl: CONF.baseUrl, token: CONF.token() });
    fileId = (
      await client.createFile(CONF.projectId as Uuid, `bool-content-${new Date().toISOString()}`)
    ).id;
  }, 60_000);

  afterAll(async () => {
    if (fileId) await client.deleteFile(fileId).catch(() => undefined);
  }, 30_000);

  it('every type over rects, rounded / rotated rects, ellipses, paths, shared edges, holes, degenerate inputs', async () => {
    const store = new ReplicaStore(client);
    const pageId = (await store.get(fileId)).data.pages[0]!;
    const at = (ox: number, s: Shape): Shape => {
      if (s.type === 'path') return s;
      const o = s as unknown as Rec;
      return {
        ...s,
        ...computeShapeGeometry({
          x: (o['x'] as number) + ox,
          y: o['y'] as number,
          width: o['width'] as number,
          height: o['height'] as number,
          rotation: (o['rotation'] as number) ?? 0,
        }),
      } as Shape;
    };
    const scenes: Array<(ox: number) => Shape[]> = [
      (ox) => [
        at(ox, rect({ x: 0, y: 0, width: 100, height: 100 })),
        at(ox, circle({ x: 50, y: 50, width: 100, height: 100 })),
      ],
      (ox) => [
        at(
          ox,
          rect({ x: 0, y: 0, width: 120, height: 80, r1: 12, r2: 12, r3: 12, r4: 12 } as never),
        ),
        at(ox, rotatedRect({ x: 60, y: 20, width: 80, height: 50, rotation: 30 })),
        at(ox, circle({ x: -20, y: 40, width: 50, height: 50 })),
      ],
      (ox) => [
        at(ox, circle({ x: 0, y: 0, width: 100, height: 100 })),
        path({ d: `M${ox + 20},20L${ox + 120},50L${ox + 20},80Z` }),
      ],
      (ox) => [
        at(ox, rect({ x: 0, y: 0, width: 100, height: 100 })),
        at(ox, circle({ x: 25, y: 25, width: 50, height: 50 })),
      ],
      (ox) => [
        at(ox, rect({ x: 0, y: 0, width: 50, height: 50 })),
        at(ox, rect({ x: 50, y: 0, width: 50, height: 50 })),
      ],
      // one visible shape
      (ox) => [
        at(ox, rect({ x: 0, y: 0, width: 50, height: 50 })),
        at(ox, rect({ x: 25, y: 25, width: 50, height: 50, hidden: true } as never)),
      ],
      // degenerate: identical, near-coincident, touching, tangent, self-crossing
      (ox) => [
        at(ox, rect({ x: 0, y: 0, width: 100, height: 100 })),
        at(ox, rect({ x: 0, y: 0, width: 100, height: 100 })),
      ],
      (ox) => [
        at(ox, circle({ x: 0, y: 0, width: 100, height: 100 })),
        at(ox, circle({ x: 0, y: 0, width: 100, height: 100 })),
      ],
      (ox) => [
        at(ox, rect({ x: 0, y: 0, width: 100, height: 100 })),
        at(ox, rect({ x: 0.0001, y: 0, width: 100, height: 100.0001 })),
      ],
      (ox) => [
        at(ox, rect({ x: 0, y: 0, width: 50, height: 50 })),
        at(ox, rect({ x: 50, y: 50, width: 50, height: 50 })),
      ],
      (ox) => [
        at(ox, rect({ x: 0, y: 0, width: 50, height: 50 })),
        at(ox, circle({ x: 50, y: 0, width: 50, height: 50 })),
      ],
      (ox) => [
        at(ox, rect({ x: 0, y: 0, width: 100, height: 50 })),
        at(ox, rect({ x: 25, y: 50, width: 50, height: 50 })),
        at(ox, rect({ x: 0, y: 0, width: 50, height: 120 })),
      ],
      (ox) => [
        path({
          d: `M${ox},0L${ox + 150},0L${ox + 150},150L${ox},150ZM${ox + 40},40L${ox + 110},40L${ox + 110},110L${ox + 40},110Z`,
        }),
        path({
          d: `M${ox - 10},70C${ox + 50},-30 ${ox + 110},170 ${ox + 170},70C${ox + 110},-30 ${ox + 50},170 ${ox - 10},70Z`,
        }),
      ],
    ];
    const changes: Change[] = [];
    const bools: Uuid[] = [];
    let ox = 0;
    for (const scene of scenes) {
      for (const boolType of ['union', 'difference', 'intersection', 'exclude']) {
        const id = crypto.randomUUID() as Uuid;
        const kids = scene(ox).map((k) => ({ ...k, parentId: id }) as Shape);
        ox += 300;
        const bool = {
          id,
          type: 'bool',
          name: boolType,
          boolType,
          parentId: ROOT_ID,
          frameId: ROOT_ID,
          shapes: [],
          content: [],
          fills: [{ fillColor: '#000000', fillOpacity: 1 }],
          strokes: [],
          ...computeShapeGeometry({ x: 0, y: 0, width: 1, height: 1 }),
          // a bool has no box of its own
          x: null,
          y: null,
          width: null,
          height: null,
        } as unknown as Shape;
        changes.push(...addAll(pageId, [bool, ...kids]));
        changes.push({ type: 'reg-objects', pageId, shapes: [id] } as Change);
        bools.push(id);
      }
    }
    const res = await executeWrite({
      client,
      store,
      fileId,
      journal: null,
      lock: false,
      plan: raw(changes),
    });
    expect(res.status, JSON.stringify(res.warnings)).toBe('written');
    const server = await client.getFile(fileId);
    const objs = server.data.pagesIndex[pageId]!.objects as unknown as Record<string, Rec>;
    const lookup = (id: string) => objs[id] as never;
    const v221 = isPenpot221File(server);
    const problems: string[] = [];
    const inexact: string[] = [];
    for (const id of bools) {
      const b = objs[id]!;
      const report: { inexact?: boolean } = {};
      const local = boolShapeContent(b as never, lookup, report, !v221);
      const geo = pathShapeGeometry(b as never, local, !v221);
      // coincident curves: not reproducible bit for bit, flagged (the replica re-reads)
      if (report.inexact) {
        inexact.push(`${String(b['name'])} #${bools.indexOf(id)}`);
        continue;
      }
      const a = segs(b['content']).join(' ');
      const l = segs(local).join(' ');
      if (a !== l)
        problems.push(`${String(b['name'])} #${bools.indexOf(id)}: content\n  ${a}\n  ${l}`);
      const out: string[] = [];
      const sr = b['selrect'] as Rec;
      for (const k of ['x', 'y', 'width', 'height'] as const)
        if (Math.abs((sr[k] as number) - geo.selrect[k]) > 1e-3) out.push(`selrect.${k}`);
      if (out.length) problems.push(`${String(b['name'])}: ${out.join(', ')}`);
    }
    expect(problems).toEqual([]);
    // only the identical circles (diff / intersect / exclude) and the
    // self-crossing curves meet that case
    expect(inexact.length).toBeLessThanOrEqual(8);
    expect(inexact.length).toBeGreaterThan(0);
    // the write said so, and the store re-read: its replica is the stored file
    expect((res.warnings ?? []).join('\n')).toMatch(/run along each other/);
    // and the store's replica (local applier) equals the stored file
    expect(
      compareReplicas(pathsAsSegments(await store.get(fileId)), pathsAsSegments(server)),
    ).toEqual([]);
  }, 120_000);
});

describe.skipIf(!CONF.enabled)('type changes in one session (no re-read between writes)', () => {
  it('group → bool, flatten, then both undone: each write validates against the stored types', async () => {
    const client = new PenpotClient({ baseUrl: CONF.baseUrl, token: CONF.token() });
    const store = new ReplicaStore(client);
    const dir = mkdtempSync(join(tmpdir(), 'penpot-bool-types-'));
    const journal = new Journal({ dir: join(dir, 'journal') });
    const lock = { dir: join(dir, 'locks') };
    const fileId = (
      await client.createFile(CONF.projectId as Uuid, `bool-types-${new Date().toISOString()}`)
    ).id;
    try {
      const pageId = (await store.get(fileId)).data.pages[0]!;
      const a = rect({ name: 'a', x: 0, y: 0, width: 50, height: 50 });
      const b = circle({ name: 'b', x: 25, y: 25, width: 50, height: 50 });
      const g = groupOf([a, b], { name: 'G' });
      a.parentId = g.id;
      b.parentId = g.id;
      const seed = await executeWrite({
        client,
        store,
        fileId,
        journal: null,
        lock: false,
        plan: raw(addAll(pageId, [g, a, b])),
      });
      expect(seed.status).toBe('written');
      const write = async (ops: unknown[]) => {
        const plan = planEdit(await store.get(fileId), { pageId, ops: ops as never });
        const r = await executeWrite({ client, store, fileId, journal, lock, plan });
        expect(r.status, JSON.stringify(r.warnings)).toBe('written');
        return r.writeId!;
      };
      const w1 = await write([{ op: 'boolean', ids: g.id, type: 'union' }]);
      const w2 = await write([{ op: 'flatten', ids: g.id }]);
      for (const writeId of [w2, w1]) {
        const u = await executeUndo({ client, store, fileId, journal, lock, writeId });
        expect(u.status, JSON.stringify(u.warnings)).toBe('written');
      }
      const objs = (await client.getFile(fileId)).data.pagesIndex[pageId]!
        .objects as unknown as Record<string, Rec>;
      expect(objs[g.id]).toMatchObject({ type: 'group', shapes: [a.id, b.id] });
    } finally {
      await client.deleteFile(fileId).catch(() => undefined);
      await fs.rm(dir, { recursive: true, force: true });
    }
  }, 120_000);
});

describe.skipIf(!CONF.enabled)('undo of a boolean after reading the file again', () => {
  it('shapes that do not meet, and a single visible shape', async () => {
    const client = new PenpotClient({ baseUrl: CONF.baseUrl, token: CONF.token() });
    const dir = mkdtempSync(join(tmpdir(), 'penpot-bool-empty-'));
    const journal = new Journal({ dir: join(dir, 'journal') });
    const lock = { dir: join(dir, 'locks') };
    const fileId = (
      await client.createFile(CONF.projectId as Uuid, `bool-empty-${new Date().toISOString()}`)
    ).id;
    try {
      const store = () => new ReplicaStore(client);
      const pageId = (await client.getFile(fileId)).data.pages[0]!;
      const groups = [{ x: 380 }, { x: 310, hidden: true }].map((second, i) => {
        const kids = [
          rect({ name: 'a', x: 300, y: 400 + 100 * i, width: 20, height: 20 }),
          rect({ name: 'b', y: 400 + 100 * i, width: 20, height: 20, ...second } as never),
        ];
        const g = groupOf(kids, { name: `G${i}` });
        for (const k of kids) k.parentId = g.id;
        return [g, ...kids];
      });
      const seed = await executeWrite({
        client,
        store: store(),
        fileId,
        journal: null,
        lock: false,
        plan: raw(addAll(pageId, groups.flat())),
      });
      expect(seed.status).toBe('written');
      const types = async () => {
        const objs = (await client.getFile(fileId)).data.pagesIndex[pageId]!.objects;
        return groups.map(([g]) => objs[g!.id]!.type);
      };
      const write = async (ops: unknown[]) => {
        const plan = planEdit(await store().get(fileId), { pageId, ops: ops as never });
        const r = await executeWrite({ client, store: store(), fileId, journal, lock, plan });
        expect(r.status, JSON.stringify(r.warnings)).toBe('written');
        return r.writeId!;
      };
      const [empty, single] = groups.map(([g]) => g!.id);
      const writes = [
        await write([
          { op: 'boolean', ids: empty, type: 'intersection' },
          { op: 'boolean', ids: single, type: 'union' },
        ]),
        // on 2.21 the box of an empty boolean depends on where it was
        await write([{ op: 'boolean', ids: empty, type: 'difference' }]),
      ];
      expect(await types()).toEqual(['bool', 'bool']);
      for (const writeId of writes.reverse()) {
        const u = await executeUndo({ client, store: store(), fileId, journal, lock, writeId });
        expect(u.status, JSON.stringify(u.failedPreconditions ?? u.warnings)).toBe('written');
      }
      expect(await types()).toEqual(['group', 'group']);
    } finally {
      await client.deleteFile(fileId).catch(() => undefined);
      await fs.rm(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe.skipIf(!CONF.enabled)('undo of an approximate boolean', () => {
  it('a toggle (pill minus the circle on its end): create, change type, both undone for real', async () => {
    const client = new PenpotClient({ baseUrl: CONF.baseUrl, token: CONF.token() });
    const store = new ReplicaStore(client);
    const dir = mkdtempSync(join(tmpdir(), 'penpot-bool-undo-'));
    const journal = new Journal({ dir: join(dir, 'journal') });
    const lock = { dir: join(dir, 'locks') };
    const fileId = (
      await client.createFile(CONF.projectId as Uuid, `bool-undo-${new Date().toISOString()}`)
    ).id;
    try {
      const pageId = (await store.get(fileId)).data.pages[0]!;
      const pill = rect({ name: 'pill', x: 0, y: 0, width: 120, height: 40 });
      Object.assign(pill, { r1: 20, r2: 20, r3: 20, r4: 20 });
      const knob = circle({ name: 'knob', x: 80, y: 0, width: 40, height: 40 });
      const seed = await executeWrite({
        client,
        store,
        fileId,
        journal: null,
        lock: false,
        plan: raw(addAll(pageId, [pill, knob])),
      });
      expect(seed.status).toBe('written');
      const before = await client.getFile(fileId);
      const objsOf = (f: ReplicaFile) =>
        f.data.pagesIndex[pageId]!.objects as unknown as Record<string, Rec>;
      const write = async (ops: unknown[]) => {
        const plan = planEdit(await store.get(fileId), { pageId, ops: ops as never });
        const r = await executeWrite({ client, store, fileId, journal, lock, plan });
        expect(r.status, JSON.stringify(r.warnings)).toBe('written');
        return r;
      };
      const w1 = await write([{ op: 'boolean', ids: [pill.id, knob.id], type: 'difference' }]);
      expect((w1.warnings ?? []).join('\n')).toMatch(/run along each other/);
      const boolId = Object.values(objsOf(await client.getFile(fileId))).find(
        (o) => o['type'] === 'bool',
      )!['id'] as string;
      const w2 = await write([{ op: 'boolean', ids: boolId, type: 'exclude' }]);
      const changed = objsOf(await client.getFile(fileId))[boolId]!;
      expect(changed['boolType']).toBe('exclude');

      const u2 = await executeUndo({ client, store, fileId, journal, lock, writeId: w2.writeId });
      expect(u2.refused, JSON.stringify(u2.warnings)).toEqual([]);
      expect(u2.status).toBe('written');
      expect(objsOf(await client.getFile(fileId))[boolId]!['boolType']).toBe('difference');

      const u1 = await executeUndo({ client, store, fileId, journal, lock, writeId: w1.writeId });
      expect(u1.refused, JSON.stringify(u1.warnings)).toEqual([]);
      expect(u1.status).toBe('written');
      const after = objsOf(await client.getFile(fileId));
      expect(after[boolId]).toBeUndefined();
      expect(after[pill.id]!['parentId']).toBe(ROOT_ID);
      expect(after[knob.id]!['parentId']).toBe(ROOT_ID);
      expect(after[ROOT_ID]!['shapes']).toEqual(objsOf(before)[ROOT_ID]!['shapes']);
    } finally {
      await client.deleteFile(fileId).catch(() => undefined);
      await fs.rm(dir, { recursive: true, force: true });
    }
  }, 120_000);
});

// ---------------------------------------------------------------------------
// the editor
// ---------------------------------------------------------------------------

interface Twin {
  ours: Uuid;
  theirs: Uuid;
  /** shape ids by name, per board */
  o: Record<string, Uuid>;
  t: Record<string, Uuid>;
}

/** A board's subtree, ids replaced by names, geometry relative to the board, content as its box. */
function structure(file: ReplicaFile, pageId: Uuid, boardId: Uuid): unknown {
  const objs = file.data.pagesIndex[pageId]!.objects as unknown as Record<string, Rec>;
  const board = objs[boardId]!;
  const bx = (board['selrect'] as Rec)['x'] as number;
  const by = (board['selrect'] as Rec)['y'] as number;
  const rel = (p: Rec) => ({ x: r3((p['x'] as number) - bx), y: r3((p['y'] as number) - by) });
  const walk = (id: string): Rec => {
    const s = objs[id]!;
    const sr = s['selrect'] as Rec;
    const out: Rec = {
      name: s['name'],
      type: s['type'],
      // the WASM editor leaves `boolType` on a flattened bool; Penpot's own
      // `convert-to-path` (and we) drop it (docs/penpot-deviations.md)
      boolType: s['type'] === 'bool' ? (s['boolType'] ?? null) : null,
      maskedGroup: s['maskedGroup'] ?? null,
      fills: s['fills'] ?? [],
      strokes: s['strokes'] ?? [],
      constraintsH: s['constraintsH'] ?? null,
      constraintsV: s['constraintsV'] ?? null,
      hidden: s['hidden'] ?? null,
      box:
        s['x'] == null
          ? null
          : [
              r3((s['x'] as number) - bx),
              r3((s['y'] as number) - by),
              r3(s['width'] as number),
              r3(s['height'] as number),
            ],
      radius: ['r1', 'r2', 'r3', 'r4'].map((k) => s[k] ?? null),
      selrect: { ...rel(sr), width: r3(sr['width'] as number), height: r3(sr['height'] as number) },
      points: (s['points'] as Rec[]).map(rel),
      transform: s['transform'],
      children: ((s['shapes'] as string[] | undefined) ?? []).map(walk),
    };
    if (s['type'] === 'bool' || s['type'] === 'path') {
      const b = pathSelrect(parsePathContent(s['content'] as never));
      out['contentBox'] = { ...rel(b as unknown as Rec), width: r3(b.width), height: r3(b.height) };
    }
    return out;
  };
  return ((board['shapes'] as string[]) ?? []).map(walk);
}

/** Structural differences; numbers within `tol` (WASM vs CLJS bool content moves boxes by < 0.1 px). */
function differences(a: unknown, b: unknown, path = '', tol = 0.1): string[] {
  if (typeof a === 'number' && typeof b === 'number')
    return Math.abs(a - b) <= tol ? [] : [`${path}: ${a} ≠ ${b}`];
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object')
    return a === b ? [] : [`${path}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`];
  if (Array.isArray(a) !== Array.isArray(b)) return [`${path}: shape differs`];
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const out: string[] = [];
  for (const k of keys) {
    const name = Array.isArray(a) ? `${path}[${k}]` : `${path}.${k}`;
    out.push(...differences((a as Rec)[k], (b as Rec)[k], name, tol));
  }
  return out;
}

describe.skipIf(!devBuild)('booleans, masks and flatten vs the Penpot editor (oracle)', () => {
  let client: PenpotClient;
  let store: ReplicaStore;
  let oracle: PenpotOracle;
  let journal: Journal;
  let dir: string;
  let fileId: Uuid;
  let pageId: Uuid;
  const twins: Record<string, Twin> = {};
  const CASES = [
    'union',
    'difference',
    'group-to-bool',
    'type',
    'mask',
    'mask-group',
    'unmask',
    'flatten-bool',
    'flatten-rect',
  ];

  function scene(
    name: string,
    x: number,
    y: number,
  ): { board: Shape; all: Shape[]; ids: Record<string, Uuid> } {
    const board = frame({ name, x, y, width: 400, height: 260 });
    const inB = { parentId: board.id, frameId: board.id };
    const a = rect({
      name: 'A',
      ...inB,
      x: x + 10,
      y: y + 10,
      width: 100,
      height: 100,
      fills: [{ fillColor: '#ff0000', fillOpacity: 1 }],
    } as never);
    const b = circle({
      name: 'B',
      ...inB,
      x: x + 60,
      y: y + 60,
      width: 100,
      height: 100,
      fills: [{ fillColor: '#00ff00', fillOpacity: 1 }],
    });
    const c = rect({
      name: 'C',
      ...inB,
      x: x + 200,
      y: y + 10,
      width: 50,
      height: 50,
      r1: 8,
      r2: 8,
      r3: 8,
      r4: 8,
    } as never);
    const gx = rect({ name: 'gx', ...inB, x: x + 200, y: y + 100, width: 60, height: 60 } as never);
    const gy = circle({ name: 'gy', ...inB, x: x + 230, y: y + 130, width: 60, height: 60 });
    const g = groupOf([gx, gy], { name: 'G', ...inB });
    gx.parentId = g.id;
    gy.parentId = g.id;
    const all = [board, a, b, c, g, gx, gy];
    return { board, all, ids: Object.fromEntries(all.map((s) => [String(s.name), s.id])) };
  }

  beforeAll(async () => {
    client = new PenpotClient({ baseUrl: CONF.baseUrl, token: CONF.token() });
    store = new ReplicaStore(client);
    dir = mkdtempSync(join(tmpdir(), 'penpot-bool-conf-'));
    journal = new Journal({ dir: join(dir, 'journal') });
    fileId = (
      await client.createFile(CONF.projectId as Uuid, `ops-bool-oracle-${new Date().toISOString()}`)
    ).id;
    pageId = (await store.get(fileId)).data.pages[0]!;
    const changes: Change[] = [];
    CASES.forEach((c, i) => {
      const o = scene(`ours ${c}`, 0, i * 400);
      const t = scene(`theirs ${c}`, 600, i * 400);
      changes.push(...addAll(pageId, o.all), ...addAll(pageId, t.all));
      twins[c] = { ours: o.board.id, theirs: t.board.id, o: o.ids, t: t.ids };
    });
    const res = await executeWrite({
      client,
      store,
      fileId,
      journal: null,
      lock: false,
      plan: raw(changes),
    });
    expect(res.status).toBe('written');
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

  /** Plan `ops` on the store's replica and write them (`journalled`: so executeUndo can revert it). */
  async function write(ops: unknown[], journalled = false) {
    const before = structuredClone(await store.get(fileId));
    const plan = planEdit(before, { pageId, ops: ops as never });
    const res = await executeWrite({
      client,
      store,
      fileId,
      journal: journalled ? journal : null,
      lock: journalled ? { dir: join(dir, 'locks') } : false,
      plan,
    });
    expect(res.status, JSON.stringify(res.warnings)).toBe('written');
    expect((res.warnings ?? []).filter((w) => /approximate/.test(w))).toEqual([]);
    return { before, res, plan };
  }

  /**
   * Ours: `ops` on our board (checked against the local result, undone at
   * the end); theirs: the editor `event`. The two boards must agree.
   */
  async function both(name: string, ops: unknown[], event: string) {
    const tw = twins[name]!;
    const { before, res } = await write(ops, true);
    const local = structuredClone(before);
    applyChanges(local, res.plan.changes);
    const server = await client.getFile(fileId);
    expect(compareReplicas(pathsAsSegments(local), pathsAsSegments(server))).toEqual([]);
    await oracle.open(fileId, pageId);
    await oracle.emit(event);
    expect(oracle.errors).toEqual([]);
    const after = await client.getFile(fileId);
    const a = structure(after, pageId, tw.ours);
    const b = structure(after, pageId, tw.theirs);
    const diffs = differences(a, b);
    // the undo puts our board back as it was
    const undo = await executeUndo({
      client,
      store,
      fileId,
      journal,
      lock: { dir: join(dir, 'locks') },
      writeId: res.writeId,
    });
    expect(undo.status, JSON.stringify(undo.warnings)).toBe('written');
    const back = await client.getFile(fileId);
    expect(
      differences(structure(back, pageId, tw.ours), structure(before, pageId, tw.ours), '', 1e-3),
    ).toEqual([]);
    return { diffs, after };
  }

  const ids = (tw: Twin, side: 'o' | 't', names: string[]) =>
    `P.set([${names.map((n) => `'${tw[side][n]}'`).join(',')}].map(P.uuid))`;
  const BOOL = `P.ns('app.main.data.workspace.bool')`;
  const GROUPS = `P.ns('app.main.data.workspace.groups')`;

  for (const type of ['union', 'difference'] as const) {
    it(`create a ${type} (create-bool)`, async () => {
      const tw = twins[type]!;
      const { diffs } = await both(
        type,
        [{ op: 'boolean', ids: [tw.o['A'], tw.o['B']], type }],
        `${BOOL}.create_bool(P.kw('${type}'), P.kw('ids'), ${ids(tw, 't', ['A', 'B'])})`,
      );
      expect(diffs).toEqual([]);
    }, 180_000);
  }

  it('group to bool (group-to-bool)', async () => {
    const tw = twins['group-to-bool']!;
    const { diffs } = await both(
      'group-to-bool',
      [{ op: 'boolean', ids: tw.o['G'], type: 'intersection' }],
      `${BOOL}.group_to_bool(P.uuid('${tw.t['G']}'), P.kw('intersection'))`,
    );
    expect(diffs).toEqual([]);
  }, 180_000);

  it('change the type of a bool (change-bool-type)', async () => {
    const tw = twins['type']!;
    // both twins get the same union first (ours)
    const made = await write([
      { op: 'boolean', ids: [tw.o['A'], tw.o['B']], type: 'union' },
      { op: 'boolean', ids: [tw.t['A'], tw.t['B']], type: 'union' },
    ]);
    const [o, t] = [made.plan.results[0]!.created[0]!, made.plan.results[1]!.created[0]!];
    const { diffs } = await both(
      'type',
      [{ op: 'boolean', ids: o, type: 'exclude' }],
      `${BOOL}.change_bool_type(P.uuid('${t}'), P.kw('exclude'))`,
    );
    expect(diffs).toEqual([]);
  }, 180_000);

  it('mask a selection (mask-group: a new "Mask" group, the bottom shape masks)', async () => {
    const tw = twins['mask']!;
    const { diffs } = await both(
      'mask',
      [{ op: 'mask', ids: [tw.o['C'], tw.o['A']] }],
      `${GROUPS}.mask_group(${ids(tw, 't', ['C', 'A'])})`,
    );
    expect(diffs).toEqual([]);
  }, 180_000);

  it('mask an existing group (mask-group on one group)', async () => {
    const tw = twins['mask-group']!;
    const { diffs } = await both(
      'mask-group',
      [{ op: 'mask', ids: tw.o['G'] }],
      `${GROUPS}.mask_group(${ids(tw, 't', ['G'])})`,
    );
    expect(diffs).toEqual([]);
  }, 180_000);

  it('unmask (unmask-group)', async () => {
    const tw = twins['unmask']!;
    await write([
      { op: 'mask', ids: tw.o['G'] },
      { op: 'mask', ids: tw.t['G'] },
    ]);
    const { diffs } = await both(
      'unmask',
      [{ op: 'unmask', ids: tw.o['G'] }],
      `${GROUPS}.unmask_group(${ids(tw, 't', ['G'])})`,
    );
    expect(diffs).toEqual([]);
  }, 180_000);

  it('flatten a bool (convert-selected-to-path)', async () => {
    const tw = twins['flatten-bool']!;
    const made = await write([
      { op: 'boolean', ids: [tw.o['A'], tw.o['B']], type: 'difference' },
      { op: 'boolean', ids: [tw.t['A'], tw.t['B']], type: 'difference' },
    ]);
    const [o, t] = [made.plan.results[0]!.created[0]!, made.plan.results[1]!.created[0]!];
    const { diffs } = await both(
      'flatten-bool',
      [{ op: 'flatten', ids: o }],
      `P.ns('app.main.data.workspace.path.shapes_to_path').convert_selected_to_path(P.set([P.uuid('${t}')]))`,
    );
    expect(diffs).toEqual([]);
  }, 180_000);

  it('flatten a rounded rect and an ellipse (convert-selected-to-path)', async () => {
    const tw = twins['flatten-rect']!;
    const { diffs } = await both(
      'flatten-rect',
      [{ op: 'flatten', ids: [tw.o['C'], tw.o['B']] }],
      `P.ns('app.main.data.workspace.path.shapes_to_path').convert_selected_to_path(${ids(tw, 't', ['C', 'B'])})`,
    );
    expect(diffs).toEqual([]);
  }, 180_000);
});
