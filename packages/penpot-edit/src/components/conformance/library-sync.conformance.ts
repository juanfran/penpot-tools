/**
 * Live conformance of the library sync (`planLibrarySync` + `executeWrite`)
 * against the Penpot editor's own `sync-file` (what its "library updated,
 * update?" notice runs). Imported by
 * components-sync.conformance.test.ts.
 *
 * Twins in two files: a shared library L (colours, a typography, Button /
 * Icon / Card / Tag variant mains) and two consumer files built identically
 * by our planners (plain and overridden copies, a nested copy, a swapped
 * nested copy, a variant copy, a local main nesting a library copy with its
 * own copy, layers using L's colours / typography). L is edited once; one
 * consumer is synced by us, the other by the editor, and every layer is
 * compared attribute by attribute. Then the editor, opened on our consumer,
 * must find nothing left to sync, and its sync date must have moved. Last,
 * update-main of a library's main from a consumer (two writes) against the
 * editor's "Update main component" on the twin copy.
 */
import { randomUUID } from 'node:crypto';
import type { Change } from '@penpot-tools/penpot-model';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isPenpot221File, PenpotClient } from '../../client/index.ts';
import { executeWrite } from '../../execute.ts';
import { planLibrary } from '../../library/index.ts';
import { ReplicaStore } from '../../replica.ts';
import { conformanceEnv, frontendInfo, resolveTeamId } from '../../testing/conformance-env.ts';
import { barePlan, frame, rect } from '../../testing/fixtures.ts';
import type { ReplicaFile, Shape, Uuid, WritePlan } from '../../types.ts';
import {
  composePlans,
  fileLibraries,
  linkLibrary,
  markLibrarySynced,
  planCombineAsVariants,
  planCreateComponent,
  planInstantiate,
  planLibrarySync,
  planOverride,
  planSwap,
  planUpdateLibraryMain,
  setFileShared,
  type LibrarySyncPlan,
  planDeleteComponent,
} from '../index.ts';
import type { Objects, Rec } from '../model.ts';
import { sweepStale, trackFiles } from './cleanup.ts';
import { EditorSaveRefused, PenpotOracle } from './oracle.ts';
import { compareTrees, IdMap } from './twins.ts';

const CONF = conformanceEnv();
const enabled = CONF.enabled;
const devBuild = enabled && (await frontendInfo(CONF.baseUrl)).devBuild;

const id = () => randomUUID() as Uuid;
const LIBS = `P.ns('app.main.data.workspace.libraries')`;

const raw = (changes: unknown[]): WritePlan => barePlan(changes as Change[]);

const addObjs = (pageId: Uuid, shapes: Shape[]) =>
  raw(
    shapes.map((s) => ({
      type: 'add-obj',
      pageId,
      id: s.id,
      obj: s,
      parentId: s.parentId,
      frameId: s.frameId,
    })),
  );

function textShape(o: Rec, leaf: Rec): Shape {
  const t: Rec = {
    ...rect(o),
    type: 'text',
    growType: 'fixed',
    content: {
      type: 'root',
      children: [
        {
          type: 'paragraph-set',
          children: [
            { type: 'paragraph', ...leaf, children: [{ text: String(o['text']), ...leaf }] },
          ],
        },
      ],
    },
  };
  for (const k of ['r1', 'r2', 'r3', 'r4', 'proportion', 'proportionLock', 'text']) delete t[k];
  return t as unknown as Shape;
}

describe.skipIf(!enabled || !devBuild)('library sync vs the Penpot editor', () => {
  let client: PenpotClient;
  let store: ReplicaStore;
  let oracle: PenpotOracle;
  let files: ReturnType<typeof trackFiles> | undefined;
  let L: Uuid;
  let lp: Uuid;
  /** The instance stores files in the 2.21 format. */
  let v221 = false;
  /** Our consumer and the editor's. */
  const C: { ours: Uuid; theirs: Uuid } = { ours: '' as Uuid, theirs: '' as Uuid };
  const page: { ours: Uuid; theirs: Uuid } = { ours: '' as Uuid, theirs: '' as Uuid };
  /** Library ids. */
  const K: Record<string, Uuid> = {};
  /** Roots per consumer. */
  const roots: { ours: Record<string, Uuid>; theirs: Record<string, Uuid> } = {
    ours: {},
    theirs: {},
  };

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
    const stamp = () => `conformance-components-lib-${new Date().toISOString()}`;
    L = (await client.createFile(CONF.projectId as Uuid, stamp())).id;
    files.add(L);
    C.ours = (await client.createFile(CONF.projectId as Uuid, stamp())).id;
    files.add(C.ours);
    C.theirs = (await client.createFile(CONF.projectId as Uuid, stamp())).id;
    files.add(C.theirs);
    const lib = await client.getFile(L);
    v221 = isPenpot221File(lib);
    lp = lib.data.pages[0]!;
    page.ours = (await client.getFile(C.ours)).data.pages[0]!;
    page.theirs = (await client.getFile(C.theirs)).data.pages[0]!;
    await setFileShared(client, L);
    await linkLibrary(client, C.ours, L);
    await linkLibrary(client, C.theirs, L);
    await oracle.start();
  }, 120_000);

  afterAll(async () => {
    await oracle?.stop();
    await files?.release();
  }, 60_000);

  async function write(fileId: Uuid, build: (f: ReplicaFile) => WritePlan): Promise<WritePlan> {
    const file = await store.get(fileId, { force: true });
    const res = await executeWrite({
      client,
      store,
      fileId,
      plan: build(file),
      journal: null,
      lock: false,
    });
    expect(res.status, JSON.stringify(res.warnings)).toBe('written');
    return res.plan;
  }

  async function objs(fileId: Uuid, pageId: Uuid): Promise<Objects> {
    return (await client.getFile(fileId)).data.pagesIndex[pageId]!.objects as unknown as Objects;
  }

  async function libFile(): Promise<ReplicaFile> {
    return store.get(L, { force: true });
  }

  /** The same consumer content in `fileId`. */
  async function consumer(fileId: Uuid, pageId: Uuid): Promise<Record<string, Uuid>> {
    const lib = await libFile();
    const inst = async (comp: Uuid, x: number, y: number, parentId?: Uuid) =>
      (
        (await write(fileId, (f) =>
          planInstantiate(f, lib, comp, { pageId, x, y, ...(parentId ? { parentId } : {}) }),
        )) as WritePlan & { copyId: Uuid }
      ).copyId;
    const b1 = await inst(K['button']!, 0, 0);
    const b2 = await inst(K['button']!, 200, 0);
    const c1 = await inst(K['card']!, 0, 200);
    const c2 = await inst(K['card']!, 400, 200);
    const tag = await inst(K['tagOn']!, 800, 0);
    const o = await objs(fileId, pageId);
    const kid = (x: Uuid, i: number) => (o[x]!['shapes'] as Uuid[])[i]!;
    await write(fileId, (f) => planOverride(f, kid(b2, 0), { r1: 8 }));
    await write(fileId, (f) => planOverride(f, kid(b2, 1), { text: 'Buy' }));
    await write(fileId, (f) => planSwap(f, [lib], kid(c2, 0), K['icon']!, { libraryFileId: L }));
    const loose = rect({
      id: id(),
      name: 'Loose',
      x: 0,
      y: 600,
      width: 60,
      height: 60,
      fills: [
        { fillColor: '#33aa33', fillOpacity: 1, fillColorRefId: K['accent'], fillColorRefFile: L },
      ],
      strokes: [
        {
          strokeColor: '#3366ff',
          strokeOpacity: 1,
          strokeWidth: 2,
          strokeStyle: 'solid',
          strokeAlignment: 'inner',
          strokeColorRefId: K['primary'],
          strokeColorRefFile: L,
        },
      ],
    });
    const note = textShape(
      { id: id(), name: 'Note', x: 100, y: 600, width: 200, height: 24, text: 'Hello' },
      { ...K_LEAF, typographyRefId: K['body'], typographyRefFile: L },
    );
    const row = frame({ id: id(), name: 'Row', x: 800, y: 200, width: 300, height: 100 });
    await write(fileId, () => addObjs(pageId, [loose, note, row]));
    await inst(K['button']!, 810, 210, row.id);
    await write(fileId, (f) => planCreateComponent(f, { pageId, shapeIds: [row.id] }));
    const f = await client.getFile(fileId);
    const rc = Object.values((f.data as unknown as Rec)['components'] as Record<string, Rec>).find(
      (c) => c['mainInstanceId'] === row.id,
    )!;
    const r1 = (
      (await write(fileId, (x) =>
        planInstantiate(x, null, rc['id'] as Uuid, { pageId, x: 800, y: 400 }),
      )) as WritePlan & { copyId: Uuid }
    ).copyId;
    return { b1, b2, c1, c2, tag, loose: loose.id, note: note.id, row: row.id, r1 };
  }

  const K_LEAF = {
    fontId: 'sourcesanspro',
    fontFamily: 'sourcesanspro',
    fontVariantId: 'regular',
    fontSize: '14',
    fontWeight: '400',
    fontStyle: 'normal',
    lineHeight: '1.2',
    letterSpacing: '0',
    textTransform: 'none',
    fills: [{ fillColor: '#000000', fillOpacity: 1 }],
  };

  /** Pair our consumer's layers with the editor's twin (by position) and compare them all. */
  async function compareConsumers(): Promise<string[]> {
    const a = await objs(C.ours, page.ours);
    const b = await objs(C.theirs, page.theirs);
    const ids = new IdMap();
    for (const k of Object.keys(roots.ours)) ids.pairTrees(a, roots.ours[k]!, b, roots.theirs[k]!);
    ids.set(page.ours, page.theirs);
    const fa = await client.getFile(C.ours);
    const fb = await client.getFile(C.theirs);
    const rowA = Object.values((fa.data as unknown as Rec)['components'] as Record<string, Rec>);
    const rowB = Object.values((fb.data as unknown as Rec)['components'] as Record<string, Rec>);
    if (rowA[0] && rowB[0]) ids.set(String(rowA[0]['id']), String(rowB[0]['id']));
    ids.set(C.ours, C.theirs);
    const out: string[] = [];
    for (const k of Object.keys(roots.ours))
      out.push(
        ...compareTrees(a, roots.ours[k]!, b, roots.theirs[k]!, ids).map((d) => `${k}: ${d}`),
      );
    return out;
  }

  /**
   * Deliberate difference (docs/penpot-deviations.md): Penpot's typography
   * pass merges the typography record's `modifiedAt` into every text node
   * and writes it without `ignoreTouched`, on the content it read before
   * the component pass: each copy text in a library typography ends with
   * `content-group` touched (an override nobody made: later text changes
   * of its main no longer reach it). Ours keeps it untouched. Only that
   * line is accepted; anything else must match.
   */
  function withoutTypographyTouch(diffs: string[]): string[] {
    return diffs.filter(
      (d) => !/^\w+: Label\.touched: null ≠ \["content-group"(,"text-content-\w+")*\]$/.test(d),
    );
  }

  /**
   * `sameStore`: the library as the store has it after our own write to it
   * (not refetched by the test), as an MCP session that just edited it.
   */
  async function syncOurs(
    opts: { sameStore?: boolean } = {},
  ): Promise<WritePlan & Pick<LibrarySyncPlan, 'librarySync'>> {
    const file = await store.get(C.ours, { force: true });
    const lib = opts.sameStore ? await store.get(L) : await libFile();
    const plan = planLibrarySync(file, [lib]);
    const res = await executeWrite({
      client,
      store,
      fileId: C.ours,
      plan,
      journal: null,
      lock: false,
    });
    expect(['written', 'noop']).toContain(res.status);
    await markLibrarySynced(client, C.ours, L);
    return { ...res.plan, librarySync: plan.librarySync };
  }

  async function syncTheirs(): Promise<void> {
    await oracle.open(C.theirs, page.theirs);
    const saves = oracle.saves.length;
    // the editor marks the library synced last, 3 s after the sync
    await oracle.emitUntilCalled(
      `${LIBS}.sync_file(P.uuid('${C.theirs}'), P.uuid('${L}'))`,
      'update-file-library-sync-status',
    );
    expect(oracle.errors).toEqual([]);
    expect(oracle.saves.length, 'the editor saved something').toBeGreaterThan(saves);
  }

  /**
   * The editor, opened on our consumer: its "library updated" notice has
   * nothing to offer for L (`assets-need-sync`), and its own sync would
   * change nothing either: strict, text content included (the typography's
   * `modified-at` its merge writes into the nodes too: a stale one makes it
   * rewrite every copy text without `ignore-touched`, as overrides). Position
   * data is derived. One gap is Penpot's own: its component pass would give
   * copy texts their main's nodes, which lack the server's stamp (written
   * with `ignore-touched`: no override); accepted only for that key.
   */
  async function editorHasNothingToSync(): Promise<void> {
    await oracle.open(C.ours, page.ours);
    const res = await oracle.eval<{ notice: number; pending: unknown[] }>(`
      const st = P.state();
      const H = P.ns('app.main.data.helpers');
      const libs = H.lookup_libraries(st);
      const file = H.lookup_file(st, P.uuid('${C.ours}'));
      const lib = P.c.get(P.c.get(st, P.kw('files')), P.uuid('${L}'));
      const need = ${LIBS}.assets_need_sync(lib, P.c.get(file, P.kw('data')), P.c.get(file, P.kw('ignore-sync-until')));
      const cll = P.ns('app.common.logic.libraries');
      const pcb = P.ns('app.common.files.changes_builder');
      const ch = cll.generate_sync_file_changes(pcb.empty_changes(), null, null, P.uuid('${C.ours}'), null, P.uuid('${L}'), libs, P.uuid('${C.ours}'));
      const canon = (v) => {
        if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
        if (v && typeof v === 'object')
          return '{' + Object.keys(v).sort().map((k) => k + ':' + canon(v[k])).join(',') + '}';
        return JSON.stringify(v);
      };
      // where the editor's value differs from ours: 'path: theirs ≠ ours'
      const diff = (a, b, at) => {
        if (canon(a) === canon(b)) return [];
        if (a && b && typeof a === 'object' && typeof b === 'object')
          return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => diff(a[k], b[k], at + '/' + k)).slice(0, 8);
        return [at + ': ' + JSON.stringify(a) + ' ≠ ' + JSON.stringify(b)];
      };
      const pending = [];
      for (const c of P.toJs(P.c.get(ch, P.kw('redo-changes')))) {
        if (c.type === 'reg-objects') continue;
        const sid = c.id ? String(c.id) : null;
        const cur = sid ? P.shape(sid) : null;
        const ops = (c.operations || []).filter((op) => {
          if (op.attr === 'position-data') return false;
          const d = diff(op.val, cur && cur[op.attr], '');
          return !(op['ignore-touched'] && op.attr === 'content' && d.every((x) => x.includes('/modified-at: undefined ≠ ')));
        });
        if (c.type !== 'mod-obj' || ops.length)
          pending.push({ type: c.type, id: sid, name: cur && cur.name, ops: ops.map((o) => ({ attr: o.attr, ignoreTouched: !!o['ignore-touched'], diff: diff(o.val, cur && cur[o.attr], '') })) });
      }
      return { notice: P.c.count(need), pending };`);
    expect(JSON.stringify(res.pending).slice(0, 4000)).toBe('[]');
    expect(res.notice).toBe(0);
    expect(await oracle.validate()).toEqual({});
    expect(oracle.errors).toEqual([]);
  }

  it('setup: library and twin consumers', async () => {
    await write(L, (f) =>
      planLibrary(f, [
        { op: 'add-color', name: 'Primary', color: '#3366ff' },
        { op: 'add-color', name: 'Accent', color: '#33aa33' },
        { op: 'add-color', name: 'Brand', color: '#aa00aa' },
        { op: 'add-typography', name: 'Body', fontFamily: 'Source Sans Pro', fontSize: 14 },
      ]),
    );
    const lf = await libFile();
    const colors = Object.values((lf.data as unknown as Rec)['colors'] as Record<string, Rec>);
    K['primary'] = colors.find((c) => c['name'] === 'Primary')!['id'] as Uuid;
    K['accent'] = colors.find((c) => c['name'] === 'Accent')!['id'] as Uuid;
    K['brand'] = colors.find((c) => c['name'] === 'Brand')!['id'] as Uuid;
    const typo = Object.values(
      (lf.data as unknown as Rec)['typographies'] as Record<string, Rec>,
    )[0]!;
    K['body'] = typo['id'] as Uuid;
    const leaf: Rec = { typographyRefId: K['body'], typographyRefFile: L };
    for (const k of [
      'fontId',
      'fontFamily',
      'fontVariantId',
      'fontSize',
      'fontWeight',
      'fontStyle',
      'lineHeight',
      'letterSpacing',
      'textTransform',
    ])
      if (typo[k] !== undefined) leaf[k] = typo[k];
    leaf['fills'] = [{ fillColor: '#000000', fillOpacity: 1 }];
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
      fills: [
        {
          fillColor: '#3366ff',
          fillOpacity: 1,
          fillColorRefId: K['primary'],
          fillColorRefFile: L,
        },
      ],
    });
    const lb = textShape(
      {
        id: id(),
        name: 'Label',
        x: 10,
        y: 10,
        width: 80,
        height: 20,
        parentId: btn.id,
        frameId: btn.id,
        text: 'Click',
      },
      leaf,
    );
    const dot = rect({
      id: id(),
      name: 'Dot',
      x: 100,
      y: 5,
      width: 10,
      height: 10,
      parentId: btn.id,
      frameId: btn.id,
    });
    const icon = frame({ id: id(), name: 'Icon', x: 300, y: 0, width: 24, height: 24 });
    const glyph = rect({
      id: id(),
      name: 'Glyph',
      x: 304,
      y: 4,
      width: 16,
      height: 16,
      parentId: icon.id,
      frameId: icon.id,
    });
    const card = frame({ id: id(), name: 'Card', x: 0, y: 200, width: 300, height: 200 });
    const on = frame({ id: id(), name: 'Tag / On', x: 600, y: 0, width: 50, height: 20 });
    const off = frame({ id: id(), name: 'Tag / Off', x: 700, y: 0, width: 50, height: 20 });
    await write(L, () => addObjs(lp, [btn, bg, lb, dot, icon, glyph, card, on, off]));
    K['btn'] = btn.id;
    K['bg'] = bg.id;
    K['lb'] = lb.id;
    K['dot'] = dot.id;
    K['tagOnMain'] = on.id;
    const create = async (shapeId: Uuid) =>
      (
        (await write(L, (f) =>
          planCreateComponent(f, { pageId: lp, shapeIds: [shapeId] }),
        )) as WritePlan & {
          componentId: Uuid;
        }
      ).componentId;
    K['button'] = await create(btn.id);
    K['icon'] = await create(icon.id);
    await write(L, (f) =>
      planInstantiate(f, null, K['button']!, { pageId: lp, parentId: card.id, x: 20, y: 220 }),
    );
    K['card'] = await create(card.id);
    K['tagOn'] = await create(on.id);
    await create(off.id);
    await write(L, (f) => planCombineAsVariants(f, { pageId: lp, mainIds: [on.id, off.id] }));
    roots.ours = await consumer(C.ours, page.ours);
    roots.theirs = await consumer(C.theirs, page.theirs);
    expect(await compareConsumers()).toEqual([]);
  }, 600_000);

  it('main edits, colour and typography changes reach both consumers alike', async () => {
    // L: Bg radius, a child added, Dot removed, Primary → red, Body → 20 px,
    // the Tag / On variant filled
    const bar = rect({
      id: id(),
      name: 'Bar',
      x: 5,
      y: 30,
      width: 20,
      height: 5,
      parentId: K['btn'],
      frameId: K['btn'],
    });
    await write(L, () =>
      raw([
        {
          type: 'mod-obj',
          pageId: lp,
          id: K['bg'],
          operations: [{ type: 'set', attr: 'r2', val: 6 }],
        },
        {
          type: 'add-obj',
          pageId: lp,
          id: bar.id,
          obj: bar,
          parentId: K['btn'],
          frameId: K['btn'],
        },
        { type: 'del-obj', pageId: lp, id: K['dot'] },
        {
          type: 'mod-obj',
          pageId: lp,
          id: K['tagOnMain'],
          operations: [
            { type: 'set', attr: 'fills', val: [{ fillColor: '#123456', fillOpacity: 1 }] },
          ],
        },
      ]),
    );
    await write(L, (f) =>
      planLibrary(f, [
        { op: 'update-color', color: 'Primary', value: '#ff0000' },
        { op: 'update-typography', typography: 'Body', fontSize: 20 },
      ]),
    );
    const plan = await syncOurs();
    expect(plan.componentSync?.copies).toBeGreaterThan(0);
    await syncTheirs();
    expect(withoutTypographyTouch(await compareConsumers())).toEqual([]);
    // the editor marked its consumer synced; so did we
    const synced = async (f: Uuid) =>
      (await fileLibraries(client, f)).find((l) => l.id === L)?.syncedAt;
    expect(Date.parse((await synced(C.ours))!)).toBeGreaterThan(Date.now() - 120_000);
    expect(Date.parse((await synced(C.theirs))!)).toBeGreaterThan(Date.now() - 120_000);
    await editorHasNothingToSync();
  }, 300_000);

  it('a typography changed through the same store syncs with its server stamp (strict)', async () => {
    await write(L, (f) =>
      planLibrary(f, [{ op: 'update-typography', typography: 'Body', fontSize: 22 }]),
    );
    const plan = await syncOurs({ sameStore: true });
    expect(plan.librarySync[0]!.typographies).toBeGreaterThan(0);
    // synced: planning again finds nothing
    const again = planLibrarySync(await store.get(C.ours, { force: true }), [await store.get(L)]);
    expect(again.changes).toEqual([]);
    await syncTheirs();
    expect(withoutTypographyTouch(await compareConsumers())).toEqual([]);
    await editorHasNothingToSync();
  }, 300_000);

  it('a colour deleted from the library is detached; a deleted component keeps its copies', async () => {
    await write(L, (f) => planLibrary(f, [{ op: 'delete-color', color: 'Accent' }]));
    await write(L, (f) => planDeleteComponent(f, K['icon']!));
    await syncOurs();
    await syncTheirs();
    expect(withoutTypographyTouch(await compareConsumers())).toEqual([]);
    const o = await objs(C.ours, page.ours);
    expect((o[roots.ours['loose']!]!['fills'] as Rec[])[0]!['fillColorRefId']).toBeUndefined();
    await editorHasNothingToSync();
  }, 300_000);
  it('a main switching library colours while the old one changes: Penpot before 2.21 gives copies the old one back (deviation)', async () => {
    await write(L, (f) =>
      planLibrary(f, [
        { op: 'apply-color', color: 'Brand', shapeIds: [K['bg']!], pageId: lp },
        { op: 'update-color', color: 'Primary', value: '#00ff00' },
      ]),
    );
    await syncOurs();
    await syncTheirs();
    const a = await objs(C.ours, page.ours);
    const b = await objs(C.theirs, page.theirs);
    const bg = (o: Objects, root: Uuid) => o[(o[root]!['shapes'] as Uuid[])[0]!]!;
    // ours: the main's new colour, not an override
    expect((bg(a, roots.ours['b1']!)['fills'] as Rec[])[0]!['fillColorRefId']).toBe(K['brand']);
    expect(bg(a, roots.ours['b1']!)['touched']).toBeUndefined();
    if (v221) {
      // 2.21: each pass reads what the one before wrote
      expect(withoutTypographyTouch(await compareConsumers())).toEqual([]);
      return;
    }
    // Penpot's colour pass, computed on the copy as it was before the
    // component pass, writes Primary back over it, as an override
    expect((bg(b, roots.theirs['b1']!)['fills'] as Rec[])[0]!['fillColorRefId']).toBe(K['primary']);
    expect(bg(b, roots.theirs['b1']!)['touched']).toEqual(['fill-group']);
  }, 300_000);

  it("update-main of a library's main from a consumer: ours (two writes) = the editor's update-component", async () => {
    const mint = [{ fillColor: '#00ff88', fillOpacity: 1 }];
    const bgOf = async (f: Uuid, p: Uuid, head: Uuid) => {
      const o = await objs(f, p);
      return (o[head]!['shapes'] as Uuid[]).find((x) => o[x]!['name'] === 'Bg')!;
    };
    const dO = await bgOf(C.ours, page.ours, roots.ours['b1']!);
    const dT = await bgOf(C.theirs, page.theirs, roots.theirs['b1']!);
    // the same override on both twins
    await write(C.ours, (f) => planOverride(f, dO, { fills: mint, r1: 4 }));
    await write(C.theirs, (f) => planOverride(f, dT, { fills: mint, r1: 4 }));
    const comps = async () =>
      (await client.getFile(L)).data as unknown as { components: Record<string, Rec> };
    const cardMain = (await comps()).components[K['card']!]!['mainInstanceId'] as Uuid;
    // ours: the library's write, then the consumer's (copy cleared + that component synced)
    const app = await store.get(C.ours, { force: true });
    const p = planUpdateLibraryMain(app, await libFile(), roots.ours['b1']!);
    const libRes = await executeWrite({
      client,
      store,
      fileId: L,
      plan: p.library,
      journal: null,
      lock: false,
    });
    expect(libRes.status, JSON.stringify(libRes.warnings)).toBe('written');
    const lib1 = await libFile();
    const appRes = await executeWrite({
      client,
      store,
      fileId: C.ours,
      plan: composePlans(app, [
        () => p.consumer,
        (cur) =>
          planLibrarySync(cur, [lib1], {
            libraryIds: [L],
            assets: ['components'],
            componentIds: [K['button']!],
          }),
      ]),
      journal: null,
      lock: false,
    });
    expect(appRes.status, JSON.stringify(appRes.warnings)).toBe('written');
    const oursLib = await objs(L, lp);
    const oursApp = await objs(C.ours, page.ours);
    // undone, the library first: it is as it was for the editor
    await write(L, () => raw(libRes.plan.inverse));
    await write(C.ours, () => raw(appRes.plan.inverse));
    expect(((await objs(L, lp))[K['bg']!]!['fills'] as Rec[])[0]!['fillColor']).not.toBe('#00ff88');
    const revn0 = (await client.getFile(L)).revn;
    // theirs: the editor's "Update main component" on the twin copy
    await oracle.open(C.theirs, page.theirs);
    const saves0 = oracle.saves.length;
    await oracle.emitUntilCalled(
      `${LIBS}.update_component_sync(P.uuid('${roots.theirs['b1']}'), P.uuid('${L}'))`,
      v221 ? null : 'update-file-library-sync-status',
    );
    expect(oracle.errors).toEqual([]);
    expect(oracle.saves.length, 'the editor saved something').toBeGreaterThan(saves0);
    // the editor commits the library's part on its own persist: wait for it
    await expect
      .poll(async () => (await client.getFile(L)).revn, { timeout: 20_000, interval: 500 })
      .toBeGreaterThan(revn0);
    const theirsLib = await objs(L, lp);
    const theirsApp = await objs(C.theirs, page.theirs);
    expect((theirsLib[K['bg']!]!['fills'] as Rec[])[0]!['fillColor']).toBe('#00ff88');
    // the library: the main and the library's own copy of it (in Card's main)
    const mainIds = new IdMap();
    mainIds.pairTrees(oursLib, K['btn']!, theirsLib, K['btn']!);
    expect(compareTrees(oursLib, K['btn']!, theirsLib, K['btn']!, mainIds), 'library main').toEqual(
      [],
    );
    // The library's own copy of that main (in Card's main) follows it in our
    // write, as in Penpot from 2.21; before, Penpot's update-component from a
    // consumer left it as it was, also once the library is opened (a
    // deliberate difference, docs/penpot-deviations.md)
    const ownCopyBg = (o: Objects) => {
      const btnCopy = (o[cardMain]!['shapes'] as Uuid[]).find(
        (x) => o[x]!['componentId'] === K['button'],
      )!;
      return o[(o[btnCopy]!['shapes'] as Uuid[]).find((x) => o[x]!['name'] === 'Bg')!]!;
    };
    expect((ownCopyBg(oursLib)['fills'] as Rec[])[0]!['fillColor']).toBe('#00ff88');
    expect(ownCopyBg(oursLib)['r1']).toBe(4);
    await oracle.open(L, lp);
    await oracle.waitIdle(4500);
    const opened = await objs(L, lp);
    const theirsFollows = (ownCopyBg(opened)['fills'] as Rec[])[0]!['fillColor'] === '#00ff88';
    expect(theirsFollows).toBe(v221);
    expect(ownCopyBg(opened)['r1'] ?? 0).toBe(v221 ? 4 : 0);
    // the consumer copy
    const ids = new IdMap();
    ids.pairTrees(oursApp, roots.ours['b1']!, theirsApp, roots.theirs['b1']!);
    ids.set(page.ours, page.theirs);
    ids.set(C.ours, C.theirs);
    expect(
      withoutTypographyTouch(
        compareTrees(oursApp, roots.ours['b1']!, theirsApp, roots.theirs['b1']!, ids),
      ),
    ).toEqual([]);
    // the library validates in the editor
    await oracle.open(L, lp);
    expect(await oracle.validate()).toEqual({});
    expect(oracle.errors).toEqual([]);
  }, 300_000);
  it("update-main of a consumer's Card copy with a swapped nested copy: the swap goes up into the library's main (the editor's update-component)", async () => {
    const comps = async () =>
      (await client.getFile(L)).data as unknown as { components: Record<string, Rec> };
    const cardMain = (await comps()).components[K['card']!]!['mainInstanceId'] as Uuid;
    const kidIds = (o: Objects, head: Uuid) => o[head]!['shapes'] as Uuid[];
    const before = { ours: kidIds(await objs(C.ours, page.ours), roots.ours['c2']!) };
    const app = await store.get(C.ours, { force: true });
    const p = planUpdateLibraryMain(app, await libFile(), roots.ours['c2']!);
    expect(p.library.warnings.join('\n')).toMatch(
      /added to the main of "Card".*removed from the main/s,
    );
    const libRes = await executeWrite({
      client,
      store,
      fileId: L,
      plan: p.library,
      journal: null,
      lock: false,
    });
    expect(libRes.status, JSON.stringify(libRes.warnings)).toBe('written');
    const lib1 = await libFile();
    const appRes = await executeWrite({
      client,
      store,
      fileId: C.ours,
      plan: composePlans(app, [
        () => p.consumer,
        (cur) =>
          planLibrarySync(cur, [lib1], {
            libraryIds: [L],
            assets: ['components'],
            componentIds: [K['card']!],
          }),
      ]),
      journal: null,
      lock: false,
    });
    expect(appRes.status, JSON.stringify(appRes.warnings)).toBe('written');
    const oursLib = await objs(L, lp);
    const oursApp = await objs(C.ours, page.ours);
    expect(
      kidIds(oursLib, cardMain).map((x) => oursLib[x]!['componentId'] ?? null),
      "our library's Card main",
    ).toEqual([K['icon']]);
    // the copy keeps its own layers (now pointing at the new main layers)
    expect(kidIds(oursApp, roots.ours['c2']!)).toEqual(before.ours);
    // both files are valid in the editor as we wrote them
    for (const [f, pg] of [
      [C.ours, page.ours],
      [L, lp],
    ] as const) {
      await oracle.open(f, pg);
      expect(await oracle.validate()).toEqual({});
      expect(oracle.errors).toEqual([]);
    }
    // undone, the library first (the consumer's other Card copy gets back a
    // layer that points at the main's old one: refused while the library
    // lacks it): the library is as it was for the editor
    await write(L, () => raw(libRes.plan.inverse));
    await write(C.ours, () => raw(appRes.plan.inverse));
    const revn0 = (await client.getFile(L)).revn;
    await oracle.open(C.theirs, page.theirs);
    const theirs0 = await objs(C.theirs, page.theirs);
    const theirsBefore = kidIds(theirs0, roots.theirs['c2']!);
    // The editor saves this file before the library. Where the instance
    // validates each save (2.21), the sync of the other copy points at main
    // layers the library does not have yet: refused, and the editor undoes it.
    let refused = '';
    await oracle
      .emitUntilCalled(
        `${LIBS}.update_component_sync(P.uuid('${roots.theirs['c2']}'), P.uuid('${L}'))`,
        v221 ? null : 'update-file-library-sync-status',
      )
      .catch((e: unknown) => {
        if (!(e instanceof EditorSaveRefused)) throw e;
        refused = e.message;
      });
    if (refused) {
      // it undoes the library's change with it: nothing of Penpot's to compare
      expect(refused).toMatch(/missing-slot.*ref-shape-not-found/s);
      expect((await client.getFile(L)).revn).toBe(revn0);
      expect(kidIds(await objs(C.theirs, page.theirs), roots.theirs['c1']!)).toEqual(
        kidIds(theirs0, roots.theirs['c1']!),
      );
      return;
    }
    expect(oracle.errors).toEqual([]);
    await expect
      .poll(async () => (await client.getFile(L)).revn, { timeout: 20_000, interval: 500 })
      .toBeGreaterThan(revn0);
    const theirsLib = await objs(L, lp);
    const theirsApp = await objs(C.theirs, page.theirs);
    const mainIds = new IdMap();
    mainIds.pairTrees(oursLib, cardMain, theirsLib, cardMain);
    expect(
      compareTrees(oursLib, cardMain, theirsLib, cardMain, mainIds),
      "the library's Card main",
    ).toEqual([]);
    const ids = new IdMap();
    ids.pairTrees(oursApp, roots.ours['c2']!, theirsApp, roots.theirs['c2']!);
    ids.set(page.ours, page.theirs);
    ids.set(C.ours, C.theirs);
    for (const [a, b] of mainIds.map) ids.set(a, b);
    // Deliberate difference (docs/penpot-deviations.md): Penpot before 2.21
    // sends the copy's new shape-refs with the library's changes (to a page
    // the library lacks), so its swapped copy keeps pointing at Icon's main (a
    // swap slot); ours points at the new layer of Card's main, as Penpot does
    // in one file and from 2.21 here
    const iconMain = (await comps()).components[K['icon']!]!['mainInstanceId'] as Uuid;
    const oursIcon = oursApp[kidIds(oursApp, roots.ours['c2']!)[0]!]!;
    const theirsIcon = theirsApp[kidIds(theirsApp, roots.theirs['c2']!)[0]!]!;
    expect(theirsIcon['shapeRef']).toBe(v221 ? kidIds(theirsLib, cardMain)[0] : iconMain);
    expect(oursIcon['shapeRef']).toBe(kidIds(oursLib, cardMain)[0]);
    expect(kidIds(theirsApp, roots.theirs['c2']!)).toEqual(theirsBefore);
    expect(
      withoutTypographyTouch(
        compareTrees(oursApp, roots.ours['c2']!, theirsApp, roots.theirs['c2']!, ids),
      ).filter((d) => !/^(Icon|Glyph)\.shapeRef: /.test(d)),
      'the consumer copy',
    ).toEqual([]);
    // the consumer's other copy of Card follows in both
    ids.pairTrees(oursApp, roots.ours['c1']!, theirsApp, roots.theirs['c1']!);
    expect(
      withoutTypographyTouch(
        compareTrees(oursApp, roots.ours['c1']!, theirsApp, roots.theirs['c1']!, ids),
      ),
      "the consumer's other copy",
    ).toEqual([]);
    await oracle.open(L, lp);
    expect(await oracle.validate()).toEqual({});
    expect(oracle.errors).toEqual([]);
  }, 300_000);
});
