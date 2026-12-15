import { mkdtempSync, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { executeUndo, executeWrite } from '../execute.ts';
import { isDerivedTokenWrite } from './resync.ts';
import { Journal } from '../journal.ts';
import { ReplicaStore } from '../replica.ts';
import { FakePenpotClient } from '../testing/fake-client.ts';
import { frame, makeFile, objectsOf, rect, seed } from '../testing/fixtures.ts';
import type { ReplicaFile } from '../types.ts';
import { planApplyToken } from './apply.ts';
import { tokenLibraryDiff } from './describe.ts';
import { planTokens } from './ops.ts';
import { withTokens } from './testing.ts';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true });
});

const fill = (c: string, o = 1) => [{ fillColor: c, fillOpacity: o }];

function setup() {
  const f = makeFile();
  const board = frame({ name: 'Board' });
  const a = rect({
    name: 'See all',
    parentId: board.id,
    frameId: board.id,
    fills: fill('#0b6e8a'),
    appliedTokens: { fill: 'color.primary' },
  });
  const b = rect({
    name: 'Switch',
    parentId: board.id,
    frameId: board.id,
    fills: fill('#0b6e8a'),
    appliedTokens: { fill: 'color.primary' },
  });
  seed(f, f.pageId, [board, a, b]);
  withTokens(f, { core: { 'color.primary': ['color', '#0b6e8a'] } }, { activeSets: ['core'] });
  const client = new FakePenpotClient([f]);
  const store = new ReplicaStore(client);
  const dir = mkdtempSync(join(tmpdir(), 'penpot-resync-'));
  dirs.push(dir);
  const journal = new Journal({ dir: join(dir, 'journal') });
  const common = { client, store, fileId: f.id, journal, lock: { dir: join(dir, 'locks') } };
  return { f, a, b, client, store, common };
}

const tokenValue = (file: ReplicaFile) =>
  file.tokens!.sets[0]!.tokens.find((t) => t.name === 'color.primary')!.value;

describe('token re-sync', () => {
  it('undoing a token update re-applies the old value to layers whose own undo was refused', async () => {
    const { f, a, b, client, store, common } = setup();
    const upd = planTokens(await store.get(f.id), {
      op: 'update-token',
      name: 'color.primary',
      value: '#7a3fb8',
    });
    expect(upd.atomic).toBe(true);
    const w = await executeWrite({ ...common, plan: upd });
    expect(w.status).toBe('written');
    expect(objectsOf(client.server(f.id), f.pageId)[b.id]!['fills']).toEqual(fill('#7a3fb8'));

    // Someone edits Switch afterwards: its part of the undo is refused.
    client.externalEdit(f.id, [
      {
        type: 'mod-obj',
        pageId: f.pageId,
        id: b.id,
        operations: [{ type: 'set', attr: 'fills', val: fill('#7a3fb8', 0.9) }],
      } as Change,
    ]);
    const u = await executeUndo({ ...common, writeId: w.writeId });
    expect(u.status).toBe('written');
    // a token write is undone at the token level: nothing refused, all re-resolved
    expect(u.refused).toEqual([]);
    expect(u.tokenLevel).toMatch(
      /undone at the token level: 1 token library change\(s\) reverted \(color\.primary → #0b6e8a in [^)]+\), then 2 layer\(s\) re-resolved .*; 1 layer\(s\) changed since the write \(fills\) are not reverted/,
    );
    expect(u.plan.warnings.join('\n')).toMatch(/token values re-applied to 2 layer/);

    const server = client.server(f.id);
    expect(tokenValue(server)).toBe('#0b6e8a');
    const objs = objectsOf(server, f.pageId);
    expect(objs[a.id]!['fills']).toEqual(fill('#0b6e8a'));
    // the refused layer follows the token too: no stale #7a3fb8 left
    expect(objs[b.id]!['fills']).toEqual(fill('#0b6e8a'));
  });

  it('a token write whose reflowed board changed height since is undone, not refused', async () => {
    const f = makeFile();
    const board = frame({
      name: 'Column',
      width: 200,
      height: 40,
      layout: 'flex',
      layoutFlexDir: 'column',
      layoutGap: { rowGap: 0, columnGap: 0 },
      layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
      layoutItemVSizing: 'auto',
    });
    const box = rect({
      name: 'Box',
      width: 200,
      height: 40,
      parentId: board.id,
      frameId: board.id,
      appliedTokens: { height: 'size.box' },
    });
    seed(f, f.pageId, [board, box]);
    withTokens(f, { core: { 'size.box': ['sizing', '40'] } }, { activeSets: ['core'] });
    const client = new FakePenpotClient([f]);
    const store = new ReplicaStore(client);
    const dir = mkdtempSync(join(tmpdir(), 'penpot-resync-'));
    dirs.push(dir);
    const common = {
      client,
      store,
      fileId: f.id,
      journal: new Journal({ dir: join(dir, 'journal') }),
      lock: { dir: join(dir, 'locks') },
    };
    const w = await executeWrite({
      ...common,
      plan: planTokens(await store.get(f.id), {
        op: 'update-token',
        name: 'size.box',
        value: '80',
      }),
    });
    expect(w.status).toBe('written');
    const h = (id: string) => objectsOf(client.server(f.id), f.pageId)[id]!['height'];
    expect([h(box.id), h(board.id)]).toEqual([80, 80]);
    // a later, unrelated write reflowed the board: its height is not the write's any more
    client.externalEdit(f.id, [
      {
        type: 'mod-obj',
        pageId: f.pageId,
        id: board.id,
        operations: [{ type: 'set', attr: 'height', val: 95 }],
      } as Change,
    ]);
    const u = await executeUndo({ ...common, writeId: w.writeId });
    expect(u.status).toBe('written');
    expect(u.refused).toEqual([]);
    // a hugging board's height is the layout's, not an edit: a plain undo that
    // re-lays the board out (not the token-level fallback)
    expect(u.tokenLevel).toBeUndefined();
    const t = client.server(f.id).tokens!.sets[0]!.tokens.find((x) => x.name === 'size.box')!;
    expect(t.value).toBe('40');
    expect([h(box.id), h(board.id)]).toEqual([40, 40]);
  });

  it('a write that also edits appliedTokens is undone layer by layer as before', async () => {
    const { f, b, client, store, common } = setup();
    const w = await executeWrite({
      ...common,
      // remaps appliedTokens on the layers: not derivable from the library alone
      plan: planTokens(await store.get(f.id), {
        op: 'rename-token',
        name: 'color.primary',
        newName: 'color.main',
      }),
    });
    expect(w.status, w.warnings?.join('\n')).toBe('written');
    client.externalEdit(f.id, [
      {
        type: 'mod-obj',
        pageId: f.pageId,
        id: b.id,
        operations: [{ type: 'set', attr: 'appliedTokens', val: {} }],
      } as Change,
    ]);
    const u = await executeUndo({ ...common, writeId: w.writeId });
    expect(u.tokenLevel).toBeUndefined();
    expect(u.refused.join('\n')).toMatch(/Switch/);
  });

  it('a token update is all or nothing: a layer changed since the read refuses it whole', async () => {
    const { f, b, client, store, common } = setup();
    const upd = planTokens(await store.get(f.id), {
      op: 'update-token',
      name: 'color.primary',
      value: '#7a3fb8',
    });
    client.externalEdit(f.id, [
      {
        type: 'mod-obj',
        pageId: f.pageId,
        id: b.id,
        operations: [{ type: 'set', attr: 'fills', val: fill('#123456') }],
      } as Change,
    ]);
    const w = await executeWrite({ ...common, plan: upd });
    expect(w.status).toBe('refused');
    expect(tokenValue(client.server(f.id))).toBe('#0b6e8a');
  });

  it('a component stamped by the propagation is still a derived token write', () => {
    const setToken = {
      type: 'set-token',
      setId: 's',
      tokenId: 't',
      attrs: null,
    } as unknown as Change;
    const fills = {
      type: 'mod-obj',
      pageId: 'p',
      id: 'x',
      operations: [{ type: 'set', attr: 'fills', val: [] }],
    } as unknown as Change;
    const touch = {
      type: 'mod-component',
      id: 'c',
      modifiedAt: '2026-12-08T00:00:00.000Z',
      variantId: 'v',
    } as unknown as Change;
    expect(isDerivedTokenWrite([setToken, fills, touch])).toBe(true);
    // a rename of the component is not
    const rename = { type: 'mod-component', id: 'c', name: 'New' } as unknown as Change;
    expect(isDerivedTokenWrite([setToken, fills, rename])).toBe(false);
  });

  it('leaves plans that do not touch the token library alone', async () => {
    const { f, a, store, common, client } = setup();
    const rename = {
      type: 'mod-obj',
      pageId: f.pageId,
      id: a.id,
      operations: [{ type: 'set', attr: 'name', val: 'X' }],
    } as Change;
    const w = await executeWrite({
      ...common,
      plan: {
        changes: [rename],
        inverse: [],
        preconditions: [],
        diff: [],
        warnings: [],
        rootIds: [],
      },
    });
    void store;
    const u = await executeUndo({ ...common, writeId: w.writeId });
    expect(u.plan.changes).toHaveLength(1);
    expect(objectsOf(client.server(f.id), f.pageId)[a.id]!['name']).toBe('See all');
  });
});

describe('undoing a write that added tokens and then edited their set', () => {
  it('create-token + update-set is undone (the tokens the undo deletes are not "wiped")', async () => {
    const s = setup();
    const before = structuredClone((await s.store.get(s.f.id)).tokens);
    const w = await executeWrite({
      ...s.common,
      plan: planTokens(await s.store.get(s.f.id), [
        { op: 'create-token', set: 'core', name: 'color.extra', type: 'color', value: '#123456' },
        { op: 'update-set', set: 'core', description: 'with extra' },
      ]),
    });
    expect(w.status).toBe('written');
    const u = await executeUndo({ ...s.common, writeId: w.writeId });
    expect(u.status, (u.warnings ?? []).join('\n')).toBe('written');
    expect(s.client.server(s.f.id).tokens).toEqual(before);
  });
});

describe('undoing a write that added tokens layers now link', () => {
  async function imported() {
    const s = setup();
    const imp = planTokens(await s.store.get(s.f.id), {
      op: 'import-dtcg',
      setName: 'brand',
      activate: true,
      json: { brand: { accent: { $value: '#ff5500', $type: 'color' } } },
    });
    const w = await executeWrite({ ...s.common, plan: imp });
    expect(w.status).toBe('written');
    // a layer links the imported token afterwards
    const link = planApplyToken(await s.store.get(s.f.id), {
      pageId: s.f.pageId,
      shapeIds: [s.a.id],
      token: 'brand.accent',
    });
    expect((await executeWrite({ ...s.common, plan: link })).status).toBe('written');
    return { ...s, importId: w.writeId };
  }

  const missing = (id: string) =>
    `token "brand.accent" is not in the token library (deleted, or its import undone): 1 layer still links it and keeps the value it gave ("See all" ${id}); unlink: tokens {ops:[{op:"unapply", token:"brand.accent", ids:["${id}"]}]}, or create the token again`;

  it('the undo says which layers keep the link, with the call that unlinks them (dry run too)', async () => {
    const s = await imported();
    const pre = structuredClone(await s.store.get(s.f.id));
    const dry = await executeUndo({ ...s.common, writeId: s.importId, dryRun: true });
    // the result's warnings: the run's and the plan's (as the MCP prints them)
    const said = (r: { warnings?: string[]; plan: { warnings: string[] } }) => [
      ...(r.warnings ?? []),
      ...r.plan.warnings,
    ];
    expect(said(dry)).toContain(missing(s.a.id));
    // what the dry run would revert in the library (no layer diff to show it)
    expect(tokenLibraryDiff(pre, dry.preview!)).toEqual([
      '- set "brand" (1 token: "brand.accent")',
      '~ active sets: core, brand → core',
    ]);
    const u = await executeUndo({ ...s.common, writeId: s.importId });
    expect(u.status).toBe('written');
    expect(said(u)).toContain(missing(s.a.id));
    // a later token write says the token is gone, not "not in any active set"
    const later = planTokens(await s.store.get(s.f.id), {
      op: 'create-set',
      name: 'later',
      tokens: [{ name: 'x.y', type: 'color', value: '#123456' }],
    });
    expect(later.warnings).toContain(missing(s.a.id));
    expect(later.warnings.join()).not.toMatch(/"brand.accent" is not in any active set/);
  });
});
