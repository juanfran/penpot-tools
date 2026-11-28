import { mkdtempSync, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { executeUndo, executeWrite } from '../execute.ts';
import { Journal } from '../journal.ts';
import { ReplicaStore } from '../replica.ts';
import { FakePenpotClient } from '../testing/fake-client.ts';
import { frame, makeFile, objectsOf, rect, seed } from '../testing/fixtures.ts';
import type { ReplicaFile } from '../types.ts';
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
    expect(u.refused.join('\n')).toMatch(/Switch/);
    expect(u.plan.warnings.join('\n')).toMatch(/token values re-applied to 1 layer/);

    const server = client.server(f.id);
    expect(tokenValue(server)).toBe('#0b6e8a');
    const objs = objectsOf(server, f.pageId);
    expect(objs[a.id]!['fills']).toEqual(fill('#0b6e8a'));
    // the refused layer follows the token too: no stale #7a3fb8 left
    expect(objs[b.id]!['fills']).toEqual(fill('#0b6e8a'));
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
