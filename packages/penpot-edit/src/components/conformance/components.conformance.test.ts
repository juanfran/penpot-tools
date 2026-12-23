/**
 * Conformance of the component planners against the Penpot editor itself.
 * Skipped unless PENPOT_CONFORMANCE=1.
 *
 *   PENPOT_CONFORMANCE=1 npx vitest run src/components/conformance
 *
 * Method ("vuelta"): every case is built twice in the same throwaway file,
 * from identical twins: once by our planner (sent with executeWrite), once
 * by the real editor (the Penpot workspace loaded headlessly, its own
 * events dispatched on its store; see oracle.ts). The two results are then
 * compared attribute by attribute (twins.ts). At the end the file is opened
 * in the editor: Penpot's validator must report nothing, no console error,
 * and no auto-repair. Files are deleted afterwards.
 *
 * Env: PENPOT_BASE_URL (default http://localhost:3450), PENPOT_TOKEN or the
 * `token` of ~/.config/penpot-tools/state.json, PENPOT_TEST_TEAM_ID /
 * PENPOT_TEST_PROJECT_ID (default: the devenv test team and its Drafts).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conformanceEnv, frontendInfo, resolveTeamId } from '../../testing/conformance-env.ts';
import type { Change } from '@penpot-tools/penpot-model';
import { PenpotClient } from '../../client/index.ts';
import { executeWrite } from '../../execute.ts';
import { ReplicaStore } from '../../replica.ts';
import { frame, rect, ROOT_ID } from '../../testing/fixtures.ts';
import type { ReplicaFile, Shape, Uuid, WritePlan } from '../../types.ts';
import {
  planAddVariant,
  planAddVariantProperty,
  planCombineAsVariants,
  planCreateComponent,
  planCreateVariantSet,
  planCreateVariantSetFromShapes,
  loadLinkedLibraries,
  planDeleteComponent,
  planDetach,
  planInstantiate,
  planOverride,
  planRemoveVariantProperty,
  planRenameComponent,
  planRenameVariantProperty,
  planRenameVariantSet,
  planResetOverrides,
  planRestoreComponent,
  planSetVariantPropertyValue,
  planSwap,
  planSwitchVariant,
  planUpdateMain,
} from '../index.ts';
import type { Objects, Rec } from '../model.ts';
import { planEdit } from '../../ops/plan.ts';
import { PenpotOracle } from './oracle.ts';
import { failGoneKnownDiffs, unknownDiffs } from './known.ts';
import { compareComponents, compareTrees, IdMap } from './twins.ts';
// Main → copy sync cases (same suite: `pnpm test:conformance --only components`).
import './sync.conformance.ts';
import './library-sync.conformance.ts';
import './placement.conformance.ts';
import './new-ops.conformance.ts';
import { sweepStale, trackFiles } from './cleanup.ts';

const CONF = conformanceEnv();
const enabled = CONF.enabled;
const BASE = CONF.baseUrl;
const PROJECT = CONF.projectId as Uuid;

function token(): string {
  return CONF.token();
}

// The oracle drives Penpot's own editor through the namespaces a shadow-cljs
// development build exposes; release images (Docker tags, design.penpot.app)
// do not, so there is nothing to compare against there.
const devBuild = enabled && (await frontendInfo(BASE)).devBuild;
if (enabled && !devBuild) {
  console.warn(
    `[components conformance] skipped: ${BASE} serves a release frontend build; the editor oracle needs a development build (devenv).`,
  );
}

const id = () => randomUUID() as Uuid;
const u = (x: string) => `P.uuid('${x}')`;
const LIB = `P.ns('app.main.data.workspace.libraries')`;
const SH = `P.ns('app.main.data.workspace.shapes')`;
const VAR = `P.ns('app.main.data.workspace.variants')`;
const WS = `P.ns('app.main.data.workspace')`;
const SEL = `P.ns('app.main.data.workspace.selection')`;

function content(text: string) {
  return {
    type: 'root',
    children: [
      {
        type: 'paragraph-set',
        children: [
          {
            type: 'paragraph',
            children: [
              {
                text,
                fontId: 'sourcesanspro',
                fontFamily: 'sourcesanspro',
                fontVariantId: 'regular',
                fontSize: '14',
                fontWeight: '400',
                fontStyle: 'normal',
                fills: [{ fillColor: '#000000', fillOpacity: 1 }],
              },
            ],
          },
        ],
      },
    ],
  };
}

function text(o: Rec): Shape {
  const t: Rec = {
    ...rect(o),
    type: 'text',
    growType: 'fixed',
    content: content(String(o['text'] ?? 'Label')),
  };
  for (const k of ['r1', 'r2', 'r3', 'r4', 'proportion', 'proportionLock', 'text']) delete t[k];
  return t as unknown as Shape;
}

/** A tree of shapes (parents first) and its twin with fresh ids (same geometry). */
function twin(shapes: Shape[], ids: IdMap): Shape[] {
  const m = new Map<string, string>(shapes.map((s) => [s.id, id()]));
  return shapes.map((s) => {
    const t = structuredClone(s) as unknown as Rec;
    t['id'] = m.get(s.id);
    if (m.has(s.parentId)) t['parentId'] = m.get(s.parentId);
    if (m.has(s.frameId)) t['frameId'] = m.get(s.frameId);
    ids.set(s.id, String(t['id']));
    return t as unknown as Shape;
  });
}

describe.skipIf(!devBuild)('component planners vs the Penpot editor', () => {
  failGoneKnownDiffs();
  let client: PenpotClient;
  let store: ReplicaStore;
  let oracle: PenpotOracle;
  const ids = new IdMap();
  const K: Record<string, Uuid> = {};
  let F: Uuid;
  let L: Uuid;
  let files: ReturnType<typeof trackFiles> | undefined;
  let page: Uuid;
  let libPage: Uuid;

  beforeAll(async () => {
    client = new PenpotClient({ baseUrl: BASE, token: token() });
    store = new ReplicaStore(client);
    oracle = new PenpotOracle({
      baseUrl: BASE,
      token: token(),
      teamId: await resolveTeamId(CONF),
      timeoutMs: 40_000,
    });
    await sweepStale(client, PROJECT);
    files = trackFiles(client);
    F = (await client.createFile(PROJECT, `conformance-components-${new Date().toISOString()}`)).id;
    files.add(F);
    L = (await client.createFile(PROJECT, `conformance-components-lib-${new Date().toISOString()}`))
      .id;
    files.add(L);
    page = (await client.getFile(F)).data.pages[0]!;
    libPage = (await client.getFile(L)).data.pages[0]!;
    await client.rpc('set-file-shared', { id: L, isShared: true });
    await client.rpc('link-file-to-library', { fileId: F, libraryId: L });
    await oracle.start();
  }, 60_000);

  afterAll(async () => {
    await oracle?.stop();
    await files?.release();
  }, 60_000);

  async function seed(fileId: Uuid, pageId: Uuid, shapes: Shape[]): Promise<void> {
    const f = await client.getFile(fileId);
    const changes = shapes.map(
      (s) =>
        ({
          type: 'add-obj',
          pageId,
          id: s.id,
          obj: s,
          parentId: s.parentId,
          frameId: s.frameId,
        }) as unknown as Change,
    );
    const r = await client.updateFile({
      fileId,
      revn: f.revn,
      vern: f.vern,
      features: f.features,
      changes,
    });
    expect(r.rejected).toBeUndefined();
  }

  async function ours(fileId: Uuid, build: (f: ReplicaFile) => WritePlan): Promise<WritePlan> {
    const file = await store.get(fileId, { force: true });
    const plan = build(file);
    const res = await executeWrite({ client, store, fileId, plan, journal: null, lock: false });
    expect(
      res.warnings?.filter((w) => /refused|invalid|rejected/.test(w)) ?? [],
      JSON.stringify(res.warnings),
    ).toEqual([]);
    expect(res.status, JSON.stringify({ warnings: res.warnings, rejected: res.rejected })).toBe(
      'written',
    );
    const after = await client.getFile(fileId);
    void after;
    return plan;
  }

  /** Shape-level differences between two reads of a file, ignoring text position data. */
  function changedShapes(a: ReplicaFile, b: ReplicaFile): string[] {
    const out: string[] = [];
    for (const pid of new Set([...a.data.pages, ...b.data.pages])) {
      const oa = (a.data.pagesIndex[pid]?.objects ?? {}) as Rec;
      const ob = (b.data.pagesIndex[pid]?.objects ?? {}) as Rec;
      for (const sid of new Set([...Object.keys(oa), ...Object.keys(ob)])) {
        const x = { ...((oa[sid] ?? {}) as Rec) };
        const y = { ...((ob[sid] ?? {}) as Rec) };
        delete x['positionData'];
        delete y['positionData'];
        if (JSON.stringify(x) !== JSON.stringify(y))
          out.push(`${String(x['name'] ?? y['name'])} (${sid})`);
      }
    }
    return out;
  }

  async function editor(fileId: Uuid, pageId: Uuid, ...events: string[]): Promise<void> {
    const before = await client.getFile(fileId);
    await oracle.open(fileId, pageId);
    if (fileId === F) {
      // linked libraries load after workspace-ready
      for (let i = 0; i < 60; i++) {
        const ok = await oracle.eval<boolean>(
          `return P.c.contains_QMARK_(P.c.get(P.state(), P.kw('files')), ${u(L)});`,
        );
        if (ok) break;
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    // Opening must not rewrite what we wrote (at most it lays out texts).
    const opened = await client.getFile(fileId);
    expect(changedShapes(before, opened), 'the editor changed shapes on open').toEqual([]);
    for (const e of events) {
      await oracle.emit(e);
      await oracle.waitIdle(600);
    }
    expect(oracle.errors).toEqual([]);
  }

  async function objs(fileId: Uuid, pageId: Uuid): Promise<{ file: ReplicaFile; o: Objects }> {
    const file = await client.getFile(fileId);
    return { file, o: file.data.pagesIndex[pageId]!.objects as unknown as Objects };
  }

  const compOf = (file: ReplicaFile, mainId: string) =>
    Object.values((file.data as unknown as Rec)['components'] as Record<string, Rec>).find(
      (c) => c['mainInstanceId'] === mainId,
    ) as Rec | undefined;

  function expectSame(
    f: ReplicaFile,
    o: Objects,
    ourRoot: Uuid,
    theirRoot: Uuid,
    ignore: string[] = [],
  ): void {
    expect(unknownDiffs(compareTrees(o, ourRoot, o, theirRoot, ids, { ignore }))).toEqual([]);
    void f;
  }

  function pairComponent(file: ReplicaFile, ourMain: Uuid): void {
    const a = compOf(file, ourMain);
    const b = compOf(file, ids.get(ourMain)!);
    expect(a && b, 'both components exist').toBeTruthy();
    ids.set(String(a!['id']), String(b!['id']));
    expect(compareComponents(file, a!['id'] as Uuid, file, b!['id'] as Uuid, ids)).toEqual([]);
  }

  it('create a component from one board, and from several shapes', async () => {
    const btn = frame({ id: id(), name: 'Button', x: 0, y: 0, width: 120, height: 40 });
    const bg = rect({
      id: id(),
      name: 'Bg',
      x: 0,
      y: 0,
      width: 120,
      height: 40,
      parentId: btn.id,
      frameId: btn.id,
    });
    const lb = text({
      id: id(),
      name: 'Label',
      x: 10,
      y: 10,
      width: 80,
      height: 20,
      parentId: btn.id,
      frameId: btn.id,
      text: 'Click',
    });
    const other = frame({ id: id(), name: 'Other', x: 400, y: 0, width: 100, height: 30 });
    const obg = rect({
      id: id(),
      name: 'Bg',
      x: 400,
      y: 0,
      width: 100,
      height: 30,
      parentId: other.id,
      frameId: other.id,
      fills: [{ fillColor: '#FF0000', fillOpacity: 1 }],
    });
    const card = frame({ id: id(), name: 'Card', x: 0, y: 200, width: 300, height: 200 });
    const title = text({
      id: id(),
      name: 'Title',
      x: 10,
      y: 210,
      width: 200,
      height: 20,
      parentId: card.id,
      frameId: card.id,
      text: 'Title',
    });
    const host = frame({ id: id(), name: 'Host', x: 0, y: 600, width: 900, height: 400 });
    const r1 = rect({ id: id(), name: 'R1', x: 700, y: 100, width: 50, height: 50 });
    const r2 = rect({ id: id(), name: 'Icons/R2', x: 800, y: 120, width: 50, height: 50 });
    const base = [btn, bg, lb, other, obg, card, title, host, r1, r2];
    Object.assign(K, {
      btn: btn.id,
      bg: bg.id,
      label: lb.id,
      other: other.id,
      card: card.id,
      title: title.id,
      host: host.id,
      r1: r1.id,
      r2: r2.id,
    });
    await seed(F, page, [...base, ...twin(base, ids)]);

    await ours(F, (f) => planCreateComponent(f, { pageId: page, shapeIds: [K['btn']!] }));
    await ours(F, (f) => planCreateComponent(f, { pageId: page, shapeIds: [K['other']!] }));
    const multi = (await ours(F, (f) =>
      planCreateComponent(f, { pageId: page, shapeIds: [K['r1']!, K['r2']!] }),
    )) as WritePlan & { mainId: Uuid };
    await editor(
      F,
      page,
      `${LIB}.add_component(null, P.oset([${u(ids.get(K['btn']!)!)}]))`,
      `${LIB}.add_component(null, P.oset([${u(ids.get(K['other']!)!)}]))`,
      `${LIB}.add_component(null, P.oset([${u(ids.get(K['r1']!)!)}, ${u(ids.get(K['r2']!)!)}]))`,
    );
    const { file, o } = await objs(F, page);
    const theirBoard = o[ids.get(K['r1']!)!]!.parentId as Uuid;
    ids.set(multi.mainId, theirBoard);
    pairComponent(file, K['btn']!);
    pairComponent(file, K['other']!);
    pairComponent(file, multi.mainId);
    expectSame(file, o, K['btn']!, ids.get(K['btn']!) as Uuid);
    expectSame(file, o, K['other']!, ids.get(K['other']!) as Uuid);
    expectSame(file, o, multi.mainId, theirBoard);
    K['btnComp'] = compOf(file, K['btn']!)!['id'] as Uuid;
    K['otherComp'] = compOf(file, K['other']!)!['id'] as Uuid;
  }, 180_000);

  it('a copy nested in a main, then that main as a component', async () => {
    const p = (await ours(F, (f) =>
      planInstantiate(f, null, K['btnComp']!, { pageId: page, parentId: K['card'], x: 20, y: 300 }),
    )) as WritePlan & { copyId: Uuid };
    K['nested'] = p.copyId;
    await ours(F, (f) => planCreateComponent(f, { pageId: page, shapeIds: [K['card']!] }));
    await editor(
      F,
      page,
      `${LIB}.instantiate_component(${u(F)}, ${u(ids.get(K['btnComp']!)!)}, P.pt(20, 300), P.map({ 'frame-id': ${u(ids.get(K['card']!)!)} }))`,
      `${LIB}.add_component(null, P.oset([${u(ids.get(K['card']!)!)}]))`,
    );
    const { file, o } = await objs(F, page);
    pairComponent(file, K['card']!);
    expectSame(file, o, K['card']!, ids.get(K['card']!) as Uuid);
    K['cardComp'] = compOf(file, K['card']!)!['id'] as Uuid;
  }, 180_000);

  it('instantiate a local component (with a nested copy) inside a board', async () => {
    const p = (await ours(F, (f) =>
      planInstantiate(f, null, K['cardComp']!, {
        pageId: page,
        parentId: K['host'],
        x: 50,
        y: 650,
      }),
    )) as WritePlan & { copyId: Uuid };
    K['copy'] = p.copyId;
    await editor(
      F,
      page,
      `${LIB}.instantiate_component(${u(F)}, ${u(ids.get(K['cardComp']!)!)}, P.pt(50, 650), P.map({ 'frame-id': ${u(ids.get(K['host']!)!)} }))`,
    );
    const { file, o } = await objs(F, page);
    const theirs = (o[ids.get(K['host']!) as Uuid]!['shapes'] as Uuid[]).at(-1)!;
    expectSame(file, o, K['copy']!, theirs);
  }, 120_000);

  it('instantiate from a shared library linked to the file', async () => {
    const badge = frame({ id: id(), name: 'Badges / New', x: 0, y: 0, width: 60, height: 24 });
    const bbg = rect({
      id: id(),
      name: 'Bg',
      x: 0,
      y: 0,
      width: 60,
      height: 24,
      parentId: badge.id,
      frameId: badge.id,
      fills: [{ fillColor: '#22AA55', fillOpacity: 1 }],
    });
    await seed(L, libPage, [badge, bbg]);
    const c = (await ours(L, (f) =>
      planCreateComponent(f, { pageId: libPage, shapeIds: [badge.id] }),
    )) as WritePlan & { componentId: Uuid };
    K['badgeComp'] = c.componentId;
    const lib = await client.getFile(L);
    const p = (await ours(F, (f) =>
      planInstantiate(f, lib, c.componentId, { pageId: page, parentId: K['host'], x: 500, y: 650 }),
    )) as WritePlan & { copyId: Uuid };
    await editor(
      F,
      page,
      `${LIB}.instantiate_component(${u(L)}, ${u(c.componentId)}, P.pt(500, 650), P.map({ 'frame-id': ${u(ids.get(K['host']!)!)} }))`,
    );
    const { file, o } = await objs(F, page);
    const theirs = (o[ids.get(K['host']!) as Uuid]!['shapes'] as Uuid[]).at(-1)!;
    expect(o[p.copyId]).toMatchObject({
      componentFile: L,
      componentId: c.componentId,
      shapeRef: badge.id,
    });
    expectSame(file, o, p.copyId, theirs);
  }, 120_000);

  /** The nested Button copy inside our Card copy, its Bg and Label, and the copy's Title. */
  function copyParts(o: Objects, copy: Uuid) {
    const [title, nested] = o[copy]!['shapes'] as Uuid[];
    const [bg, label] = o[nested!]!['shapes'] as Uuid[];
    return { title: title!, nested: nested!, bg: bg!, label: label! };
  }

  it('override fill, text and name on a copy', async () => {
    let { o } = await objs(F, page);
    const a = copyParts(o, K['copy']!);
    await ours(F, (f) =>
      planOverride(f, a.bg, { fills: [{ fillColor: '#00FF00', fillOpacity: 1 }] }),
    );
    await ours(F, (f) => planOverride(f, a.title, { text: 'New title' }));
    await ours(F, (f) => planOverride(f, a.label, { name: 'Caption' }));
    const t = copyParts(o, ids.get(K['copy']!) as Uuid);
    await editor(
      F,
      page,
      `${SH}.update_shapes(P.c.vector(${u(t.bg)}), (s) => P.c.assoc(s, P.kw('fills'), P.c.js__GT_clj([{ 'fill-color': '#00FF00', 'fill-opacity': 1 }], P.kw('keywordize-keys'), true)))`,
      `${SH}.update_shapes(P.c.vector(${u(t.title)}), (s) => { const js = P.c.clj__GT_js(P.c.get(s, P.kw('content'))); js.children[0].children[0].children[0].text = 'New title'; return P.c.assoc(s, P.kw('content'), P.c.js__GT_clj(js, P.kw('keywordize-keys'), true)); })`,
      `${SH}.update_shapes(P.c.vector(${u(t.label)}), (s) => P.c.assoc(s, P.kw('name'), 'Caption'))`,
    );
    const r = await objs(F, page);
    o = r.o;
    expect(o[a.bg]!['touched']).toEqual(['fill-group']);
    expect(o[a.title]!['touched']?.sort()).toEqual(['content-group', 'text-content-text']);
    expectSame(r.file, o, K['copy']!, ids.get(K['copy']!) as Uuid);
  }, 120_000);

  it("override a copy text's style with edit set's writer: touched as the editor's", async () => {
    let { o } = await objs(F, page);
    const a = copyParts(o, K['copy']!);
    await ours(F, (f) => planOverride(f, a.title, { fontSize: 22, letterSpacing: 1 }));
    const r0 = await objs(F, page);
    // the editor sets the same content on its copy's title (keys as the editor holds them)
    const kebab = (v: unknown): unknown =>
      Array.isArray(v)
        ? v.map(kebab)
        : v && typeof v === 'object'
          ? Object.fromEntries(
              Object.entries(v as Rec).map(([k, x]) => [
                k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`),
                kebab(x),
              ]),
            )
          : v;
    const content = JSON.stringify(kebab(r0.o[a.title]!['content']));
    const t = copyParts(r0.o, ids.get(K['copy']!) as Uuid);
    await editor(
      F,
      page,
      `${SH}.update_shapes(P.c.vector(${u(t.title)}), (s) => P.c.assoc(s, P.kw('content'), P.c.js__GT_clj(${content}, P.kw('keywordize-keys'), true)))`,
    );
    const r = await objs(F, page);
    o = r.o;
    expect(o[a.title]!['touched']?.sort()).toEqual([
      'content-group',
      'text-content-attribute',
      'text-content-text',
    ]);
    expect(o[t.title]!['touched']?.sort()).toEqual(o[a.title]!['touched']?.sort());
    expectSame(r.file, o, K['copy']!, ids.get(K['copy']!) as Uuid);
  }, 120_000);

  it('reset the nested copy, swap it, reset the top copy', async () => {
    const { o } = await objs(F, page);
    const a = copyParts(o, K['copy']!);
    const t = copyParts(o, ids.get(K['copy']!) as Uuid);
    await ours(F, (f) => planResetOverrides(f, [], a.nested));
    await editor(F, page, `${LIB}.reset_component(${u(t.nested)})`);
    let r = await objs(F, page);
    expectSame(r.file, r.o, K['copy']!, ids.get(K['copy']!) as Uuid);

    await ours(F, (f) => planSwap(f, [], a.nested, K['otherComp']!));
    await editor(
      F,
      page,
      `${LIB}.component_swap(P.c.get(P.objects(), ${u(t.nested)}), ${u(F)}, ${u(ids.get(K['otherComp']!)!)}, false)`,
    );
    r = await objs(F, page);
    expect(r.o[a.nested]!['touched']).toEqual([`swap-slot-${K['nested']}`]);
    expectSame(r.file, r.o, K['copy']!, ids.get(K['copy']!) as Uuid);

    await ours(F, (f) => planResetOverrides(f, [], K['copy']!));
    await editor(F, page, `${LIB}.reset_component(${u(ids.get(K['copy']!)!)})`);
    r = await objs(F, page);
    expectSame(r.file, r.o, K['copy']!, ids.get(K['copy']!) as Uuid);
  }, 240_000);

  it('swap again, then detach the top copy', async () => {
    const { o } = await objs(F, page);
    const a = copyParts(o, K['copy']!);
    const t = copyParts(o, ids.get(K['copy']!) as Uuid);
    ids.pairTrees(o, K['copy']!, o, ids.get(K['copy']!) as Uuid);
    await ours(F, (f) => planSwap(f, [], a.nested, K['otherComp']!));
    await ours(F, (f) => planDetach(f, [], K['copy']!));
    await editor(
      F,
      page,
      `${LIB}.component_swap(P.c.get(P.objects(), ${u(t.nested)}), ${u(F)}, ${u(ids.get(K['otherComp']!)!)}, false)`,
      `${LIB}.detach_component(${u(ids.get(K['copy']!)!)})`,
    );
    const r = await objs(F, page);
    expect(r.o[a.nested]!['componentRoot']).toBe(true);
    expectSame(r.file, r.o, K['copy']!, ids.get(K['copy']!) as Uuid);
  }, 180_000);

  it('rename a component (the main and untouched copies follow)', async () => {
    await ours(F, (f) => planRenameComponent(f, K['otherComp']!, 'Forms / Other thing'));
    await editor(
      F,
      page,
      `${VAR}.rename_comp_or_variant_and_main(${u(ids.get(K['otherComp']!)!)}, 'Forms / Other thing')`,
    );
    const r = await objs(F, page);
    expectSame(r.file, r.o, K['other']!, ids.get(K['other']!) as Uuid);
    expectSame(r.file, r.o, K['copy']!, ids.get(K['copy']!) as Uuid);
    expect(
      compareComponents(r.file, K['otherComp']!, r.file, ids.get(K['otherComp']!) as Uuid, ids),
    ).toEqual([]);
  }, 120_000);

  // `edit` rename of a main = the layer panel's rename (`end-rename-shape`):
  // the main in path form and its component with it (a mod-obj alone was
  // refused by Penpot, HTTP 400 invalid-main-instance-name)
  it('rename a main as a layer (edit rename = end-rename-shape)', async () => {
    await ours(F, (f) =>
      planEdit(f, {
        pageId: page,
        ops: [{ op: 'rename', ids: K['other']!, name: 'Forms/Renamed layer' }],
      }),
    );
    await editor(
      F,
      page,
      `${WS}.end_rename_shape(${u(ids.get(K['other']!)!)}, 'Forms/Renamed layer')`,
    );
    const r = await objs(F, page);
    expect(r.o[K['other']!]!['name']).toBe('Forms / Renamed layer');
    expectSame(r.file, r.o, K['other']!, ids.get(K['other']!) as Uuid);
    expectSame(r.file, r.o, K['copy']!, ids.get(K['copy']!) as Uuid);
    expect(
      compareComponents(r.file, K['otherComp']!, r.file, ids.get(K['otherComp']!) as Uuid, ids),
    ).toEqual([]);
  }, 120_000);

  it('delete a component (soft) and restore it', async () => {
    await ours(F, (f) => planDeleteComponent(f, K['otherComp']!));
    await editor(
      F,
      page,
      `${LIB}.delete_component(P.map({ id: ${u(ids.get(K['otherComp']!)!)} }))`,
    );
    let r = await objs(F, page);
    expect(r.o[K['other']!]).toBeUndefined();
    expect(
      compareComponents(r.file, K['otherComp']!, r.file, ids.get(K['otherComp']!) as Uuid, ids),
    ).toEqual([]);
    await ours(F, (f) => planRestoreComponent(f, K['otherComp']!));
    await editor(F, page, `${LIB}.restore_component(${u(F)}, ${u(ids.get(K['otherComp']!)!)})`);
    r = await objs(F, page);
    expectSame(r.file, r.o, K['other']!, ids.get(K['other']!) as Uuid);
    expect(
      compareComponents(r.file, K['otherComp']!, r.file, ids.get(K['otherComp']!) as Uuid, ids),
    ).toEqual([]);
  }, 120_000);

  it('variants: combine, properties, add a variant', async () => {
    const mk = (name: string, x: number, color: string) => {
      const b = frame({ id: id(), name, x, y: 1200, width: 120, height: 40 });
      const bg = rect({
        id: id(),
        name: 'Bg',
        x,
        y: 1200,
        width: 120,
        height: 40,
        parentId: b.id,
        frameId: b.id,
        fills: [{ fillColor: color, fillOpacity: 1 }],
      });
      const lb = text({
        id: id(),
        name: 'Label',
        x: x + 10,
        y: 1210,
        width: 80,
        height: 20,
        parentId: b.id,
        frameId: b.id,
        text: 'Go',
      });
      return [b, bg, lb];
    };
    const pr = mk('Btn / Primary', 0, '#0000FF');
    const se = mk('Btn / Secondary', 200, '#888888');
    const tag = mk('Tag', 600, '#00AA00');
    Object.assign(K, { primary: pr[0]!.id, secondary: se[0]!.id, tag: tag[0]!.id });
    await seed(F, page, [...pr, ...se, ...tag, ...twin([...pr, ...se, ...tag], ids)]);
    for (const m of ['primary', 'secondary', 'tag']) {
      for (const side of [K[m]!, ids.get(K[m]!) as Uuid]) {
        await ours(F, (f) => planCreateComponent(f, { pageId: page, shapeIds: [side] }));
      }
    }
    let r = await objs(F, page);
    for (const m of ['primary', 'secondary', 'tag']) pairComponent(r.file, K[m]!);
    K['primaryComp'] = compOf(r.file, K['primary']!)!['id'] as Uuid;
    K['secondaryComp'] = compOf(r.file, K['secondary']!)!['id'] as Uuid;

    const comb = (await ours(F, (f) =>
      planCombineAsVariants(f, { pageId: page, mainIds: [K['primary']!, K['secondary']!] }),
    )) as WritePlan & { variantId: Uuid };
    K['variant'] = comb.variantId;
    await editor(
      F,
      page,
      `${VAR}.combine_as_variants(P.c.vector(${u(ids.get(K['primary']!)!)}, ${u(ids.get(K['secondary']!)!)}), P.map({ trigger: 'test' }))`,
    );
    await oracle.waitIdle(1500);
    r = await objs(F, page);
    const theirVariant = r.o[ids.get(K['primary']!) as Uuid]!.parentId as Uuid;
    ids.set(K['variant'], theirVariant);
    // the editor leaves `touched: []` on the mains it relocated: same as absent
    expectSame(r.file, r.o, K['variant'], theirVariant);
    for (const m of ['primary', 'secondary']) {
      expect(
        compareComponents(r.file, K[`${m}Comp`]!, r.file, ids.get(K[`${m}Comp`]!) as Uuid, ids),
      ).toEqual([]);
    }

    await ours(F, (f) => planAddVariantProperty(f, K['variant']!, { name: 'State' }));
    await ours(F, (f) => planRenameVariantProperty(f, K['variant']!, 0, 'Type'));
    await ours(F, (f) => planSetVariantPropertyValue(f, K['primaryComp']!, 1, 'Hover'));
    const add = (await ours(F, (f) => planAddVariant(f, K['secondaryComp']!))) as WritePlan & {
      componentId: Uuid;
    };
    await editor(
      F,
      page,
      `${VAR}.add_new_property(${u(theirVariant)}, P.map({ 'property-name': 'State' }))`,
      `${VAR}.update_property_name(${u(theirVariant)}, 0, 'Type', P.map({ trigger: 'test' }))`,
      `${VAR}.update_property_value(${u(ids.get(K['primaryComp']!)!)}, 1, 'Hover')`,
      `${VAR}.add_new_variant(${u(ids.get(K['secondary']!)!)})`,
    );
    await oracle.waitIdle(1500);
    r = await objs(F, page);
    const ourNew = compOf(r.file, (r.o[K['variant']]!['shapes'] as Uuid[])[0]!)!;
    const theirNew = compOf(r.file, (r.o[theirVariant]!['shapes'] as Uuid[])[0]!)!;
    expect(ourNew['id']).toBe(add.componentId);
    ids.set(String(ourNew['id']), String(theirNew['id']));
    expectSame(r.file, r.o, K['variant'], theirVariant);
    for (const c of [K['primaryComp']!, K['secondaryComp']!, add.componentId]) {
      expect(compareComponents(r.file, c, r.file, ids.get(c) as Uuid, ids)).toEqual([]);
    }
  }, 300_000);

  it('variants: switch a copy keeps compatible overrides', async () => {
    const p = (await ours(F, (f) =>
      planInstantiate(f, null, K['primaryComp']!, { pageId: page, x: 0, y: 1500 }),
    )) as WritePlan & { copyId: Uuid };
    K['vcopy'] = p.copyId;
    let r = await objs(F, page);
    const [bg, lb] = r.o[p.copyId]!['shapes'] as Uuid[];
    await ours(F, (f) =>
      planOverride(f, bg!, { fills: [{ fillColor: '#00FF00', fillOpacity: 1 }] }),
    );
    await ours(F, (f) => planOverride(f, lb!, { text: 'Buy' }));
    await ours(F, (f) =>
      planSwitchVariant(f, [], p.copyId, { property: 'Type', value: 'Secondary' }),
    );
    await editor(
      F,
      page,
      `${LIB}.instantiate_component(${u(F)}, ${u(ids.get(K['primaryComp']!)!)}, P.pt(0, 1500))`,
    );
    r = await objs(F, page);
    const theirCopy = (r.o[ROOT_ID]!['shapes'] as Uuid[]).at(-1)!;
    ids.set(p.copyId, theirCopy);
    const [tbg, tlb] = r.o[theirCopy]!['shapes'] as Uuid[];
    await editor(
      F,
      page,
      `${SH}.update_shapes(P.c.vector(${u(tbg!)}), (s) => P.c.assoc(s, P.kw('fills'), P.c.js__GT_clj([{ 'fill-color': '#00FF00', 'fill-opacity': 1 }], P.kw('keywordize-keys'), true)))`,
      `${SH}.update_shapes(P.c.vector(${u(tlb!)}), (s) => { const js = P.c.clj__GT_js(P.c.get(s, P.kw('content'))); js.children[0].children[0].children[0].text = 'Buy'; return P.c.assoc(s, P.kw('content'), P.c.js__GT_clj(js, P.kw('keywordize-keys'), true)); })`,
      `${VAR}.variants_switch(P.map({ shapes: P.c.vector(P.c.get(P.objects(), ${u(theirCopy)})), pos: 0, val: 'Secondary' }))`,
    );
    await oracle.waitIdle(1500);
    r = await objs(F, page);
    const leaf = (
      (r.o[(r.o[p.copyId]!['shapes'] as Uuid[])[1]!]!['content'] as Rec)['children'] as Rec[]
    )[0];
    expect(JSON.stringify(leaf)).toContain('Buy');
    expectSame(r.file, r.o, p.copyId, theirCopy);
  }, 240_000);

  it('variants: remove a property (dedupe), rename the set, create a set from one component', async () => {
    await ours(F, (f) => planRemoveVariantProperty(f, K['variant']!, 1));
    await ours(F, (f) => planRenameVariantSet(f, K['variant']!, 'Controls / Btn'));
    const vs = (await ours(F, (f) =>
      planCreateVariantSet(f, { pageId: page, mainId: K['tag']! }),
    )) as WritePlan & { variantId: Uuid };
    await editor(
      F,
      page,
      `${VAR}.remove_property(${u(ids.get(K['variant']!)!)}, 1)`,
      `${VAR}.rename_variant(${u(ids.get(K['variant']!)!)}, 'Controls / Btn')`,
      `${VAR}.transform_in_variant(${u(ids.get(K['tag']!)!)})`,
    );
    await oracle.waitIdle(1500);
    const r = await objs(F, page);
    expectSame(r.file, r.o, K['variant']!, ids.get(K['variant']!) as Uuid);
    expectSame(r.file, r.o, K['vcopy']!, ids.get(K['vcopy']!) as Uuid);
    const theirTagSet = r.o[ids.get(K['tag']!) as Uuid]!.parentId as Uuid;
    ids.set(vs.variantId, theirTagSet);
    const dupOurs = compOf(r.file, (r.o[vs.variantId]!['shapes'] as Uuid[])[0]!)!;
    const dupTheirs = compOf(r.file, (r.o[theirTagSet]!['shapes'] as Uuid[])[0]!)!;
    ids.set(String(dupOurs['id']), String(dupTheirs['id']));
    expectSame(r.file, r.o, vs.variantId, theirTagSet);
    for (const c of [String(dupOurs['id']), String(compOf(r.file, K['tag']!)!['id'])]) {
      expect(compareComponents(r.file, c as Uuid, r.file, ids.get(c) as Uuid, ids)).toEqual([]);
    }
  }, 240_000);

  it('variants: duplicate a variant set (edit duplicate = the editor duplicate-shapes)', async () => {
    const theirSet = ids.get(K['variant']!) as Uuid;
    const before = await objs(F, page);
    const known = new Set(Object.keys(before.o));
    await ours(F, (f) =>
      planEdit(f, { pageId: page, ops: [{ op: 'duplicate', ids: K['variant']! }] }),
    );
    const mid = await objs(F, page);
    const ourDup = Object.values(mid.o).find((s) => s['isVariantContainer'] && !known.has(s.id))!
      .id as Uuid;
    await editor(
      F,
      page,
      `${SEL}.duplicate_shapes(P.set([${u(theirSet)}]), P.kw('move-delta?'), true)`,
    );
    await oracle.waitIdle(1500);
    const r = await objs(F, page);
    const theirDup = Object.values(r.o).find(
      (s) => s['isVariantContainer'] && !known.has(s.id) && s.id !== ourDup,
    )!.id as Uuid;
    // where each copy lands in its parent: right above its original
    const root = r.o[ROOT_ID]!['shapes'] as Uuid[];
    expect(root.indexOf(ourDup)).toBe(root.indexOf(K['variant']!) + 1);
    expect(root.indexOf(theirDup)).toBe(root.indexOf(theirSet) + 1);
    // each set in its original's layer order
    const vnames = (set: Uuid) =>
      (r.o[set]!['shapes'] as Uuid[]).map((m) => r.o[m]!['variantName']);
    expect(vnames(ourDup)).toEqual(vnames(K['variant']!));
    expect(vnames(theirDup)).toEqual(vnames(theirSet));
    expect(ids.pairTrees(r.o, ourDup, r.o, theirDup)).toEqual([]);
    for (const m of r.o[ourDup]!['shapes'] as Uuid[]) {
      const a = compOf(r.file, m)!;
      const b = compOf(r.file, ids.get(m)!)!;
      ids.set(String(a['id']), String(b['id']));
      expect(
        unknownDiffs(compareComponents(r.file, a['id'] as Uuid, r.file, b['id'] as Uuid, ids)),
      ).toEqual([]);
    }
    expectSame(r.file, r.o, ourDup, theirDup);
    // new components, the originals untouched
    for (const m of r.o[ourDup]!['shapes'] as Uuid[]) {
      expect(compOf(r.file, m)!['variantId']).toBe(ourDup);
      expect(compOf(before.file, m)).toBeUndefined();
    }
  }, 240_000);

  it('variants: duplicate a set with a name = the editor duplicate-shapes, then rename-variant on the new set', async () => {
    const theirSet = ids.get(K['variant']!) as Uuid;
    const before = await objs(F, page);
    const known = new Set(Object.keys(before.o));
    const name = 'Controls / Btn named';
    await ours(F, (f) =>
      planEdit(f, { pageId: page, ops: [{ op: 'duplicate', ids: K['variant']!, name }] }),
    );
    const mid = await objs(F, page);
    const ourDup = Object.values(mid.o).find((s) => s['isVariantContainer'] && !known.has(s.id))!
      .id as Uuid;
    await editor(
      F,
      page,
      `${SEL}.duplicate_shapes(P.set([${u(theirSet)}]), P.kw('move-delta?'), true)`,
    );
    await oracle.waitIdle(1500);
    const dupd = await objs(F, page);
    const theirDup = Object.values(dupd.o).find(
      (s) => s['isVariantContainer'] && !known.has(s.id) && s.id !== ourDup,
    )!.id as Uuid;
    await editor(F, page, `${VAR}.rename_variant(${u(theirDup)}, ${JSON.stringify(name)})`);
    await oracle.waitIdle(1500);
    const r = await objs(F, page);
    expect(r.o[ourDup]!['name']).toBe(name);
    expect(r.o[theirDup]!['name']).toBe(name);
    expect(ids.pairTrees(r.o, ourDup, r.o, theirDup)).toEqual([]);
    for (const m of r.o[ourDup]!['shapes'] as Uuid[]) {
      const a = compOf(r.file, m)!;
      const b = compOf(r.file, ids.get(m)!)!;
      expect(a).toMatchObject({ name: 'Btn named', path: 'Controls', variantId: ourDup });
      ids.set(String(a['id']), String(b['id']));
      expect(
        unknownDiffs(compareComponents(r.file, a['id'] as Uuid, r.file, b['id'] as Uuid, ids)),
      ).toEqual([]);
    }
    expectSame(r.file, r.o, ourDup, theirDup);
    // the original set keeps its name
    expect(r.o[K['variant']!]!['name']).toBe('Controls / Btn');
  }, 240_000);

  it('a variant set from scratch is written in one atomic plan', async () => {
    const a = frame({ id: id(), name: 'A', x: 0, y: 2000, width: 100, height: 40 });
    const b = frame({ id: id(), name: 'B', x: 150, y: 2000, width: 100, height: 40 });
    const c = rect({ id: id(), name: 'C', x: 300, y: 2000, width: 100, height: 40 });
    await seed(F, page, [a, b, c]);
    const plan = (await ours(F, (f) =>
      planCreateVariantSetFromShapes(f, {
        pageId: page,
        name: 'Controls / Chip',
        properties: ['Type', 'State'],
        variants: [
          { shapeIds: [a.id], values: ['Primary', 'Default'] },
          { shapeIds: [b.id], values: ['Primary', 'Hover'] },
          { shapeIds: [c.id], values: ['Secondary', 'Default'] },
        ],
      }),
    )) as WritePlan & { variantId: Uuid };
    const r = await objs(F, page);
    expect(r.o[plan.variantId]).toMatchObject({
      isVariantContainer: true,
      name: 'Controls / Chip',
    });
    expect(r.o[a.id]).toMatchObject({ variantName: 'Primary, Default' });
    const libs = await loadLinkedLibraries(client, F);
    expect(libs.map((l) => l.id)).toEqual([L]);
  }, 120_000);

  it("update-main of a copy with a swapped nested copy: the swap goes up into the main (the editor's update-component)", async () => {
    const before = new Set(Object.keys((await objs(F, page)).o));
    const mine = (await ours(F, (f) =>
      planInstantiate(f, null, K['cardComp']!, { pageId: page, x: 2400, y: 0 }),
    )) as WritePlan & { copyId: Uuid };
    await editor(
      F,
      page,
      `${LIB}.instantiate_component(${u(F)}, ${u(ids.get(K['cardComp']!)!)}, P.pt(2400, 0))`,
    );
    let r = await objs(F, page);
    const theirs = Object.values(r.o).find(
      (s) =>
        !before.has(String(s.id)) &&
        s.id !== mine.copyId &&
        s.componentRoot === true &&
        s.componentId === ids.get(K['cardComp']!),
    )!;
    expect(theirs, "the editor's copy").toBeTruthy();
    ids.pairTrees(r.o, mine.copyId, r.o, theirs.id as Uuid);
    const a = copyParts(r.o, mine.copyId);
    const t = copyParts(r.o, theirs.id as Uuid);
    await ours(F, (f) => planSwap(f, [], a.nested, K['otherComp']!));
    await editor(
      F,
      page,
      `${LIB}.component_swap(P.c.get(P.objects(), ${u(t.nested)}), ${u(F)}, ${u(ids.get(K['otherComp']!)!)}, false)`,
    );
    r = await objs(F, page);
    const swappedOurs = (r.o[mine.copyId]!['shapes'] as Uuid[])[1]!;
    const swappedTheirs = (r.o[theirs.id as Uuid]!['shapes'] as Uuid[])[1]!;
    ids.pairTrees(r.o, swappedOurs, r.o, swappedTheirs);
    expectSame(r.file, r.o, mine.copyId, theirs.id as Uuid);

    const um = await ours(F, (f) => planUpdateMain(f, mine.copyId));
    expect(um.warnings.join('\n')).toMatch(/added to the main of .*removed from the main/s);
    await editor(F, page, `${LIB}.update_component_sync(${u(String(theirs.id))}, ${u(F)})`);
    r = await objs(F, page);
    const mainKids = (id: Uuid) => (r.o[id]!['shapes'] as Uuid[]).map((x) => r.o[x]!);
    // the main's slot occupant (the nested Button copy) gave way to a clone of the swapped-in copy
    expect(mainKids(K['card']!).map((s) => s['componentId'] ?? null)).toEqual([
      null,
      K['otherComp'],
    ]);
    ids.pairTrees(r.o, K['card']!, r.o, ids.get(K['card']!) as Uuid);
    expectSame(r.file, r.o, K['card']!, ids.get(K['card']!) as Uuid);
    expectSame(r.file, r.o, mine.copyId, theirs.id as Uuid);
    pairComponent(r.file, K['card']!);
  }, 300_000);

  it('the inverse of a component plan undoes it on the real backend', async () => {
    const before = await client.getFile(F);
    const inst = (await ours(F, (f) =>
      planInstantiate(f, null, K['cardComp']!, { pageId: page, x: 2000, y: 0 }),
    )) as WritePlan & { copyId: Uuid };
    const det = await ours(F, (f) => planDetach(f, [], inst.copyId));
    const undo = (plan: WritePlan): WritePlan => ({
      ...plan,
      changes: plan.inverse,
      inverse: plan.changes,
      preconditions: [],
    });
    await ours(F, () => undo(det));
    await ours(F, () => undo(inst));
    const after = await client.getFile(F);
    expect(changedShapes(before, after)).toEqual([]);

    // Soft delete / restore and their undos: restore-component and a soft
    // del-component (+ mod-component with the stored objects), as Penpot's undo.
    const comp = (f: ReplicaFile) => {
      const { modifiedAt: _m, ...c } = ((f.data as unknown as Rec)['components'] as Rec)[
        K['otherComp']!
      ] as Rec;
      return c;
    };
    const del = await ours(F, (f) => planDeleteComponent(f, K['otherComp']!));
    const deleted = await client.getFile(F);
    const res = await ours(F, (f) => planRestoreComponent(f, K['otherComp']!));
    expect(res.inverse.map((c) => c.type)).toContain('del-component');
    await ours(F, () => undo(res));
    const reDeleted = await client.getFile(F);
    expect(comp(reDeleted)).toEqual(comp(deleted));
    expect(changedShapes(deleted, reDeleted)).toEqual([]);
    expect(del.inverse).toContainEqual(
      expect.objectContaining({ type: 'restore-component', id: K['otherComp'] }),
    );
    await ours(F, () => undo(del));
    const restored = await client.getFile(F);
    expect(comp(restored)).toEqual(comp(after));
    expect(changedShapes(after, restored)).toEqual([]);
  }, 180_000);

  it('the file opens in the editor: valid, no errors, no auto-repair', async () => {
    for (const [fileId, pageId] of [
      [F, page],
      [L, libPage],
    ] as const) {
      const before = await client.getFile(fileId);
      await oracle.open(fileId, pageId);
      await oracle.waitIdle(2000);
      expect(await oracle.validate()).toEqual({});
      expect(oracle.errors).toEqual([]);
      const after = await client.getFile(fileId);
      const snaps = await client.rpc<Rec[]>('get-file-snapshots', { fileId });
      expect(snaps.filter((s) => String(s['label'] ?? '').startsWith('internal/repair'))).toEqual(
        [],
      );
      // Opening may save the text layout of texts without position data
      // (Penpot lays them out); it must never be a repair.
      expect(after.revn, 'opening the file saved something').toBe(before.revn);
    }
  }, 120_000);
});
