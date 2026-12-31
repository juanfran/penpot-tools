/**
 * Conformance against a real Penpot. Skipped unless PENPOT_CONFORMANCE=1.
 *
 *   PENPOT_CONFORMANCE=1 npx vitest run src/client/conformance.test.ts
 *
 * Uses PENPOT_BASE_URL (default http://localhost:3450), PENPOT_TOKEN or the
 * `token` of ~/.config/penpot-tools/state.json, and PENPOT_TEST_PROJECT_ID
 * (default: the devenv test team's Drafts). Creates one throwaway file and
 * deletes it at the end.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conformanceEnv } from '../testing/conformance-env.ts';
import { rect } from '../testing/fixtures.ts';
import { ROOT_ID, type Change } from '@penpot-tools/penpot-model';
import type { Uuid } from '@penpot-tools/converter/types';
import { PenpotClient, type CreatedFile } from './client.ts';
import { PenpotApiError } from './errors.ts';
import { isPenpot221File } from './save-command.ts';
import { METHODS_ROUTE, RPC_ROUTE } from './routes.ts';

const CONF = conformanceEnv();
const enabled = CONF.enabled;
const BASE = CONF.baseUrl;
const PROJECT = CONF.projectId as Uuid;

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

describe.skipIf(!enabled)('PenpotClient conformance (real Penpot)', () => {
  let client: PenpotClient;
  let file: CreatedFile;
  let pageId: Uuid;
  const rectId = randomUUID() as Uuid;
  const warnings: string[] = [];
  let v221 = false;

  beforeAll(async () => {
    client = new PenpotClient({
      baseUrl: BASE,
      token: CONF.token(),
      onWarning: (m) => warnings.push(m),
    });
    file = await client.createFile(PROJECT, `pt-client-conformance-${Date.now()}`);
  });

  afterAll(async () => {
    if (file) await client.deleteFile(file.id);
  });

  it('reads a fresh file', async () => {
    expect(file.revn).toBe(0);
    const f = await client.getFile(file.id);
    expect(f).toMatchObject({ id: file.id, revn: 0, vern: 0, projectId: PROJECT });
    pageId = f.data.pages[0] as Uuid;
    expect(f.data.pagesIndex[pageId]!.objects[ROOT_ID]).toMatchObject({
      type: 'frame',
      name: 'Root Frame',
    });
    expect(f.tokens).toBeNull();
    expect(warnings).toEqual([]);
  });

  it('serves a command on both routes alike (routes.ts falls back to /api/main/methods/)', async (ctx) => {
    const headers = {
      Authorization: `Token ${CONF.token()}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'x-client': 'penpot-tools/conformance',
    };
    const ask = (route: string) =>
      fetch(`${BASE}/${route}get-profile`, { method: 'POST', headers, body: '{}' });
    const methods = await ask(METHODS_ROUTE);
    if (methods.status === 404) ctx.skip(); // before 2.12
    const rpc = await ask(RPC_ROUTE);
    expect([rpc.status, methods.status]).toEqual([200, 200]);
    const [a, b] = [await rpc.json(), await methods.json()];
    expect(b).toEqual(a);
    expect((a as { id?: string }).id).not.toBe(ROOT_ID); // the token's profile, not the anonymous one
  });

  it('writes an add-obj rect over JSON and reads it back', async () => {
    const changes = [
      {
        type: 'add-obj',
        id: rectId,
        pageId,
        frameId: ROOT_ID,
        parentId: ROOT_ID,
        obj: rect({
          id: rectId,
          name: 'Conformance rect',
          x: 40,
          y: 60,
          width: 120,
          height: 80,
          fills: [{ fillColor: '#3366FF', fillOpacity: 1 }],
          r1: 8,
          r2: 8,
          r3: 8,
          r4: 8,
        }),
      },
    ] as unknown as Change[];
    const r = await client.updateFile({ fileId: file.id, revn: 0, vern: 0, features: [], changes });
    expect(r).toMatchObject({ previousRevn: 0, revn: 1, saved: true, lagged: [] });

    const f = await client.getFile(file.id);
    // Penpot ≥ 2.21 does not send the saves back
    v221 = isPenpot221File(f);
    expect(r.allLagged).toHaveLength(v221 ? 0 : 1);
    if (!v221)
      expect(r.allLagged[0]).toMatchObject({ revn: 1, sessionId: r.sessionId, fileId: file.id });
    expect(f.revn).toBe(1);
    expect(f.data.pagesIndex[pageId]!.objects[rectId]).toMatchObject({
      type: 'rect',
      name: 'Conformance rect',
      x: 40,
      y: 60,
      width: 120,
      height: 80,
      fills: [{ fillColor: '#3366FF', fillOpacity: 1 }],
      r1: 8,
    });
    expect(
      (f.data.pagesIndex[pageId]!.objects[ROOT_ID] as unknown as { shapes: string[] }).shapes,
    ).toContain(rectId);
  });

  it('learns the revision cheaply', async () => {
    expect(await client.getRevision(file.id)).toEqual({ revn: 1, vern: 0 });
    expect(await client.getFileIfChanged(file.id)).toBeNull();
  });

  it('accepts a stale revn and returns what others saved, or its revisions (≥ 2.21)', async () => {
    // A second session writes with the stale revn 0.
    const r = await client.updateFile({
      fileId: file.id,
      revn: 0,
      vern: 0,
      features: [],
      changes: [
        { type: 'mod-obj', id: rectId, pageId, operations: [{ type: 'set', attr: 'r1', val: 2 }] },
      ] as Change[],
    });
    expect(r).toMatchObject({ previousRevn: 1, revn: 2, saved: true });
    if (v221) expect(r).toMatchObject({ lagged: [], unlisted: [1, 1] });
    else {
      // The add-obj saved by the first session (revn 1) comes back as lagged.
      expect(r.lagged).toHaveLength(1);
      expect(r.lagged[0]!.revn).toBe(1);
      expect(r.lagged[0]!.changes[0]).toMatchObject({ type: 'add-obj', id: rectId });
    }
    const f = await client.getFileIfChanged(file.id);
    expect(f?.revn).toBe(2);
    expect(f?.data.pagesIndex[pageId]!.objects[rectId]!.r1).toBe(2);
  });

  it('rejects a revn newer than stored and a different vern', async () => {
    const changes = [
      { type: 'mod-obj', id: rectId, pageId, operations: [{ type: 'set', attr: 'r2', val: 1 }] },
    ] as Change[];
    const e1 = await client
      .updateFile({ fileId: file.id, revn: 50, vern: 0, features: [], changes })
      .catch((e: unknown) => e);
    expect(e1).toBeInstanceOf(PenpotApiError);
    expect(e1).toMatchObject({ status: 400, type: 'validation', code: 'revn-conflict' });
    const e2 = await client
      .updateFile({ fileId: file.id, revn: 2, vern: 7, features: [], changes })
      .catch((e: unknown) => e);
    expect(e2).toMatchObject({ status: 409, code: 'vern-conflict' });
    expect(await client.getRevision(file.id)).toEqual({ revn: 2, vern: 0 });
  });

  it('uploads media typed by its bytes', async () => {
    const m = await client.uploadMedia(file.id, PNG_1X1, 'pixel.png');
    expect(m).toMatchObject({ width: 1, height: 1, mtype: 'image/png' });
    await expect(client.uploadMedia(file.id, PNG_1X1, 'pixel.jpg', 'image/jpeg')).rejects.toThrow(
      /bytes are image\/png/,
    );
  });

  it('lists libraries, fonts and renames', async () => {
    expect(Array.isArray(await client.getFileLibraries(file.id))).toBe(true);
    expect(Array.isArray(await client.getFontVariants(file.teamId!))).toBe(true);
    const renamed = await client.renameFile(file.id, `${file.name}-renamed`);
    expect(renamed.name).toBe(`${file.name}-renamed`);
  });
});
