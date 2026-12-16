/**
 * Shapes from old (2020-era) files keep attributes Penpot's schema no longer
 * declares (`fillColor`, `strokeStyle`, `rx` on boards, `segments`,
 * `app.main.data.workspace.selection/index`…). Penpot's shape map is open:
 * it stores them, and the editor's copies keep them. Our copies must write
 * too, and Penpot must store the attributes on the copy exactly as on the
 * source (same Transit types: uuids, keywords, point records).
 *
 * Seeds such shapes with a raw `update-file` in a file and in a shared
 * library linked to it, then duplicates (edit) and instantiates the
 * library's component through `executeWrite`, and reads the stored file.
 *
 * Skipped unless PENPOT_CONFORMANCE=1 (`pnpm test:conformance --only legacy-attrs`).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  JSON_COMPAT,
  kw,
  parse,
  stringify,
  uuid as tuuid,
  withTag,
  type Change,
} from '@penpot-tools/penpot-model';
import { PenpotClient } from '../client/client.ts';
import { loadLinkedLibraries } from '../components/libraries.ts';
import { planCreateComponent, planInstantiate } from '../components/index.ts';
import { sweepStale, trackFiles } from '../components/conformance/cleanup.ts';
import { executeWrite } from '../execute.ts';
import { planEdit } from '../ops/plan.ts';
import { frame, path, rect } from '../ops/test-helpers.ts';
import { ReplicaStore } from '../replica.ts';
import { conformanceEnv } from '../testing/conformance-env.ts';
import type { ReplicaFile, Shape, Uuid, WritePlan } from '../types.ts';
import { compareReplicas } from './compare.ts';

const CONF = conformanceEnv();
const PROJECT = CONF.projectId as Uuid;
type Rec = Record<string, unknown>;

const NS = 'app.main.data.workspace.selection/index';

/** What a 2020 file keeps on its layers after Penpot's migrations, typed as stored. */
function legacyAttrs(colorId: string, libId: string): Rec {
  return {
    rx: 0,
    ry: 0,
    fillColor: '#FFFFFF',
    fillOpacity: 1,
    fillColorRefId: tuuid(colorId),
    fillColorRefFile: tuuid(libId),
    fillColorGradient: null,
    strokeStyle: kw('none'),
    strokeAlignment: kw('center'),
    strokeWidth: 0,
    strokeColor: '#000000',
    strokeOpacity: 1,
    [NS]: 2,
  };
}
const LEGACY_KEYS = Object.keys(legacyAttrs(crypto.randomUUID(), crypto.randomUUID()));

function legacyScene(name: string, x: number, legacy: Rec): Shape[] {
  const card = frame({ name, x, y: 0, width: 200, height: 120, ...legacy });
  const bg = rect({
    name: 'Bg',
    parentId: card.id,
    frameId: card.id,
    x: x + 10,
    y: 10,
    width: 80,
    height: 40,
    ...legacy,
  });
  const tri = path({
    name: 'Tri',
    parentId: card.id,
    frameId: card.id,
    d: `M${x + 100},20L${x + 150},20L${x + 125},60Z`,
  });
  Object.assign(tri, {
    segments: [
      withTag('point', { x: x + 100, y: 20 }),
      withTag('point', { x: x + 150, y: 20 }),
      withTag('point', { x: x + 125, y: 60 }),
    ],
    strokeStyle: kw('solid'),
    rx: 0,
  });
  (card as unknown as Rec)['shapes'] = [bg.id, tri.id];
  return [card, bg, tri];
}

describe.skipIf(!CONF.enabled)('shapes with attributes from old files (real backend)', () => {
  let client: PenpotClient;
  let store: ReplicaStore;
  let files: ReturnType<typeof trackFiles> | undefined;
  let F: Uuid;
  let L: Uuid;
  let fPage: Uuid;
  let lPage: Uuid;
  let fScene: Shape[];
  let componentId: Uuid;
  let mainId: Uuid;

  /** Raw `update-file` (no local validation): how such data gets into a file. */
  async function seedRaw(fileId: Uuid, pageId: Uuid, shapes: Shape[]): Promise<void> {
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
      validate: false,
    });
    expect(r.rejected).toBeUndefined();
  }

  async function write(fileId: Uuid, build: (f: ReplicaFile) => WritePlan | Promise<WritePlan>) {
    const file = await store.get(fileId, { force: true });
    const plan = await build(file);
    const res = await executeWrite({ client, store, fileId, plan, journal: null, lock: false });
    expect(res.status, JSON.stringify({ warnings: res.warnings, rejected: res.rejected })).toBe(
      'written',
    );
    expect((res.warnings ?? []).filter((w) => /invalid|refused|rejected/.test(w))).toEqual([]);
    return { plan, res };
  }

  /** Shapes of a page as stored, keeping Transit types (keywords, uuids, records). */
  async function typedObjects(fileId: Uuid, pageId: Uuid): Promise<Record<string, Rec>> {
    const f = await client.getFile(fileId);
    const features = f.features.filter(
      (x) => x !== 'fdata/objects-map' && x !== 'fdata/pointer-map',
    );
    const res = await fetch(`${CONF.baseUrl}/api/rpc/command/get-file`, {
      method: 'POST',
      headers: {
        Authorization: `Token ${CONF.token()}`,
        'Content-Type': 'application/json',
        Accept: 'application/transit+json',
      },
      body: JSON.stringify({ id: fileId, features }),
    });
    expect(res.ok).toBe(true);
    const raw = parse(await res.text(), {
      ...JSON_COMPAT,
      keywords: 'object',
      uuids: 'object',
    }) as Rec;
    const data = raw['data'] as { pagesIndex: Record<string, { objects: Record<string, Rec> }> };
    return data.pagesIndex[pageId]!.objects;
  }

  /** The undeclared attributes of `copy`, each compared with `source`'s as Transit. */
  function sameLegacy(copy: Rec | undefined, source: Rec | undefined, keys: string[]) {
    expect(copy).toBeDefined();
    const enc = (s: Rec | undefined) =>
      Object.fromEntries(keys.map((k) => [k, k in (s ?? {}) ? stringify(s![k]) : 'absent']));
    expect(enc(copy)).toEqual(enc(source));
    for (const k of keys) expect(k in copy!, k).toBe(true);
  }

  /** Local replica vs stored file; path content compared by its numbers (Penpot reformats it). */
  async function conformant(): Promise<void> {
    const nums = (x: string) => (x.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
    const diffs = compareReplicas(await store.get(F), await client.getFile(F)).filter((line) => {
      const m = /\.content: "([^"]*)" ≠ "([^"]*)"$/.exec(line);
      return !m || JSON.stringify(nums(m[1]!)) !== JSON.stringify(nums(m[2]!));
    });
    expect(diffs).toEqual([]);
  }

  beforeAll(async () => {
    client = new PenpotClient({ baseUrl: CONF.baseUrl, token: CONF.token() });
    store = new ReplicaStore(client);
    await sweepStale(client, PROJECT);
    files = trackFiles(client);
    const stamp = new Date().toISOString();
    F = (await client.createFile(PROJECT, `conformance-legacy-${stamp}`)).id;
    files.add(F);
    L = (await client.createFile(PROJECT, `conformance-legacy-lib-${stamp}`)).id;
    files.add(L);
    fPage = (await client.getFile(F)).data.pages[0]!;
    lPage = (await client.getFile(L)).data.pages[0]!;
    const colorId = crypto.randomUUID();

    const libScene = legacyScene('Primary - Hover', 0, legacyAttrs(colorId, L));
    await seedRaw(L, lPage, libScene);
    const { plan } = await write(L, (lib) =>
      planCreateComponent(lib, { pageId: lPage, shapeIds: [libScene[0]!.id] }),
    );
    componentId = (plan as WritePlan & { componentId: Uuid }).componentId;
    mainId = (plan as WritePlan & { mainId: Uuid }).mainId;
    await client.rpc('set-file-shared', { id: L, isShared: true });
    await client.rpc('link-file-to-library', { fileId: F, libraryId: L });

    fScene = legacyScene('Coffee card', 400, legacyAttrs(colorId, L));
    await seedRaw(F, fPage, fScene);
  }, 60_000);

  afterAll(async () => {
    await files?.release();
  }, 60_000);

  it('Penpot stores them (its shape map is open)', async () => {
    const o = await typedObjects(F, fPage);
    const card = o[fScene[0]!.id]!;
    for (const k of LEGACY_KEYS) expect(k in card, k).toBe(true);
    expect(o[fScene[2]!.id]!['segments']).toHaveLength(3);
  });

  it('edit duplicate writes, and the copies keep them as stored', async () => {
    const { plan } = await write(F, (f) =>
      planEdit(f, { pageId: fPage, ops: [{ op: 'duplicate', ids: [fScene[0]!.id] }] }),
    );
    const o = await typedObjects(F, fPage);
    const copyId = plan.rootIds[0]!;
    expect(copyId).not.toBe(fScene[0]!.id);
    const copy = o[copyId]!;
    sameLegacy(copy, o[fScene[0]!.id], LEGACY_KEYS);
    const [copyBg, copyTri] = copy['shapes'] as unknown as Array<{ toString(): string }>;
    sameLegacy(o[String(copyBg)], o[fScene[1]!.id], LEGACY_KEYS);
    sameLegacy(o[String(copyTri)], o[fScene[2]!.id], ['segments', 'strokeStyle', 'rx']);
    // our replica after the write is what Penpot stored
    await conformant();
  });

  it('instantiate from the linked library writes, and the copy keeps them as the main', async () => {
    const libs = await loadLinkedLibraries(client, F);
    expect(libs.map((l) => l.id)).toContain(L);
    const { plan } = await write(F, (f) =>
      planInstantiate(f, libs.find((l) => l.id === L)!, componentId, {
        pageId: fPage,
        x: 0,
        y: 400,
      }),
    );
    const o = await typedObjects(F, fPage);
    const main = await typedObjects(L, lPage);
    const copyId = (plan as WritePlan & { copyId: Uuid }).copyId;
    const copy = o[copyId]!;
    expect(String(copy['shapeRef'])).toBe(mainId);
    sameLegacy(copy, main[mainId], LEGACY_KEYS);
    const [copyBg, copyTri] = copy['shapes'] as unknown as Array<{ toString(): string }>;
    const [mainBg, mainTri] = main[mainId]!['shapes'] as unknown as Array<{ toString(): string }>;
    sameLegacy(o[String(copyBg)], main[String(mainBg)], LEGACY_KEYS);
    sameLegacy(o[String(copyTri)], main[String(mainTri)], ['segments', 'strokeStyle', 'rx']);
    await conformant();
  });
});
