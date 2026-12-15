/**
 * Undoing a write that created a subtree (an instantiate) after a later write
 * changed only its root: the root's delete is refused, and so are its
 * children's, so the copy stays whole instead of becoming an empty root
 * (designer-report verifier ff30c4f, slice A).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyChanges } from './apply/index.ts';
import { planCreateComponent, planInstantiate } from './components/index.ts';
import { executeUndo, executeWrite } from './execute.ts';
import { Journal } from './journal.ts';
import { planEdit } from './ops/plan.ts';
import { partitionChanges } from './partition.ts';
import { ReplicaStore } from './replica.ts';
import { FakePenpotClient } from './testing/fake-client.ts';
import { frame, makeFile, objectsOf, rect, seed } from './testing/index.ts';
import type { Change } from '@penpot-tools/penpot-model';
import type { Shape, Uuid } from './types.ts';

describe('undo keeps a subtree whole when its root changed since', () => {
  it('partition: a dropped delete drops the deletes of its descendants', () => {
    const f = makeFile();
    const card = frame({ name: 'Card', x: 0, y: 0, width: 100, height: 40 });
    const label = rect({ name: 'Label', parentId: card.id, frameId: card.id });
    seed(f, f.pageId, [card as Shape, label as Shape]);
    const changes = [
      { type: 'del-obj', pageId: f.pageId, id: label.id },
      { type: 'del-obj', pageId: f.pageId, id: card.id },
    ] as unknown as Change[];
    const { kept, dropped } = partitionChanges(
      f,
      changes,
      new Set([`shape|${f.pageId}|${card.id}`]),
    );
    expect(kept).toEqual([]);
    expect(dropped.map((d) => d.index).sort()).toEqual([0, 1]);
    expect(dropped.find((d) => d.index === 0)!.reason).toMatch(/its ancestor .* is not deleted/);
  });

  it('instantiate → rename the copy → undo the instantiate: the copy is kept whole', async () => {
    const f = makeFile();
    const card = frame({ name: 'Card', x: 0, y: 0, width: 100, height: 40 });
    const label = rect({ name: 'Label', parentId: card.id, frameId: card.id });
    seed(f, f.pageId, [card as Shape, label as Shape]);
    const cc = planCreateComponent(f, { pageId: f.pageId, shapeIds: [card.id] });
    const base = structuredClone(f);
    applyChanges(base, cc.changes);
    const client = new FakePenpotClient([base]);
    const store = new ReplicaStore(client);
    const journal = new Journal({ dir: join(mkdtempSync(join(tmpdir(), 'undo-subtree-')), 'j') });
    const common = { client, store, fileId: base.id, journal, lock: false as const };

    const inst = planInstantiate(await store.get(base.id), null, cc.componentId, {
      pageId: base.pageId,
      x: 0,
      y: 200,
    });
    const w = await executeWrite({ ...common, plan: inst });
    expect(w.status, JSON.stringify(w.warnings)).toBe('written');
    const copyIds = Object.values(objectsOf(client.server(base.id), base.pageId))
      .filter((s) => s['id'] === inst.copyId || s['parentId'] === inst.copyId)
      .map((s) => s['id'] as Uuid);
    expect(copyIds.length).toBe(2);

    const rename = planEdit(await store.get(base.id), {
      pageId: base.pageId,
      ops: [{ op: 'set', ids: [inst.copyId], props: { name: 'CTA' } }],
    });
    expect((await executeWrite({ ...common, plan: rename })).status).toBe('written');

    const u = await executeUndo({ ...common, writeId: w.writeId });
    const objs = objectsOf(client.server(base.id), base.pageId);
    for (const id of copyIds) expect(objs[id], `${id} kept`).toBeDefined();
    expect(objs[inst.copyId]!['shapes']).toHaveLength(1);
    expect((u.warnings ?? []).join('\n')).toMatch(/changed after write/);
  });
});
