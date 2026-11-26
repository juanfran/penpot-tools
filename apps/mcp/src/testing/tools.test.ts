/**
 * Tool-level tests: real tool handlers, in-memory MCP client, fake Penpot.
 * See `test-server.ts` for the harness.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { registerAssetTools } from '../tools/assets.ts';
import { registerApplyTokenTool } from '../tools/write/apply-token.ts';
import { registerCreateFromHtmlTool } from '../tools/write/create-from-html.ts';
import { registerCreateTokenSetTool } from '../tools/write/create-token-set.ts';
import { registerModifyShapeTool } from '../tools/write/modify-shape.ts';
import { registerUpdateSelectionFromHtmlTool } from '../tools/write/update-selection.ts';
import { registerUploadMediaTool } from '../tools/write/upload-media.ts';
import { ROOT_FRAME_ID, startFakePenpot, type FakeShape } from './fake-penpot.ts';
import { createTestServer, spawnStdioServer, type TestServer } from './test-server.ts';

const WRITE_TOOLS = [
  'apply_token',
  'create_design_from_html',
  'create_token_set',
  'modify_shape',
  'update_selection_from_html',
  'upload_media',
];

const BOX_ID = '11111111-1111-4111-8111-111111111111';
const MISSING_ID = '22222222-2222-4222-8222-222222222222';

const box: FakeShape = {
  id: BOX_ID,
  type: 'rect',
  name: 'Box',
  x: 10,
  y: 10,
  width: 100,
  height: 40,
  fills: [{ fillColor: '#000000', fillOpacity: 1 }],
};

let harness: TestServer | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

describe('create_design_from_html', () => {
  it('sends add-obj changes for every element and reports success', async () => {
    harness = await createTestServer({ tools: [registerCreateFromHtmlTool] });
    const { penpot } = harness;

    const res = await harness.callTool('create_design_from_html', {
      html: `<div data-name="Card" style="width:240px; height:120px; padding:16px; background:#fafafa; display:flex; gap:8px;">
        <div data-name="Swatch" style="width:40px; height:40px; background:#ff0066;"></div>
        <p data-name="Label" style="font-size:14px; color:#111;">Hello</p>
      </div>`,
    });

    expect(res.isError).toBe(false);
    expect(res.text).toMatch(/# Created board "Card"/);

    const updates = penpot.calls('update-file');
    expect(updates).toHaveLength(1);
    expect(updates[0]!.body).toMatchObject({ id: penpot.fileId });

    const added = penpot.changes.filter((c) => c['type'] === 'add-obj');
    const names = added.map((c) => (c['obj'] as FakeShape).name);
    expect(names).toEqual(expect.arrayContaining(['Card', 'Swatch', 'Label']));
    for (const c of added) expect(c['pageId']).toBe(penpot.pageId);

    // The board landed on the page, under the root frame.
    const page = penpot.page();
    const card = Object.values(page.objects).find((o) => o.name === 'Card')!;
    expect(card.type).toBe('frame');
    expect(page.objects[ROOT_FRAME_ID]!.shapes).toContain(card.id);
    expect(res.text).toContain(`Board id: ${card.id}`);
  });

  it('flags the write as an error when the token is an MCP token', async () => {
    harness = await createTestServer({
      tools: [registerCreateFromHtmlTool],
      penpot: { tokenKind: 'mcp' },
    });
    const res = await harness.callTool('create_design_from_html', {
      html: '<div data-name="A" style="width:10px;height:10px;background:#000"></div>',
    });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/403/);
    expect(harness.penpot.changes).toEqual([]);
  });

  it('flags the write as an error when the profile is a Viewer', async () => {
    harness = await createTestServer({
      tools: [registerCreateFromHtmlTool],
      penpot: { canEdit: false },
    });
    const res = await harness.callTool('create_design_from_html', {
      html: '<div data-name="A" style="width:10px;height:10px;background:#000"></div>',
    });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/404/);
    expect(harness.penpot.changes).toEqual([]);
  });

  it('works with the token from the viewer state file', async () => {
    harness = await createTestServer({
      tools: [registerCreateFromHtmlTool],
      tokenVia: 'state-file',
    });
    const res = await harness.callTool('create_design_from_html', {
      html: '<div data-name="A" style="width:10px;height:10px;background:#000"></div>',
    });
    expect(res.isError).toBe(false);
    expect(process.env['PENPOT_TOKEN']).toBeUndefined();
  });
});

describe('modify_shape', () => {
  it('sends one mod-obj for an existing shape', async () => {
    harness = await createTestServer({
      tools: [registerModifyShapeTool],
      penpot: { shapes: [box] },
    });
    const res = await harness.callTool('modify_shape', {
      shapeId: BOX_ID,
      ops: { name: 'Renamed box', opacity: 0.5 },
    });
    expect(res.isError).toBe(false);
    expect(harness.penpot.changes).toEqual([
      expect.objectContaining({ type: 'mod-obj', id: BOX_ID, pageId: harness.penpot.pageId }),
    ]);
    expect(harness.penpot.page().objects[BOX_ID]!.name).toBe('Renamed box');
  });

  it('returns isError for a missing shape (text op)', async () => {
    harness = await createTestServer({
      tools: [registerModifyShapeTool],
      penpot: { shapes: [box] },
    });
    const res = await harness.callTool('modify_shape', {
      shapeId: MISSING_ID,
      ops: { text: 'Hi' },
    });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/Shape not found/);
    expect(harness.penpot.calls('update-file')).toEqual([]);
  });

  // Known gap: without `text`, modify_shape never loads the page, and Penpot
  // silently ignores a mod-obj on a missing id, so the tool reports success.
  // Flip to `it` once modify_shape checks the shape exists.
  it.fails('returns isError for a missing shape (any op)', async () => {
    harness = await createTestServer({
      tools: [registerModifyShapeTool],
      penpot: { shapes: [box] },
    });
    const res = await harness.callTool('modify_shape', {
      shapeId: MISSING_ID,
      ops: { name: 'Nope' },
    });
    expect(res.isError).toBe(true);
  });

  it('returns isError when nothing is selected and no shapeId is given', async () => {
    harness = await createTestServer({ tools: [registerModifyShapeTool] });
    const res = await harness.callTool('modify_shape', { ops: { name: 'x' } });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/No shape selected/);
  });
});

describe('upload_media', () => {
  it('uploads a local image as multipart with the file id', async () => {
    harness = await createTestServer({ tools: [registerUploadMediaTool] });
    const dir = await mkdtemp(join(tmpdir(), 'upload-'));
    try {
      const png = join(dir, 'pixel.png');
      await writeFile(
        png,
        Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
          'base64',
        ),
      );
      const res = await harness.callTool('upload_media', { paths: [png] });
      expect(res.isError).toBe(false);
      const [upload] = harness.penpot.calls('upload-file-media-object');
      expect(upload!.body).toMatchObject({
        'file-id': harness.penpot.fileId,
        name: 'pixel.png',
        content: { filename: 'pixel.png', type: 'image/png' },
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('read tools', () => {
  it('list_assets reads the page through get-page', async () => {
    harness = await createTestServer({
      tools: [registerAssetTools],
      penpot: { shapes: [box] },
    });
    const res = await harness.callTool('list_assets', {});
    expect(res.isError).toBe(false);
    const [getPage] = harness.penpot.calls('get-page');
    expect(getPage!.query).toEqual({
      'file-id': harness.penpot.fileId,
      'page-id': harness.penpot.pageId,
    });
  });
});

describe('server modes (real index.ts over stdio)', () => {
  it('read-only mode exposes no write tools; read-write exposes all of them', async () => {
    const penpot = await startFakePenpot();
    const dir = await mkdtemp(join(tmpdir(), 'mode-'));
    const env = {
      PENPOT_BASE_URL: penpot.url,
      PENPOT_TOKEN: penpot.token,
      PENPOT_RANDOM_STATE_FILE: join(dir, 'state.json'),
    };
    const readOnly = await spawnStdioServer({ ...env, PENPOT_MCP_MODE: 'read-only' });
    const readWrite = await spawnStdioServer(env);
    try {
      const roTools = await readOnly.listToolNames();
      expect(roTools).toContain('get_html');
      for (const name of WRITE_TOOLS) expect(roTools).not.toContain(name);

      const rwTools = await readWrite.listToolNames();
      for (const name of WRITE_TOOLS) expect(rwTools).toContain(name);

      // Calling a write tool in read-only mode is an error, and nothing reaches Penpot.
      const res = await readOnly.callTool('modify_shape', { shapeId: BOX_ID, ops: { name: 'x' } });
      expect(res.isError).toBe(true);
      expect(penpot.calls('update-file')).toEqual([]);
    } finally {
      await readOnly.close();
      await readWrite.close();
      await penpot.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);
});

// Keep the imports of every write registrar honest: each one registers the
// tool name the mode test expects.
describe('registrars', () => {
  it('register the expected write tool names', async () => {
    harness = await createTestServer({
      tools: [
        registerApplyTokenTool,
        registerCreateFromHtmlTool,
        registerCreateTokenSetTool,
        registerModifyShapeTool,
        registerUpdateSelectionFromHtmlTool,
        registerUploadMediaTool,
      ],
    });
    expect(await harness.listToolNames()).toEqual(WRITE_TOOLS);
  });
});
