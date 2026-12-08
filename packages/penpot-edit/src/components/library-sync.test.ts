import { describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { applyChanges } from '../apply/index.ts';
import { compareReplicas } from '../conformance/compare.ts';
import { executeUndo, executeWrite } from '../execute.ts';
import { stampsServerDates } from '../replica.ts';
import { invertChanges } from '../inverse.ts';
import { ReplicaStore } from '../replica.ts';
import {
  FakePenpotClient,
  frame,
  makeFile,
  objectsOf as rawObjects,
  rect,
  seed,
  uuid,
} from '../testing/index.ts';
import type { ReplicaFile, Shape, Uuid, WritePlan } from '../types.ts';
import { planCreateComponent, planInstantiate, planLibrarySync, planOverride } from './index.ts';
import { withTokens } from '../tokens/testing.ts';
import { touchComponents } from './sync.ts';

type Rec = Record<string, any>;
const objectsOf = (f: ReplicaFile, pageId: Uuid) => rawObjects(f, pageId) as Record<string, Rec>;

function step(file: ReplicaFile, plan: { changes: Change[] }): ReplicaFile {
  const post = structuredClone(file);
  applyChanges(post, plan.changes);
  return post;
}

function text(o: Rec, leaf: Rec): Shape {
  const t: Rec = {
    ...rect(o),
    type: 'text',
    growType: 'fixed',
    content: {
      type: 'root',
      children: [
        {
          type: 'paragraph-set',
          children: [{ type: 'paragraph', ...leaf, children: [{ text: o['text'], ...leaf }] }],
        },
      ],
    },
  };
  for (const k of ['r1', 'r2', 'r3', 'r4', 'proportion', 'proportionLock', 'text']) delete t[k];
  return t as unknown as Shape;
}

const base = {
  fontId: 'sourcesanspro',
  fontFamily: 'sourcesanspro',
  fontVariantId: 'regular',
  fontSize: '14',
  fontWeight: '400',
  fontStyle: 'normal',
  lineHeight: '1.2',
  fills: [{ fillColor: '#000000', fillOpacity: 1 }],
};

/**
 * Library: colour Primary, typography Body, Button main (Bg filled with
 * Primary, Label in Body). Consumer: b1 (plain copy), b2 (Bg radius
 * overridden), Loose (a rect in Primary), Note (a text in Body plus a run in
 * a typography of another library), and a local Row main nesting a Button
 * copy, with a Row copy.
 */
function kit() {
  let lib: ReplicaFile = makeFile();
  const lp = lib.data.pages[0]!;
  const colorId = uuid();
  const typoId = uuid();
  (lib.data as Rec)['colors'] = {
    [colorId]: { id: colorId, name: 'Primary', color: '#3366ff', opacity: 1 },
  };
  (lib.data as Rec)['typographies'] = {
    [typoId]: { id: typoId, name: 'Body', ...base },
  };
  delete (lib.data as Rec)['typographies'][typoId].fills;
  const btn = frame({ name: 'Button', x: 0, y: 0, width: 120, height: 40 });
  const bg = rect({
    name: 'Bg',
    width: 120,
    height: 40,
    parentId: btn.id,
    frameId: btn.id,
    fills: [
      { fillColor: '#3366ff', fillOpacity: 1, fillColorRefId: colorId, fillColorRefFile: lib.id },
    ],
  });
  const ref = { typographyRefId: typoId, typographyRefFile: lib.id };
  const lb = text(
    {
      name: 'Label',
      x: 10,
      y: 10,
      width: 80,
      height: 20,
      parentId: btn.id,
      frameId: btn.id,
      text: 'Go',
    },
    { ...base, ...ref },
  );
  seed(lib, lp, [btn, bg, lb]);
  const bc = planCreateComponent(lib, { pageId: lp, shapeIds: [btn.id] });
  lib = step(lib, bc);

  let file: ReplicaFile = makeFile();
  const pageId = file.data.pages[0]!;
  const b1 = planInstantiate(file, lib, bc.componentId, { pageId, x: 0, y: 100 });
  file = step(file, b1);
  const b2 = planInstantiate(file, lib, bc.componentId, { pageId, x: 200, y: 100 });
  file = step(file, b2);
  const kids = (f: ReplicaFile, id: Uuid) => objectsOf(f, pageId)[id]!['shapes'] as Uuid[];
  file = step(file, planOverride(file, kids(file, b2.copyId)[0]!, { r1: 8 }));
  const loose = rect({
    name: 'Loose',
    y: 300,
    fills: [
      { fillColor: '#3366ff', fillOpacity: 1, fillColorRefId: colorId, fillColorRefFile: lib.id },
    ],
  });
  const other = { typographyRefId: uuid(), typographyRefFile: uuid() };
  const note = text(
    { name: 'Note', y: 400, width: 200, height: 20, text: 'Hi' },
    { ...base, ...ref },
  );
  (note as Rec)['content'].children[0].children.push({
    type: 'paragraph',
    ...base,
    ...other,
    children: [{ text: 'other', ...base, ...other }],
  });
  const row = frame({ name: 'Row', x: 500, y: 0, width: 300, height: 100 });
  seed(file, pageId, [loose, note, row]);
  const nested = planInstantiate(file, lib, bc.componentId, {
    pageId,
    parentId: row.id,
    x: 510,
    y: 10,
  });
  file = step(file, nested);
  const rc = planCreateComponent(file, { pageId, shapeIds: [row.id] });
  file = step(file, rc);
  const r1 = planInstantiate(file, null, rc.componentId, { pageId, x: 500, y: 300 });
  file = step(file, r1);
  return {
    lib,
    file,
    pageId,
    lp,
    colorId,
    typoId,
    other,
    comp: bc.componentId,
    ids: {
      btn: btn.id,
      bg: bg.id,
      lb: lb.id,
      b1: b1.copyId,
      b2: b2.copyId,
      loose: loose.id,
      note: note.id,
      row: row.id,
      nested: nested.copyId,
      r1: r1.copyId,
    },
    kids,
  };
}

const mod = (pageId: Uuid, id: Uuid, attrs: Rec) =>
  ({
    type: 'mod-obj',
    pageId,
    id,
    operations: Object.entries(attrs).map(([attr, val]) => ({ type: 'set', attr, val })),
  }) as unknown as Change;

/** The library after: Bg radius 6, Primary red (its main too, as the library's own sync), Body 20 px. */
function edited(k: ReturnType<typeof kit>): ReplicaFile {
  const fill = objectsOf(k.lib, k.lp)[k.ids.bg]!['fills'][0];
  const label = structuredClone(objectsOf(k.lib, k.lp)[k.ids.lb]!['content']);
  label.children[0].children[0].fontSize = '20';
  label.children[0].children[0].children[0].fontSize = '20';
  const lib = step(k.lib, {
    changes: [
      mod(k.lp, k.ids.bg, { r2: 6, fills: [{ ...fill, fillColor: '#ff0000' }] }),
      mod(k.lp, k.ids.lb, { content: label }),
    ],
  });
  (lib.data as Rec)['colors'][k.colorId].color = '#ff0000';
  (lib.data as Rec)['typographies'][k.typoId].fontSize = '20';
  return lib;
}

const leaves = (s: Rec): Rec[] =>
  s['content'].children[0].children.flatMap((p: Rec) => p['children'] as Rec[]);

describe('planLibrarySync', () => {
  it('copies take the main (overrides kept), colour and typography references their values', () => {
    const k = kit();
    const lib = edited(k);
    const plan = planLibrarySync(k.file, [lib]);
    const post = step(k.file, plan);
    const o = objectsOf(post, k.pageId);
    const bg1 = o[k.kids(post, k.ids.b1)[0]!]!;
    const bg2 = o[k.kids(post, k.ids.b2)[0]!]!;
    expect(bg1['r2']).toBe(6);
    expect(bg1['fills'][0]).toMatchObject({ fillColor: '#ff0000', fillColorRefFile: lib.id });
    expect(bg1['touched']).toBeUndefined();
    // b2 overrode the radius group: kept, but its fill follows
    expect(bg2['r1']).toBe(8);
    expect(bg2['r2']).toBe(0);
    expect(bg2['fills'][0]['fillColor']).toBe('#ff0000');
    expect(o[k.ids.loose]!['fills'][0]['fillColor']).toBe('#ff0000');
    // a copy text synced from its main, a plain text from the typography
    expect(leaves(o[k.kids(post, k.ids.b1)[1]!]!)[0]!['fontSize']).toBe('20');
    const note = leaves(o[k.ids.note]!);
    expect(note[0]).toMatchObject({ fontSize: '20', typographyRefId: k.typoId });
    // a run in another library's typography is left alone
    expect(note[1]).toMatchObject({ fontSize: '14', ...k.other });
    expect(o[k.ids.note]!['positionData']).toBeUndefined();
    // the nested copy in the local Row main is synced (its copies follow in executeWrite)
    expect(o[k.kids(post, k.ids.nested)[0]!]!['r2']).toBe(6);
    const [r] = plan.librarySync;
    // Loose and Note, and the Bg / Label of the Row copy: the cascade syncs
    // it only after (Penpot: its fill and content groups end touched)
    expect(r).toMatchObject({
      libraryId: lib.id,
      components: ['Button'],
      colors: 2,
      typographies: 2,
    });
    expect(r!.copies.map((c) => c.copyId).sort()).toEqual(
      [k.ids.b1, k.ids.b2, k.ids.nested].sort(),
    );
    expect(plan.copySync?.copies).toHaveLength(3);
    // the inverse restores the file
    const back = step(post, { changes: invertChanges(k.file, plan.changes) });
    expect(compareReplicas(back, k.file)).toEqual([]);
  });

  it("a file synced once plans nothing more (the typography's server stamp, missing from the main's nodes)", () => {
    const k = kit();
    const lib = edited(k);
    // the backend's stamp: the main's text nodes (merged before the save) lack it
    (lib.data as Rec)['typographies'][k.typoId].modifiedAt = '2026-12-06T10:00:00.000Z';
    const once = step(k.file, planLibrarySync(k.file, [lib]));
    const label = objectsOf(once, k.pageId)[k.kids(once, k.ids.b1)[1]!]!;
    expect(leaves(label)[0]!['modifiedAt']).toBe('2026-12-06T10:00:00.000Z');
    const again = planLibrarySync(once, [lib]);
    expect(again.changes).toEqual([]);
    expect(again.librarySync[0]).toMatchObject({ copies: [], colors: 0, typographies: 0 });
  });

  it('a colour-only change: each copy reports only what is left of its changes', () => {
    const k = kit();
    const lib = edited(k);
    (lib.data as Rec)['typographies'][k.typoId].modifiedAt = '2026-12-06T10:00:00.000Z';
    const once = step(k.file, planLibrarySync(k.file, [lib]));
    const fill = objectsOf(lib, k.lp)[k.ids.bg]!['fills'][0];
    const green = step(lib, {
      changes: [mod(k.lp, k.ids.bg, { fills: [{ ...fill, fillColor: '#00ff00' }] })],
    });
    (green.data as Rec)['colors'][k.colorId].color = '#00ff00';
    const plan = planLibrarySync(once, [green]);
    const b1 = plan.librarySync[0]!.copies.find((c) => c.copyId === k.ids.b1);
    expect(b1?.attrs).toEqual(['fills']);
  });

  it('nothing to sync: no changes', () => {
    const k = kit();
    const plan = planLibrarySync(k.file, [k.lib]);
    expect(plan.changes).toEqual([]);
    expect(plan.librarySync[0]).toMatchObject({ copies: [], colors: 0, typographies: 0 });
  });

  it('asset kinds: colours only', () => {
    const k = kit();
    const plan = planLibrarySync(k.file, [edited(k)], { assets: ['colors'] });
    const o = objectsOf(step(k.file, plan), k.pageId);
    expect(o[k.ids.loose]!['fills'][0]['fillColor']).toBe('#ff0000');
    expect(o[k.kids(k.file, k.ids.b1)[0]!]!['r2']).toBe(0);
    expect(plan.librarySync[0]!.copies).toEqual([]);
  });

  it('a colour or typography gone from the library is detached', () => {
    const k = kit();
    const lib = structuredClone(k.lib);
    delete (lib.data as Rec)['colors'][k.colorId];
    delete (lib.data as Rec)['typographies'][k.typoId];
    const plan = planLibrarySync(k.file, [lib]);
    const o = objectsOf(step(k.file, plan), k.pageId);
    expect(o[k.ids.loose]!['fills'][0]).toEqual({ fillColor: '#3366ff', fillOpacity: 1 });
    const note = leaves(o[k.ids.note]!);
    expect(note[0]!['typographyRefId']).toBeUndefined();
    expect(note[0]!['fontSize']).toBe('14');
    expect(plan.librarySync[0]!.detached).toBeGreaterThanOrEqual(4);
  });

  it('a component deleted in the library: copies synced against its stored shapes; gone: left alone', () => {
    const k = kit();
    // edited, then deleted: the record keeps the edited shapes
    const lib = edited(k);
    const comp = (lib.data as Rec)['components'][k.comp];
    const objs = objectsOf(lib, k.lp);
    comp.deleted = true;
    comp.objects = Object.fromEntries(
      [k.ids.btn, ...objs[k.ids.btn]!['shapes']].map((id: string) => [
        id,
        structuredClone(objs[id]),
      ]),
    );
    const plan = planLibrarySync(k.file, [lib], { assets: ['components'] });
    expect(objectsOf(step(k.file, plan), k.pageId)[k.kids(k.file, k.ids.b1)[0]!]!['r2']).toBe(6);
    expect(plan.librarySync[0]!.deleted).toEqual(['Button']);
    delete (lib.data as Rec)['components'][k.comp];
    const gone = planLibrarySync(k.file, [lib], { assets: ['components'] });
    expect(gone.changes).toEqual([]);
    expect(gone.librarySync[0]!.missing).toBe(4);
  });

  it("shapes kept in the file's deleted components are not synced (warned)", () => {
    const k = kit();
    const file = structuredClone(k.file);
    const o = objectsOf(file, k.pageId);
    const row = Object.values((file.data as Rec)['components'] as Record<string, Rec>).find(
      (c) => c['mainInstanceId'] === k.ids.row,
    )!;
    const sub = [k.ids.row, k.ids.nested, ...o[k.ids.nested]!['shapes']];
    row['deleted'] = true;
    row['objects'] = Object.fromEntries(sub.map((id: string) => [id, structuredClone(o[id])]));
    // deleting a main takes it off its page
    const parent = o[o[k.ids.row]!['parentId']]!;
    parent['shapes'] = parent['shapes'].filter((id: string) => id !== k.ids.row);
    for (const id of sub) delete o[id];
    const plan = planLibrarySync(file, [edited(k)]);
    expect(plan.warnings.join('\n')).toMatch(/deleted components of this file .* not synced/);
    const touched = JSON.stringify(plan.changes);
    for (const id of sub) expect(touched).not.toContain(id);
    // the page's own copies still sync
    expect(plan.librarySync[0]!.copies.length).toBeGreaterThan(0);
  });

  it("a token the main binds takes this file's value (the notice's token propagation)", () => {
    const k = kit();
    // the library binds Bg's fill and radius to tokens; this file defines them its own way
    const lib = step(k.lib, {
      changes: [
        mod(k.lp, k.ids.bg, {
          r1: 6,
          fills: [{ fillColor: '#ff0000', fillOpacity: 1 }],
          appliedTokens: { fill: 'color.primary', r1: 'radius.m' },
        }),
      ],
    });
    const file = structuredClone(k.file);
    withTokens(
      file,
      { base: { 'color.primary': ['color', '#00aa00'], 'radius.m': ['border-radius', '12'] } },
      { activeSets: ['base'] },
    );
    const plan = planLibrarySync(file, [lib], { assets: ['components'] });
    const o = objectsOf(step(file, plan), k.pageId);
    const bg = o[k.kids(file, k.ids.b1)[0]!]!;
    expect(bg['appliedTokens']).toEqual({ fill: 'color.primary', r1: 'radius.m' });
    expect(bg['fills'][0]['fillColor']).toBe('#00aa00');
    expect(bg['r1']).toBe(12);
    // off: the main's values, as the libraries dialog's update
    const raw = planLibrarySync(file, [lib], { assets: ['components'], propagateTokens: false });
    const r = objectsOf(step(file, raw), k.pageId)[k.kids(file, k.ids.b1)[0]!]!;
    expect(r['fills'][0]['fillColor']).toBe('#ff0000');
    // a file without tokens: nothing re-resolved, no warning
    expect(planLibrarySync(k.file, [lib]).warnings).toEqual([]);
  });

  it('refuses the file itself and an unloaded library', () => {
    const k = kit();
    expect(() => planLibrarySync(k.file, [k.lib], { libraryIds: [k.file.id] })).toThrow(/itself/);
    expect(() => planLibrarySync(k.file, [k.lib], { libraryIds: [uuid()] })).toThrow(/not loaded/);
  });
});

describe('library sync through executeWrite', () => {
  it('one diff entry per copy; the local main nesting a library copy syncs its own copies; undo restores', async () => {
    const k = kit();
    const lib = edited(k);
    const client = new FakePenpotClient([k.file]);
    const store = new ReplicaStore(client);
    const common = { client, store, fileId: k.file.id, journal: null, lock: false as const };
    const plan = planLibrarySync(k.file, [lib]) as WritePlan;
    const res = await executeWrite({ ...common, plan });
    expect(res.status).toBe('written');
    const synced = res.plan.diff.filter((d) => d.attrs?.[0]?.startsWith('synced from'));
    // b1, b2, nested (the plan's) and r1 (the cascade through the Row main)
    expect(synced.map((d) => d.id).sort()).toEqual(
      [k.ids.b1, k.ids.b2, k.ids.nested, k.ids.r1].sort(),
    );
    expect(res.plan.componentSync).toEqual({ copies: 4, components: ['Button', 'Row'] });
    expect(res.plan.diff.some((d) => d.id === k.kids(k.file, k.ids.b1)[0])).toBe(false);
    const server = objectsOf(client.server(k.file.id), k.pageId);
    const r1nested = (server[k.ids.r1]!['shapes'] as Uuid[])[0]!;
    expect(server[(server[r1nested]!['shapes'] as Uuid[])[0]!]!['r2']).toBe(6);
    // the Row main changed: touched (its new modifiedAt)
    const touch = res.plan.changes.find((c) => c.type === 'mod-component') as Rec | undefined;
    expect(touch?.['modifiedAt']).toEqual(expect.any(String));
  });

  it('undo of a library sync restores the copies', async () => {
    const k = kit();
    const client = new FakePenpotClient([k.file]);
    const store = new ReplicaStore(client);
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { Journal } = await import('../journal.ts');
    const dir = mkdtempSync(join(tmpdir(), 'penpot-libsync-'));
    try {
      const common = {
        client,
        store,
        fileId: k.file.id,
        journal: new Journal({ dir: join(dir, 'journal') }),
        lock: { dir: join(dir, 'locks') },
      };
      const res = await executeWrite({ ...common, plan: planLibrarySync(k.file, [edited(k)]) });
      expect(res.status).toBe('written');
      const undo = await executeUndo({ ...common, writeId: res.writeId });
      expect(undo.status).toBe('written');
      expect(
        compareReplicas(client.server(k.file.id), k.file).filter((d) => !d.includes('revn')),
      ).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('touchComponents', () => {
  it('one mod-component per changed main, carrying what mod-component drops', () => {
    const k = kit();
    const comp = (k.lib.data as Rec)['components'][k.comp];
    comp.annotation = 'Primary action';
    const [t, ...rest] = touchComponents(k.lib, [mod(k.lp, k.ids.bg, { r2: 6 })], new Date(0));
    expect(rest).toEqual([]);
    expect(t).toEqual({
      type: 'mod-component',
      id: k.comp,
      modifiedAt: '1970-01-01T00:00:00.000Z',
      annotation: 'Primary action',
    });
    // not a main: nothing
    expect(touchComponents(k.file, [mod(k.pageId, k.ids.loose, { r2: 6 })])).toEqual([]);
  });

  it('a main moved as a whole is not touched (the editor skips translation commits)', () => {
    const k = kit();
    const o = objectsOf(k.lib, k.lp);
    const move = (id: Uuid, dx: number) =>
      mod(k.lp, id, { x: o[id]!['x'] + dx, y: o[id]!['y'] + 5 });
    const whole = [k.ids.btn, k.ids.bg, k.ids.lb].map((id) => move(id, 40));
    expect(touchComponents(k.lib, whole)).toEqual([]);
    // along one axis: the other is not in the change
    const alongX = [k.ids.btn, k.ids.bg, k.ids.lb].map((id) =>
      mod(k.lp, id, { x: o[id]!['x'] + 50 }),
    );
    expect(touchComponents(k.lib, alongX)).toEqual([]);
    // a layer moved inside it is a change of the main
    expect(touchComponents(k.lib, [move(k.ids.bg, 40)])).toHaveLength(1);
    // so is a layer moved by another offset, or anything else with the move
    expect(touchComponents(k.lib, [...whole.slice(0, 2), move(k.ids.lb, 10)])).toHaveLength(1);
    expect(touchComponents(k.lib, [...whole, mod(k.lp, k.ids.bg, { r2: 6 })])).toHaveLength(1);
  });

  it('executeWrite sends it first, and its inverse does not undo it', async () => {
    const k = kit();
    const client = new FakePenpotClient([k.lib]);
    const store = new ReplicaStore(client);
    const plan: WritePlan = {
      changes: [mod(k.lp, k.ids.bg, { r2: 6 })],
      inverse: [],
      preconditions: [],
      diff: [],
      warnings: [],
      rootIds: [],
    };
    const res = await executeWrite({
      client,
      store,
      fileId: k.lib.id,
      plan,
      journal: null,
      lock: false,
    });
    expect(res.plan.changes[0]).toMatchObject({ type: 'mod-component', id: k.comp });
    expect(res.plan.inverse.some((c) => c.type === 'mod-component')).toBe(false);
    const stored = (client.server(k.lib.id).data as Rec)['components'][k.comp];
    expect(stored.modifiedAt).toEqual(expect.any(String));
    expect(stored.name).toBe('Button');
    const off = await executeWrite({
      client,
      store,
      fileId: k.lib.id,
      plan: { ...plan, changes: [mod(k.lp, k.ids.bg, { r2: 2 })] },
      journal: null,
      lock: false,
      componentSync: false,
    });
    expect(off.plan.changes.some((c) => c.type === 'mod-component')).toBe(false);
  });

  it("after a write the backend stamps (a typography changed), the store's next read is the server's", async () => {
    const k = kit();
    const client = new FakePenpotClient([k.lib]);
    const store = new ReplicaStore(client);
    await store.get(k.lib.id);
    const typo = {
      letterSpacing: '0',
      textTransform: 'none',
      ...(k.lib.data as Rec)['typographies'][k.typoId],
      fontSize: '20',
    };
    const plan: WritePlan = {
      changes: [{ type: 'mod-typography', typography: typo } as unknown as Change],
      inverse: [],
      preconditions: [],
      diff: [],
      warnings: [],
      rootIds: [],
    };
    const res = await executeWrite({
      client,
      store,
      fileId: k.lib.id,
      plan,
      journal: null,
      lock: false,
    });
    expect(res.status, JSON.stringify(res.warnings)).toBe('written');
    // the server's clock stamped it (the fake does what Penpot's touch does)
    (client.server(k.lib.id).data as Rec)['typographies'][k.typoId].modifiedAt =
      '2026-12-06T10:00:00.000Z';
    const before = store.fetches;
    const lib = await store.get(k.lib.id);
    expect(store.fetches).toBe(before + 1);
    expect((lib.data as Rec)['typographies'][k.typoId].modifiedAt).toBe('2026-12-06T10:00:00.000Z');
    // a shape edit stamps nothing: no refetch
    expect(stampsServerDates([mod(k.lp, k.ids.bg, { r2: 2 })])).toBe(false);
    expect(stampsServerDates(touchComponents(k.lib, [mod(k.lp, k.ids.bg, { r2: 2 })]))).toBe(false);
  });
});
