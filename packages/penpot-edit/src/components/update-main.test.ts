/** Copy → main (Penpot `generate-sync-shape-inverse`, "Update main component"), same file. */
import { describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { applyChanges } from '../apply/index.ts';
import {
  frame,
  makeFile,
  objectsOf as rawObjects,
  rect,
  seed,
  textShape,
  withTokens,
} from '../testing/index.ts';
import type { ReplicaFile, Uuid } from '../types.ts';
import {
  planCreateComponent,
  planInstantiate,
  planLibrarySync,
  planOverride,
  planUpdateLibraryMain,
  planUpdateMain,
} from './index.ts';
import { syncPlan } from './sync.ts';
import { invertChanges } from '../inverse.ts';

type Rec = Record<string, any>;
const objectsOf = (f: ReplicaFile, p: Uuid) => rawObjects(f, p) as Record<string, Rec>;
const step = (f: ReplicaFile, p: { changes: Change[] }) => {
  const o = structuredClone(f);
  applyChanges(o, p.changes);
  return o;
};

function kit() {
  let f: ReplicaFile = makeFile();
  const p = f.data.pages[0]!;
  const card = frame({ name: 'Card', width: 200, height: 100 });
  const bg = rect({
    name: 'Bg',
    parentId: card.id,
    frameId: card.id,
    width: 200,
    height: 100,
    fills: [{ fillColor: '#ffffff', fillOpacity: 1 }],
  });
  seed(f, p, [card, bg]);
  const c = planCreateComponent(f, { pageId: p, shapeIds: [card.id], name: 'Card' });
  f = step(f, c);
  const a = planInstantiate(f, null, c.componentId, { pageId: p, x: 300, y: 0 });
  f = step(f, a);
  const b = planInstantiate(f, null, c.componentId, { pageId: p, x: 600, y: 0 });
  f = step(f, b);
  const kid = (f2: ReplicaFile, head: Uuid) =>
    objectsOf(f2, p)[(objectsOf(f2, p)[head]!['shapes'] as Uuid[])[0]!]!;
  return { f, p, comp: c.componentId, main: c.mainId, a: a.copyId, b: b.copyId, kid, bgId: bg.id };
}

describe('update-main', () => {
  it("pushes a copy's override into its main, clears it, and the other copies follow", () => {
    const k = kit();
    const aBg = k.kid(k.f, k.a)['id'] as Uuid;
    const over = planOverride(k.f, aBg, { fills: [{ fillColor: '#ff0000', fillOpacity: 1 }] });
    const f1 = step(k.f, over);
    expect(k.kid(f1, k.a)['touched']).toContain('fill-group');
    const plan = syncPlan(f1, planUpdateMain(f1, k.a));
    const f2 = step(f1, plan);
    const o = objectsOf(f2, k.p);
    expect(o[k.bgId]!['fills'][0].fillColor).toBe('#ff0000');
    expect(k.kid(f2, k.a)['touched'] ?? []).toEqual([]);
    expect(k.kid(f2, k.b)['fills'][0].fillColor).toBe('#ff0000');
    // undo restores the main, the override and the other copy
    const back = step(f2, { changes: invertChanges(f1, plan.changes) });
    expect(objectsOf(back, k.p)[k.bgId]!['fills'][0].fillColor).toBe('#ffffff');
    expect(k.kid(back, k.a)['touched']).toContain('fill-group');
    expect(k.kid(back, k.b)['fills'][0].fillColor).toBe('#ffffff');
  });

  it('nothing to push: a no-op; a library copy and a non-copy are refused', () => {
    const k = kit();
    const p = planUpdateMain(k.f, k.a);
    expect(p.changes).toEqual([]);
    expect(p.warnings.join('\n')).toMatch(/nothing to change/);
    expect(() => planUpdateMain(k.f, k.main)).toThrow(/not the root of a component copy/);
    const lib = structuredClone(k.f);
    (objectsOf(lib, k.p)[k.a] as Rec)['componentFile'] = 'ffffffff-0000-4000-8000-000000000000';
    expect(() => planUpdateMain(lib, k.a)).toThrow(
      /is in library .*writes the library, then this file/,
    );
  });

  it("a library main: the library's plan writes the main, the consumer's clears the copy's overrides, the sync of that component follows", () => {
    const k = kit(); // k.f is the library: Card's main and two copies of its own
    const lib = k.f;
    let app: ReplicaFile = makeFile();
    const ap = app.data.pages[0]!;
    const c1 = planInstantiate(app, lib, k.comp, { pageId: ap, x: 0, y: 0 });
    app = step(app, c1);
    const c2 = planInstantiate(app, lib, k.comp, { pageId: ap, x: 300, y: 0 });
    app = step(app, c2);
    const kidOf = (f: ReplicaFile, head: Uuid) =>
      objectsOf(f, ap)[(objectsOf(f, ap)[head]!['shapes'] as Uuid[])[0]!]!;
    const red = [{ fillColor: '#ff0000', fillOpacity: 1 }];
    app = step(app, planOverride(app, kidOf(app, c1.copyId)['id'] as Uuid, { fills: red }));
    expect(() => planUpdateMain(app, c1.copyId)).toThrow(/in library/);
    const p = planUpdateLibraryMain(app, lib, c1.copyId);
    expect(p.libraryId).toBe(lib.id);
    // the library: its main's layer takes the copy's fill; nothing in the consumer
    const lib2 = step(lib, p.library);
    expect(objectsOf(lib2, k.p)[k.bgId]!['fills'][0].fillColor).toBe('#ff0000');
    expect(p.library.changes.every((c) => !('pageId' in c) || c.pageId === k.p)).toBe(true);
    // the consumer: the copy loses its override, then syncs (that component only)
    const app2 = step(app, p.consumer);
    expect(kidOf(app2, c1.copyId)['touched'] ?? []).toEqual([]);
    const sync = planLibrarySync(app2, [lib2], {
      libraryIds: [lib.id],
      assets: ['components'],
      componentIds: [k.comp],
    });
    const app3 = step(app2, sync);
    expect(kidOf(app3, c1.copyId)['fills'][0].fillColor).toBe('#ff0000');
    expect(kidOf(app3, c2.copyId)['fills'][0].fillColor).toBe('#ff0000');
    // a sync restricted to another component leaves these copies
    const none = planLibrarySync(app2, [lib2], {
      libraryIds: [lib.id],
      componentIds: ['ffffffff-0000-4000-8000-000000000001' as Uuid],
    });
    expect(none.changes.filter((c) => c.type === 'mod-obj')).toEqual([]);
    // nothing to push: an untouched copy plans no change in either file
    const idle = planUpdateLibraryMain(app3, lib2, c2.copyId);
    expect(idle.library.changes).toEqual([]);
    expect(idle.consumer.changes).toEqual([]);
  });

  it("a copy's own name renames the component, and the answer says so", () => {
    const k = kit();
    const f1 = step(k.f, planOverride(k.f, k.a, { name: 'Card / Promo' }));
    const p = planUpdateMain(f1, k.a);
    expect(p.warnings.join('\n')).toMatch(/renames component "Card" → "Card \/ Promo"/);
    const f2 = step(f1, p);
    expect((f2.data as Rec)['components'][k.comp]).toMatchObject({ name: 'Promo', path: 'Card' });
  });

  it("a library main keeps the library's token values: only the copy's real overrides go up", () => {
    const k = kit();
    const lib = k.f;
    withTokens(
      lib,
      { light: { bg: ['color', '#eeeeee'], ink: ['color', '#222222'] } },
      { activeSets: ['light'] },
    );
    // the main's two layers bound to tokens (Bg fill, a stroke on the board)
    const mo = objectsOf(lib, k.p);
    mo[k.bgId]!['appliedTokens'] = { fill: 'bg' };
    mo[k.bgId]!['fills'] = [{ fillColor: '#eeeeee', fillOpacity: 1 }];
    let app: ReplicaFile = makeFile();
    withTokens(
      app,
      { dark: { bg: ['color', '#111111'], ink: ['color', '#dddddd'] } },
      { activeSets: ['dark'] },
    );
    const ap = app.data.pages[0]!;
    const c1 = planInstantiate(app, lib, k.comp, { pageId: ap, x: 0, y: 0 });
    app = step(app, c1);
    const kid = (f: ReplicaFile) =>
      objectsOf(f, ap)[(objectsOf(f, ap)[c1.copyId]!['shapes'] as Uuid[])[0]!]!;
    expect(kid(app)['fills'][0].fillColor).toBe('#111111'); // the consumer's Dark
    // a real override: the copy's Bg gets a radius
    app = step(
      app,
      planOverride(app, kid(app)['id'] as Uuid, { r1: 8, r2: 8, r3: 8, r4: 8 } as never),
    );
    const p = planUpdateLibraryMain(app, lib, c1.copyId);
    const lib2 = step(lib, p.library);
    const bg = objectsOf(lib2, k.p)[k.bgId]!;
    expect(bg['r1']).toBe(8);
    expect(bg['fills'][0].fillColor).toBe('#eeeeee'); // the library's Light, not Dark
    expect(bg['appliedTokens']).toEqual({ fill: 'bg' });
    expect(p.library.warnings.join('\n')).toMatch(
      /layer\(s\) of main "Card" \S+ take the library's token values/,
    );
  });

  it("a fill override on a token-bound copy layer unapplies the token (as Penpot) and update-main takes it to the library's main", () => {
    const k = kit();
    const lib = k.f;
    withTokens(lib, { light: { bg: ['color', '#eeeeee'] } }, { activeSets: ['light'] });
    const mo = objectsOf(lib, k.p);
    mo[k.bgId]!['appliedTokens'] = { fill: 'bg' };
    mo[k.bgId]!['fills'] = [{ fillColor: '#eeeeee', fillOpacity: 1 }];
    let app: ReplicaFile = makeFile();
    withTokens(app, { dark: { bg: ['color', '#111111'] } }, { activeSets: ['dark'] });
    const ap = app.data.pages[0]!;
    const c1 = planInstantiate(app, lib, k.comp, { pageId: ap, x: 0, y: 0 });
    app = step(app, c1);
    const kid = (f: ReplicaFile) =>
      objectsOf(f, ap)[(objectsOf(f, ap)[c1.copyId]!['shapes'] as Uuid[])[0]!]!;
    const ov = planOverride(app, kid(app)['id'] as Uuid, {
      fills: [{ fillColor: '#ff8800', fillOpacity: 1 }],
    });
    expect(ov.warnings.join('\n')).toMatch(
      /token on fill unapplied because fills was set by value/,
    );
    app = step(app, ov);
    expect(kid(app)['appliedTokens'] ?? {}).toEqual({});
    const p = planUpdateLibraryMain(app, lib, c1.copyId);
    const bg = objectsOf(step(lib, p.library), k.p)[k.bgId]!;
    expect(bg['fills'][0].fillColor).toBe('#ff8800');
    expect(bg['appliedTokens'] ?? {}).toEqual({});
  });

  it("guards the copy it reads: another actor's change to the copy since the plan refuses it", async () => {
    const { checkPreconditions } = await import('../preconditions.ts');
    const k = kit();
    const aBg = k.kid(k.f, k.a)['id'] as Uuid;
    const f1 = step(
      k.f,
      planOverride(k.f, aBg, { fills: [{ fillColor: '#ff0000', fillOpacity: 1 }] }),
    );
    const plan = planUpdateMain(f1, k.a);
    expect(checkPreconditions(f1, plan.preconditions)).toEqual([]);
    // someone else recolours the copy layer again (its touched stays fill-group):
    // without a guard on the fills read, update-main would push green unseen
    const f2 = step(
      f1,
      planOverride(f1, aBg, { fills: [{ fillColor: '#00ff00', fillOpacity: 1 }] }),
    );
    expect(k.kid(f2, k.a)['touched']).toEqual(k.kid(f1, k.a)['touched']);
    const failed = checkPreconditions(f2, plan.preconditions);
    expect(failed.map((f) => f.shapeId)).toContain(aBg);
  });

  it("a fills override on a copy's text recolours its runs (as edit set) and update-main takes that colour to the library", () => {
    let lib: ReplicaFile = makeFile();
    const lp = lib.data.pages[0]!;
    withTokens(lib, { light: { ink: ['color', '#222222'] } }, { activeSets: ['light'] });
    const card = frame({ name: 'Card', width: 200, height: 60 });
    const label = textShape({
      name: 'Label',
      parentId: card.id,
      frameId: card.id,
      leaf: { fills: [{ fillColor: '#222222', fillOpacity: 1 }] },
    });
    (label as unknown as Rec)['appliedTokens'] = { fill: 'ink' };
    seed(lib, lp, [card, label]);
    const c = planCreateComponent(lib, { pageId: lp, shapeIds: [card.id], name: 'Card' });
    lib = step(lib, c);
    let app: ReplicaFile = makeFile();
    withTokens(app, { dark: { ink: ['color', '#000033'] } }, { activeSets: ['dark'] });
    const ap = app.data.pages[0]!;
    const c1 = planInstantiate(app, lib, c.componentId, { pageId: ap, x: 0, y: 0 });
    app = step(app, c1);
    const kid = (f: ReplicaFile) =>
      objectsOf(f, ap)[(objectsOf(f, ap)[c1.copyId]!['shapes'] as Uuid[])[0]!]!;
    const runFill = (t: Rec) =>
      JSON.stringify(t['content'])
        .match(/"fillColor":"(#[0-9a-f]+)"/g)
        ?.map((m) => m.slice(13, -1));
    expect(runFill(kid(app))).toEqual(['#000033', '#000033']);
    const ov = planOverride(app, kid(app)['id'] as Uuid, {
      fills: [{ fillColor: '#ff8800', fillOpacity: 1 }],
    });
    app = step(app, ov);
    // what shows changes: every run of the text, not only the shape-level fills
    expect(new Set(runFill(kid(app)))).toEqual(new Set(['#ff8800']));
    expect(kid(app)['fills'] ?? null).toBeNull();
    expect(kid(app)['appliedTokens'] ?? {}).toEqual({});
    const p = planUpdateLibraryMain(app, lib, c1.copyId);
    const main = objectsOf(step(lib, p.library), lp)[label.id]!;
    expect(new Set(runFill(main))).toEqual(new Set(['#ff8800']));
  });
});
