/**
 * Live conformance of the component and edit ops added with the tokens
 * source work, against the Penpot editor. Imported by
 * components-sync.conformance.test.ts.
 *
 * Twins in one file, built the same way: a Tile main (a board and a text
 * bound to tokens, stored with the Light values while the file shows Dark),
 * a Chip main, copies of Tile, and three loose rectangles in a Row board.
 * Each case runs our planner on our twin (executeWrite) and the editor's own
 * event on the other, then compares the two attribute by attribute:
 *
 * - instantiate / swap: the new copy takes the file's token values
 *   (`propagate-workspace-tokens {:root-ids}`);
 * - update-main: Penpot's "Update main component" (`update-component-sync`);
 * - duplicate: the assets panel's Duplicate (`duplicate-component`);
 * - annotate: `update-component-annotation`, set and removed;
 * - align / distribute (`align-objects`, `distribute-objects`), fixedScroll.
 */
import { randomUUID } from 'node:crypto';
import type { Change } from '@penpot-tools/penpot-model';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isPenpot221File, PenpotClient } from '../../client/index.ts';
import { executeWrite } from '../../execute.ts';
import { planEdit } from '../../ops/plan.ts';
import { ReplicaStore } from '../../replica.ts';
import { conformanceEnv, frontendInfo, resolveTeamId } from '../../testing/conformance-env.ts';
import { frame, rect } from '../../testing/fixtures.ts';
import { planTokens } from '../../tokens/ops.ts';
import type { ReplicaFile, Shape, Uuid, WritePlan } from '../../types.ts';
import {
  planAnnotateComponent,
  planCreateComponent,
  planDuplicateComponent,
  planInstantiate,
  planOverride,
  planSwap,
  planUpdateMain,
} from '../index.ts';
import type { Objects, Rec } from '../model.ts';
import { sweepStale, trackFiles } from './cleanup.ts';
import { componentKnownDiffs } from './known.ts';
import { PenpotOracle } from './oracle.ts';
import { compareComponents, compareTrees, IdMap } from './twins.ts';

const CONF = conformanceEnv();
const enabled = CONF.enabled;
const devBuild = enabled && (await frontendInfo(CONF.baseUrl)).devBuild;

const { failGoneKnownDiffs, unknownDiffs } = componentKnownDiffs('components-sync');

const id = () => randomUUID() as Uuid;
const u = (x: string) => `P.uuid('${x}')`;
const LIB = `P.ns('app.main.data.workspace.libraries')`;
const WS = `P.ns('app.main.data.workspace')`;
const SH = `P.ns('app.main.data.workspace.shapes')`;

const LIGHT = '#ffffff';
const DARK = '#111111';
const INK_LIGHT = '#222222';
const INK_DARK = '#eeeeee';

function label(o: Rec): Shape {
  const leaf = {
    text: String(o['text'] ?? 'Label'),
    fontId: 'sourcesanspro',
    fontFamily: 'sourcesanspro',
    fontVariantId: 'regular',
    fontSize: '14',
    fontWeight: '400',
    fontStyle: 'normal',
    fills: [{ fillColor: INK_LIGHT, fillOpacity: 1 }],
  };
  const t: Rec = {
    ...rect(o),
    type: 'text',
    growType: 'fixed',
    appliedTokens: { fill: 'ink' },
    content: {
      type: 'root',
      children: [
        {
          type: 'paragraph-set',
          children: [{ type: 'paragraph', children: [leaf], fills: leaf.fills }],
        },
      ],
    },
  };
  for (const k of ['r1', 'r2', 'r3', 'r4', 'proportion', 'proportionLock', 'text']) delete t[k];
  return t as unknown as Shape;
}

/** Our copy keeps the active theme's ink, the editor's shows the main's stored one. */
const isStaleInk = (d: string) =>
  /^Title\.fills: null /.test(d) ||
  (/^Title\.content\..*fillColor: /.test(d) && d.endsWith(`"${INK_DARK}" ≠ "${INK_LIGHT}"`));

describe.skipIf(!enabled || !devBuild)('new component and edit ops vs the Penpot editor', () => {
  failGoneKnownDiffs();
  let client: PenpotClient;
  let store: ReplicaStore;
  let oracle: PenpotOracle;
  let F: Uuid;
  let page: Uuid;
  let files: ReturnType<typeof trackFiles> | undefined;
  const ids = new IdMap();
  /** Our side; the editor's twin of x is `ids.get(x)`. */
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
        `conformance-new-ops-${new Date().toISOString()}`,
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

  async function write<P extends WritePlan>(build: (f: ReplicaFile) => P): Promise<P> {
    const file = await store.get(F, { force: true });
    const plan = build(file);
    const res = await executeWrite({ client, store, fileId: F, plan, journal: null, lock: false });
    expect(res.status, JSON.stringify(res.warnings)).toBe('written');
    return plan;
  }

  async function editor(...events: string[]): Promise<void> {
    await oracle.open(F, page);
    for (const e of events) await oracle.emit(e);
    expect(oracle.errors).toEqual([]);
  }

  async function read(): Promise<{ file: ReplicaFile; o: Objects }> {
    const file = await client.getFile(F);
    return { file, o: file.data.pagesIndex[page]!.objects as unknown as Objects };
  }

  const comps = (f: ReplicaFile) =>
    ((f.data as unknown as Rec)['components'] ?? {}) as Record<string, Rec>;

  function same(o: Objects, ours: Uuid, theirs: Uuid, what: string): void {
    expect(unknownDiffs(compareTrees(o, ours, o, theirs, ids)), what).toEqual([]);
  }

  /** One side: Tile (board + text bound to tokens) and Chip mains, 3 Tile copies, a Row of rects. */
  async function build(): Promise<Record<string, Uuid>> {
    const tile = frame({
      id: id(),
      name: 'Tile',
      x: 0,
      y: 0,
      width: 160,
      height: 60,
      fills: [{ fillColor: LIGHT, fillOpacity: 1 }],
    });
    (tile as unknown as Rec)['appliedTokens'] = { fill: 'bg' };
    const txt = label({
      id: id(),
      name: 'Title',
      x: 10,
      y: 10,
      width: 120,
      height: 20,
      parentId: tile.id,
      frameId: tile.id,
      text: 'Plan',
    });
    const chip = frame({
      id: id(),
      name: 'Chip',
      x: 300,
      y: 0,
      width: 80,
      height: 30,
      fills: [{ fillColor: LIGHT, fillOpacity: 1 }],
    });
    (chip as unknown as Rec)['appliedTokens'] = { fill: 'bg' };
    const row = frame({ id: id(), name: 'Row', x: 0, y: 900, width: 600, height: 200 });
    const a = rect({
      id: id(),
      name: 'A',
      x: 10,
      y: 920,
      width: 50,
      height: 20,
      parentId: row.id,
      frameId: row.id,
    });
    const b = rect({
      id: id(),
      name: 'B',
      x: 120,
      y: 980,
      width: 30,
      height: 40,
      parentId: row.id,
      frameId: row.id,
    });
    const c = rect({
      id: id(),
      name: 'C',
      x: 400,
      y: 1050,
      width: 20,
      height: 20,
      parentId: row.id,
      frameId: row.id,
    });
    const f = await client.getFile(F);
    await client.updateFile({
      fileId: F,
      revn: f.revn,
      vern: f.vern,
      features: f.features,
      changes: [tile, txt, chip, row, a, b, c].map(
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
    const tc = await write((x) => planCreateComponent(x, { pageId: page, shapeIds: [tile.id] }));
    const cc = await write((x) => planCreateComponent(x, { pageId: page, shapeIds: [chip.id] }));
    const copies: Uuid[] = [];
    for (const [i, y] of [200, 300, 400].entries()) {
      const p = await write((x) =>
        planInstantiate(x, null, tc.componentId, { pageId: page, x: 0, y }),
      );
      copies[i] = p.copyId;
    }
    return {
      tile: tile.id,
      chip: chip.id,
      tileComp: tc.componentId,
      chipComp: cc.componentId,
      c1: copies[0]!,
      c2: copies[1]!,
      c3: copies[2]!,
      row: row.id,
      a: a.id,
      b: b.id,
      c: c.id,
    };
  }

  it('setup: tokens (Dark active, mains stored Light), twin mains, copies and rects', async () => {
    await write((x) =>
      planTokens(x, [
        {
          op: 'create-set',
          name: 'light',
          tokens: [
            { name: 'bg', type: 'color', value: LIGHT },
            { name: 'ink', type: 'color', value: INK_LIGHT },
          ],
        },
        {
          op: 'create-set',
          name: 'dark',
          tokens: [
            { name: 'bg', type: 'color', value: DARK },
            { name: 'ink', type: 'color', value: INK_DARK },
          ],
        },
        { op: 'create-theme', group: 'Mode', name: 'Light', sets: ['light'] },
        { op: 'create-theme', group: 'Mode', name: 'Dark', sets: ['dark'] },
        { op: 'activate-theme', theme: 'Mode/Dark' },
      ]),
    );
    const ours = await build();
    const theirs = await build();
    Object.assign(K, ours);
    const { file, o } = await read();
    for (const k of ['tile', 'chip', 'c1', 'c2', 'c3', 'row'])
      ids.pairTrees(o, ours[k]!, o, theirs[k]!);
    for (const k of ['tileComp', 'chipComp']) ids.set(ours[k]!, theirs[k]!);
    // the mains keep the Light values they were stored with (no propagation ran)
    expect((o[K['tile']!]!['fills'] as Rec[])[0]!['fillColor']).toBe(LIGHT);
    expect(compareComponents(file, K['tileComp']!, file, theirs['tileComp']!, ids)).toEqual([]);
  }, 300_000);

  it("instantiate: the new copy takes the file's token values (Dark)", async () => {
    const before = new Set(Object.keys((await read()).o));
    const p = await write((x) =>
      planInstantiate(x, null, K['tileComp']!, { pageId: page, x: 0, y: 600 }),
    );
    await editor(
      `${LIB}.instantiate_component(${u(F)}, ${u(ids.get(K['tileComp']!)!)}, P.pt(0, 600))`,
    );
    const { o } = await read();
    const theirs = Object.values(o).find(
      (s) =>
        !before.has(String(s.id)) &&
        s.id !== p.copyId &&
        s.componentRoot === true &&
        s.componentId === ids.get(K['tileComp']!),
    );
    expect(theirs, "the editor's copy").toBeTruthy();
    expect((o[p.copyId]!['fills'] as Rec[])[0]!['fillColor']).toBe(DARK);
    ids.pairTrees(o, p.copyId, o, theirs!.id as Uuid);
    same(o, p.copyId, theirs!.id as Uuid, 'instantiated copy');
    K['c4'] = p.copyId;
  }, 180_000);

  it("swap: the swapped-in copy takes the file's token values", async () => {
    await write((x) => planSwap(x, [], K['c1']!, K['chipComp']!));
    await editor(
      `${LIB}.component_swap(P.c.get(P.objects(), ${u(ids.get(K['c1']!)!)}), ${u(F)}, ${u(ids.get(K['chipComp']!)!)}, false)`,
    );
    const { o } = await read();
    expect((o[K['c1']!]!['fills'] as Rec[])[0]!['fillColor']).toBe(DARK);
    ids.pairTrees(o, K['c1']!, o, ids.get(K['c1']!) as Uuid);
    same(o, K['c1']!, ids.get(K['c1']!) as Uuid, 'swapped copy');
  }, 180_000);

  it('update-main: a copy override goes into the main; the other copies follow', async () => {
    const red = [{ fillColor: '#ff0000', fillOpacity: 1 }];
    // the same override on both twins (setup), then the op under test
    await write((x) => planOverride(x, K['c2']!, { fills: red }));
    await write((x) => planOverride(x, ids.get(K['c2']!) as Uuid, { fills: red }));
    await write((x) => planUpdateMain(x, K['c2']!));
    await editor(`${LIB}.update_component_sync(${u(ids.get(K['c2']!)!)}, ${u(F)})`);
    const { file, o } = await read();
    expect((o[K['tile']!]!['fills'] as Rec[])[0]!['fillColor']).toBe('#ff0000');
    for (const k of ['tile', 'c2', 'c3', 'c4']) {
      const diffs = compareTrees(o, K[k]!, o, ids.get(K[k]!) as Uuid, ids);
      // Deliberate difference (docs/penpot-deviations.md, "Sync: what the main
      // did not change"): 2.21 pushes only the override, then its sync writes
      // the main's stored light ink on every copy; ours stays the dark one the
      // token gives
      const stale = k !== 'tile' && isPenpot221File(file) ? diffs.filter(isStaleInk) : [];
      expect(unknownDiffs(diffs.filter((d) => !stale.includes(d))), `update-main: ${k}`).toEqual(
        [],
      );
    }
    expect(
      compareComponents(file, K['tileComp']!, file, ids.get(K['tileComp']!) as Uuid, ids),
    ).toEqual([]);
  }, 180_000);

  it('duplicate: a new component, its main a clone of the original', async () => {
    const before = new Set(Object.keys(comps((await read()).file)));
    const p = await write((x) => planDuplicateComponent(x, K['tileComp']!));
    await editor(`${LIB}.duplicate_component(${u(F)}, ${u(ids.get(K['tileComp']!)!)})`);
    const { file, o } = await read();
    const theirs = Object.values(comps(file)).find(
      (c) => !before.has(String(c['id'])) && c['id'] !== p.componentId,
    );
    expect(theirs, "the editor's duplicate").toBeTruthy();
    ids.pairTrees(o, p.mainId, o, theirs!['mainInstanceId'] as Uuid);
    ids.set(p.componentId, String(theirs!['id']));
    same(o, p.mainId, theirs!['mainInstanceId'] as Uuid, 'duplicated main');
    expect(compareComponents(file, p.componentId, file, theirs!['id'] as Uuid, ids)).toEqual([]);
  }, 180_000);

  it('annotate: set, then removed', async () => {
    const twin = ids.get(K['tileComp']!) as Uuid;
    await write((x) => planAnnotateComponent(x, K['tileComp']!, 'Use on dark surfaces'));
    await editor(`${WS}.update_component_annotation(${u(twin)}, 'Use on dark surfaces')`);
    let { file } = await read();
    expect(comps(file)[K['tileComp']!]!['annotation']).toBe('Use on dark surfaces');
    expect(compareComponents(file, K['tileComp']!, file, twin, ids)).toEqual([]);
    await write((x) => planAnnotateComponent(x, K['tileComp']!, null));
    await editor(`${WS}.update_component_annotation(${u(twin)}, null)`);
    ({ file } = await read());
    expect(comps(file)[K['tileComp']!]!['annotation']).toBeUndefined();
    expect(compareComponents(file, K['tileComp']!, file, twin, ids)).toEqual([]);
  }, 180_000);

  it('align, distribute and fixedScroll', async () => {
    const mine = [K['a']!, K['b']!, K['c']!];
    const twin = mine.map((x) => ids.get(x)!);
    const list = (xs: string[]) => `P.oset([${xs.map(u).join(', ')}])`;
    await write((x) =>
      planEdit(x, {
        pageId: page,
        ops: [
          { op: 'align', ids: mine, to: 'right' },
          { op: 'distribute', ids: mine, axis: 'vertical' },
          { op: 'align', ids: K['a']!, to: 'hcenter' },
          { op: 'set', ids: K['b']!, props: { fixedScroll: true } },
        ],
      }),
    );
    await editor(
      `${WS}.align_objects(P.kw('hright'), ${list(twin)})`,
      `${WS}.distribute_objects(P.kw('vertical'), ${list(twin)})`,
      `${WS}.align_objects(P.kw('hcenter'), ${list([twin[0]!])})`,
      `${SH}.update_shapes(P.c.vector(${u(twin[1]!)}), (s) => P.c.assoc(s, P.kw('fixed-scroll'), true))`,
    );
    const { o } = await read();
    expect(o[K['b']!]!['fixedScroll']).toBe(true);
    same(o, K['row']!, ids.get(K['row']!) as Uuid, 'aligned rects');
  }, 180_000);

  it('the file opens in the editor: valid, no errors', async () => {
    await oracle.open(F, page);
    expect(await oracle.validate()).toEqual({});
    expect(oracle.errors).toEqual([]);
  }, 120_000);
});
