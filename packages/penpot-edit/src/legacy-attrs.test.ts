/**
 * Shapes from old files carry attributes Penpot's schema no longer declares
 * (`fillColor`, `strokeStyle`, `rx` on boards, `segments`…). Penpot's shape
 * map is open and the editor's copies keep them: every path that copies a
 * stored shape must too, while an attribute nothing stored carries (a typo)
 * is still refused. The live counterpart is
 * `conformance/legacy-attrs.conformance.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { forgetStoredShapeAttrs, isStoredShapeAttr } from '@penpot-tools/penpot-model';
import { applyChanges } from './apply/index.ts';
import {
  planCreateComponent,
  planInstantiate,
  planResetOverrides,
  planSwap,
} from './components/index.ts';
import { executeWrite, executeUndo, defaultValidator } from './execute.ts';
import { Journal } from './journal.ts';
import { planEdit } from './ops/plan.ts';
import { roundTrip } from './ops/test-helpers.ts';
import { planPages } from './pages/pages.ts';
import { ReplicaStore } from './replica.ts';
import { FakePenpotClient } from './testing/fake-client.ts';
import { frame, makeFile, objectsOf, rect, seed } from './testing/index.ts';
import type { ReplicaFile, Shape, Uuid, WritePlan } from './types.ts';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type Rec = Record<string, unknown>;

const NS = 'app.main.data.workspace.selection/index';
/** What a 2020 file keeps on a board / rect after Penpot's migrations. */
const LEGACY: Rec = {
  rx: 0,
  ry: 0,
  fillColor: '#FFFFFF',
  fillOpacity: 1,
  fillColorRefId: '7d6b0b0e-0000-4000-8000-000000000001',
  fillColorRefFile: '7d6b0b0e-0000-4000-8000-000000000002',
  fillColorGradient: null,
  strokeStyle: 'none',
  strokeAlignment: 'center',
  strokeWidth: 0,
  strokeColor: '#000000',
  strokeOpacity: 1,
  segments: [{ x: 0, y: 0 }],
  [NS]: 2,
};
const LEGACY_KEYS = Object.keys(LEGACY);

function legacyScene(file: ReplicaFile & { pageId: Uuid }, name = 'Coffee card') {
  const card = frame({ name, x: 0, y: 0, width: 200, height: 120, ...LEGACY });
  const bg = rect({
    name: 'Bg',
    parentId: card.id,
    frameId: card.id,
    x: 10,
    y: 10,
    width: 80,
    height: 40,
    ...LEGACY,
  });
  (card as unknown as Rec)['shapes'] = [bg.id];
  seed(file, file.pageId, [card, bg]);
  return { card, bg };
}

function apply(file: ReplicaFile, plan: WritePlan): ReplicaFile {
  const post = structuredClone(file);
  const r = applyChanges(post, plan.changes);
  expect(r.skipped).toEqual([]);
  return post;
}

/** The undeclared attributes of a shape, as stored. */
function legacyOf(s: Rec | undefined): Rec {
  return Object.fromEntries(LEGACY_KEYS.map((k) => [k, s?.[k]]));
}

/** A library whose component main carries the old attributes. */
function legacyLibrary() {
  const lib = makeFile();
  const { card } = legacyScene(lib, 'Primary - Hover');
  const cc = planCreateComponent(lib, { pageId: lib.pageId, shapeIds: [card.id] });
  return { lib: apply(lib, cc), componentId: cc.componentId, mainId: cc.mainId };
}

async function dryRun(file: ReplicaFile, plan: WritePlan, libs: ReplicaFile[] = []) {
  const client = new FakePenpotClient([file, ...libs]);
  return executeWrite({
    client,
    store: new ReplicaStore(client),
    fileId: file.id,
    plan,
    journal: null,
    lock: false,
    dryRun: true,
  });
}

describe('copies of shapes from old files keep their undeclared attributes', () => {
  it('a typo nothing stored carries is still refused', () => {
    const f = makeFile();
    const { card } = legacyScene(f);
    // edit set checks its own vocabulary (did-you-mean)
    expect(() =>
      planEdit(f, {
        pageId: f.pageId,
        ops: [{ op: 'set', ids: [card.id], props: { fillColour: '#fff' } as never }],
      }),
    ).toThrow(/fillColour/);
    // and the change validator still refuses an undeclared key no file carries
    const typo = {
      ...objectsOf(f, f.pageId)[card.id]!,
      id: 'b0000000-0000-4000-8000-000000000001',
      fillColour: '#fff',
    };
    expect(
      defaultValidator(
        [
          {
            type: 'add-obj',
            id: typo['id'],
            pageId: f.pageId,
            parentId: card.parentId,
            frameId: card.frameId,
            obj: typo,
          } as never,
        ],
        f,
      ),
    ).toEqual([expect.stringMatching(/obj\.fillColour: unknown attribute for a frame shape/)]);
  });

  it('edit duplicate: planned, written and undone with them', async () => {
    const f = makeFile();
    const { card, bg } = legacyScene(f);
    const plan = planEdit(f, { pageId: f.pageId, ops: [{ op: 'duplicate', ids: [card.id] }] });
    const post = roundTrip(f, plan);
    const o = objectsOf(post, f.pageId);
    const copy = o[plan.rootIds[0]!]!;
    expect(copy['id']).not.toBe(card.id);
    expect(legacyOf(copy)).toEqual(LEGACY);
    const copyBg = o[(copy['shapes'] as Uuid[])[0]!]!;
    expect(copyBg['id']).not.toBe(bg.id);
    expect(legacyOf(copyBg)).toEqual(LEGACY);
    const res = await dryRun(f, plan);
    expect(res.status, JSON.stringify(res.warnings)).toBe('dry-run');
    expect((res.warnings ?? []).filter((w) => /invalid|refused/.test(w))).toEqual([]);
  });

  it('moving, setting another prop and deleting (undo re-adds them) a legacy layer', async () => {
    const f = makeFile();
    const { card } = legacyScene(f);
    const plan = planEdit(f, {
      pageId: f.pageId,
      ops: [
        { op: 'move', ids: [card.id], x: 50, y: 60 },
        { op: 'set', ids: [card.id], props: { opacity: 0.5, layout: 'flex' } },
      ],
    });
    roundTrip(f, plan);
    const del = planEdit(f, { pageId: f.pageId, ops: [{ op: 'delete', ids: [card.id] }] });
    roundTrip(f, del);

    // a real write + undo through the journal
    const client = new FakePenpotClient([f]);
    const store = new ReplicaStore(client);
    const journal = new Journal({ dir: join(mkdtempSync(join(tmpdir(), 'legacy-attrs-')), 'j') });
    const w = await executeWrite({ client, store, fileId: f.id, plan: del, journal, lock: false });
    expect(w.status, JSON.stringify(w.warnings)).toBe('written');
    const u = await executeUndo({
      client,
      store,
      fileId: f.id,
      journal,
      writeId: w.writeId,
      lock: false,
    });
    expect(u.status, JSON.stringify(u.warnings)).toBe('written');
    const back = objectsOf(client.server(f.id), f.pageId)[card.id];
    expect(legacyOf(back)).toEqual(LEGACY);
  });

  it('undo of a delete in a process that never read the old file (MCP restart, CLI)', async () => {
    const f = makeFile();
    const { card } = legacyScene(f);
    const del = planEdit(f, { pageId: f.pageId, ops: [{ op: 'delete', ids: [card.id] }] });
    const client = new FakePenpotClient([f]);
    const journal = new Journal({ dir: join(mkdtempSync(join(tmpdir(), 'legacy-attrs-')), 'j') });
    const w = await executeWrite({
      client,
      store: new ReplicaStore(client),
      fileId: f.id,
      plan: del,
      journal,
      lock: false,
    });
    expect(w.status, JSON.stringify(w.warnings)).toBe('written');
    // a fresh process: nothing noted, and the file it reads no longer has them
    forgetStoredShapeAttrs();
    const u = await executeUndo({
      client,
      store: new ReplicaStore(client),
      fileId: f.id,
      journal,
      writeId: w.writeId,
      lock: false,
    });
    expect(u.status, JSON.stringify(u.warnings)).toBe('written');
    expect(legacyOf(objectsOf(client.server(f.id), f.pageId)[card.id])).toEqual(LEGACY);
    // a typo is still refused afterwards
    expect(isStoredShapeAttr('fillColour')).toBe(false);
  });

  it('pages duplicate', () => {
    const f = makeFile();
    legacyScene(f);
    const plan = planPages(f, [{ op: 'duplicate', pageId: f.pageId }]);
    const post = apply(f, plan);
    const newPage = post.data.pages.find((p) => p !== f.pageId)!;
    const copies = Object.values(objectsOf(post, newPage)).filter((s) => s['name'] === 'Bg');
    expect(copies.map(legacyOf)).toEqual([LEGACY]);
  });

  it('instantiate from a linked library, swap and reset', async () => {
    const { lib, componentId, mainId } = legacyLibrary();
    const local = makeFile();
    const plan = planInstantiate(local, lib, componentId, { pageId: local.pageId, x: 0, y: 400 });
    const res = await dryRun(local, plan, [lib]);
    expect(res.status, JSON.stringify(res.warnings)).toBe('dry-run');
    expect((res.warnings ?? []).filter((w) => /invalid|refused/.test(w))).toEqual([]);
    const post = apply(local, plan);
    const copy = objectsOf(post, local.pageId)[plan.copyId]!;
    expect(copy).toMatchObject({ componentFile: lib.id, shapeRef: mainId });
    expect(legacyOf(copy)).toEqual(LEGACY);

    // swap a plain copy to the legacy component; reset re-adds a removed child
    const plain = makeFile();
    const { lib: lib2, componentId: other } = (() => {
      const l = makeFile();
      const r = rect({ name: 'Plain', x: 0, y: 0, width: 10, height: 10 });
      seed(l, l.pageId, [r as Shape]);
      const cc = planCreateComponent(l, { pageId: l.pageId, shapeIds: [r.id] });
      return { lib: apply(l, cc), componentId: cc.componentId };
    })();
    const inst = planInstantiate(plain, lib2, other, { pageId: plain.pageId, x: 0, y: 0 });
    const withCopy = apply(plain, inst);
    const swap = planSwap(withCopy, [lib, lib2], inst.copyId, componentId, {
      libraryFileId: lib.id,
    });
    const swapped = await dryRun(withCopy, swap, [lib, lib2]);
    expect(swapped.status, JSON.stringify(swapped.warnings)).toBe('dry-run');
    const afterSwap = apply(withCopy, swap);
    const newHead = Object.values(objectsOf(afterSwap, plain.pageId)).find(
      (s) => s['componentId'] === componentId && s['componentRoot'],
    )!;
    expect(legacyOf(newHead)).toEqual(LEGACY);

    const childId = (copy['shapes'] as Uuid[])[0]!;
    const cut = apply(
      post,
      planEdit(post, { pageId: local.pageId, ops: [{ op: 'delete', ids: [childId] }] }),
    );
    const reset = planResetOverrides(cut, [lib], plan.copyId);
    const resetRes = await dryRun(cut, reset, [lib]);
    expect(resetRes.status, JSON.stringify(resetRes.warnings)).toBe('dry-run');
    const restored = Object.values(objectsOf(apply(cut, reset), local.pageId)).find(
      (s) => s['name'] === 'Bg' && s['parentId'] === plan.copyId,
    );
    expect(legacyOf(restored)).toEqual(LEGACY);
  });
});
