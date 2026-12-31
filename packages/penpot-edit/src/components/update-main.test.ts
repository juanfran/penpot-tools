/** Copy → main (Penpot `generate-sync-shape-inverse`, "Update main component"), same file. */
import { describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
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
import { applied as step } from '../testing/apply-plan.ts';
import {
  planCreateComponent,
  planInstantiate,
  planLibrarySync,
  planOverride,
  planSwap,
  planUpdateLibraryMain,
  planUpdateMain,
} from './index.ts';
import { syncPlan } from './sync.ts';
import { invertChanges } from '../inverse.ts';
import { as221 } from '../testing/overrides-221.ts';

type Rec = Record<string, any>;
const objectsOf = (f: ReplicaFile, p: Uuid) => rawObjects(f, p) as Record<string, Rec>;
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

  it('2.21 pushes only what the copy overrides, not what it shows; before, everything', () => {
    for (const v221 of [true, false]) {
      const k = kit();
      const f0 = v221 ? as221(k.f) : k.f;
      const bg = k.kid(f0, k.a)['id'] as Uuid;
      // a stale value, no override of it: the copy lags behind its main
      const f1 = step(f0, {
        changes: [
          {
            type: 'mod-obj',
            pageId: k.p,
            id: bg,
            operations: [{ type: 'set', attr: 'opacity', val: 0.5, ignoreTouched: true }],
          },
        ] as unknown as Change[],
      });
      const f2 = step(
        f1,
        planOverride(f1, bg, { fills: [{ fillColor: '#ff0000', fillOpacity: 1 }] }),
      );
      const f3 = step(f2, planUpdateMain(f2, k.a));
      const main = objectsOf(f3, k.p)[k.bgId]!;
      expect(main['fills'][0].fillColor).toBe('#ff0000');
      expect(main['opacity'] ?? 1).toBe(v221 ? 1 : 0.5);
    }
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
    withTokens(lib, { light: { bg: ['color', '#eeeeee'] } }, { activeSets: ['light'] });
    // the main's Bg fill bound to a token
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

/**
 * A Card main holding Bg and a nested copy of Btn; copies a and b of Card; an
 * Icon component to swap in. In Penpot 2 (and here) a copy's structure only
 * differs from its main's through a swap, or in files from older clients.
 */
function nestedKit() {
  let f: ReplicaFile = makeFile();
  const p = f.data.pages[0]!;
  const btn = frame({ name: 'Btn', x: 0, y: 0, width: 80, height: 30 });
  const icon = frame({ name: 'Icon', x: 100, y: 0, width: 30, height: 30 });
  const card = frame({ name: 'Card', x: 0, y: 200, width: 200, height: 100 });
  const bg = rect({
    name: 'Bg',
    parentId: card.id,
    frameId: card.id,
    x: 0,
    y: 200,
    width: 200,
    height: 100,
    fills: [{ fillColor: '#ffffff', fillOpacity: 1 }],
  });
  seed(f, p, [btn, icon, card, bg]);
  const cb = planCreateComponent(f, { pageId: p, shapeIds: [btn.id], name: 'Btn' });
  f = step(f, cb);
  const ci = planCreateComponent(f, { pageId: p, shapeIds: [icon.id], name: 'Icon' });
  f = step(f, ci);
  const nb = planInstantiate(f, null, cb.componentId, {
    pageId: p,
    parentId: card.id,
    x: 10,
    y: 210,
  });
  f = step(f, nb);
  const cc = planCreateComponent(f, { pageId: p, shapeIds: [card.id], name: 'Card' });
  f = step(f, cc);
  const a = planInstantiate(f, null, cc.componentId, { pageId: p, x: 400, y: 200 });
  f = step(f, a);
  const b = planInstantiate(f, null, cc.componentId, { pageId: p, x: 800, y: 200 });
  f = step(f, b);
  const kids = (f2: ReplicaFile, head: Uuid) =>
    ((objectsOf(f2, p)[head]?.['shapes'] as Uuid[] | undefined) ?? []).map(
      (id) => objectsOf(f2, p)[id]!,
    );
  return {
    f,
    p,
    btnComp: cb.componentId,
    iconComp: ci.componentId,
    cardComp: cc.componentId,
    main: cc.mainId,
    nested: nb.copyId,
    a: a.copyId,
    b: b.copyId,
    kids,
  };
}

const undo = (before: ReplicaFile, after: ReplicaFile, changes: Change[]) =>
  step(after, { changes: invertChanges(before, changes) });

describe('update-main: structure (Penpot inverse compare-children)', () => {
  it("a swapped nested copy goes up: the main's slot occupant is replaced, the copy keeps its layers, the other copies follow, undo restores", () => {
    const k = nestedKit();
    const aBtn = k.kids(k.f, k.a).find((s) => s['componentId'] === k.btnComp)!;
    const f1 = step(k.f, planSwap(k.f, [], aBtn['id'] as Uuid, k.iconComp));
    const aIcon = k.kids(f1, k.a)[1]!;
    expect(aIcon['componentId']).toBe(k.iconComp);
    const um = planUpdateMain(f1, k.a);
    expect(um.warnings.join('\n')).toMatch(/added to the main of "Card".*"Icon"/);
    expect(um.warnings.join('\n')).toMatch(/removed from the main of "Card".*"Btn"/);
    const plan = syncPlan(f1, um);
    const f2 = step(f1, plan);
    const mainKids = k.kids(f2, k.main);
    expect(mainKids.map((s) => s['name'])).toEqual(['Bg', 'Icon']);
    expect(mainKids[1]!['componentId']).toBe(k.iconComp);
    expect(objectsOf(f2, k.p)[k.nested]).toBeUndefined();
    // the copy keeps its own layer ids, now pointing at the new main layer
    const aNow = k.kids(f2, k.a);
    expect(aNow.map((s) => s['id'])).toEqual(k.kids(f1, k.a).map((s) => s['id']));
    expect(aNow[1]!['shapeRef']).toBe(mainKids[1]!['id']);
    // the main's new nested copy sits where the copy's does, relative to the roots
    expect(mainKids[1]!['x'] as number).toBe((aIcon['x'] as number) - 400);
    expect(mainKids[1]!['y']).toBe(aIcon['y']);
    // the other copy swaps too
    const bNow = k.kids(f2, k.b);
    expect(bNow.map((s) => s['componentId'] ?? null)).toEqual([null, k.iconComp]);
    expect(bNow[1]!['shapeRef']).toBe(mainKids[1]!['id']);
    // undo: the main, the copy and the other copy as they were
    const back = undo(f1, f2, plan.changes);
    expect(k.kids(back, k.main).map((s) => s['id'])).toEqual(
      k.kids(f1, k.main).map((s) => s['id']),
    );
    expect(k.kids(back, k.a)).toEqual(k.kids(f1, k.a));
    expect(k.kids(back, k.b)).toEqual(k.kids(f1, k.b));
  });

  it('a layer the copy has and the main lacks (an older client) is cloned into the main, with its subtree', () => {
    const k = nestedKit();
    const head = objectsOf(k.f, k.p)[k.a]!;
    const badge = frame({
      name: 'Badge',
      parentId: k.a,
      frameId: k.a,
      x: 560,
      y: 210,
      width: 30,
      height: 20,
    });
    const dot = rect({
      name: 'Dot',
      parentId: badge.id,
      frameId: badge.id,
      x: 565,
      y: 215,
      width: 4,
      height: 4,
    });
    const f1 = step(k.f, {
      changes: [
        {
          type: 'add-obj',
          pageId: k.p,
          id: badge.id,
          obj: badge,
          parentId: k.a,
          frameId: k.a,
          index: 2,
        },
        {
          type: 'add-obj',
          pageId: k.p,
          id: dot.id,
          obj: dot,
          parentId: badge.id,
          frameId: badge.id,
        },
        {
          type: 'mod-obj',
          pageId: k.p,
          id: k.a,
          operations: [{ type: 'set-touched', touched: ['shapes-group'] }],
        },
      ] as Change[],
    });
    expect(head['shapes']).toHaveLength(2);
    const plan = syncPlan(f1, planUpdateMain(f1, k.a));
    const f2 = step(f1, plan);
    const mBadge = k.kids(f2, k.main)[2]!;
    expect(mBadge['name']).toBe('Badge');
    expect(mBadge['id']).not.toBe(badge.id);
    expect(mBadge['x']).toBe(160);
    const mDot = objectsOf(f2, k.p)[(mBadge['shapes'] as Uuid[])[0]!]!;
    expect(mDot['parentId']).toBe(mBadge['id']);
    expect(mDot['frameId']).toBe(mBadge['id']);
    expect(mDot['x']).toBe(165);
    expect(objectsOf(f2, k.p)[badge.id]!['shapeRef']).toBe(mBadge['id']);
    expect(objectsOf(f2, k.p)[dot.id]!['shapeRef']).toBe(mDot['id']);
    expect(objectsOf(f2, k.p)[k.a]!['touched'] ?? []).toEqual([]);
    // b gets a copy of the new layer
    const bBadge = k.kids(f2, k.b)[2]!;
    expect(bBadge['shapeRef']).toBe(mBadge['id']);
    expect(bBadge['x']).toBe(960);
    const back = undo(f1, f2, plan.changes);
    expect(k.kids(back, k.main)).toHaveLength(2);
    expect(k.kids(back, k.b)).toHaveLength(2);
    expect(objectsOf(back, k.p)[badge.id]!['shapeRef']).toBeUndefined();
  });

  it('a main layer the copy lacks is removed from the main and the other copies; a reordered one is moved, its overrides left for another pass', () => {
    const k = nestedKit();
    const [aBg, aBtn] = k.kids(k.f, k.a);
    // the copy lost Bg (an older client) ...
    let f1 = step(k.f, {
      changes: [
        { type: 'del-obj', pageId: k.p, id: aBg!['id'] },
        {
          type: 'mod-obj',
          pageId: k.p,
          id: k.a,
          operations: [{ type: 'set-touched', touched: ['shapes-group'] }],
        },
      ] as Change[],
    });
    let plan = syncPlan(f1, planUpdateMain(f1, k.a));
    expect(plan.warnings.join('\n')).toMatch(/removed from the main of "Card".*"Bg"/);
    let f2 = step(f1, plan);
    expect(k.kids(f2, k.main).map((s) => s['name'])).toEqual(['Btn']);
    expect(k.kids(f2, k.b).map((s) => s['name'])).toEqual(['Btn']);
    expect(k.kids(undo(f1, f2, plan.changes), k.b).map((s) => s['name'])).toEqual(['Bg', 'Btn']);
    // ... or has its children the other way round, the moved one overridden
    f1 = step(k.f, {
      changes: [
        {
          type: 'mov-objects',
          pageId: k.p,
          parentId: k.a,
          shapes: [aBtn!['id']],
          index: 0,
          allowAlteringCopies: true,
        },
        {
          type: 'mod-obj',
          pageId: k.p,
          id: k.a,
          operations: [{ type: 'set-touched', touched: ['shapes-group'] }],
        },
      ] as Change[],
    });
    f1 = step(f1, planOverride(f1, aBtn!['id'] as Uuid, { opacity: 0.5 }));
    plan = syncPlan(f1, planUpdateMain(f1, k.a));
    const w = plan.warnings.join('\n');
    expect(w).toMatch(/reordered in the main of "Card" as in the copy: "Btn"/);
    expect(w).toMatch(
      /"Btn" moved in the main but their own overrides are not pushed in this pass/,
    );
    f2 = step(f1, plan);
    expect(k.kids(f2, k.main).map((s) => s['name'])).toEqual(['Btn', 'Bg']);
    expect(k.kids(f2, k.b).map((s) => s['name'])).toEqual(['Btn', 'Bg']);
    expect(k.kids(f2, k.main)[0]!['opacity'] ?? 1).toBe(1);
    // the second pass pushes the moved layer's override
    const f3 = step(f2, syncPlan(f2, planUpdateMain(f2, k.a)));
    expect(k.kids(f3, k.main)[0]!['opacity']).toBe(0.5);
  });

  it("a library main: the clone is the library's write, the shape-refs this file's, and the sync keeps the copy's own layers", () => {
    const k = nestedKit(); // k.f is the library
    const lib = k.f;
    let app: ReplicaFile = makeFile();
    const ap = app.data.pages[0]!;
    const c1 = planInstantiate(app, lib, k.cardComp, { pageId: ap, x: 0, y: 0 });
    app = step(app, c1);
    const c2 = planInstantiate(app, lib, k.cardComp, { pageId: ap, x: 300, y: 0 });
    app = step(app, c2);
    const kidsOf = (f: ReplicaFile, head: Uuid) =>
      (objectsOf(f, ap)[head]!['shapes'] as Uuid[]).map((id) => objectsOf(f, ap)[id]!);
    const c1Btn = kidsOf(app, c1.copyId)[1]!;
    app = step(app, planSwap(app, [lib], c1Btn['id'] as Uuid, k.iconComp));
    const before = kidsOf(app, c1.copyId).map((s) => s['id']);
    const p = planUpdateLibraryMain(app, lib, c1.copyId);
    expect(p.library.changes.every((c) => !('pageId' in c) || c.pageId === k.p)).toBe(true);
    expect(p.unswapped).toEqual([]); // the swap replaced it: no consent needed
    const lib2 = step(lib, p.library);
    const mIcon = k.kids(lib2, k.main)[1]!;
    expect(mIcon['componentId']).toBe(k.iconComp);
    const app2 = step(app, p.consumer);
    expect(kidsOf(app2, c1.copyId)[1]!['shapeRef']).toBe(mIcon['id']);
    const app3 = step(
      app2,
      planLibrarySync(app2, [lib2], {
        libraryIds: [lib.id],
        assets: ['components'],
        componentIds: [k.cardComp],
      }),
    );
    expect(kidsOf(app3, c1.copyId).map((s) => s['id'])).toEqual(before);
    expect(kidsOf(app3, c2.copyId).map((s) => s['componentId'] ?? null)).toEqual([
      null,
      k.iconComp,
    ]);
  });
});
