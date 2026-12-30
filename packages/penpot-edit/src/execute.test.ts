import { mkdtempSync, promises as fs, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { executeUndo, executeWrite } from './execute.ts';
import { Journal } from './journal.ts';
import { capturePreconditions } from './preconditions.ts';
import { ReplicaStore } from './replica.ts';
import { FakePenpotClient } from './testing/fake-client.ts';
import { frame, makeFile, objectsOf, rect, ROOT_ID, seed } from './testing/fixtures.ts';
import type { Uuid, WritePlan } from './types.ts';

const ch = (c: unknown) => c as Change;
const dirs: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'penpot-exec-'));
  dirs.push(d);
  return d;
}
afterEach(async () => {
  for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true });
});

function plan(changes: Change[], extra: Partial<WritePlan> = {}): WritePlan {
  return { changes, inverse: [], preconditions: [], diff: [], warnings: [], rootIds: [], ...extra };
}

function setup() {
  const f = makeFile();
  const board = frame({ name: 'Board' });
  const a = rect({ name: 'A', parentId: board.id, frameId: board.id });
  const b = rect({ name: 'B', parentId: board.id, frameId: board.id });
  seed(f, f.pageId, [board, a, b]);
  const client = new FakePenpotClient([f]);
  const store = new ReplicaStore(client);
  const dir = tmp();
  const journal = new Journal({ dir: join(dir, 'journal') });
  const common = { client, store, fileId: f.id, journal, lock: { dir: join(dir, 'locks') } };
  return { f, p: f.pageId, board, a, b, client, store, journal, common, dir };
}

const rename = (p: string, id: string, name: string) =>
  ch({ type: 'mod-obj', pageId: p, id, operations: [{ type: 'set', attr: 'name', val: name }] });

describe('ReplicaStore', () => {
  it('refetches only when the revision moved', async () => {
    const { store, client, f, p, a } = setup();
    await store.get(f.id);
    await store.get(f.id);
    expect(store.fetches).toBe(1);
    client.externalEdit(f.id, [rename(p, a.id, 'X')]);
    const r = await store.get(f.id);
    expect(store.fetches).toBe(2);
    expect(objectsOf(r, p)[a.id]!['name']).toBe('X');
  });

  it('ingests lagged changes in revision order and skips old ones', async () => {
    const { store, f, p, a, b } = setup();
    await store.get(f.id);
    const res = store.ingestLagged(f.id, [
      { revn: 2, changes: [rename(p, b.id, 'B2')], sessionId: 's' },
      { revn: 1, changes: [rename(p, a.id, 'A1')], sessionId: 's' },
      { revn: 0, changes: [rename(p, a.id, 'never')], sessionId: 's' },
    ]);
    expect(res.applied).toBe(2);
    const r = store.peek(f.id)!;
    expect(r.revn).toBe(2);
    expect(objectsOf(r, p)[a.id]!['name']).toBe('A1');
    expect(res.foreignTouched.has(b.id)).toBe(true);
  });

  it("refetches after another session's asset edit (its modifiedAt is the server's)", async () => {
    const { store, f, p, a, client } = setup();
    await store.get(f.id);
    const shape = [rename(p, a.id, 'A1')];
    client.externalEdit(f.id, shape);
    store.ingestLagged(f.id, [{ revn: 1, changes: shape, sessionId: 'other' }]);
    await store.get(f.id);
    expect(store.fetches).toBe(1);
    const color = [
      ch({
        type: 'add-color',
        color: {
          id: '00000000-0000-0000-0000-0000000000c1',
          name: 'Red',
          color: '#ff0000',
          opacity: 1,
        },
      }),
    ];
    client.externalEdit(f.id, color);
    store.ingestLagged(f.id, [{ revn: 2, changes: color, sessionId: 'other' }]);
    await store.get(f.id);
    expect(store.fetches).toBe(2);
  });

  it('marks the replica stale when a lagged change cannot be reproduced', async () => {
    const { store, f, client } = setup();
    await store.get(f.id);
    const res = store.ingestLagged(f.id, [
      { revn: 1, changes: [ch({ type: 'set-tokens-lib', tokensLib: null })] },
    ]);
    expect(res.needsRefetch).toBe(true);
    await store.get(f.id);
    expect(store.fetches).toBe(2);
    void client;
  });
});

describe('executeWrite', () => {
  it('writes, installs the result locally without refetching, and journals it (0600)', async () => {
    const { common, store, client, journal, p, a, f, dir } = setup();
    const res = await executeWrite({ ...common, plan: plan([rename(p, a.id, 'Hello')]) });
    expect(res.status).toBe('written');
    expect(res.revn).toBe(1);
    expect(objectsOf(store.peek(f.id)!, p)[a.id]!['name']).toBe('Hello');
    expect(objectsOf(client.server(f.id), p)[a.id]!['name']).toBe('Hello');
    expect(store.fetches).toBe(1);
    const entry = await journal.get(f.id, res.writeId);
    expect(entry!.inverse).toEqual([
      ch({
        type: 'mod-obj',
        pageId: p,
        id: a.id,
        operations: [{ type: 'set', attr: 'name', val: 'A', ignoreTouched: true }],
      }),
    ]);
    expect(statSync(join(dir, 'journal', `${f.id}.jsonl`)).mode & 0o777).toBe(0o600);
    // second write: revision check only
    await executeWrite({ ...common, plan: plan([rename(p, a.id, 'Again')]) });
    expect(store.fetches).toBe(1);
  });

  it('drops only the shapes whose preconditions fail and explains why', async () => {
    const { common, store, client, p, a, b, f } = setup();
    const replica = await store.get(f.id);
    const pre = capturePreconditions(replica, p, [a.id, b.id], ['name', 'fills']);
    client.externalEdit(f.id, [
      ch({
        type: 'mod-obj',
        pageId: p,
        id: a.id,
        operations: [
          { type: 'set', attr: 'fills', val: [{ fillColor: '#ff0000', fillOpacity: 1 }] },
        ],
      }),
    ]);
    const res = await executeWrite({
      ...common,
      plan: plan([rename(p, a.id, 'A!'), rename(p, b.id, 'B!')], { preconditions: pre }),
    });
    expect(res.status).toBe('written');
    expect(res.failedPreconditions).toHaveLength(1);
    expect(res.failedPreconditions[0]!.reason).toMatch(/fills: .*B1B2B5.* → .*ff0000/);
    const server = objectsOf(client.server(f.id), p);
    expect(server[a.id]!['name']).toBe('A');
    expect(server[a.id]!['fills']).toEqual([{ fillColor: '#ff0000', fillOpacity: 1 }]);
    expect(server[b.id]!['name']).toBe('B!');
  });

  it('atomic plans are refused whole', async () => {
    const { common, store, client, p, a, b, f } = setup();
    const pre = capturePreconditions(await store.get(f.id), p, [a.id], ['name']);
    client.externalEdit(f.id, [rename(p, a.id, 'theirs')]);
    const res = await executeWrite({
      ...common,
      plan: plan([rename(p, a.id, 'x'), rename(p, b.id, 'y')], {
        preconditions: pre,
        atomic: true,
      }),
    });
    expect(res.status).toBe('refused');
    expect(objectsOf(client.server(f.id), p)[b.id]!['name']).toBe('B');
  });

  it('refuses a plan that would silently lose data', async () => {
    const { common, client, f } = setup();
    const setId = '11111111-1111-4111-8111-111111111111';
    const tok = '22222222-2222-4222-8222-222222222222';
    await executeWrite({
      ...common,
      plan: plan([
        ch({ type: 'set-token-set', id: setId, attrs: { id: setId, name: 'S' } }),
        ch({
          type: 'set-token',
          setId,
          tokenId: tok,
          attrs: { id: tok, name: 'a', type: 'color', value: '#fff' },
        }),
      ]),
      validate: null,
    });
    const res = await executeWrite({
      ...common,
      plan: plan([ch({ type: 'set-token-set', id: setId, attrs: { id: setId, name: 'S2' } })]),
      validate: null,
    });
    expect(res.status).toBe('refused');
    expect(res.warnings!.join('\n')).toMatch(/would wipe 1 token/);
    expect(client.server(f.id).tokens!.sets[0]!.tokens).toHaveLength(1);
  });

  it('dryRun returns the resulting file and sends nothing', async () => {
    const { common, client, p, a, f } = setup();
    const res = await executeWrite({
      ...common,
      dryRun: true,
      plan: plan([rename(p, a.id, 'Preview')]),
    });
    expect(res.status).toBe('dry-run');
    expect(objectsOf(res.preview!, p)[a.id]!['name']).toBe('Preview');
    expect(res.plan.inverse).toHaveLength(1);
    expect(res.plan.diff).toEqual([
      {
        kind: 'modified',
        id: a.id,
        name: 'Preview',
        path: 'Board / Preview',
        attrs: ['name'],
        pageId: p,
        parentId: objectsOf(f, p)[a.id]!['parentId'],
      },
    ]);
    expect(client.calls.filter((c) => c.method === 'updateFile')).toHaveLength(0);
    expect(objectsOf(client.server(f.id), p)[a.id]!['name']).toBe('A');
  });

  it('handles rejected writes by not trusting the replica', async () => {
    const { common, client, store, p, a, f } = setup();
    client.rejectNextWrite();
    const res = await executeWrite({ ...common, plan: plan([rename(p, a.id, 'nope')]) });
    expect(res.status).toBe('rejected');
    await store.get(f.id);
    expect(store.fetches).toBe(2);
  });

  it('replays foreign lagged changes that landed during the write', async () => {
    const { common, client, store, p, a, b, f } = setup();
    await store.get(f.id);
    // Another editor saves between our revision check and our update.
    const realUpdate = client.updateFile.bind(client);
    client.updateFile = async (args) => {
      client.externalEdit(f.id, [rename(p, b.id, 'theirs')]);
      return realUpdate(args);
    };
    const res = await executeWrite({ ...common, plan: plan([rename(p, a.id, 'ours')]) });
    expect(res.revn).toBe(2);
    const local = store.peek(f.id)!;
    expect(objectsOf(local, p)[a.id]!['name']).toBe('ours');
    expect(objectsOf(local, p)[b.id]!['name']).toBe('theirs');
    expect(local.revn).toBe(2);
  });

  it('others saved during the write and the answer does not say what (Penpot 2.21): warns, re-reads', async () => {
    const { common, client, store, journal, p, a, b, f } = setup();
    await store.get(f.id);
    const realUpdate = client.updateFile.bind(client);
    client.updateFile = async (args) => {
      client.externalEdit(f.id, [rename(p, b.id, 'theirs')]);
      const res = await realUpdate(args);
      return { revn: res.revn, lagged: [], unlisted: [args.revn + 1, res.revn - 1] };
    };
    const res = await executeWrite({ ...common, plan: plan([rename(p, a.id, 'ours')]) });
    expect(res).toMatchObject({ status: 'written', revn: 2 });
    expect(res.warnings!.join()).toMatch(/another session saved revision 1 while this write/);
    const local = await store.get(f.id);
    expect(store.fetches).toBe(2);
    expect(objectsOf(local, p)[b.id]!['name']).toBe('theirs');
    // what they changed is known to be theirs from the re-read on
    const since = store.changesSince(f.id, 0);
    expect(since.ok && [...since.touches.keys()].join()).toContain(b.id);
    client.updateFile = realUpdate;
    const undone = await executeUndo({ ...common, journal, writeId: res.writeId });
    expect(undone.status).toBe('written');
    expect(objectsOf(client.server(f.id), p)[a.id]!['name']).toBe('A');
    expect(objectsOf(client.server(f.id), p)[b.id]!['name']).toBe('theirs');
  });

  it('a repair in the revision of our own write is applied before it', async () => {
    const { common, client, store, p, a, b, f } = setup();
    await store.get(f.id);
    const realUpdate = client.updateFile.bind(client);
    client.updateFile = async (args) => {
      const { revn } = await realUpdate(args);
      const changes = [rename(p, b.id, 'repaired'), rename(p, a.id, 'repaired')];
      return { revn, lagged: [{ revn, changes, sessionId: 'repair' }] };
    };
    const res = await executeWrite({ ...common, plan: plan([rename(p, a.id, 'ours')]) });
    expect(res.revn).toBe(1);
    const local = store.peek(f.id)!;
    expect(local.revn).toBe(1);
    expect(objectsOf(local, p)[a.id]!['name']).toBe('ours');
    expect(objectsOf(local, p)[b.id]!['name']).toBe('repaired');
  });

  it('ingests foreign lagged rows that carry no session id; ours is applied once', async () => {
    const { common, client, store, p, a, b, f } = setup();
    await store.get(f.id);
    const realUpdate = client.updateFile.bind(client);
    client.updateFile = async (args) => {
      client.externalEdit(f.id, [rename(p, b.id, 'theirs')]);
      const res = await realUpdate(args);
      // a client that neither filters our row out nor reports session ids
      return {
        ...res,
        lagged: [
          ...res.lagged.map(({ sessionId: _s, ...l }) => l),
          { revn: res.revn, changes: args.changes.map(() => ch({ type: 'echo' })) },
        ],
      };
    };
    const res = await executeWrite({
      ...common,
      plan: plan([
        rename(p, a.id, 'ours'),
        ch({ type: 'mov-objects', pageId: p, parentId: ROOT_ID, shapes: [a.id], index: 0 }),
      ]),
    });
    expect(res.status).toBe('written');
    const local = store.peek(f.id)!;
    expect(objectsOf(local, p)[b.id]!['name']).toBe('theirs');
    expect(objectsOf(local, p)[a.id]!['name']).toBe('ours');
    expect(local.revn).toBe(client.server(f.id).revn);
    // our echo (an unknown change type) was not applied: the replica is not stale
    await store.get(f.id);
    expect(store.fetches).toBe(1);
    expect(objectsOf(local, p)[ROOT_ID]!['shapes']).toEqual(
      objectsOf(client.server(f.id), p)[ROOT_ID]!['shapes'],
    );
  });

  it('a lagged row the applier chokes on marks the replica stale; the write still succeeds', async () => {
    const { common, client, store, p, a, f } = setup();
    await store.get(f.id);
    const realUpdate = client.updateFile.bind(client);
    client.updateFile = async (args) => {
      client.externalEdit(f.id, [rename(p, a.id, 'theirs')]);
      const res = await realUpdate(args);
      // malformed rows: operations missing (a TypeError inside the applier)
      const bad = [ch({ type: 'mod-obj', pageId: p, id: a.id })];
      return { ...res, lagged: res.lagged.map((l) => ({ ...l, changes: bad })) };
    };
    const res = await executeWrite({ ...common, plan: plan([rename(p, a.id, 'ours')]) });
    expect(res.status).toBe('written');
    await store.get(f.id);
    expect(store.fetches).toBe(2);
  });

  it('serialises concurrent writes to one file', async () => {
    const { common, client, p, a, f } = setup();
    const results = await Promise.all(
      ['1', '2', '3', '4'].map((n) =>
        executeWrite({ ...common, plan: plan([rename(p, a.id, `n${n}`)]) }),
      ),
    );
    expect(results.map((r) => r.revn)).toEqual([1, 2, 3, 4]);
    expect(objectsOf(client.server(f.id), p)[a.id]!['name']).toBe('n4');
  });
});

describe('undo', () => {
  it('undoes a write when nothing changed afterwards', async () => {
    const { common, client, p, f, board } = setup();
    const before = structuredClone(client.server(f.id));
    const box = frame({ name: 'New', parentId: board.id, frameId: board.id });
    const kid = rect({ parentId: box.id, frameId: box.id });
    const w = await executeWrite({
      ...common,
      plan: plan([
        ch({
          type: 'add-obj',
          pageId: p,
          id: box.id,
          obj: box,
          parentId: board.id,
          frameId: board.id,
        }),
        ch({ type: 'add-obj', pageId: p, id: kid.id, obj: kid, parentId: box.id, frameId: box.id }),
        ch({
          type: 'del-obj',
          pageId: p,
          id: Object.keys(objectsOf(before, p)).find(
            (id) => objectsOf(before, p)[id]!['name'] === 'B',
          )!,
        }),
      ]),
    });
    const u = await executeUndo({ ...common, writeId: w.writeId });
    expect(u.status).toBe('written');
    expect(u.refused).toEqual([]);
    const server = structuredClone(client.server(f.id));
    server.revn = before.revn;
    expect(server).toEqual(before);
  });

  it('refuses the part of an undo whose shapes changed after the write', async () => {
    const { common, client, p, a, b, f } = setup();
    const w = await executeWrite({
      ...common,
      plan: plan([rename(p, a.id, 'A1'), rename(p, b.id, 'B1')]),
    });
    client.externalEdit(f.id, [rename(p, a.id, 'someone else')]);
    const u = await executeUndo({ ...common, writeId: w.writeId });
    expect(u.refused.join('\n')).toMatch(/A1.*someone else|name: "A1" → "someone else"/);
    expect(u.status).toBe('written');
    expect(u.partial).toBe(true);
    const server = objectsOf(client.server(f.id), p);
    expect(server[a.id]!['name']).toBe('someone else');
    expect(server[b.id]!['name']).toBe('B');
  });

  it('will not delete a created board that someone added children to', async () => {
    const { common, client, p, f } = setup();
    const box = frame({ name: 'Mine' });
    const w = await executeWrite({
      ...common,
      plan: plan([
        ch({
          type: 'add-obj',
          pageId: p,
          id: box.id,
          obj: box,
          parentId: ROOT_ID,
          frameId: ROOT_ID,
        }),
      ]),
    });
    const theirs = rect({ parentId: box.id, frameId: box.id });
    client.externalEdit(f.id, [
      ch({
        type: 'add-obj',
        pageId: p,
        id: theirs.id,
        obj: theirs,
        parentId: box.id,
        frameId: box.id,
      }),
    ]);
    const u = await executeUndo({ ...common, writeId: w.writeId });
    expect(u.status).toBe('refused');
    expect(objectsOf(client.server(f.id), p)[theirs.id]).toBeDefined();
  });
});

describe('Journal.fileOf', () => {
  it('finds the file a write was journaled for, across the journal dir', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'journal-of-'));
    const j = new Journal({ dir });
    const entry = (fileId: string, writeId: string) =>
      ({
        writeId,
        fileId: fileId as Uuid,
        timestamp: '2026-01-01T00:00:00Z',
        baseRevn: 0,
        revn: 1,
        changes: [],
        inverse: [],
        postconditions: [],
      }) as never;
    await j.append(entry('file-a', 'w-1'));
    await j.append(entry('file-b', 'w-2'));
    await j.append({ ...(entry('file-b', 'w-3') as object), undoOf: 'w-1' } as never);
    expect(await j.fileOf('w-2')).toBe('file-b');
    expect(await j.fileOf('w-1')).toBe('file-a');
    expect(await j.fileOf('nope')).toBeUndefined();
    expect(await new Journal({ dir: join(dir, 'missing') }).fileOf('w-1')).toBeUndefined();
  });
});
