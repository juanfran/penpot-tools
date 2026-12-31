/**
 * Live conformance of the component sync (`withComponentSync`, run by
 * `executeWrite`) against the Penpot editor. Imported by
 * components-sync.conformance.test.ts.
 *
 * Twins in one file: our Button main (Bg, Label, Dot) with copies — a plain
 * one, an overridden one (fill + text), a Card main nesting a Button copy and
 * a Card copy (copy of a copy) — and an identical set built for the editor.
 * Each case edits our main through `executeWrite` and the twin main through
 * the editor's own events; then every copy is compared attribute by
 * attribute with the editor's.
 */
import { randomUUID } from 'node:crypto';
import { resizeShape, type StoredGeometry } from '@penpot-tools/penpot-geom';
import type { Change } from '@penpot-tools/penpot-model';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isPenpot221File, PenpotClient } from '../../client/index.ts';
import { penpotTextMeasurer } from '../../layout/measure.ts';
import { planEdit } from '../../ops/plan.ts';
import { executeWrite } from '../../execute.ts';
import { ReplicaStore } from '../../replica.ts';
import { conformanceEnv, frontendInfo, resolveTeamId } from '../../testing/conformance-env.ts';
import { barePlan, frame, group, rect } from '../../testing/fixtures.ts';
import type { ReplicaFile, Shape, Uuid, WritePlan } from '../../types.ts';
import {
  planCombineAsVariants,
  planCreateComponent,
  planInstantiate,
  planOverride,
  planSwitchVariant,
} from '../index.ts';
import type { Objects, Rec } from '../model.ts';
import { PenpotOracle } from './oracle.ts';
import { componentKnownDiffs } from './known.ts';
import { sweepStale, trackFiles } from './cleanup.ts';
import { compareTrees, IdMap } from './twins.ts';

const CONF = conformanceEnv();
const enabled = CONF.enabled;
const devBuild = enabled && (await frontendInfo(CONF.baseUrl)).devBuild;

const { failGoneKnownDiffs, unknownDiffs } = componentKnownDiffs('components-sync');

const id = () => randomUUID() as Uuid;
const u = (x: string) => `P.uuid('${x}')`;
const SH = `P.ns('app.main.data.workspace.shapes')`;
const TR = `P.ns('app.main.data.workspace.transforms')`;
const TEXTS = `P.ns('app.main.data.workspace.texts')`;
const VAR = `P.ns('app.main.data.workspace.variants')`;

function content(text: string, fontSize = '14') {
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
                fontSize,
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

/** Editor JS for `update-shapes` with a JS function over the cljs shape. */
const update = (shapeId: string, body: string) =>
  `${SH}.update_shapes(P.c.vector(${u(shapeId)}), (s) => { ${body} })`;
const assocJs = (attr: string, json: unknown) =>
  `return P.c.assoc(s, P.kw('${attr}'), P.c.js__GT_clj(${JSON.stringify(json)}, P.kw('keywordize-keys'), true));`;

describe.skipIf(!enabled || !devBuild)('component sync vs the Penpot editor', () => {
  failGoneKnownDiffs();
  let client: PenpotClient;
  let store: ReplicaStore;
  let oracle: PenpotOracle;
  let F: Uuid;
  let page: Uuid;
  let files: ReturnType<typeof trackFiles> | undefined;
  const ids = new IdMap();
  /** Our side: mains and copies. Their twins are `ids.get(x)`. */
  const K: Record<string, Uuid> = {};

  beforeAll(async () => {
    client = new PenpotClient({ baseUrl: CONF.baseUrl, token: CONF.token() });
    store = new ReplicaStore(client);
    oracle = new PenpotOracle({
      baseUrl: CONF.baseUrl,
      token: CONF.token(),
      teamId: await resolveTeamId(CONF),
      timeoutMs: 40_000,
    });
    await sweepStale(client, CONF.projectId as Uuid);
    files = trackFiles(client);
    F = (
      await client.createFile(
        CONF.projectId as Uuid,
        `conformance-sync-${new Date().toISOString()}`,
      )
    ).id;
    files.add(F);
    page = (await client.getFile(F)).data.pages[0]!;
    await oracle.start();
  }, 60_000);

  afterAll(async () => {
    await oracle?.stop();
    await files?.release();
  }, 60_000);

  async function write(build: (f: ReplicaFile) => WritePlan): Promise<WritePlan> {
    const file = await store.get(F, { force: true });
    const res = await executeWrite({
      client,
      store,
      fileId: F,
      plan: build(file),
      journal: null,
      lock: false,
    });
    expect(res.status, JSON.stringify(res.warnings)).toBe('written');
    return res.plan;
  }

  const raw = barePlan;

  async function editor(...events: string[]): Promise<void> {
    await oracle.open(F, page);
    for (const e of events) await oracle.emit(e);
    expect(oracle.errors).toEqual([]);
  }

  async function objs(): Promise<Objects> {
    return (await client.getFile(F)).data.pagesIndex[page]!.objects as unknown as Objects;
  }

  /** Build one side (main + copies), returning its key ids. */
  async function build(prefix: string, dx: number): Promise<Record<string, Uuid>> {
    const btn = frame({ id: id(), name: 'Button', x: dx, y: 0, width: 120, height: 40 });
    const bg = rect({
      id: id(),
      name: 'Bg',
      x: dx,
      y: 0,
      width: 120,
      height: 40,
      parentId: btn.id,
      frameId: btn.id,
    });
    const lb = text({
      id: id(),
      name: 'Label',
      x: dx + 10,
      y: 10,
      width: 80,
      height: 20,
      parentId: btn.id,
      frameId: btn.id,
      text: 'Click',
    });
    const dot = rect({
      id: id(),
      name: 'Dot',
      x: dx + 100,
      y: 5,
      width: 10,
      height: 10,
      parentId: btn.id,
      frameId: btn.id,
    });
    const card = frame({ id: id(), name: 'Card', x: dx, y: 200, width: 300, height: 200 });
    const f = await client.getFile(F);
    const changes = [btn, bg, lb, dot, card].map(
      (s) =>
        ({
          type: 'add-obj',
          pageId: page,
          id: s.id,
          obj: s,
          parentId: s.parentId,
          frameId: s.frameId,
        }) as unknown as Change,
    );
    await client.updateFile({
      fileId: F,
      revn: f.revn,
      vern: f.vern,
      features: f.features,
      changes,
    });
    const bc = (await write((x) =>
      planCreateComponent(x, { pageId: page, shapeIds: [btn.id] }),
    )) as WritePlan & { componentId: Uuid };
    const nested = (await write((x) =>
      planInstantiate(x, null, bc.componentId, {
        pageId: page,
        parentId: card.id,
        x: dx + 20,
        y: 300,
      }),
    )) as WritePlan & { copyId: Uuid };
    const cc = (await write((x) =>
      planCreateComponent(x, { pageId: page, shapeIds: [card.id] }),
    )) as WritePlan & { componentId: Uuid };
    const b1 = (await write((x) =>
      planInstantiate(x, null, bc.componentId, { pageId: page, x: dx, y: 500 }),
    )) as WritePlan & { copyId: Uuid };
    const b2 = (await write((x) =>
      planInstantiate(x, null, bc.componentId, { pageId: page, x: dx + 200, y: 500 }),
    )) as WritePlan & { copyId: Uuid };
    const c1 = (await write((x) =>
      planInstantiate(x, null, cc.componentId, { pageId: page, x: dx, y: 700 }),
    )) as WritePlan & { copyId: Uuid };
    const o = await objs();
    const [b2bg, b2lb] = o[b2.copyId]!['shapes'] as Uuid[];
    await write((x) =>
      planOverride(x, b2bg!, { fills: [{ fillColor: '#00FF00', fillOpacity: 1 }] }),
    );
    await write((x) => planOverride(x, b2lb!, { text: 'Buy' }));
    void prefix;
    return {
      btn: btn.id,
      bg: bg.id,
      lb: lb.id,
      dot: dot.id,
      card: card.id,
      nested: nested.copyId,
      b1: b1.copyId,
      b2: b2.copyId,
      c1: c1.copyId,
    };
  }

  /** Every copy of ours equals the editor's twin copy. */
  async function expectCopiesSame(): Promise<void> {
    const o = await objs();
    for (const k of ['card', 'b1', 'b2', 'c1']) {
      expect(unknownDiffs(compareTrees(o, K[k]!, o, ids.get(K[k]!) as Uuid, ids)), k).toEqual([]);
    }
  }

  /** Our side and the editor's, alike and paired in `ids`. */
  async function buildPair(dx: number): Promise<[Record<string, Uuid>, Record<string, Uuid>]> {
    const ours = await build('ours', dx);
    const theirs = await build('theirs', dx);
    const o = await objs();
    for (const k of Object.keys(ours)) ids.pairTrees(o, ours[k]!, o, theirs[k]!);
    // component ids
    const f = await client.getFile(F);
    for (const c of Object.values(
      (f.data as unknown as Rec)['components'] as Record<string, Rec>,
    )) {
      const twin = ids.get(String(c['mainInstanceId']));
      const other = Object.values(
        (f.data as unknown as Rec)['components'] as Record<string, Rec>,
      ).find((x) => x['mainInstanceId'] === twin);
      if (other) ids.set(String(c['id']), String(other['id']));
    }
    return [ours, theirs];
  }

  it('setup: twin mains and copies', async () => {
    Object.assign(K, (await buildPair(0))[0]);
    await expectCopiesSame();
  }, 240_000);

  it('fill of a main child', async () => {
    const red = [{ fillColor: '#FF0000', fillOpacity: 1 }];
    const plan = await write(() =>
      raw([
        {
          type: 'mod-obj',
          pageId: page,
          id: K['bg']!,
          operations: [{ type: 'set', attr: 'fills', val: red }],
        } as unknown as Change,
      ]),
    );
    expect(plan.componentSync?.copies).toBe(3);
    await editor(
      update(
        ids.get(K['bg']!)!,
        assocJs('fills', [{ 'fill-color': '#FF0000', 'fill-opacity': 1 }]),
      ),
    );
    await expectCopiesSame();
  }, 120_000);

  it('text content and style of a main text (overridden copy keeps its text)', async () => {
    await write(() =>
      raw([
        {
          type: 'mod-obj',
          pageId: page,
          id: K['lb']!,
          operations: [{ type: 'set', attr: 'content', val: content('Press', '18') }],
        } as unknown as Change,
      ]),
    );
    await editor(
      update(
        ids.get(K['lb']!)!,
        `const js = P.c.clj__GT_js(P.c.get(s, P.kw('content'))); const l = js.children[0].children[0].children[0]; l.text = 'Press'; l['font-size'] = '18'; return P.c.assoc(s, P.kw('content'), P.c.js__GT_clj(js, P.kw('keywordize-keys'), true));`,
      ),
    );
    await expectCopiesSame();
  }, 120_000);

  it('resize of a main child (geometry relative to each copy)', async () => {
    const o = await objs();
    const patch = resizeShape(o[K['dot']!] as unknown as StoredGeometry, 30, 10) as unknown as Rec;
    await write(() =>
      raw([
        {
          type: 'mod-obj',
          pageId: page,
          id: K['dot']!,
          operations: ['width', 'points', 'selrect'].map((attr) => ({
            type: 'set',
            attr,
            val: patch[attr],
          })),
        } as unknown as Change,
      ]),
    );
    await editor(
      `${TR}.update_dimensions(P.c.vector(${u(ids.get(K['dot']!)!)}), P.kw('width'), 30)`,
    );
    await expectCopiesSame();
  }, 120_000);

  it('visibility, radius and applied tokens', async () => {
    await write(() =>
      raw([
        {
          type: 'mod-obj',
          pageId: page,
          id: K['dot']!,
          operations: [{ type: 'set', attr: 'hidden', val: true }],
        },
        {
          type: 'mod-obj',
          pageId: page,
          id: K['bg']!,
          operations: [
            { type: 'set', attr: 'r1', val: 6 },
            { type: 'set', attr: 'appliedTokens', val: { fill: 'color.primary', r1: 'radius.m' } },
          ],
        },
      ] as unknown as Change[]),
    );
    await editor(
      update(ids.get(K['dot']!)!, `return P.c.assoc(s, P.kw('hidden'), true);`),
      update(
        ids.get(K['bg']!)!,
        `return P.c.assoc(P.c.assoc(s, P.kw('r1'), 6), P.kw('applied-tokens'), P.map({ fill: 'color.primary', r1: 'radius.m' }));`,
      ),
    );
    await expectCopiesSame();
  }, 120_000);

  it('a child added to the main', async () => {
    const theirsBar = id();
    await editor(
      `${SH}.add_shape(P.c.assoc(P.c.assoc(P.ns('app.common.types.shape').setup_shape(P.map({ type: P.kw('rect'), x: 5, y: 30, width: 20, height: 5, name: 'Bar', id: ${u(theirsBar)} })), P.kw('parent-id'), ${u(ids.get(K['btn']!)!)}), P.kw('frame-id'), ${u(ids.get(K['btn']!)!)}))`,
    );
    const o = await objs();
    const bar = structuredClone(o[theirsBar]!) as Rec;
    const ourBar = id();
    bar['id'] = ourBar;
    bar['parentId'] = K['btn'];
    bar['frameId'] = K['btn'];
    ids.set(ourBar, theirsBar);
    await write(() =>
      raw([
        {
          type: 'add-obj',
          pageId: page,
          id: ourBar,
          obj: bar,
          parentId: K['btn'],
          frameId: K['btn'],
        } as unknown as Change,
      ]),
    );
    await expectCopiesSame();
  }, 120_000);

  it('a reorder in the main', async () => {
    await write(() =>
      raw([
        { type: 'mov-objects', pageId: page, parentId: K['btn']!, shapes: [K['dot']!], index: 0 },
        // what the editor's relocate also writes on the moved shape
        {
          type: 'mod-obj',
          pageId: page,
          id: K['dot']!,
          operations: [
            { type: 'set', attr: 'constraintsV', val: 'top', ignoreTouched: true },
            { type: 'set', attr: 'constraintsH', val: 'left', ignoreTouched: true },
          ],
        },
      ] as unknown as Change[]),
    );
    await editor(
      `${SH}.relocate_shapes(P.set([${u(ids.get(K['dot']!)!)}]), ${u(ids.get(K['btn']!)!)}, 0)`,
    );
    await expectCopiesSame();
  }, 120_000);

  it('a move inside the main (the editor syncs it on its next sync)', async () => {
    // The editor does not sync pure translations right away; the next sync
    // of the component carries them. We sync at once: the state matches the
    // editor's after its next sync (here: a fill edit).
    const o = await objs();
    const dot = o[K['dot']!]!;
    const moved = (s: Rec, dx: number, dy: number) => ({
      x: (s['x'] as number) + dx,
      y: (s['y'] as number) + dy,
      selrect: {
        ...(s['selrect'] as Rec),
        x: ((s['selrect'] as Rec)['x'] as number) + dx,
        x1: ((s['selrect'] as Rec)['x1'] as number) + dx,
        x2: ((s['selrect'] as Rec)['x2'] as number) + dx,
        y: ((s['selrect'] as Rec)['y'] as number) + dy,
        y1: ((s['selrect'] as Rec)['y1'] as number) + dy,
        y2: ((s['selrect'] as Rec)['y2'] as number) + dy,
      },
      points: (s['points'] as Array<{ x: number; y: number }>).map((p) => ({
        x: p.x + dx,
        y: p.y + dy,
      })),
    });
    const patch = moved(dot, -10, 15);
    const blue = [{ fillColor: '#0000FF', fillOpacity: 1 }];
    await write(() =>
      raw([
        {
          type: 'mod-obj',
          pageId: page,
          id: K['dot']!,
          operations: Object.entries(patch).map(([attr, val]) => ({ type: 'set', attr, val })),
        },
        // a manual fill change unapplies the fill token (the editor does it in the same edit)
        {
          type: 'mod-obj',
          pageId: page,
          id: K['bg']!,
          operations: [
            { type: 'set', attr: 'fills', val: blue },
            { type: 'set', attr: 'appliedTokens', val: { r1: 'radius.m' } },
          ],
        },
      ] as unknown as Change[]),
    );
    await editor(
      `${TR}.update_position(${u(ids.get(K['dot']!)!)}, P.map({ x: ${(dot['x'] as number) - 10}, y: ${(dot['y'] as number) + 15} }), P.map({ absolute: true }))`,
      update(
        ids.get(K['bg']!)!,
        assocJs('fills', [{ 'fill-color': '#0000FF', 'fill-opacity': 1 }]),
      ),
    );
    await expectCopiesSame();
  }, 120_000);

  it('a child removed from the main', async () => {
    await write(() => raw([{ type: 'del-obj', pageId: page, id: K['dot']! } as unknown as Change]));
    await editor(`${SH}.delete_shapes(P.set([${u(ids.get(K['dot']!)!)}]))`);
    await expectCopiesSame();
  }, 120_000);

  it('a variant main edit reaches its copies', async () => {
    const side = async (dx: number) => {
      const a = frame({ id: id(), name: 'Tag / On', x: dx, y: 1000, width: 50, height: 20 });
      const b = frame({ id: id(), name: 'Tag / Off', x: dx + 100, y: 1000, width: 50, height: 20 });
      const f = await client.getFile(F);
      await client.updateFile({
        fileId: F,
        revn: f.revn,
        vern: f.vern,
        features: f.features,
        changes: [a, b].map(
          (s) =>
            ({
              type: 'add-obj',
              pageId: page,
              id: s.id,
              obj: s,
              parentId: s.parentId,
              frameId: s.frameId,
            }) as unknown as Change,
        ),
      });
      const ca = (await write((x) =>
        planCreateComponent(x, { pageId: page, shapeIds: [a.id] }),
      )) as WritePlan & { componentId: Uuid };
      await write((x) => planCreateComponent(x, { pageId: page, shapeIds: [b.id] }));
      await write((x) => planCombineAsVariants(x, { pageId: page, mainIds: [a.id, b.id] }));
      const inst = (await write((x) =>
        planInstantiate(x, null, ca.componentId, { pageId: page, x: dx, y: 1200 }),
      )) as WritePlan & { copyId: Uuid };
      return { main: a.id, copy: inst.copyId, comp: ca.componentId };
    };
    const ours = await side(0);
    const theirs = await side(0);
    let o = await objs();
    ids.pairTrees(o, ours.copy, o, theirs.copy);
    ids.pairTrees(o, ours.main, o, theirs.main);
    ids.set(ours.comp, theirs.comp);
    const f = await client.getFile(F);
    const comps = Object.values((f.data as unknown as Rec)['components'] as Record<string, Rec>);
    for (const c of comps) {
      const twin = comps.find((x) => x['mainInstanceId'] === ids.get(String(c['mainInstanceId'])));
      if (twin) ids.set(String(c['id']), String(twin['id']));
    }
    for (const x of [ours.main]) {
      const vid = o[x]!['variantId'] as string;
      ids.set(vid, String(o[theirs.main]!['variantId']));
    }
    await write(() =>
      raw([
        {
          type: 'mod-obj',
          pageId: page,
          id: ours.main,
          operations: [
            { type: 'set', attr: 'fills', val: [{ fillColor: '#123456', fillOpacity: 1 }] },
          ],
        } as unknown as Change,
      ]),
    );
    await editor(
      update(theirs.main, assocJs('fills', [{ 'fill-color': '#123456', 'fill-opacity': 1 }])),
    );
    o = await objs();
    expect(o[ours.copy]!['fills']).toEqual([{ fillColor: '#123456', fillOpacity: 1 }]);
    expect(unknownDiffs(compareTrees(o, ours.copy, o, theirs.copy, ids))).toEqual([]);
  }, 240_000);

  it('a switch between mains that override a nested label: the copy shows the new text', async () => {
    // Tag (a board with a Label); Chip / Primary and Chip / Ghost each hold a
    // Tag copy whose label the main overrides ("Buy" / "Learn"); an untouched
    // copy of Primary is switched to Ghost. Both sides built by our planners,
    // the switch done by us and by the editor.
    const side = async (dx: number) => {
      const tag = frame({ id: id(), name: 'Tag', x: dx + 400, y: 1400, width: 100, height: 30 });
      const lb = text({
        id: id(),
        name: 'Label',
        x: dx + 410,
        y: 1405,
        width: 80,
        height: 20,
        parentId: tag.id,
        frameId: tag.id,
        text: 'Tag',
      });
      const pm = frame({
        id: id(),
        name: 'Chip / Primary',
        x: dx,
        y: 1400,
        width: 120,
        height: 40,
      });
      const gm = frame({ id: id(), name: 'Chip / Ghost', x: dx, y: 1500, width: 120, height: 40 });
      const f = await client.getFile(F);
      await client.updateFile({
        fileId: F,
        revn: f.revn,
        vern: f.vern,
        features: f.features,
        changes: [tag, lb, pm, gm].map(
          (s) =>
            ({
              type: 'add-obj',
              pageId: page,
              id: s.id,
              obj: s,
              parentId: s.parentId,
              frameId: s.frameId,
            }) as unknown as Change,
        ),
      });
      const tc = (await write((x) =>
        planCreateComponent(x, { pageId: page, shapeIds: [tag.id] }),
      )) as WritePlan & { componentId: Uuid };
      for (const [m, word] of [
        [pm, 'Buy'],
        [gm, 'Learn'],
      ] as const) {
        const c = (await write((x) =>
          planInstantiate(x, null, tc.componentId, {
            pageId: page,
            parentId: m.id,
            x: Number(m['x']) + 5,
            y: Number(m['y']) + 5,
          }),
        )) as WritePlan & { copyId: Uuid };
        const inner = ((await objs())[c.copyId]!['shapes'] as Uuid[])[0]!;
        await write((x) => planOverride(x, inner, { text: word }));
      }
      const pc = (await write((x) =>
        planCreateComponent(x, { pageId: page, shapeIds: [pm.id] }),
      )) as WritePlan & { componentId: Uuid };
      await write((x) => planCreateComponent(x, { pageId: page, shapeIds: [gm.id] }));
      await write((x) => planCombineAsVariants(x, { pageId: page, mainIds: [pm.id, gm.id] }));
      const inst = (await write((x) =>
        planInstantiate(x, null, pc.componentId, { pageId: page, x: dx, y: 1700 }),
      )) as WritePlan & { copyId: Uuid };
      return { tag: tag.id, pm: pm.id, gm: gm.id, copy: inst.copyId };
    };
    const ours = await side(0);
    const theirs = await side(0);
    let o = await objs();
    for (const k of ['tag', 'pm', 'gm', 'copy'] as const) ids.pairTrees(o, ours[k], o, theirs[k]);
    const f = await client.getFile(F);
    const comps = Object.values((f.data as unknown as Rec)['components'] as Record<string, Rec>);
    for (const c of comps) {
      const twin = comps.find((x) => x['mainInstanceId'] === ids.get(String(c['mainInstanceId'])));
      if (twin) ids.set(String(c['id']), String(twin['id']));
    }
    ids.set(String(o[ours.pm]!['variantId']), String(o[theirs.pm]!['variantId']));
    await write((x) =>
      planSwitchVariant(x, [], ours.copy, { property: 'Property 1', value: 'Ghost' }),
    );
    await editor(
      `${VAR}.variants_switch(P.map({ shapes: P.c.vector(P.c.get(P.objects(), ${u(theirs.copy)})), pos: 0, val: 'Ghost' }))`,
    );
    o = await objs();
    const label = (copy: Uuid) => {
      const tagCopy = (o[copy]!['shapes'] as Uuid[])[0]!;
      return JSON.stringify(o[(o[tagCopy]!['shapes'] as Uuid[])[0]!]!['content']);
    };
    expect(label(theirs.copy)).toContain('Learn');
    expect(label(ours.copy)).toContain('Learn');
    expect(unknownDiffs(compareTrees(o, ours.copy, o, theirs.copy, ids))).toEqual([]);
  }, 300_000);

  it('a copy text overridden with a longer text keeps its size when the main changes (nothing re-measures it)', async () => {
    // A hugging flex button whose auto-width label a copy overrode with a
    // longer text (content-group touched; the measured box and the copy's
    // re-hug stored without touching geometry, as the editor stores them).
    // The main's padding changes: ours is laid out with no text measurer.
    const measureText = penpotTextMeasurer({ baseUrl: CONF.baseUrl, token: CONF.token() });
    const side = async () => {
      const btn = frame({
        id: id(),
        name: 'Pill',
        x: 0,
        y: 2400,
        width: 82,
        height: 36,
        layout: 'flex',
        layoutFlexDir: 'row',
        layoutGap: { rowGap: 0, columnGap: 0 },
        layoutPadding: { p1: 8, p2: 16, p3: 8, p4: 16 },
        layoutAlignItems: 'start',
        layoutJustifyContent: 'start',
        layoutItemHSizing: 'auto',
        layoutItemVSizing: 'auto',
      } as Rec);
      const lb = text({
        id: id(),
        name: 'Label',
        x: 16,
        y: 2408,
        width: 50,
        height: 20,
        parentId: btn.id,
        frameId: btn.id,
        text: 'Pill',
      });
      (lb as unknown as Rec)['growType'] = 'auto-width';
      const f = await client.getFile(F);
      await client.updateFile({
        fileId: F,
        revn: f.revn,
        vern: f.vern,
        features: f.features,
        changes: [btn, lb].map(
          (x) =>
            ({
              type: 'add-obj',
              pageId: page,
              id: x.id,
              obj: x,
              parentId: x.parentId,
              frameId: x.frameId,
            }) as unknown as Change,
        ),
      });
      const measured = async (build: (x: ReplicaFile) => WritePlan) => {
        const file = await store.get(F, { force: true });
        const res = await executeWrite({
          client,
          store,
          fileId: F,
          plan: build(file),
          journal: null,
          lock: false,
          layout: { measureText },
        });
        expect(res.status, JSON.stringify(res.warnings)).toBe('written');
        return res.plan;
      };
      await measured((x) => planEdit(x, { pageId: page, ops: [{ op: 'remeasure', ids: btn.id }] }));
      const c = (await measured((x) =>
        planCreateComponent(x, { pageId: page, shapeIds: [btn.id] }),
      )) as WritePlan & { componentId: Uuid };
      const cp = (await measured((x) =>
        planInstantiate(x, null, c.componentId, { pageId: page, x: 0, y: 2500 }),
      )) as WritePlan & { copyId: Uuid };
      const label = ((await objs())[cp.copyId]!['shapes'] as Uuid[])[0]!;
      await measured((x) => planOverride(x, label, { text: 'A much longer override' }));
      return { main: btn.id, copy: cp.copyId, label };
    };
    const ours = await side();
    const theirs = await side();
    let o = await objs();
    ids.pairTrees(o, ours.main, o, theirs.main);
    ids.pairTrees(o, ours.copy, o, theirs.copy);
    ids.set(String(o[ours.copy]!.componentId), String(o[theirs.copy]!.componentId));
    const wide = Number(o[ours.label]!['width']);
    expect(wide).toBeGreaterThan(Number(o[ours.main]!['width']));
    expect(o[ours.label]!['touched']).toContain('content-group');
    const padding = { p1: 10, p2: 20, p3: 10, p4: 20 };
    await write(() =>
      raw([
        {
          type: 'mod-obj',
          pageId: page,
          id: ours.main,
          operations: [{ type: 'set', attr: 'layoutPadding', val: padding }],
        } as unknown as Change,
      ]),
    );
    await editor(update(theirs.main, assocJs('layout-padding', padding)));
    o = await objs();
    expect(Number(o[ours.label]!['width'])).toBeCloseTo(wide, 3);
    expect(Number(o[ours.copy]!['width'])).toBeCloseTo(wide + 40, 3);
    expect(unknownDiffs(compareTrees(o, ours.copy, o, theirs.copy, ids))).toEqual([]);
  }, 300_000);

  it('2.21: bullets of a main text reach its copies', async (ctx) => {
    if (!isPenpot221File(await client.getFile(F))) return ctx.skip();
    await write((x) =>
      planEdit(x, {
        pageId: page,
        ops: [{ op: 'set', ids: K['lb']!, props: { listStyleType: 'disc' } }],
      }),
    );
    await editor(
      `${TEXTS}.update_attrs(${u(ids.get(K['lb']!)!)}, P.map({ 'list-style-type': 'disc' }))`,
    );
    const o = await objs();
    expect(JSON.stringify(o[ids.get(K['lb']!)!]!['content'])).toContain('"listStyleType":"disc"');
    expect(unknownDiffs(compareTrees(o, K['btn']!, o, ids.get(K['btn']!) as Uuid, ids))).toEqual(
      [],
    );
    await expectCopiesSame();
  }, 120_000);

  it('2.21: a copy scaled with its content keeps the factor and follows its main at it', async (ctx) => {
    if (!isPenpot221File(await client.getFile(F))) return ctx.skip();
    const scaled = async (mine: Uuid, twin: Uuid) => {
      await write((x) =>
        planEdit(x, {
          pageId: page,
          ops: [{ op: 'resize', ids: mine, width: 180, scale: true }],
        }),
      );
      await editor(
        `P.ns('app.main.data.workspace.selection').select_shape(${u(twin)})`,
        `${TR}.scale_selected(1.5, P.c.vector(P.kw('left'), P.kw('top')))`,
      );
    };
    const twin = ids.get(K['b1']!) as Uuid;
    await scaled(K['b1'] as Uuid, twin);
    let o = await objs();
    expect(o[twin]!['contentScale']).toBe(1.5);
    // Penpot writes the defaults it scales on a text (radii, spacing, the paragraph's size)
    const defaults = /^Label\.(r[1-4]: null ≠ 0$|content\..*\.(letterSpacing|fontSize): null ≠ )/;
    expect(
      unknownDiffs(compareTrees(o, K['b1']!, o, twin, ids)).filter((d) => !defaults.test(d)),
      'scaled',
    ).toEqual([]);
    // a child of the main resized (the first mains lost theirs in the cases above)
    const [ours, theirs] = await buildPair(6000);
    await scaled(ours['b1']!, theirs['b1']!);
    await write((x) =>
      planEdit(x, { pageId: page, ops: [{ op: 'resize', ids: ours['dot']!, width: 24 }] }),
    );
    await editor(`${TR}.update_dimensions(P.c.vector(${u(theirs['dot']!)}), P.kw('width'), 24)`);
    o = await objs();
    // Penpot puts the layers of the scaled copy back at their main's size (docs/penpot-deviations.md)
    const widths = (root: Uuid) =>
      (o[root]!['shapes'] as Uuid[]).map((x) => [
        o[x]!['name'],
        Math.round(Number(o[x]!['width'])),
      ]);
    expect(widths(ours['b1']!)).toEqual([
      ['Bg', 180],
      ['Label', 120],
      ['Dot', 36],
    ]);
    expect(widths(theirs['b1']!)).toEqual([
      ['Bg', 120],
      ['Label', 80],
      ['Dot', 24],
    ]);
  }, 240_000);

  it('2.21: the layers of a copy resized by hand follow their main, resized the same way', async (ctx) => {
    if (!isPenpot221File(await client.getFile(F))) return ctx.skip();
    const [ours, theirs] = await buildPair(3000);
    const resize = async (k: string, n: number, what: string) => {
      await write((x) =>
        planEdit(x, { pageId: page, ops: [{ op: 'resize', ids: ours[k]!, width: n }] }),
      );
      await editor(`${TR}.update_dimensions(P.c.vector(${u(theirs[k]!)}), P.kw('width'), ${n})`);
      const o = await objs();
      for (const c of ['btn', 'b2', 'card', 'c1'])
        expect(
          unknownDiffs(compareTrees(o, ours[c]!, o, theirs[c]!, ids)),
          `${what}: ${c}`,
        ).toEqual([]);
    };
    const constrain = (k: string, constraintsH: string) => ({
      op: 'set' as const,
      ids: [ours[k]!, theirs[k]!],
      props: { constraintsH },
    });
    await write((x) =>
      planEdit(x, {
        pageId: page,
        ops: [
          constrain('bg', 'leftright'),
          constrain('dot', 'right'),
          constrain('nested', 'leftright'),
        ],
      }),
    );
    await resize('b2', 170, 'a copy resized');
    await resize('c1', 360, 'a copy with a copy in it resized');
    await resize('card', 330, 'a main with a copy in it resized');
    await resize('bg', 100, 'a layer of the main resized');
    await resize('btn', 140, 'the main resized');
  }, 240_000);

  it('the layers a copy’s flex layout moved or resized follow their main where they are', async () => {
    const at = 0;
    // Penpot < 2.21 marks what the layout of a copy moves as an override of it; ours never is
    const v221 = isPenpot221File(await client.getFile(F));
    const copies = v221 ? ['wide', 'pushed'] : ['wide'];
    /** A flex row: Label, a holder (group or board, fixed or filling) with a layer and one kept to its right. */
    const buildRow = async (y: number, type: 'group' | 'frame', fill: boolean) => {
      const row = frame({ id: id(), name: 'Row', x: at, y, width: 260, height: 100 });
      Object.assign(row, {
        layout: 'flex',
        layoutFlexDir: 'row',
        layoutWrapType: 'nowrap',
        layoutAlignItems: 'start',
        layoutJustifyContent: 'start',
        layoutGap: { rowGap: 10, columnGap: 10 },
        layoutGapType: 'multiple',
        layoutPadding: { p1: 10, p2: 10, p3: 10, p4: 10 },
        layoutPaddingType: 'simple',
      });
      const inRow = { parentId: row.id, frameId: row.id };
      const box = { id: id(), name: 'Holder', x: at + 50, y: y + 10, width: 60, height: 40 };
      const holder = type === 'group' ? group({ ...box, ...inRow }) : frame({ ...box, ...inRow });
      if (fill) Object.assign(holder, { layoutItemHSizing: 'fill' });
      const inHolder = { parentId: holder.id, frameId: type === 'group' ? row.id : holder.id };
      const kids = [
        rect({ id: id(), name: 'A', x: at + 50, y: y + 10, width: 20, height: 40, ...inHolder }),
        Object.assign(
          rect({ id: id(), name: 'B', x: at + 90, y: y + 10, width: 20, height: 40, ...inHolder }),
          fill ? { constraintsH: 'right' } : {},
        ),
      ];
      const lead = { id: id(), name: 'Lead', x: at + 10, y: y + 10, width: 30, height: 40 };
      const shapes = [row, holder, ...kids, rect({ ...lead, ...inRow })];
      await write(() =>
        raw(
          shapes.map(
            (s) =>
              ({
                type: 'add-obj',
                pageId: page,
                id: s.id,
                obj: s,
                parentId: s.parentId,
                frameId: s.frameId,
              }) as unknown as Change,
          ),
        ),
      );
      const c = (await write((x) =>
        planCreateComponent(x, { pageId: page, shapeIds: [row.id] }),
      )) as WritePlan & { componentId: Uuid };
      const copy = async (x: number) =>
        (
          (await write((f) =>
            planInstantiate(f, null, c.componentId, { pageId: page, x, y }),
          )) as WritePlan & { copyId: Uuid }
        ).copyId;
      const [wide, pushed] = [await copy(at + 500), await copy(at + 1000)];
      const lead2 = ((await objs())[pushed]!['shapes'] as Uuid[]).at(-1)!;
      return { row: row.id, a: kids[0]!.id, holder: holder.id, wide, pushed, lead2 };
    };
    for (const [i, [type, fill]] of (
      [
        ['group', false],
        ['frame', false],
        ['frame', true],
      ] as const
    ).entries()) {
      if (fill && !v221) continue;
      const [ours, theirs] = [
        await buildRow(2000 + i * 200, type, fill),
        await buildRow(2000 + i * 200, type, fill),
      ];
      const o = await objs();
      for (const k of ['row', 'wide', 'pushed'] as const) ids.pairTrees(o, ours[k], o, theirs[k]);
      const resize = async (k: keyof typeof ours, attr: 'width' | 'height', n: number) => {
        await write((x) =>
          planEdit(x, { pageId: page, ops: [{ op: 'resize', ids: ours[k], [attr]: n }] }),
        );
        await editor(`${TR}.update_dimensions(P.c.vector(${u(theirs[k])}), P.kw('${attr}'), ${n})`);
        const now = await objs();
        for (const c of ['row', ...copies] as Array<keyof typeof ours>)
          expect(
            unknownDiffs(compareTrees(now, ours[c], now, theirs[c], ids)).filter(
              (d) => !/component(Id|File)/.test(d),
            ),
            `${type}${fill ? ' that fills' : ''}, ${k} ${attr} ${n}: ${c}`,
          ).toEqual([]);
      };
      await resize('wide', 'width', 360);
      if (v221) await resize('lead2', 'width', 70);
      await resize('a', 'height', 36);
      await resize('a', 'height', 40);
      if (type === 'frame') await resize('holder', 'height', 50);
    }
  }, 600_000);

  it('the file opens in the editor: valid, nothing re-synced on open', async () => {
    const before = await client.getFile(F);
    await oracle.open(F, page);
    await oracle.waitIdle(2500);
    expect(await oracle.validate()).toEqual({});
    expect(oracle.errors).toEqual([]);
    const after = await client.getFile(F);
    expect(after.revn).toBe(before.revn);
  }, 120_000);
});
