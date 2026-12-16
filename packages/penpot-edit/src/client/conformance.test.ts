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
import { ROOT_ID, type Change } from '@penpot-tools/penpot-model';
import type { Uuid } from '@penpot-tools/converter/types';
import { PenpotClient, type CreatedFile } from './client.ts';
import { PenpotApiError } from './errors.ts';
import { METHODS_ROUTE, RPC_ROUTE } from './routes.ts';

const CONF = conformanceEnv();
const enabled = CONF.enabled;
const BASE = CONF.baseUrl;
const PROJECT = CONF.projectId as Uuid;

function readToken(): string {
  return CONF.token();
}

const ident = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

function rect(
  id: Uuid,
  name: string,
  x: number,
  y: number,
  w: number,
  h: number,
  parentId: Uuid = ROOT_ID,
) {
  return {
    id,
    type: 'rect',
    name,
    x,
    y,
    width: w,
    height: h,
    rotation: 0,
    selrect: { x, y, width: w, height: h, x1: x, y1: y, x2: x + w, y2: y + h },
    points: [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ],
    transform: ident,
    transformInverse: ident,
    parentId,
    frameId: ROOT_ID,
    fills: [{ fillColor: '#3366FF', fillOpacity: 1 }],
    strokes: [],
    r1: 8,
    r2: 8,
    r3: 8,
    r4: 8,
  };
}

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

  beforeAll(async () => {
    client = new PenpotClient({
      baseUrl: BASE,
      token: readToken(),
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
      Authorization: `Token ${readToken()}`,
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
        obj: rect(rectId, 'Conformance rect', 40, 60, 120, 80),
      },
    ] as unknown as Change[];
    const r = await client.updateFile({ fileId: file.id, revn: 0, vern: 0, features: [], changes });
    expect(r).toMatchObject({ previousRevn: 0, revn: 1, saved: true, lagged: [], repaired: false });
    expect(r.allLagged).toHaveLength(1);
    expect(r.allLagged[0]).toMatchObject({ revn: 1, sessionId: r.sessionId, fileId: file.id });

    const f = await client.getFile(file.id);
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

  it('accepts a stale revn and returns what others saved as lagged', async () => {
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
    // The add-obj saved by the first session (revn 1) comes back as lagged.
    expect(r.lagged).toHaveLength(1);
    expect(r.lagged[0]!.revn).toBe(1);
    expect(r.lagged[0]!.changes[0]).toMatchObject({ type: 'add-obj', id: rectId });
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

  it('saves the valid prefix of commits and reports the rest as rejected', async (ctx) => {
    const good = [
      {
        type: 'mod-obj',
        id: rectId,
        pageId,
        operations: [{ type: 'set', attr: 'name', val: 'Renamed' }],
      },
    ] as Change[];
    // Penpot's own debug marker (flag `debug-save-faults`): a no-op change
    // that makes the commit fail validation. Referential errors are not a
    // reliable trigger: without the `file-validation` flag (devenv default)
    // Penpot stores dangling parents/frames/pages without complaint.
    const bad = [
      {
        type: 'set-plugin-data',
        objectType: 'file',
        namespace: 'penpot-debug',
        key: 'save-fault:validation',
        value: null,
      },
    ] as unknown as Change[];
    const r = await client.updateFile({
      fileId: file.id,
      revn: 2,
      vern: 0,
      features: [],
      changes: [],
      commits: [{ changes: good, commitId: randomUUID() as Uuid }, { changes: bad }],
    });
    if (!r.rejected) {
      // Instance without `debug-save-faults`: everything was saved.
      expect(r.acceptedCommitIds).toHaveLength(2);
      ctx.skip();
    }
    expect(r.saved).toBe(true);
    expect(r.acceptedCommitIds).toHaveLength(1);
    expect(r.rejected!.commitIds).toHaveLength(1);
    expect(r.rejected!.failedCommitId).toBe(r.rejected!.commitIds[0]);
    expect(r.rejected!.error).toMatchObject({ type: 'validation', code: 'debug-fault' });
    expect(r.revn).toBe(3);
    const f = await client.getFile(file.id);
    expect(f.revn).toBe(3);
    expect(f.data.pagesIndex[pageId]!.objects[rectId]!.name).toBe('Renamed');
  });

  it('saves nothing when the first commit is rejected', async (ctx) => {
    const bad = [
      {
        type: 'set-plugin-data',
        objectType: 'file',
        namespace: 'penpot-debug',
        key: 'save-fault:validation',
        value: null,
      },
    ] as unknown as Change[];
    const good = [
      { type: 'mod-obj', id: rectId, pageId, operations: [{ type: 'set', attr: 'r3', val: 1 }] },
    ] as Change[];
    const before = await client.getRevision(file.id);
    const r = await client.updateFile({
      fileId: file.id,
      revn: before.revn,
      vern: 0,
      features: [],
      changes: [],
      commits: [{ changes: bad }, { changes: good }],
    });
    if (!r.rejected) ctx.skip();
    expect(r).toMatchObject({ saved: false, revn: before.revn, acceptedCommitIds: [] });
    expect(r.rejected!.commitIds).toHaveLength(2);
    expect(await client.getRevision(file.id)).toEqual(before);
  });

  it('keeps the valid prefix of commits on every backend (emulated before 2.20)', async () => {
    // A change every backend refuses while applying it: over the JSON wire a
    // record-typed attr is "invalid shape". Penpot ≥ 2.20 bisects and
    // answers `rejected`; older ones fail the request and the client
    // re-sends the commits one by one.
    const rename = (name: string) =>
      [
        {
          type: 'mod-obj',
          id: rectId,
          pageId,
          operations: [{ type: 'set', attr: 'name', val: name }],
        },
      ] as Change[];
    const invalid = [
      {
        type: 'mod-obj',
        id: rectId,
        pageId,
        operations: [
          {
            type: 'set',
            attr: 'selrect',
            val: { x: 1, y: 1, width: 2, height: 2, x1: 1, y1: 1, x2: 3, y2: 3 },
          },
        ],
      },
    ] as Change[];
    const before = await client.getRevision(file.id);
    const r = await client.updateFile({
      fileId: file.id,
      revn: before.revn,
      vern: 0,
      features: [],
      changes: [],
      wire: 'json',
      validate: false,
      commits: [
        { changes: rename('Prefix 1') },
        { changes: rename('Prefix 2') },
        { changes: invalid },
        { changes: rename('Never') },
      ],
    });
    expect(r.saved).toBe(true);
    expect(r.acceptedCommitIds).toHaveLength(2);
    expect(r.rejected?.commitIds).toHaveLength(2);
    // `assertion` on ≥ 2.20, `server-error` (HTTP 500) on 2.19.
    expect(r.rejected?.error.type).toMatch(/^[a-z-]+$/);
    expect(r.emulatedCommits ?? false).toBe(!(await client.supportsPartialSaves()));
    const f = await client.getFile(file.id);
    expect(f.data.pagesIndex[pageId]!.objects[rectId]!.name).toBe('Prefix 2');
    expect(f.revn).toBe(r.revn);
    expect(f.revn).toBeGreaterThan(before.revn);
  });

  it('round-trips token sets, tokens and themes with their ids', async () => {
    const setId = randomUUID() as Uuid;
    const tokenId = randomUUID() as Uuid;
    const themeId = randomUUID() as Uuid;
    const { revn } = await client.getRevision(file.id);
    await client.updateFile({
      fileId: file.id,
      revn,
      vern: 0,
      features: [],
      changes: [
        {
          type: 'set-token-set',
          id: setId,
          attrs: { id: setId, name: 'Brand/Light', description: '' },
        },
        {
          type: 'set-token',
          setId,
          tokenId,
          attrs: {
            id: tokenId,
            name: 'color.primary',
            type: 'color',
            value: '#ff3366',
            description: 'main',
          },
        },
        {
          type: 'set-token-theme',
          id: themeId,
          attrs: { id: themeId, name: 'Light', group: 'Mode', sets: ['Brand/Light'] },
        },
        { type: 'set-tokens-status', themeIds: [themeId], setIds: [setId] },
      ] as Change[],
    });
    const f = await client.getFile(file.id, { dtcg: true });
    expect(f.tokens?.sets).toEqual([
      {
        id: setId,
        name: 'Brand/Light',
        description: '',
        tokens: [
          {
            id: tokenId,
            name: 'color.primary',
            type: 'color',
            value: '#ff3366',
            description: 'main',
          },
        ],
      },
    ]);
    expect(f.tokens?.themes.find((t) => t.name === 'Light')).toMatchObject({
      id: themeId,
      group: 'Mode',
      sets: ['Brand/Light'],
    });
    const data = f.data as unknown as Record<string, any>;
    expect(data['tokensStatus']).toEqual({ activeThemeIds: [themeId], activeSetIds: [setId] });
    expect(data['tokensLib']['$metadata']['activeThemes']).toEqual(['Mode/Light']);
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
    const page = await client.getPage(file.id, pageId, { objectId: rectId });
    expect(Object.keys(page.objects)).toContain(rectId);
  });
});
