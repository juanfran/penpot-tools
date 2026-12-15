/**
 * Plugin data and concurrent edits: a write relies on each key it sets
 * (`pluginDataAttr`), on whatever holds it (layer, page, file, library
 * entry). Another writer's value for that key since the read (or since
 * planning) refuses the write; their other keys merge.
 */
import { mkdtempSync, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { executeUndo, executeWrite } from './execute.ts';
import { Journal } from './journal.ts';
import { planEdit } from './ops/plan.ts';
import { planPages } from './pages/pages.ts';
import { ReplicaStore } from './replica.ts';
import { FakePenpotClient } from './testing/fake-client.ts';
import { frame, makeFile, objectsOf, seed } from './testing/fixtures.ts';
import type { ReplicaFile, Uuid, WritePlan } from './types.ts';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true });
});

const NS = 'shared/my-plugin';
type Scope = 'shape' | 'page' | 'file' | 'color';
const COLOR = 'c0105555-0000-4000-8000-000000000001' as Uuid;

function setup() {
  const f = makeFile();
  const card = frame({ name: 'Card' });
  seed(f, f.pageId, [card]);
  const p = f.pageId;
  const orig = { [NS]: { status: 'orig', other: 'orig' } };
  (objectsOf(f, p)[card.id] as Record<string, unknown>)['pluginData'] = structuredClone(orig);
  (f.data.pagesIndex[p] as unknown as Record<string, unknown>)['pluginData'] =
    structuredClone(orig);
  (f.data as unknown as Record<string, unknown>)['pluginData'] = structuredClone(orig);
  (f.data as unknown as Record<string, unknown>)['colors'] = {
    [COLOR]: { id: COLOR, name: 'Brand', color: '#112233', opacity: 1, pluginData: orig },
  };
  const client = new FakePenpotClient([f]);
  const store = new ReplicaStore(client);
  const dir = mkdtempSync(join(tmpdir(), 'penpot-plugin-data-'));
  dirs.push(dir);
  const common = {
    client,
    store,
    fileId: f.id,
    journal: new Journal({ dir: join(dir, 'journal') }),
    lock: { dir: join(dir, 'locks') },
  };
  /** A `set-plugin-data` change of someone else on `scope`. */
  const theirs = (scope: Scope, key: string, value: string | null) =>
    ({
      type: 'set-plugin-data',
      objectType: scope,
      ...(scope === 'shape' ? { objectId: card.id, pageId: p } : {}),
      ...(scope === 'page' ? { objectId: p } : {}),
      ...(scope === 'color' ? { objectId: COLOR } : {}),
      namespace: NS,
      key,
      value,
    }) as unknown as Change;
  /** Our plan setting `key` on `scope`, made on the current replica (as a tool does). */
  const ours = async (scope: Scope, key: string, value: string): Promise<WritePlan> => {
    const file = await store.get(f.id);
    const pluginData = { 'my-plugin': { [key]: value } };
    if (scope === 'shape')
      return planEdit(file, {
        pageId: p,
        ops: [{ op: 'set', ids: [card.id], props: { pluginData } }],
      });
    return planPages(file, [
      {
        op: 'set-plugin-data',
        ...(scope === 'page'
          ? { pageId: p }
          : { scope, ...(scope === 'color' ? { id: COLOR } : {}) }),
        pluginData,
      },
    ]);
  };
  const stored = (scope: Scope): Record<string, string> => {
    const s = client.server(f.id) as ReplicaFile;
    const holder =
      scope === 'shape'
        ? objectsOf(s, p)[card.id]
        : scope === 'page'
          ? s.data.pagesIndex[p]
          : scope === 'file'
            ? s.data
            : (s.data as unknown as { colors: Record<string, unknown> }).colors[COLOR];
    return ((holder as unknown as { pluginData: Record<string, Record<string, string>> })
      .pluginData ?? {})[NS]!;
  };
  return { f, p, card, client, store, common, theirs, ours, stored };
}

const SCOPES: Scope[] = ['shape', 'page', 'file', 'color'];

describe.each(SCOPES)('plugin data on a %s', (scope) => {
  it('a key someone else set since the read refuses the write, old → new', async () => {
    const { f, store, client, common, theirs, ours, stored } = setup();
    const read = (await store.get(f.id)).revn;
    client.externalEdit(f.id, [theirs(scope, 'status', 'B')]);
    const res = await executeWrite({
      ...common,
      plan: await ours(scope, 'status', 'A'),
      basedOn: read,
    });
    expect(res.status).toBe('refused');
    expect(res.failedPreconditions).toHaveLength(1);
    expect(res.failedPreconditions[0]!.since).toBe(read);
    expect(res.failedPreconditions[0]!.reason).toMatch(
      /changed by someone else since your read at revn 0: plugin data my-plugin\.status: "orig" → "B"/,
    );
    expect(stored(scope)['status']).toBe('B');
  });

  it('a key they removed since the read is a conflict too', async () => {
    const { f, store, client, common, theirs, ours, stored } = setup();
    const read = (await store.get(f.id)).revn;
    client.externalEdit(f.id, [theirs(scope, 'status', null)]);
    const res = await executeWrite({
      ...common,
      plan: await ours(scope, 'status', 'A'),
      basedOn: read,
    });
    expect(res.status).toBe('refused');
    expect(res.failedPreconditions[0]!.reason).toMatch(/my-plugin\.status: "orig" → ∅/);
    expect(stored(scope)['status']).toBeUndefined();
  });

  it('another key someone else set merges: both values stay', async () => {
    const { f, store, client, common, theirs, ours, stored } = setup();
    const read = (await store.get(f.id)).revn;
    client.externalEdit(f.id, [theirs(scope, 'other', 'B'), theirs(scope, 'added', 'B')]);
    const res = await executeWrite({
      ...common,
      plan: await ours(scope, 'status', 'A'),
      basedOn: read,
    });
    expect(res.status, JSON.stringify(res.failedPreconditions)).toBe('written');
    expect(stored(scope)).toEqual({ status: 'A', other: 'B', added: 'B' });
  });

  it('planning → send: a change of that key after planning refuses it, without basedOn', async () => {
    const { f, client, common, theirs, ours, stored } = setup();
    const plan = await ours(scope, 'status', 'A');
    client.externalEdit(f.id, [theirs(scope, 'status', 'B')]);
    const res = await executeWrite({ ...common, plan });
    expect(res.status).toBe('refused');
    expect(res.failedPreconditions[0]!.reason).toMatch(
      /plugin data my-plugin\.status: "orig" → "B"/,
    );
    expect(stored(scope)['status']).toBe('B');
    // their other key after planning: no conflict
    const plan2 = await ours(scope, 'status', 'A');
    client.externalEdit(f.id, [theirs(scope, 'other', 'B2')]);
    const ok = await executeWrite({ ...common, plan: plan2 });
    expect(ok.status, JSON.stringify(ok.failedPreconditions)).toBe('written');
    expect(stored(scope)).toMatchObject({ status: 'A', other: 'B2' });
  });
});

describe('plugin data: writing over a change knowingly', () => {
  it('makes the key ours; a new change of it is caught again; other keys stay checked', async () => {
    const { f, store, client, common, theirs, ours, stored } = setup();
    const read = (await store.get(f.id)).revn;
    const revn = client.externalEdit(f.id, [
      theirs('shape', 'status', 'B'),
      theirs('shape', 'other', 'B'),
    ]);
    const over = await executeWrite({
      ...common,
      plan: await ours('shape', 'status', 'A'),
      basedOn: revn,
    });
    expect(over.status).toBe('written');
    // the next write from the old read is not refused over our own value
    const next = await executeWrite({
      ...common,
      plan: await ours('shape', 'status', 'A2'),
      basedOn: read,
    });
    expect(next.status, next.failedPreconditions[0]?.reason).toBe('written');
    // their value of `other` is still theirs
    const other = await executeWrite({
      ...common,
      plan: await ours('shape', 'other', 'A'),
      basedOn: read,
    });
    expect(other.status).toBe('refused');
    expect(other.failedPreconditions[0]!.reason).toMatch(/my-plugin\.other: "orig" → "B"/);
    client.externalEdit(f.id, [theirs('shape', 'status', 'C')]);
    const again = await executeWrite({
      ...common,
      plan: await ours('shape', 'status', 'A3'),
      basedOn: read,
    });
    expect(again.status).toBe('refused');
    expect(again.failedPreconditions[0]!.reason).toMatch(/my-plugin\.status: .* → "C"/);
    expect(stored('shape')).toEqual({ status: 'C', other: 'B' });
  });

  it('a change others saved while our previous write was in flight (lagged) counts', async () => {
    const { f, p, card, store, client, common, theirs, ours } = setup();
    const read = (await store.get(f.id)).revn;
    const racing = Object.create(client) as FakePenpotClient;
    racing.updateFile = async (args) => {
      client.externalEdit(f.id, [theirs('file', 'status', 'B')]);
      return client.updateFile(args);
    };
    const first = await executeWrite({
      ...common,
      client: racing,
      plan: planEdit(await store.get(f.id), {
        pageId: p,
        ops: [{ op: 'rename', ids: [card.id], name: 'Card!' }],
      }),
    });
    expect(first.status).toBe('written');
    const res = await executeWrite({
      ...common,
      plan: await ours('file', 'status', 'A'),
      basedOn: read,
    });
    expect(res.status).toBe('refused');
    expect(res.failedPreconditions[0]!.reason).toMatch(
      /the file .*my-plugin\.status: "orig" → "B"/,
    );
  });

  it('undo of a plugin data write is not blocked by another key someone else set since', async () => {
    const { f, client, common, theirs, ours, stored } = setup();
    const w = await executeWrite({ ...common, plan: await ours('page', 'status', 'A') });
    expect(w.status).toBe('written');
    client.externalEdit(f.id, [theirs('page', 'other', 'B')]);
    const u = await executeUndo({ ...common, writeId: w.writeId });
    expect(u.status, JSON.stringify(u.failedPreconditions)).toBe('written');
    expect(stored('page')).toEqual({ status: 'orig', other: 'B' });
  });
});
