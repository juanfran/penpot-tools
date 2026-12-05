/**
 * `executeWrite({ basedOn })`: what other sessions changed since the
 * caller's read is checked attribute by attribute (the replica's foreign
 * change log), whichever way the replica learnt it (refetch or lagged rows).
 */
import { mkdtempSync, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { diffReplicas, ForeignLog, MAX_FOREIGN_ENTRIES } from './changelog.ts';
import { executeWrite } from './execute.ts';
import { Journal } from './journal.ts';
import { planEdit } from './ops/plan.ts';
import { ReplicaStore } from './replica.ts';
import { FakePenpotClient } from './testing/fake-client.ts';
import { frame, makeFile, objectsOf, rect, seed } from './testing/fixtures.ts';
import type { EditOp } from './ops/types.ts';
import type { ReplicaFile, Uuid } from './types.ts';

const ch = (c: unknown) => c as Change;
const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true });
});

function setup() {
  const f = makeFile();
  const board = frame({ name: 'Board' });
  const a = rect({ name: 'A', parentId: board.id, frameId: board.id });
  const b = rect({ name: 'B', parentId: board.id, frameId: board.id });
  const c = rect({ name: 'C', parentId: board.id, frameId: board.id });
  seed(f, f.pageId, [board, a, b, c]);
  const client = new FakePenpotClient([f]);
  const store = new ReplicaStore(client);
  const dir = mkdtempSync(join(tmpdir(), 'penpot-based-on-'));
  dirs.push(dir);
  const common = {
    client,
    store,
    fileId: f.id,
    journal: new Journal({ dir: join(dir, 'journal') }),
    lock: { dir: join(dir, 'locks') },
  };
  const p = f.pageId;
  const server = () => objectsOf(client.server(f.id), p);
  /** Plan on the current replica, as a tool does at call time. */
  const edit = async (ops: EditOp[], atomic?: boolean) =>
    planEdit(await store.get(f.id), {
      pageId: p,
      ops,
      ...(atomic !== undefined ? { atomic } : {}),
    });
  return { f, p, board, a, b, c, client, store, common, server, edit };
}

const fill = (color: string) => [{ fillColor: color, fillOpacity: 1 }];
const setFills = (p: string, id: string, color: string) =>
  ch({
    type: 'mod-obj',
    pageId: p,
    id,
    operations: [{ type: 'set', attr: 'fills', val: fill(color) }],
  });
const rename = (p: string, id: string, name: string) =>
  ch({ type: 'mod-obj', pageId: p, id, operations: [{ type: 'set', attr: 'name', val: name }] });

describe('foreign change log', () => {
  it('a refetch logs what others changed, attribute by attribute, with the value before', async () => {
    const { store, client, f, p, a, b } = setup();
    const read = await store.get(f.id);
    client.externalEdit(f.id, [setFills(p, a.id, '#ff0000'), rename(p, b.id, 'B2')]);
    await store.get(f.id);
    const since = store.changesSince(f.id, read.revn);
    expect(since.ok).toBe(true);
    if (!since.ok) return;
    expect(since.revns).toEqual([1, 1]);
    const ta = since.touches.get(`shape|${p}|${a.id}`)!;
    expect([...ta.attrs]).toEqual(['fills']);
    expect(ta.before?.['fills']).toEqual(read.data.pagesIndex[p]!.objects[a.id]!['fills']);
    expect([...since.touches.get(`shape|${p}|${b.id}`)!.attrs]).toEqual(['name']);
    // nothing since the latest revision
    const now = store.changesSince(f.id, 1);
    expect(now.ok && now.touches.size).toBe(0);
  });

  it('our own writes are not logged; a same-revision refetch (our approximations) is not either', async () => {
    const { store, f, p, a, common } = setup();
    await store.get(f.id);
    await executeWrite({ ...common, plan: await planOf(store, f.id, p, a.id, 'Mine') });
    store.invalidate(f.id);
    await store.get(f.id);
    const since = store.changesSince(f.id, 0);
    expect(since.ok && since.touches.size).toBe(0);
  });

  it('cannot vouch for a revision it never saw, nor one ahead of the file', async () => {
    const { store, f } = setup();
    expect(store.changesSince(f.id, 0).ok).toBe(false);
    await store.get(f.id);
    const ahead = store.changesSince(f.id, 5);
    expect(!ahead.ok && ahead.reason).toMatch(/ahead of the file/);
    const log = new ForeignLog(3);
    const before = log.since(2, 4);
    expect(!before.ok && before.reason).toMatch(/between revn 2 and 3/);
  });

  it('keeps a bounded number of entries; older bases become unverifiable', () => {
    const log = new ForeignLog(0);
    const t = new Map([
      [
        'shape|p|x',
        {
          kind: 'shape' as const,
          container: 'p' as Uuid,
          id: 'x' as Uuid,
          before: {},
          attrs: new Set(['name']),
        },
      ],
    ]);
    for (let i = 1; i <= MAX_FOREIGN_ENTRIES + 5; i++)
      log.add({ fromRevn: i - 1, revn: i, touches: t });
    expect(log.coveredFrom).toBe(5);
    expect(log.since(4, 300).ok).toBe(false);
    expect(log.since(5, 300).ok).toBe(true);
  });

  it('diffReplicas: created / deleted shapes, tokens and library assets', () => {
    const { f, p, a } = setup();
    const prev = structuredClone(f) as ReplicaFile;
    const setId = 'set-1' as Uuid;
    prev.tokens = {
      sets: [
        {
          id: setId,
          name: 'Core',
          tokens: [{ id: 't1' as Uuid, name: 'c', type: 'color', value: '#000' }],
        },
      ],
      themes: [],
      activeThemes: [],
    };
    const next = structuredClone(prev);
    next.tokens!.sets[0]!.tokens[0]!.value = '#111';
    delete objectsOf(next, p)[a.id];
    const extra = rect({ name: 'New' });
    seed(next, p, [extra]);
    const d = diffReplicas(prev, next);
    expect([...d.get(`token|${setId}|t1`)!.attrs]).toEqual(['value']);
    expect([...d.get(`token-set|${setId}`)!.attrs]).toEqual(['tokens']);
    expect([...d.get(`shape|${p}|${a.id}`)!.attrs]).toEqual(['*']);
    expect(d.get(`shape|${p}|${extra.id}`)!.before).toBeUndefined();
  });
});

async function planOf(store: ReplicaStore, fileId: Uuid, p: Uuid, id: Uuid, name: string) {
  return planEdit(await store.get(fileId), { pageId: p, ops: [{ op: 'rename', ids: [id], name }] });
}

describe('executeWrite({ basedOn })', () => {
  it('refuses a write over an attribute someone changed since the read, old → new', async () => {
    const { store, client, f, p, a, common, server, edit } = setup();
    const read = await store.get(f.id);
    client.externalEdit(f.id, [setFills(p, a.id, '#ff0000')]);
    // planned after the foreign edit (as a tool does): the plan's own
    // preconditions hold, only the read revision tells
    const plan = await edit([{ op: 'set', ids: [a.id], props: { fills: fill('#00ff00') } }]);
    const blind = await executeWrite({ ...common, plan, dryRun: true });
    expect(blind.failedPreconditions).toHaveLength(0);
    const res = await executeWrite({ ...common, plan, basedOn: read.revn });
    expect(res.status).toBe('refused');
    expect(res.failedPreconditions).toHaveLength(1);
    expect(res.failedPreconditions[0]!.reason).toMatch(
      /shape .* \(A\) was changed by someone else since your read at revn 0: fills: .* → #ff0000/,
    );
    expect(res.failedPreconditions[0]!.since).toBe(0);
    expect(res.since).toEqual({ revn: 0, others: [1, 1] });
    expect(server()[a.id]!['fills']).toEqual(fill('#ff0000'));
  });

  it('writes over unrelated changes by others (attribute level), and says so', async () => {
    const { store, client, f, p, a, b, common, server, edit } = setup();
    const read = await store.get(f.id);
    client.externalEdit(f.id, [setFills(p, a.id, '#ff0000'), rename(p, b.id, 'Theirs')]);
    const plan = await edit([{ op: 'rename', ids: [a.id], name: 'Mine' }]);
    const res = await executeWrite({ ...common, plan, basedOn: read.revn });
    expect(res.status).toBe('written');
    expect(res.since).toEqual({ revn: 0, others: [1, 1] });
    expect(server()[a.id]!['name']).toBe('Mine');
    expect(server()[a.id]!['fills']).toEqual(fill('#ff0000'));
    expect(server()[b.id]!['name']).toBe('Theirs');
  });

  it('a value changed and changed back is no conflict', async () => {
    const { store, client, f, p, a, common, edit } = setup();
    const read = await store.get(f.id);
    const original = objectsOf(read, p)[a.id]!['name'] as string;
    client.externalEdit(f.id, [rename(p, a.id, 'Temp')]);
    await store.get(f.id);
    client.externalEdit(f.id, [rename(p, a.id, original)]);
    const plan = await edit([{ op: 'rename', ids: [a.id], name: 'Mine' }]);
    const res = await executeWrite({ ...common, plan, basedOn: read.revn });
    expect(res.status).toBe('written');
  });

  it('our own writes since the read are not conflicts', async () => {
    const { store, f, a, common, edit } = setup();
    const read = await store.get(f.id);
    const one = await executeWrite({
      ...common,
      plan: await edit([{ op: 'rename', ids: [a.id], name: 'One' }]),
    });
    expect(one.status).toBe('written');
    const plan = await edit([{ op: 'rename', ids: [a.id], name: 'Two' }]);
    const res = await executeWrite({ ...common, plan, basedOn: read.revn });
    expect(res.status).toBe('written');
    expect(res.since).toEqual({ revn: 0 });
  });

  it('a layer deleted since the read is a conflict', async () => {
    const { store, client, f, p, a, b, common, edit } = setup();
    const read = await store.get(f.id);
    // the plan targets b; a's parent list changes when a goes
    const plan = await edit([
      { op: 'delete', ids: [a.id] },
      { op: 'rename', ids: [b.id], name: 'x' },
    ]);
    client.externalEdit(f.id, [ch({ type: 'del-obj', pageId: p, id: a.id })]);
    const res = await executeWrite({ ...common, plan, basedOn: read.revn });
    expect(res.status).toBe('refused');
    expect(res.failedPreconditions.map((x) => x.reason).join('\n')).toMatch(
      /\(A\) was deleted by someone else since your read at revn 0/,
    );
  });

  it('changes others saved while our previous write was in flight (lagged) count too', async () => {
    const { store, client, f, p, a, b, common, edit, server } = setup();
    // the replica object is updated in place by the replay: keep the number
    const readRevn = (await store.get(f.id)).revn;
    // another session saves between our revision check and our update-file
    const racing = Object.create(client) as FakePenpotClient;
    racing.updateFile = async (args) => {
      client.externalEdit(f.id, [setFills(p, a.id, '#ff0000')]);
      return client.updateFile(args);
    };
    const first = await executeWrite({
      ...common,
      client: racing,
      plan: await edit([{ op: 'rename', ids: [b.id], name: 'B!' }]),
    });
    expect(first.status).toBe('written');
    const fetches = store.fetches;
    const plan = await edit([{ op: 'set', ids: [a.id], props: { fills: fill('#00ff00') } }]);
    expect(store.fetches).toBe(fetches); // ingested, not refetched
    const res = await executeWrite({ ...common, plan, basedOn: readRevn });
    expect(res.status).toBe('refused');
    expect(res.failedPreconditions[0]!.reason).toMatch(/fills: .* → #ff0000/);
    expect(server()[a.id]!['fills']).toEqual(fill('#ff0000'));
  });

  it('a non-atomic plan keeps the parts nobody else touched', async () => {
    const { store, client, f, p, a, b, common, edit, server } = setup();
    const read = await store.get(f.id);
    client.externalEdit(f.id, [rename(p, a.id, 'Theirs')]);
    const plan = await edit(
      [
        { op: 'rename', ids: [a.id], name: 'Mine' },
        { op: 'rename', ids: [b.id], name: 'Mine too' },
      ],
      false,
    );
    const res = await executeWrite({ ...common, plan, basedOn: read.revn });
    expect(res.status).toBe('written');
    expect(res.failedPreconditions).toHaveLength(1);
    expect(server()[a.id]!['name']).toBe('Theirs');
    expect(server()[b.id]!['name']).toBe('Mine too');
  });

  it('a write of ours that may have landed is never blamed on someone else', async () => {
    const { store, client, f, a, common, edit } = setup();
    const readRevn = (await store.get(f.id)).revn;
    // saved, but the answer was lost
    const lost = Object.create(client) as FakePenpotClient;
    lost.updateFile = async (args) => {
      await client.updateFile(args);
      throw new Error('socket hang up');
    };
    const plan = await edit([{ op: 'rename', ids: [a.id], name: 'Mine' }]);
    await expect(executeWrite({ ...common, client: lost, plan })).rejects.toThrow(/hang up/);
    const retry = await edit([{ op: 'rename', ids: [a.id], name: 'Mine' }]);
    const res = await executeWrite({ ...common, plan: retry, basedOn: readRevn });
    expect(res.status).toBe('refused');
    expect(res.failedPreconditions).toEqual([]);
    expect(res.since?.unknown).toMatch(/cannot tell what changed between revn 0 and 1/);
  });

  it('an unverifiable base refuses the write', async () => {
    const { store, f, a, common, edit, client } = setup();
    await store.get(f.id);
    const plan = await edit([{ op: 'rename', ids: [a.id], name: 'Mine' }]);
    const res = await executeWrite({ ...common, plan, basedOn: 7 });
    expect(res.status).toBe('refused');
    expect(res.warnings?.join('\n')).toMatch(/cannot check what others changed since revn 7/);
    expect(res.since?.unknown).toMatch(/ahead/);
    expect(client.calls.filter((c) => c.method === 'updateFile')).toHaveLength(0);
  });
});

describe('multi-op edits are atomic by default', () => {
  it('one op whose layer changed meanwhile refuses the whole batch: nothing written', async () => {
    const { store, client, f, p, a, b, c, common, edit, server } = setup();
    const read = await store.get(f.id);
    const plan = await edit([
      { op: 'rename', ids: [a.id], name: 'A!' },
      { op: 'set', ids: [b.id], props: { fills: fill('#00ff00') } },
      { op: 'move', ids: [c.id], dx: 10 },
    ]);
    expect(plan.atomic).toBe(true);
    client.externalEdit(f.id, [setFills(p, b.id, '#ff0000')]);
    const res = await executeWrite({ ...common, plan, basedOn: read.revn });
    expect(res.status).toBe('refused');
    expect(res.warnings).toContain('plan is atomic: nothing was written');
    expect(client.calls.filter((x) => x.method === 'updateFile')).toHaveLength(0);
    expect(server()[a.id]!['name']).toBe('A');
    expect(server()[c.id]!['x']).toBe(objectsOf(read, p)[c.id]!['x']);
  });

  it('a failing update-file leaves the replica untrusted and journals nothing', async () => {
    const { store, client, f, a, b, common, edit } = setup();
    await store.get(f.id);
    const plan = await edit([
      { op: 'rename', ids: [a.id], name: 'A!' },
      { op: 'rename', ids: [b.id], name: 'B!' },
    ]);
    const failing = Object.create(client) as FakePenpotClient;
    failing.updateFile = async () => {
      throw new Error('network down');
    };
    await expect(executeWrite({ ...common, client: failing, plan })).rejects.toThrow(/network/);
    expect(await common.journal.list(f.id)).toEqual([]);
    const fetches = store.fetches;
    await store.get(f.id);
    expect(store.fetches).toBe(fetches + 1);
  });
});
