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
import {
  applyForeignRow,
  diffReplicas,
  ForeignLog,
  MAX_FOREIGN_ENTRIES,
  MAX_FOREIGN_TOUCHES,
} from './changelog.ts';
import { executeWrite } from './execute.ts';
import { captureEntityPrecondition } from './preconditions.ts';
import { Journal } from './journal.ts';
import { planEdit } from './ops/plan.ts';
import { ReplicaStore } from './replica.ts';
import { FakePenpotClient } from './testing/fake-client.ts';
import { frame, group, makeFile, objectsOf, rect, seed } from './testing/fixtures.ts';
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

  it('another process of ours (its own store and journal, same token) is someone else', async () => {
    const { store, client, f, p, a, common, edit, server } = setup();
    const read = await store.get(f.id);
    // a second MCP server: same client credentials, its own replica store
    const second = new ReplicaStore(client);
    const theirs = await executeWrite({
      ...common,
      store: second,
      journal: null,
      plan: planEdit(await second.get(f.id), {
        pageId: p,
        ops: [{ op: 'set', ids: [a.id], props: { fills: fill('#ff0000') } }],
      }),
    });
    expect(theirs.status).toBe('written');
    // ours learns it from the lagged row of its next write: still someone else's
    const first = await executeWrite({
      ...common,
      plan: await edit([{ op: 'rename', ids: [a.id], name: 'Mine' }]),
    });
    expect(first.status).toBe('written');
    const plan = await edit([{ op: 'set', ids: [a.id], props: { fills: fill('#00ff00') } }]);
    const res = await executeWrite({ ...common, plan, basedOn: read.revn });
    expect(res.status).toBe('refused');
    expect(res.failedPreconditions[0]!.reason).toMatch(
      /\(Mine\) was changed by someone else .*→ #ff0000/,
    );
    expect(server()[a.id]!['fills']).toEqual(fill('#ff0000'));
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

describe('review fixes', () => {
  it('per-entity bases: each layer is checked from its own read', async () => {
    const { store, client, f, p, a, b, common, edit } = setup();
    await store.get(f.id);
    client.externalEdit(f.id, [setFills(p, a.id, '#ff0000'), setFills(p, b.id, '#ff0000')]);
    await store.get(f.id);
    // a was read before the change (0), b after it (1)
    const baseOf = ({ shapeId }: { shapeId: Uuid }) => (shapeId === a.id ? 0 : 1);
    const onB = await edit([{ op: 'set', ids: [b.id], props: { fills: fill('#00ff00') } }]);
    const okB = await executeWrite({ ...common, plan: onB, basedOn: baseOf });
    expect(okB.status).toBe('written');
    const onA = await edit([{ op: 'set', ids: [a.id], props: { fills: fill('#00ff00') } }]);
    const noA = await executeWrite({ ...common, plan: onA, basedOn: baseOf });
    expect(noA.status).toBe('refused');
    expect(noA.failedPreconditions[0]!.reason).toMatch(/since your read at revn 0: fills/);
    // an entity with no base is not checked
    const free = await executeWrite({ ...common, plan: onA, basedOn: () => undefined });
    expect(free.status).toBe('written');
    expect(free.since).toBeUndefined();
  });

  it('writing over a change knowingly makes the value ours; a new change is caught again', async () => {
    const { store, client, f, p, a, common, edit, server } = setup();
    const readRevn = (await store.get(f.id)).revn;
    const revn = client.externalEdit(f.id, [setFills(p, a.id, '#ff0000')]);
    const set = (c: string) => edit([{ op: 'set', ids: [a.id], props: { fills: fill(c) } }]);
    const refused = await executeWrite({ ...common, plan: await set('#00ff00'), basedOn: 0 });
    expect(refused.status).toBe('refused');
    const over = await executeWrite({ ...common, plan: await set('#00ff00'), basedOn: revn });
    expect(over.status).toBe('written');
    // the next write from the old read is not refused over our own value
    const next = await executeWrite({ ...common, plan: await set('#0000ff'), basedOn: readRevn });
    expect(next.status, next.failedPreconditions[0]?.reason).toBe('written');
    expect(server()[a.id]!['fills']).toEqual(fill('#0000ff'));
    client.externalEdit(f.id, [setFills(p, a.id, '#111111')]);
    const again = await executeWrite({ ...common, plan: await set('#222222'), basedOn: readRevn });
    expect(again.status).toBe('refused');
    expect(again.failedPreconditions[0]!.reason).toMatch(/→ #111111/);
  });

  it('a foreign row the replay cannot finish: theirs is not lost, ours is not blamed on them', async () => {
    const { store, client, f, p, a, b, common, edit, server } = setup();
    const readRevn = (await store.get(f.id)).revn;
    const history = (client as unknown as { history: Map<Uuid, Array<{ changes: unknown[] }>> })
      .history;
    const racing = Object.create(client) as FakePenpotClient;
    racing.updateFile = async (args) => {
      client.externalEdit(f.id, [setFills(p, a.id, '#ff0000')]);
      // the same row also carries a change type this engine does not know
      history.get(f.id)!.at(-1)!.changes.push({ type: 'some-future-change' });
      return client.updateFile(args);
    };
    const first = await executeWrite({
      ...common,
      client: racing,
      plan: await edit([{ op: 'rename', ids: [b.id], name: 'B!' }]),
    });
    expect(first.status).toBe('written');
    expect(first.revn).toBe(2); // the server's revision, not the stalled replica's
    // our own rename: unverifiable (re-read), never "changed by someone else"
    const mine = await executeWrite({
      ...common,
      plan: await edit([{ op: 'rename', ids: [b.id], name: 'B!!' }]),
      basedOn: readRevn,
    });
    expect(mine.status).toBe('refused');
    expect(mine.failedPreconditions).toEqual([]);
    expect(mine.since?.unknown).toBeDefined();
    // their fill: never silently overwritten
    const theirs = await executeWrite({
      ...common,
      plan: await edit([{ op: 'set', ids: [a.id], props: { fills: fill('#00ff00') } }]),
      basedOn: readRevn,
    });
    expect(theirs.status).toBe('refused');
    expect(server()[a.id]!['fills']).toEqual(fill('#ff0000'));
  });

  it('applyForeignRow keeps what a failing row changed up to the failure', () => {
    const { f, p, a } = setup();
    const file = structuredClone(f) as ReplicaFile;
    const row = applyForeignRow(file, [setFills(p, a.id, '#ff0000'), ch({ type: 'nope' })]);
    expect(row.error).toBeDefined();
    expect(row.complete).toBe(false);
    expect([...row.touches.get(`shape|${p}|${a.id}`)!.attrs]).toEqual(['fills']);
  });

  it('the log is bounded in entities too, not only in entries', () => {
    const log = new ForeignLog(0);
    const many = (n: number) =>
      new Map(
        Array.from({ length: n }, (_, i) => [
          `shape|p|${i}`,
          {
            kind: 'shape' as const,
            container: 'p' as Uuid,
            id: String(i) as Uuid,
            before: {},
            attrs: new Set(['name']),
          },
        ]),
      );
    log.add({ fromRevn: 0, revn: 1, touches: many(MAX_FOREIGN_TOUCHES - 10) });
    expect(log.coveredFrom).toBe(0);
    log.add({ fromRevn: 1, revn: 2, touches: many(20) });
    expect(log.coveredFrom).toBe(1);
    expect(log.since(0, 2).ok).toBe(false);
    expect(log.since(1, 2).ok).toBe(true);
    // one entry past the cap on its own: nothing up to it can be vouched for
    log.add({ fromRevn: 2, revn: 3, touches: many(MAX_FOREIGN_TOUCHES + 1) });
    expect(log.coveredFrom).toBe(3);
  });

  it('diffReplicas stays linear in the number of tokens', () => {
    const { f } = setup();
    const prev = structuredClone(f) as ReplicaFile;
    const sets = Array.from({ length: 2 }, (_, s) => ({
      id: `set-${s}` as Uuid,
      name: `S${s}`,
      tokens: Array.from({ length: 20_000 }, (_, t) => ({
        id: `t-${s}-${t}` as Uuid,
        name: `t${t}`,
        type: 'color',
        value: '#000',
      })),
    }));
    prev.tokens = { sets, themes: [], activeThemes: [] };
    const next = structuredClone(prev);
    next.tokens!.sets[1]!.tokens[7]!.value = '#111';
    const t0 = performance.now();
    const d = diffReplicas(prev, next);
    const ms = performance.now() - t0;
    expect([...d.get('token|set-1|t-1-7')!.attrs]).toEqual(['value']);
    // 40k tokens: lookups by scan took seconds
    expect(ms).toBeLessThan(1000);
  });
});

describe('review fixes (2)', () => {
  /** A flex row holding a group (icon + label), as a button's content often is. */
  function grouped() {
    const f = makeFile();
    const row = frame({
      name: 'Row',
      width: 300,
      height: 40,
      layout: 'flex',
      layoutFlexDir: 'row',
    });
    const g = group({
      name: 'G',
      x: 0,
      y: 0,
      width: 60,
      height: 20,
      parentId: row.id,
      frameId: row.id,
    });
    const icon = rect({ name: 'Icon', width: 20, height: 20, parentId: g.id, frameId: row.id });
    const label = rect({
      name: 'Label',
      x: 40,
      width: 20,
      height: 20,
      parentId: g.id,
      frameId: row.id,
    });
    seed(f, f.pageId, [row, g, icon, label]);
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
    const shift = (id: Uuid, dx: number) => {
      const s = objectsOf(client.server(f.id), p)[id]! as unknown as {
        x: number;
        selrect: Record<string, number>;
        points: Array<{ x: number; y: number }>;
      };
      return ch({
        type: 'mod-obj',
        pageId: p,
        id,
        operations: [
          { type: 'set', attr: 'x', val: s.x + dx },
          {
            type: 'set',
            attr: 'selrect',
            val: {
              ...s.selrect,
              x: s.selrect['x']! + dx,
              x1: s.selrect['x1']! + dx,
              x2: s.selrect['x2']! + dx,
            },
          },
          { type: 'set', attr: 'points', val: s.points.map((q) => ({ ...q, x: q.x + dx })) },
        ],
      });
    };
    const moveIcon = async () =>
      planEdit(await store.get(f.id), { pageId: p, ops: [{ op: 'move', ids: [icon.id], dy: 5 }] });
    return { f, p, g, icon, label, client, store, common, shift, moveIcon };
  }

  it('a layer nudged inside a grouped flow item is an edit, not the layout', async () => {
    const { f, icon, client, store, common, shift, moveIcon } = grouped();
    const read = (await store.get(f.id)).revn;
    client.externalEdit(f.id, [shift(icon.id, 3)]);
    const res = await executeWrite({ ...common, plan: await moveIcon(), basedOn: read });
    expect(res.status).toBe('refused');
    expect(res.failedPreconditions[0]!.reason).toMatch(/\(Icon\) was changed by someone else/);
  });

  it('a layer that moved with its grouped flow item (a reflow) is not a conflict', async () => {
    const { f, g, icon, label, client, store, common, shift, moveIcon } = grouped();
    const read = (await store.get(f.id)).revn;
    client.externalEdit(f.id, [shift(g.id, 30), shift(icon.id, 30), shift(label.id, 30)]);
    const res = await executeWrite({ ...common, plan: await moveIcon(), basedOn: read });
    expect(res.status, res.failedPreconditions[0]?.reason).toBe('written');
  });

  it('existence-only preconditions skip the base check; an unverifiable base names its entity', async () => {
    const { store, f, p, a, b, c, common, edit } = setup();
    await store.get(f.id);
    const plan = await edit([{ op: 'rename', ids: [a.id], name: 'Mine' }]);
    // b only has to exist, c's children list merges: their unverifiable base does not matter
    plan.preconditions.push({ pageId: p, shapeId: b.id, attrs: [], hash: 'exists' });
    plan.preconditions.push(
      captureEntityPrecondition(await store.get(f.id), 'shape', p, c.id, ['shapes']),
    );
    const at =
      (...bad: Uuid[]) =>
      ({ shapeId }: { shapeId: Uuid }) =>
        bad.includes(shapeId) ? 99 : 0;
    const dry = await executeWrite({ ...common, plan, basedOn: at(b.id, c.id), dryRun: true });
    expect(dry.status).toBe('dry-run');
    const res = await executeWrite({ ...common, plan, basedOn: at(a.id) });
    expect(res.status).toBe('refused');
    expect(res.since?.unchecked?.map((u) => u.what)).toEqual([expect.stringMatching(/\(A\)$/)]);
    expect(res.warnings?.join('\n')).toMatch(/since revn 99 \(shape .* \(A\)\)/);
  });
});

describe('review fixes (3)', () => {
  it('deleting a board others put a layer in since the read is refused; nothing of theirs is lost', async () => {
    const { store, client, f, p, board, a, common, edit, server } = setup();
    const read = (await store.get(f.id)).revn;
    const theirs = rect({ name: 'Theirs', parentId: board.id, frameId: board.id });
    client.externalEdit(f.id, [
      ch({
        type: 'add-obj',
        pageId: p,
        id: theirs.id,
        parentId: board.id,
        frameId: board.id,
        obj: theirs,
      }),
    ]);
    const plan = await edit([{ op: 'delete', ids: [board.id] }]);
    const res = await executeWrite({ ...common, plan, basedOn: read });
    expect(res.status).toBe('refused');
    expect(res.failedPreconditions[0]!.reason).toMatch(
      /\(Board\) was changed by someone else since your read at revn 0: 1 layer added by someone else, deleted with it: "Theirs"/,
    );
    expect(server()[theirs.id]).toBeDefined();
    // a layer the plan only adds to (not deletes) still merges: no refusal
    const add = await edit([{ op: 'rename', ids: [a.id], name: 'A!' }]);
    expect((await executeWrite({ ...common, plan: add, basedOn: read })).status).toBe('written');
  });
});

describe('prototype flows and interactions', () => {
  it("a flow someone else added since the read refuses our flow edit; interactions are a layer's attribute", async () => {
    const { store, client, f, p, board, a, common, server, edit } = setup();
    const read = await store.get(f.id);
    const theirs = '11111111-0000-4000-8000-000000000001';
    const other = frame({ name: 'Other' });
    client.externalEdit(f.id, [
      ch({
        type: 'set-flow',
        pageId: p,
        id: theirs,
        params: { id: theirs, name: 'Theirs', startingFrame: board.id },
      }),
      ch({
        type: 'add-obj',
        pageId: p,
        id: other.id,
        obj: other,
        parentId: other.parentId,
        frameId: other.frameId,
      }),
    ]);
    const plan = await edit([{ op: 'add-flow', ids: [other.id] }]);
    const res = await executeWrite({ ...common, plan, basedOn: read.revn });
    expect(res.status).toBe('refused');
    expect(res.failedPreconditions[0]!.reason).toMatch(
      /page .* was changed by someone else since your read at revn 0: flows/,
    );
    // an interaction is checked on its layer: their flow does not block it
    const link = await edit([{ op: 'add-interaction', ids: [a.id], destination: other.id }]);
    const ok = await executeWrite({ ...common, plan: link, basedOn: read.revn });
    expect(ok.status, JSON.stringify(ok.failedPreconditions)).toBe('written');
    expect(server()[a.id]!['interactions']).toHaveLength(1);
  });
});
