/**
 * `executeWrite({ beforeSend })`: last-moment work (write_markup's image
 * uploads) runs only for a write that is sent, and its substitutions reach
 * the changes sent, the journal and the result.
 */
import { describe, expect, it } from 'vitest';
import { executeUndo, executeWrite, substituteStrings } from './execute.ts';
import { Journal } from './journal.ts';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planEdit } from './ops/index.ts';
import { ReplicaStore } from './replica.ts';
import { FakePenpotClient } from './testing/fake-client.ts';
import { makeFile, rect, seed } from './testing/fixtures.ts';

describe('beforeSend', () => {
  it('runs only when the write is sent, and swaps its values into what is sent', async () => {
    const f = makeFile();
    const r = rect({ name: 'R', x: 0, y: 0, width: 10, height: 10 });
    seed(f, f.pageId, [r]);
    const client = new FakePenpotClient([f]);
    const store = new ReplicaStore(client);
    let calls = 0;
    const beforeSend = async () => {
      calls++;
      return { 'Placeholder name': 'Real name' };
    };
    const plan = () =>
      planEdit(f, {
        pageId: f.pageId,
        ops: [{ op: 'rename', ids: r.id, name: 'Placeholder name' }],
      });
    const run = (extra: object) =>
      executeWrite({
        client,
        store,
        fileId: f.id,
        plan: plan(),
        journal: null,
        lock: false,
        beforeSend,
        ...extra,
      });

    const dry = await run({ dryRun: true });
    expect(dry.status).toBe('dry-run');
    const refused = await run({ basedOn: 9999 });
    expect(refused.status).not.toBe('written');
    expect(calls).toBe(0);

    const ok = await run({});
    expect(ok.status).toBe('written');
    expect(calls).toBe(1);
    expect(JSON.stringify(ok.plan.changes)).toContain('Real name');
    expect(JSON.stringify(ok.plan.changes)).not.toContain('Placeholder name');
    const stored = client.server(f.id).data.pagesIndex[f.pageId]!.objects[r.id] as { name: string };
    expect(stored.name).toBe('Real name');
    // the replica is re-read, not kept with the placeholder
    const again = await store.get(f.id);
    expect((again.data.pagesIndex[f.pageId]!.objects[r.id] as { name: string }).name).toBe(
      'Real name',
    );
  });

  it('the write is undoable: its postconditions hold the swapped values', async () => {
    const f = makeFile();
    const r = rect({ name: 'R', x: 0, y: 0, width: 10, height: 10 });
    seed(f, f.pageId, [r]);
    const client = new FakePenpotClient([f]);
    const store = new ReplicaStore(client);
    const journal = new Journal({ dir: mkdtempSync(join(tmpdir(), 'before-send-')) });
    const ok = await executeWrite({
      client,
      store,
      fileId: f.id,
      plan: planEdit(f, {
        pageId: f.pageId,
        ops: [{ op: 'rename', ids: r.id, name: 'Placeholder name' }],
      }),
      journal,
      lock: false,
      beforeSend: async () => ({ 'Placeholder name': 'Real name' }),
    });
    expect(ok.status).toBe('written');
    const undo = await executeUndo({
      client,
      store,
      fileId: f.id,
      writeId: ok.writeId,
      journal,
      lock: false,
    });
    expect(undo.refused).toEqual([]);
    expect(undo.status).toBe('written');
    expect(
      (client.server(f.id).data.pagesIndex[f.pageId]!.objects[r.id] as { name: string }).name,
    ).toBe('R');
  });

  it('substituteStrings swaps whole strings and keys, deep, and nothing else', () => {
    expect(
      substituteStrings({ a: ['x', 'xy', { x: 'x' }], n: 1, u: undefined }, { x: 'z' }),
    ).toEqual({ a: ['z', 'xy', { z: 'z' }], n: 1, u: undefined });
  });
});
