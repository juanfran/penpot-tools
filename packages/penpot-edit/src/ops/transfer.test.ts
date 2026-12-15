import { describe, expect, it } from 'vitest';
import { catalogWithTeamFonts, penpotFontCatalog } from '@penpot-tools/penpot-text';
import { planEdit } from './plan.ts';
import { PlanError } from './context.ts';
import {
  frame,
  makeFile,
  obj,
  objectsOf,
  rect,
  roundTrip,
  ROOT_ID,
  seed,
  text,
  uuid,
} from './test-helpers.ts';
import type { ReplicaFile, Uuid } from '../types.ts';
import { applyChanges } from '../apply/index.ts';
import { invertChanges } from '../inverse.ts';
import { withComponentSync } from '../components/sync.ts';

type Rec = Record<string, any>;

const FL = '0000f10f-0000-4000-8000-000000000001';
const GD = '00009d00-0000-4000-8000-000000000002';
const C1 = '0000c010-0000-4000-8000-000000000003';
const M1 = '0000e001-0000-4000-8000-000000000004';
const M2 = '0000e002-0000-4000-8000-000000000005';

function addPage(f: ReplicaFile, name: string): Uuid {
  const id = uuid();
  f.data.pages.push(id);
  (f.data.pagesIndex as Rec)[id] = {
    id,
    name,
    objects: { [ROOT_ID]: structuredClone(objectsOf(f, f.data.pages[0] as Uuid)[ROOT_ID]) },
  };
  (f.data.pagesIndex as Rec)[id].objects[ROOT_ID].shapes = [];
  return id;
}

/** Page 1: board A (r1, r2), board B linking to A, board Main (main of component C). Page 2 empty. */
function scene() {
  const f = makeFile();
  const p = f.pageId;
  const a = frame({ name: 'A', x: 0, y: 0, width: 200, height: 200 });
  const r1 = rect({
    name: 'r1',
    parentId: a.id,
    frameId: a.id,
    x: 10,
    y: 10,
    width: 20,
    height: 20,
  });
  const r2 = rect({
    name: 'r2',
    parentId: a.id,
    frameId: a.id,
    x: 40,
    y: 10,
    width: 20,
    height: 20,
  });
  const b = frame({ name: 'B', x: 300, y: 0, width: 100, height: 100 });
  const main = frame({ name: 'Main', x: 0, y: 300, width: 50, height: 50 });
  const mr = rect({
    name: 'mr',
    parentId: main.id,
    frameId: main.id,
    x: 5,
    y: 305,
    width: 10,
    height: 10,
  });
  seed(f, p, [a, r1, r2, b, main, mr]);
  const comp = uuid();
  Object.assign(objectsOf(f, p)[main.id]!, {
    componentId: comp,
    componentFile: f.id,
    componentRoot: true,
    mainInstance: true,
  });
  (f.data as Rec).components = {
    [comp]: { id: comp, name: 'Main', path: '', mainInstanceId: main.id, mainInstancePage: p },
  };
  // B → A (navigate), A → B
  objectsOf(f, p)[b.id]!['interactions'] = [
    { eventType: 'click', actionType: 'navigate', destination: a.id, preserveScroll: false },
  ];
  objectsOf(f, p)[a.id]!['interactions'] = [
    { eventType: 'click', actionType: 'navigate', destination: b.id, preserveScroll: false },
  ];
  (f.data.pagesIndex[p] as Rec).flows = {
    [FL]: { id: FL, name: 'Checkout', startingFrame: a.id },
  };
  (f.data.pagesIndex[p] as Rec).guides = {
    [GD]: { id: GD, axis: 'x', position: 50, frameId: a.id, color: '#ff00ff' },
  };
  const p2 = addPage(f, 'Second');
  return { f, p, p2, a, r1, r2, b, main, mr, comp };
}

describe('move-to-page', () => {
  it('moves layers with their ids; flows and guides follow; links to them are removed', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'move-to-page', ids: s.a.id, page: 'Second' }],
    });
    const post = roundTrip(s.f, plan);
    expect(objectsOf(post, s.p)[s.a.id]).toBeUndefined();
    expect(objectsOf(post, s.p)[s.r1.id]).toBeUndefined();
    const moved = obj(post, s.p2, s.a.id);
    expect(moved).toMatchObject({ parentId: ROOT_ID, frameId: ROOT_ID, x: 0, y: 0 });
    expect(moved.shapes).toEqual([s.r1.id, s.r2.id]);
    // A's own link to B (left behind) is dropped; B's link to A is removed
    expect(moved.interactions).toEqual([]);
    expect(obj(post, s.p, s.b.id).interactions).toEqual([]);
    expect(Object.values((post.data.pagesIndex[s.p2] as Rec).flows)).toEqual([
      { id: FL, name: 'Checkout', startingFrame: s.a.id },
    ]);
    expect((post.data.pagesIndex[s.p] as Rec).flows ?? {}).toEqual({});
    // the guide keeps its colour
    expect((post.data.pagesIndex[s.p2] as Rec).guides[GD]).toMatchObject({
      frameId: s.a.id,
      color: '#ff00ff',
    });
    expect(plan.landedOn).toBe(s.p2);
    expect(plan.results[0]!.created).toEqual([s.a.id]);
    const w = plan.warnings.join('\n');
    expect(w).toMatch(/interaction\(s\) of "B" that led to a board moved to page "Second"/);
    expect(w).toMatch(/led to boards that stay behind/);
    expect(w).toMatch(/flow "Checkout" moved with "A"/);
  });

  it('a moved main stays the main: its component points at the new page', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'move-to-page', ids: s.main.id, page: s.p2, x: 400, y: 10 }],
    });
    const post = roundTrip(s.f, plan);
    expect(obj(post, s.p2, s.main.id)).toMatchObject({ mainInstance: true, x: 400, y: 10 });
    expect(obj(post, s.p2, s.mr.id)).toMatchObject({ x: 405, y: 15 });
    expect((post.data as Rec).components[s.comp]).toMatchObject({
      mainInstanceId: s.main.id,
      mainInstancePage: s.p2,
    });
  });

  it('into a board of the target page, at x/y relative to it', () => {
    const s = scene();
    const host = frame({ name: 'Host', x: 1000, y: 1000, width: 300, height: 300 });
    seed(s.f, s.p2, [host]);
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'move-to-page', ids: s.r1.id, page: 'Second', parent: host.id, x: 5, y: 6 }],
    });
    const post = roundTrip(s.f, plan);
    expect(obj(post, s.p2, s.r1.id)).toMatchObject({
      parentId: host.id,
      frameId: host.id,
      x: 1005,
      y: 1006,
      constraintsH: 'left',
    });
    expect(obj(post, s.p, s.a.id).shapes).toEqual([s.r2.id]);
  });

  it('the same page is a no-op; an unknown page is refused with the list', () => {
    const s = scene();
    const same = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'move-to-page', ids: s.r1.id, page: s.p }],
    });
    expect(same.changes).toEqual([]);
    expect(same.warnings.join('\n')).toMatch(/already on page/);
    expect(() =>
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'move-to-page', ids: s.r1.id, page: 'Nope' }] }),
    ).toThrow(/page "Nope" not found.*"Second"/);
  });

  it('refuses a layer inside a component copy', () => {
    const s = scene();
    const copy = frame({ name: 'Copy', x: 600, y: 0, width: 50, height: 50 });
    const cr = rect({
      name: 'cr',
      parentId: copy.id,
      frameId: copy.id,
      x: 605,
      y: 5,
      width: 10,
      height: 10,
    });
    seed(s.f, s.p, [copy, cr]);
    Object.assign(objectsOf(s.f, s.p)[copy.id]!, {
      componentId: s.comp,
      componentFile: s.f.id,
      componentRoot: true,
      shapeRef: s.main.id,
    });
    objectsOf(s.f, s.p)[cr.id]!['shapeRef'] = s.mr.id;
    expect(() =>
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'move-to-page', ids: cr.id, page: s.p2 }] }),
    ).toThrow(PlanError);
  });
  it('its undo (children deleted before the main) leaves the copies of the main alone', () => {
    const s = scene();
    const copy = frame({ name: 'Main', x: 600, y: 0, width: 50, height: 50 });
    const cr = rect({
      name: 'mr',
      parentId: copy.id,
      frameId: copy.id,
      x: 605,
      y: 5,
      width: 10,
      height: 10,
    });
    seed(s.f, s.p, [copy, cr]);
    Object.assign(objectsOf(s.f, s.p)[copy.id]!, {
      componentId: s.comp,
      componentFile: s.f.id,
      componentRoot: true,
      shapeRef: s.main.id,
    });
    objectsOf(s.f, s.p)[cr.id]!['shapeRef'] = s.mr.id;
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'move-to-page', ids: s.main.id, page: s.p2 }],
    });
    expect(withComponentSync(s.f, plan.changes).added).toEqual([]);
    const post = structuredClone(s.f);
    applyChanges(post, plan.changes);
    expect(withComponentSync(post, invertChanges(s.f, plan.changes)).added).toEqual([]);
  });
});

describe('copy-to-page', () => {
  it('copies with new ids; a main lands as a copy of its component; links inside follow', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [
        { op: 'copy-to-page', ids: [s.a.id, s.b.id, s.main.id], page: 'Second', x: 1000, y: 0 },
      ],
    });
    const post = roundTrip(s.f, plan);
    // the originals stay
    expect(obj(post, s.p, s.a.id)).toBeDefined();
    const [a2, b2, m2] = plan.results[0]!.created;
    expect(new Set([a2, b2, m2]).size).toBe(3);
    expect([a2, b2, m2]).not.toContain(s.a.id);
    // x/y place the group's top-left corner: every root keeps its offset
    expect(obj(post, s.p2, a2!)).toMatchObject({ x: 1000, y: 0 });
    expect(obj(post, s.p2, b2!)).toMatchObject({ x: 1300, y: 0 });
    expect(obj(post, s.p2, a2!).interactions[0].destination).toBe(b2);
    expect(obj(post, s.p2, b2!).interactions[0].destination).toBe(a2);
    const copy = obj(post, s.p2, m2!);
    expect(copy).toMatchObject({ componentId: s.comp, componentRoot: true, shapeRef: s.main.id });
    expect(copy.mainInstance).toBeUndefined();
    expect(obj(post, s.p2, copy.shapes[0]).shapeRef).toBe(s.mr.id);
    // a copied flow start starts "Flow 1" (as Penpot's paste)
    expect(Object.values((post.data.pagesIndex[s.p2] as Rec).flows)).toEqual([
      expect.objectContaining({ name: 'Flow 1', startingFrame: a2 }),
    ]);
    expect(
      Object.values((post.data.pagesIndex[s.p2] as Rec).guides).map((g: any) => g.frameId),
    ).toEqual([a2]);
    expect(plan.warnings.join('\n')).toMatch(/"Main" is a main component: the copy is a copy/);
  });

  it('a layer from inside a copy becomes a plain layer', () => {
    const s = scene();
    const copy = frame({ name: 'Copy', x: 600, y: 0, width: 50, height: 50 });
    const cr = rect({
      name: 'cr',
      parentId: copy.id,
      frameId: copy.id,
      x: 605,
      y: 5,
      width: 10,
      height: 10,
    });
    seed(s.f, s.p, [copy, cr]);
    Object.assign(objectsOf(s.f, s.p)[copy.id]!, {
      componentId: s.comp,
      componentFile: s.f.id,
      componentRoot: true,
      shapeRef: s.main.id,
    });
    objectsOf(s.f, s.p)[cr.id]!['shapeRef'] = s.mr.id;
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'copy-to-page', ids: cr.id, page: s.p2 }],
    });
    const post = roundTrip(s.f, plan);
    expect(obj(post, s.p2, plan.results[0]!.created[0]!).shapeRef).toBeUndefined();
    expect(plan.warnings.join('\n')).toMatch(/plain layers/);
  });
});

/** A second file (another team) with one page holding a board T. */
function target(teamId = uuid()) {
  const t = makeFile();
  t.name = 'Target';
  t.teamId = teamId as Uuid;
  (t.data as Rec).components = {};
  const host = frame({ name: 'T', x: 0, y: 0, width: 500, height: 500 });
  seed(t, t.pageId, [host]);
  return { t, host };
}

describe('copy-to-file', () => {
  it('new ids, media placeholders, unknown mains become local components', () => {
    const s = scene();
    s.f.teamId = uuid() as Uuid;
    const img = rect({ name: 'img', x: 0, y: 600, width: 30, height: 30 });
    seed(s.f, s.p, [img]);
    Object.assign(objectsOf(s.f, s.p)[img.id]!, {
      type: 'image',
      metadata: { id: M1, width: 30, height: 30, mtype: 'image/png' },
      fills: [
        { fillOpacity: 1, fillImage: { id: M2, width: 1, height: 1, mtype: 'image/png' } },
        { fillColor: '#ff0000', fillOpacity: 1, fillColorRefId: C1, fillColorRefFile: s.f.id },
      ],
      appliedTokens: { fill: 'color.brand' },
    });
    const { t } = target();
    const plan = planEdit(
      s.f,
      { pageId: s.p, ops: [{ op: 'copy-to-file', ids: [s.main.id, img.id], file: t.id }] },
      { copyTarget: { file: t, libraries: [] } },
    );
    expect(plan.target).toMatchObject({ fileId: t.id, pageId: t.pageId });
    const media = plan.target!.media;
    expect(Object.values(media).sort()).toEqual([M1, M2].sort());
    const post = roundTrip(t, plan);
    const [m2, img2] = plan.results[0]!.created;
    const main = obj(post, t.pageId, m2!);
    expect(main.mainInstance).toBe(true);
    expect(main.componentId).not.toBe(s.comp);
    expect(main.componentFile).toBe(t.id);
    expect((post.data as Rec).components[main.componentId]).toMatchObject({
      name: 'Main',
      mainInstanceId: m2,
      mainInstancePage: t.pageId,
    });
    const i2 = obj(post, t.pageId, img2!);
    expect(media[i2.metadata.id]).toBe(M1);
    expect(media[i2.fills[0].fillImage.id]).toBe(M2);
    expect(i2.fills[1]).toEqual({ fillColor: '#ff0000', fillOpacity: 1 });
    expect(i2.appliedTokens).toEqual({ fill: 'color.brand' });
    const w = plan.warnings.join('\n');
    expect(w).toMatch(/became new local components of file "Target"/);
    expect(w).toMatch(/1 colour reference\(s\) to libraries "Target" does not link were dropped/);
    expect(w).toMatch(/applied token\(s\) are not in "Target" \(color.brand\)/);
    expect(w).toMatch(/2 image\(s\) copied into "Target"/);
  });

  it('a linked library: its mains land as copies, its colour refs stay', () => {
    const s = scene();
    const fill = {
      fillColor: '#ff0000',
      fillOpacity: 1,
      fillColorRefId: C1,
      fillColorRefFile: s.f.id,
    };
    objectsOf(s.f, s.p)[s.mr.id]!['fills'] = [fill];
    const { t, host } = target(s.f.teamId);
    const plan = planEdit(
      s.f,
      {
        pageId: s.p,
        ops: [{ op: 'copy-to-file', ids: s.main.id, file: t.id, parent: host.id, x: 10, y: 10 }],
      },
      { copyTarget: { file: t, libraries: [s.f.id] } },
    );
    const post = roundTrip(t, plan);
    const c = obj(post, t.pageId, plan.results[0]!.created[0]!);
    expect(c).toMatchObject({
      parentId: host.id,
      componentId: s.comp,
      componentFile: s.f.id,
      shapeRef: s.main.id,
      x: 10,
      y: 10,
    });
    expect(obj(post, t.pageId, c.shapes[0]).fills).toEqual([fill]);
    expect((post.data as Rec).components ?? {}).toEqual({});
  });

  it('copies of an unlinked file keep their link, with a warning', () => {
    const s = scene();
    const copy = frame({ name: 'Copy', x: 600, y: 0, width: 50, height: 50 });
    seed(s.f, s.p, [copy]);
    Object.assign(objectsOf(s.f, s.p)[copy.id]!, {
      componentId: s.comp,
      componentFile: s.f.id,
      componentRoot: true,
      shapeRef: s.main.id,
    });
    const { t } = target();
    const plan = planEdit(
      s.f,
      { pageId: s.p, ops: [{ op: 'copy-to-file', ids: copy.id, file: t.id }] },
      { copyTarget: { file: t, libraries: [] } },
    );
    const post = roundTrip(t, plan);
    expect(obj(post, t.pageId, plan.results[0]!.created[0]!)).toMatchObject({
      componentId: s.comp,
      componentFile: s.f.id,
    });
    expect(plan.warnings.join('\n')).toMatch(/keep their link to that file/);
  });

  it('set fontFamily takes a team font when the catalog has it (as edit passes it)', () => {
    const s = scene();
    const tx = text({ name: 'Label', text: 'Hi', x: 0, y: 700 });
    seed(s.f, s.p, [tx]);
    const catalog = catalogWithTeamFonts([
      {
        id: 'custom-33333333-3333-3333-3333-333333333333',
        family: 'Brand Sans',
        name: 'Brand Sans',
        backend: 'custom',
        variants: [{ id: 'normal-400', name: '400', weight: '400', style: 'normal', files: {} }],
      },
    ]);
    const ops = [{ op: 'set', ids: tx.id, props: { fontFamily: 'Brand Sans' } }] as never;
    const without = planEdit(s.f, { pageId: s.p, ops });
    expect(without.warnings.join('\n')).toMatch(/not available/);
    const plan = planEdit(s.f, { pageId: s.p, ops }, { fontCatalog: catalog });
    const post = roundTrip(s.f, plan);
    const leaf = obj(post, s.p, tx.id).content.children[0].children[0].children[0];
    expect(leaf).toMatchObject({
      fontId: 'custom-33333333-3333-3333-3333-333333333333',
      fontFamily: 'Brand Sans',
    });
  });

  it("another team's custom font becomes the target team's font of that family", () => {
    const s = scene();
    s.f.teamId = uuid() as Uuid;
    const tx = text({ name: 'Label', text: 'Hi', x: 0, y: 700 });
    seed(s.f, s.p, [tx]);
    const content = objectsOf(s.f, s.p)[tx.id]!['content'] as Rec;
    const leaf = content.children[0].children[0].children[0];
    Object.assign(leaf, {
      fontId: 'custom-11111111-1111-1111-1111-111111111111',
      fontFamily: 'Brand Sans',
      fontVariantId: 'normal-400',
      fontWeight: '400',
      fontStyle: 'normal',
    });
    const { t } = target();
    const catalog = catalogWithTeamFonts([
      {
        id: 'custom-22222222-2222-2222-2222-222222222222',
        family: 'Brand Sans',
        name: 'Brand Sans',
        backend: 'custom',
        variants: [{ id: 'normal-400', name: '400', weight: '400', style: 'normal', files: {} }],
      },
    ]);
    const plan = planEdit(
      s.f,
      { pageId: s.p, ops: [{ op: 'copy-to-file', ids: tx.id, file: t.id }] },
      { copyTarget: { file: t, libraries: [], fontCatalog: catalog } },
    );
    const post = roundTrip(t, plan);
    const n = obj(post, t.pageId, plan.results[0]!.created[0]!);
    expect(n.content.children[0].children[0].children[0].fontId).toBe(
      'custom-22222222-2222-2222-2222-222222222222',
    );
    expect(n.positionData).toBeUndefined();
    expect(plan.warnings.join('\n')).toMatch(/the copy uses "Brand Sans", this team's own/);
    // none of that family: Penpot's default
    const other = planEdit(
      s.f,
      { pageId: s.p, ops: [{ op: 'copy-to-file', ids: tx.id, file: t.id }] },
      { copyTarget: { file: t, libraries: [], fontCatalog: penpotFontCatalog() } },
    );
    const n2 = obj(roundTrip(t, other), t.pageId, other.results[0]!.created[0]!);
    expect(n2.content.children[0].children[0].children[0].fontId).not.toMatch(/^custom-/);
    expect(other.warnings.join('\n')).toMatch(
      /font "Brand Sans" is a custom font of another team: replaced by "[^"]+", a (Penpot|Google) font/,
    );
  });

  it('goes alone in its call', () => {
    const s = scene();
    const { t } = target();
    expect(() =>
      planEdit(
        s.f,
        {
          pageId: s.p,
          ops: [
            { op: 'copy-to-file', ids: s.a.id, file: t.id },
            { op: 'hide', ids: s.a.id },
          ],
        },
        { copyTarget: { file: t, libraries: [] } },
      ),
    ).toThrow(/goes alone/);
  });
});
