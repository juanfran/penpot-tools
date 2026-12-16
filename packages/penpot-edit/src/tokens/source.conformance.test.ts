/**
 * Tokens source against a real Penpot. Skipped unless PENPOT_CONFORMANCE=1
 * (`pnpm test:conformance --only tokens-source`).
 *
 * A shared library with themes Mode/Light and Mode/Dark (Light active) and a
 * Card component filled with {bg}; a consumer linked to it with its own
 * {bg}. Switching the consumer's source to the library, activating Dark
 * there, instantiating the library's Card and undoing it all must leave
 * the stored file exactly as the local applier predicts, the library
 * untouched, and the layers at the values the source gives.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getOwnTokensStatus, getTokensStatus } from '../apply/tokens.ts';
import { PenpotClient, type CreatedFile } from '../client/index.ts';
import { linkLibrary, setFileShared } from '../components/libraries.ts';
import { planCreateComponent, planInstantiate } from '../components/index.ts';
import { compareReplicas } from '../conformance/compare.ts';
import { executeUndo, executeWrite } from '../execute.ts';
import { Journal } from '../journal.ts';
import { ReplicaStore } from '../replica.ts';
import { conformanceEnv } from '../testing/conformance-env.ts';
import { rect } from '../testing/index.ts';
import type { ReplicaFile, Uuid, WritePlan } from '../types.ts';
import { planApplyToken } from './apply.ts';
import { planTokens, type TokenOp } from './ops.ts';
import { rememberTokenSource } from './source.ts';

const CONF = conformanceEnv();
const PROJECT = CONF.projectId as Uuid;

const LIGHT = '#ffffff';
const DARK = '#111111';
const OWN = '#7b2222';

type Rec = Record<string, any>;

describe.skipIf(!CONF.enabled)('tokens source conformance (real Penpot)', () => {
  let client: PenpotClient;
  let store: ReplicaStore;
  let journal: Journal;
  let lib: CreatedFile;
  let app: CreatedFile;
  let card: Uuid;
  let cardComponent: Uuid;
  const writes: string[] = [];

  const fill = (f: ReplicaFile, id: string) =>
    (f.data.pagesIndex[f.data.pages[0]!]!.objects as unknown as Record<string, Rec>)[id]![
      'fills'
    ][0].fillColor as string;

  async function write(fileId: Uuid, plan: WritePlan, label: string) {
    const res = await executeWrite({ client, store, fileId, plan, journal, lock: false, label });
    expect(res.status, `${label}: ${JSON.stringify(res.warnings ?? res.rejected ?? '')}`).toBe(
      'written',
    );
    writes.push(res.writeId!);
    // what we predicted locally is what Penpot stored
    const local = store.peek(fileId)!;
    const stored = await client.getFile(fileId);
    expect(compareReplicas(stored, local)).toEqual([]);
    return res;
  }

  const tokens = async (fileId: Uuid, ops: TokenOp | TokenOp[], linked?: boolean) => {
    const f = await store.get(fileId);
    if (linked) rememberTokenSource(f, await store.get(lib.id, { tokenSource: false }));
    return planTokens(f, ops, linked ? { linkedLibraries: [{ id: lib.id, name: lib.name }] } : {});
  };

  beforeAll(async () => {
    client = new PenpotClient({ baseUrl: CONF.baseUrl, token: CONF.token() });
    store = new ReplicaStore(client);
    journal = new Journal({ dir: mkdtempSync(join(tmpdir(), 'pt-tokens-source-')) });
    lib = await client.createFile(PROJECT, `pt-tokens-source-lib-${Date.now()}`);
    app = await client.createFile(PROJECT, `pt-tokens-source-app-${Date.now()}`);
    // library: two themes, Light active, a Card component filled with {bg}
    await write(
      lib.id,
      await tokens(lib.id, [
        { op: 'create-set', name: 'light', tokens: [{ name: 'bg', type: 'color', value: LIGHT }] },
        { op: 'create-set', name: 'dark', tokens: [{ name: 'bg', type: 'color', value: DARK }] },
        { op: 'create-theme', group: 'Mode', name: 'Light', sets: ['light'] },
        { op: 'create-theme', group: 'Mode', name: 'Dark', sets: ['dark'] },
        { op: 'activate-theme', theme: 'Mode/Light' },
      ]),
      'library tokens',
    );
    const lf = await store.get(lib.id);
    const lp = lf.data.pages[0]!;
    const shape = rect({ name: 'Card', width: 120, height: 80 });
    await write(
      lib.id,
      {
        changes: [
          {
            type: 'add-obj',
            id: shape.id,
            pageId: lp,
            frameId: shape.frameId,
            parentId: shape.parentId,
            obj: shape,
          } as never,
        ],
        inverse: [],
        preconditions: [],
        diff: [],
        warnings: [],
        rootIds: [],
      },
      'library card',
    );
    await write(
      lib.id,
      planApplyToken(await store.get(lib.id), { pageId: lp, shapeIds: [shape.id], token: 'bg' }),
      'library card token',
    );
    const created = planCreateComponent(await store.get(lib.id), {
      pageId: lp,
      shapeIds: [shape.id],
      name: 'Card',
    });
    await write(lib.id, created, 'library component');
    cardComponent = created.componentId;
    await setFileShared(client, lib.id);
    await linkLibrary(client, app.id, lib.id);
    // consumer: its own {bg} on a rectangle
    const af = await store.get(app.id);
    const ap = af.data.pages[0]!;
    const r = rect({ name: 'Panel', x: 300, width: 100, height: 100 });
    card = r.id;
    await write(
      app.id,
      {
        changes: [
          {
            type: 'add-obj',
            id: r.id,
            pageId: ap,
            frameId: r.frameId,
            parentId: r.parentId,
            obj: r,
          } as never,
        ],
        inverse: [],
        preconditions: [],
        diff: [],
        warnings: [],
        rootIds: [],
      },
      'app panel',
    );
    await write(
      app.id,
      await tokens(app.id, [
        { op: 'create-set', name: 'local', tokens: [{ name: 'bg', type: 'color', value: OWN }] },
      ]),
      'app tokens',
    );
    await write(
      app.id,
      planApplyToken(await store.get(app.id), { pageId: ap, shapeIds: [r.id], token: 'bg' }),
      'app token',
    );
  }, 120_000);

  afterAll(async () => {
    for (const f of [app, lib]) if (f) await client.deleteFile(f.id).catch(() => undefined);
  });

  it('set-source: the stored file takes the library and its status, the own status kept aside', async () => {
    const own = getTokensStatus(await store.get(app.id));
    await write(
      app.id,
      await tokens(app.id, { op: 'set-source', library: lib.name }, true),
      'set-source',
    );
    const stored = await client.getFile(app.id);
    const libStored = await client.getFile(lib.id);
    expect((stored.data as Rec)['tokensSource']).toBe(lib.id);
    expect(getTokensStatus(stored)).toEqual(getTokensStatus(libStored));
    expect(getOwnTokensStatus(stored)).toEqual(own);
    expect(fill(stored, card)).toBe(LIGHT);
  });

  it('activating Dark in the consumer changes its status and layers, not the library', async () => {
    const libRevn = (await client.getRevision(lib.id)).revn;
    await write(app.id, await tokens(app.id, { op: 'activate-theme', theme: 'Mode/Dark' }), 'dark');
    expect(fill(await client.getFile(app.id), card)).toBe(DARK);
    expect((await client.getRevision(lib.id)).revn).toBe(libRevn);
  });

  it("a library copy takes the consumer's Dark values", async () => {
    const f = await store.get(app.id);
    const libFile = await store.get(lib.id, { tokenSource: false });
    const p = planInstantiate(f, libFile, cardComponent, {
      pageId: f.data.pages[0]!,
      x: 0,
      y: 300,
    });
    await write(app.id, p, 'instantiate');
    const stored = await client.getFile(app.id);
    const objects = stored.data.pagesIndex[stored.data.pages[0]!]!.objects as unknown as Record<
      string,
      Rec
    >;
    const inCopy = Object.values(objects).filter(
      (s) => s['id'] === p.copyId || s['parentId'] === p.copyId,
    );
    const bound = inCopy.filter((s) => s['appliedTokens']?.['fill'] === 'bg');
    expect(bound.length).toBeGreaterThan(0);
    for (const s of bound) expect(s['fills'][0].fillColor).toBe(DARK);
  });

  it('editing the tokens from the consumer is refused', async () => {
    await expect(
      tokens(app.id, { op: 'update-token', name: 'bg', value: '#000000' }),
    ).rejects.toThrow(/takes its tokens from library/);
  });

  it('undo, newest first, brings back the own tokens, status and values', async () => {
    for (const id of [...writes].reverse().slice(0, 3)) {
      const res = await executeUndo({
        client,
        store,
        fileId: app.id,
        writeId: id,
        journal,
        lock: false,
      });
      expect(res.status, JSON.stringify(res.warnings)).toBe('written');
    }
    const stored = await client.getFile(app.id);
    expect((stored.data as Rec)['tokensSource']).toBeUndefined();
    expect(getOwnTokensStatus(stored)).toBeUndefined();
    expect(fill(stored, card)).toBe(OWN);
    expect(compareReplicas(stored, store.peek(app.id)!)).toEqual([]);
  });
});
