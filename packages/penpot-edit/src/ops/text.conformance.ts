/**
 * `set` on texts against the Penpot editor itself (the oracle, see
 * components/conformance/oracle.ts): twin texts in one throwaway file, one
 * changed by our planner (`executeWrite`), the other by the editor's own
 * events (the fill panel's `change-fill`, the text panel's `update-attrs`).
 * The stored content (every paragraph and run), the shape-level fills and
 * the position-data fills must agree. Imported by conformance.test.ts
 * (`pnpm test:conformance --only ops`); needs a development frontend build.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { PenpotClient } from '../client/client.ts';
import { PenpotOracle } from '../components/conformance/oracle.ts';
import { executeWrite } from '../execute.ts';
import { createFileInProject } from '../pages/pages.ts';
import { ReplicaStore } from '../replica.ts';
import { conformanceEnv, frontendInfo, resolveTeamId } from '../testing/conformance-env.ts';
import type { ReplicaFile, Shape, Uuid } from '../types.ts';
import { planEdit } from './plan.ts';
import { text } from './test-helpers.ts';

type Rec = Record<string, unknown>;

const CONF = conformanceEnv();
const devBuild = CONF.enabled && (await frontendInfo(CONF.baseUrl)).devBuild;

/** The text attributes `set` writes, per paragraph / run, in document order. */
function textNodes(s: Rec): Rec[] {
  const keys = [
    'fills',
    'fontId',
    'fontFamily',
    'fontVariantId',
    'fontSize',
    'fontWeight',
    'fontStyle',
  ];
  const out: Rec[] = [];
  const walk = (n: Rec) => {
    if (n['type'] === 'paragraph' || (n['type'] === undefined && typeof n['text'] === 'string'))
      out.push(Object.fromEntries(keys.filter((k) => n[k] !== undefined).map((k) => [k, n[k]])));
    for (const c of (n['children'] as Rec[] | undefined) ?? []) walk(c);
  };
  walk(s['content'] as Rec);
  return out;
}

describe.skipIf(!devBuild)('set on texts vs the Penpot editor (oracle)', () => {
  let client: PenpotClient;
  let store: ReplicaStore;
  let oracle: PenpotOracle;
  let fileId: Uuid;
  let pageId: Uuid;
  let ours: Shape;
  let theirs: Shape;

  beforeAll(async () => {
    client = new PenpotClient({ baseUrl: CONF.baseUrl, token: CONF.token() });
    store = new ReplicaStore(client);
    fileId = (
      await createFileInProject(
        client,
        CONF.projectId as Uuid,
        `ops-text-oracle-${new Date().toISOString()}`,
      )
    ).id;
    const file = await store.get(fileId);
    pageId = file.data.pages[0]!;
    const twin = (name: string, y: number) =>
      text({ name, text: 'Label', color: '#8a857a', x: 0, y, width: 120, height: 20 });
    ours = twin('Ours', 0);
    theirs = twin('Theirs', 100);
    const seed = [ours, theirs].map(
      (sh) =>
        ({
          type: 'add-obj',
          pageId,
          id: sh.id,
          obj: sh,
          parentId: sh.parentId,
          frameId: sh.frameId,
        }) as unknown as Change,
    );
    const res = await executeWrite({
      client,
      store,
      fileId,
      journal: null,
      lock: false,
      plan: { changes: seed, inverse: [], preconditions: [], diff: [], warnings: [], rootIds: [] },
    });
    expect(res.status).toBe('written');
    oracle = new PenpotOracle({
      baseUrl: CONF.baseUrl,
      token: CONF.token(),
      teamId: await resolveTeamId(CONF),
      timeoutMs: 40_000,
    });
    await oracle.start();
  }, 120_000);

  afterAll(async () => {
    await oracle?.stop();
    if (fileId) await client.deleteFile(fileId).catch(() => undefined);
  }, 60_000);

  async function both(props: Rec, event: string): Promise<{ a: Rec; b: Rec }> {
    const before = structuredClone(await store.get(fileId));
    const plan = planEdit(before, { pageId, ops: [{ op: 'set', ids: ours.id, props }] });
    const res = await executeWrite({ client, store, fileId, journal: null, lock: false, plan });
    expect(res.status, JSON.stringify(res.warnings)).toBe('written');
    await oracle.open(fileId, pageId);
    await oracle.emit(event);
    expect(oracle.errors).toEqual([]);
    const after: ReplicaFile = await client.getFile(fileId);
    const objs = after.data.pagesIndex[pageId]!.objects as unknown as Record<string, Rec>;
    return { a: objs[ours.id]!, b: objs[theirs.id]! };
  }

  it('fills: written into every paragraph and run, shape fills dropped (change-fill)', async () => {
    const { a, b } = await both(
      { fills: [{ fillColor: '#6f6a5f', fillOpacity: 1 }] },
      `P.ns('app.main.data.workspace.colors').change_fill(P.set([P.uuid('${theirs.id}')]), P.map({ color: '#6f6a5f', opacity: 1 }), 0)`,
    );
    expect(textNodes(a)).toEqual(textNodes(b));
    expect(textNodes(a).every((n) => (n['fills'] as Rec[])[0]!['fillColor'] === '#6f6a5f')).toBe(
      true,
    );
    expect(a['fills'] ?? null).toEqual(b['fills'] ?? null);
    const pdFills = (s: Rec) =>
      ((s['positionData'] as Rec[] | undefined) ?? []).map((e) => e['fills']);
    if (pdFills(b).length) expect(pdFills(a)).toEqual(pdFills(b));
  }, 120_000);

  it('font size and weight: written into every paragraph and run (update-attrs)', async () => {
    const { a, b } = await both(
      { fontSize: 18, fontWeight: 700 },
      `P.ns('app.main.data.workspace.texts').update_attrs(P.uuid('${theirs.id}'), P.map({ 'font-size': '18', 'font-weight': '700', 'font-variant-id': 'bold', 'font-style': 'normal' }))`,
    );
    expect(textNodes(a)).toEqual(textNodes(b));
  }, 120_000);
});
