/**
 * Live checks against the Penpot editor for two component details
 * (imported by components-sync.conformance.test.ts):
 *
 *   - where a new copy goes in a flex parent: our default ("visually last")
 *     and `index: 0` ("visually first") must equal the index the editor
 *     itself computes for an item dropped at the end / start of the flow
 *     (`get-drop-index`, what drawing or dropping uses), for row, column and
 *     their reverses;
 *   - combine-as-variants naming: without a name, the editor's rule
 *     (`Component` when the mains share no path); with one, the editor's
 *     combine + rename of the set.
 */
import { randomUUID } from 'node:crypto';
import type { Change } from '@penpot-tools/penpot-model';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PenpotClient } from '../../client/index.ts';
import { executeWrite } from '../../execute.ts';
import { ReplicaStore } from '../../replica.ts';
import { conformanceEnv, frontendInfo, resolveTeamId } from '../../testing/conformance-env.ts';
import { frame, rect } from '../../testing/fixtures.ts';
import type { ReplicaFile, Shape, Uuid, WritePlan } from '../../types.ts';
import { planCombineAsVariants, planCreateComponent, planInstantiate } from '../index.ts';
import type { Objects, Rec } from '../model.ts';
import { sweepStale, trackFiles } from './cleanup.ts';
import { PenpotOracle } from './oracle.ts';
import { compareComponents, compareTrees, IdMap } from './twins.ts';

const CONF = conformanceEnv();
const enabled = CONF.enabled;
const devBuild = enabled && (await frontendInfo(CONF.baseUrl)).devBuild;
const id = () => randomUUID() as Uuid;
const u = (x: string) => `P.uuid('${x}')`;

describe.skipIf(!enabled || !devBuild)(
  'component placement and naming vs the Penpot editor',
  () => {
    let client: PenpotClient;
    let store: ReplicaStore;
    let oracle: PenpotOracle;
    let files: ReturnType<typeof trackFiles> | undefined;
    let F: Uuid;
    let page: Uuid;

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

    async function seed(shapes: Shape[]): Promise<void> {
      const f = await client.getFile(F);
      const changes = shapes.map(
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
    }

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

    it('a copy goes where the editor drops a new item: end of the flow by default, start with index 0', async () => {
      const dirs = ['row', 'column', 'row-reverse', 'column-reverse'];
      const boards = dirs.map((dir, i) => {
        const y = 1000 + i * 400;
        const b = frame({
          id: id(),
          name: dir,
          x: 0,
          y,
          width: 400,
          height: 300,
          layout: 'flex',
          layoutFlexDir: dir,
          layoutGap: { rowGap: 10, columnGap: 10 },
          layoutGapType: 'multiple',
          layoutPadding: { p1: 10, p2: 10, p3: 10, p4: 10 },
          layoutPaddingType: 'simple',
          layoutWrapType: 'nowrap',
          layoutAlignItems: 'start',
          layoutJustifyContent: 'start',
          layoutAlignContent: 'stretch',
        });
        const kids = ['A', 'B'].map((name) =>
          rect({ id: id(), name, x: 0, y, width: 50, height: 50, parentId: b.id, frameId: b.id }),
        );
        return { b, kids, y, dir };
      });
      const chip = frame({ id: id(), name: 'Chip', x: 600, y: 1000, width: 40, height: 20 });
      await seed([...boards.flatMap((x) => [x.b, ...x.kids]), chip]);
      const comp = (
        (await write((f) =>
          planCreateComponent(f, { pageId: page, shapeIds: [chip.id] }),
        )) as WritePlan & { componentId: Uuid }
      ).componentId;
      await oracle.open(F, page);
      for (const { b } of boards) {
        await oracle.emit(
          `P.ns('app.main.data.workspace.shape_layout').update_layout_positions(P.map({ ids: P.c.vector(${u(b.id)}) }))`,
        );
      }
      await oracle.waitIdle(1000);
      const file = await store.get(F, { force: true });
      for (const { b, y, dir } of boards) {
        const row = dir.startsWith('row');
        const end = row ? [385, y + 35] : [35, y + 285];
        const start = row ? [12, y + 35] : [35, y + 12];
        const drop = (pt: number[]) =>
          oracle.eval<number>(
            `return P.ns('app.common.geom.shapes.flex_layout').get_drop_index(${u(b.id)}, P.objects(), P.pt(${pt[0]}, ${pt[1]}));`,
          );
        const ours = (opts: { index?: number }) => {
          const p = planInstantiate(file, null, comp, {
            pageId: page,
            parentId: b.id,
            x: 0,
            y,
            ...opts,
          });
          const add = p.changes[0] as unknown as Rec;
          return (
            add['index'] ??
            ((file.data.pagesIndex[page]!.objects as unknown as Objects)[b.id]!['shapes'] as Uuid[])
              .length
          );
        };
        expect(ours({}), `${dir}: end of the flow`).toBe(await drop(end));
        expect(ours({ index: 0 }), `${dir}: start of the flow`).toBe(await drop(start));
      }
      expect(oracle.errors).toEqual([]);
    }, 180_000);

    it('combine names: no common path → "Component"; a given name = combine + rename', async () => {
      const ids = new IdMap();
      const side = async (dy: number) => {
        const a = frame({ id: id(), name: 'Primary', x: 0, y: 3000 + dy, width: 100, height: 40 });
        const b = frame({
          id: id(),
          name: 'Secondary',
          x: 150,
          y: 3000 + dy,
          width: 120,
          height: 40,
        });
        await seed([a, b]);
        await write((f) => planCreateComponent(f, { pageId: page, shapeIds: [a.id] }));
        await write((f) => planCreateComponent(f, { pageId: page, shapeIds: [b.id] }));
        return { a: a.id, b: b.id };
      };
      const plain = await side(0);
      const plainTwin = await side(0);
      const named = await side(200);
      const namedTwin = await side(200);
      const ourPlain = (await write((f) =>
        planCombineAsVariants(f, { pageId: page, mainIds: [plain.a, plain.b] }),
      )) as WritePlan & { variantId: Uuid };
      const ourNamed = (await write((f) =>
        planCombineAsVariants(f, {
          pageId: page,
          mainIds: [named.a, named.b],
          name: 'Forms / Button',
        }),
      )) as WritePlan & { variantId: Uuid };
      const VAR = `P.ns('app.main.data.workspace.variants')`;
      await oracle.open(F, page);
      await oracle.emit(
        `${VAR}.combine_as_variants(P.c.vector(${u(plainTwin.a)}, ${u(plainTwin.b)}), P.map({ trigger: 'test' }))`,
      );
      await oracle.waitIdle(1500);
      await oracle.emit(
        `${VAR}.combine_as_variants(P.c.vector(${u(namedTwin.a)}, ${u(namedTwin.b)}), P.map({ trigger: 'test' }))`,
      );
      await oracle.waitIdle(1500);
      let o = (await client.getFile(F)).data.pagesIndex[page]!.objects as unknown as Objects;
      const theirNamed = o[namedTwin.a]!.parentId as Uuid;
      await oracle.open(F, page);
      await oracle.emit(`${VAR}.rename_variant(${u(theirNamed)}, 'Forms / Button')`);
      await oracle.waitIdle(1000);
      const f = await client.getFile(F);
      o = f.data.pagesIndex[page]!.objects as unknown as Objects;
      expect(o[ourPlain.variantId]!['name']).toBe('Component');
      expect(o[ourNamed.variantId]!['name']).toBe('Forms / Button');
      const comps = Object.values((f.data as unknown as Rec)['components'] as Record<string, Rec>);
      for (const [ours, theirs] of [
        [plain, plainTwin],
        [named, namedTwin],
      ] as const) {
        ids.pairTrees(o, o[ours.a]!.parentId as Uuid, o, o[theirs.a]!.parentId as Uuid);
        for (const k of ['a', 'b'] as const) {
          const c1 = comps.find((c) => c['mainInstanceId'] === ours[k])!;
          const c2 = comps.find((c) => c['mainInstanceId'] === theirs[k])!;
          ids.set(String(c1['id']), String(c2['id']));
          expect(compareComponents(f, c1['id'] as Uuid, f, c2['id'] as Uuid, ids)).toEqual([]);
        }
        expect(
          compareTrees(o, o[ours.a]!.parentId as Uuid, o, o[theirs.a]!.parentId as Uuid, ids),
        ).toEqual([]);
      }
      expect(oracle.errors).toEqual([]);
    }, 180_000);
  },
);
