/**
 * list_assets / download_asset: compact listing, the type read from the
 * bytes (a duplicated Content-Type header reads `image/png, image/png`),
 * batches, saving to disk.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { makeFile, rect, seed, uuid } from '@penpot-tools/penpot-edit/testing';
import { assetMime } from '../tools/assets.ts';
import { createTestServer, type TestServer } from './test-server.ts';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const SVG = Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>');

let h: TestServer | undefined;
let dir: string | undefined;

afterEach(async () => {
  await h?.close();
  h = undefined;
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

const A = '0b1c0de5-0000-4000-8000-00000000000a';
const B = '0b1c0de5-0000-4000-8000-00000000000b';
const C = '0b1c0de5-0000-4000-8000-00000000000c';

async function serve() {
  const file = makeFile();
  const pic = rect({ name: 'Hero photo' }) as unknown as Record<string, unknown>;
  pic['fills'] = [
    { fillOpacity: 1, fillImage: { id: A, width: 1, height: 1, mtype: 'image/png', name: 'hero' } },
  ];
  seed(file, file.pageId, [pic as never]);
  h = await createTestServer({ files: [file] });
  const bytes: Record<string, { body: Buffer; type: string | string[] }> = {
    [A]: { body: PNG, type: ['image/png', 'image/png'] },
    [B]: { body: JPEG, type: 'application/octet-stream' },
    [C]: { body: SVG, type: 'image/svg+xml' },
  };
  h.penpot.on('', (req) => {
    const id = /^\/assets\/by-file-media-id\/(.+)$/.exec(req.path)?.[1];
    const b = id ? bytes[id] : undefined;
    return b ? { status: 200, body: b.body, contentType: b.type } : undefined;
  });
  return h;
}

describe('download_asset', () => {
  it('reads the type from the bytes, whatever Content-Type says', () => {
    expect(assetMime(PNG, 'image/png, image/png')).toBe('image/png');
    expect(assetMime(JPEG, 'application/octet-stream')).toBe('image/jpeg');
    expect(assetMime(Buffer.from('?'), 'image/png, image/png')).toBe('image/png');
  });

  it('a duplicated Content-Type header still returns the image', async () => {
    await serve();
    const res = await h!.callTool('download_asset', { id: A });
    expect(res.isError, res.text).toBe(false);
    expect(res.content.find((c) => c.type === 'image')).toMatchObject({ mimeType: 'image/png' });
  });

  it('a batch saved to a folder, each as <id>.<ext>', async () => {
    await serve();
    dir = await mkdtemp(join(tmpdir(), 'penpot-assets-'));
    const res = await h!.callTool('download_asset', { ids: [A, B, C], dir });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/^download_asset: 3 of 3 saved/);
    expect(await readFile(join(dir, `${A}.png`))).toEqual(PNG);
    expect(await readFile(join(dir, `${B}.jpg`))).toEqual(JPEG);
    expect(await readFile(join(dir, `${C}.svg`), 'utf8')).toContain('<svg');
    expect(res.content.some((c) => c.type === 'image')).toBe(false);
    // an existing file is kept unless overwrite
    const again = await h!.callTool('download_asset', { id: A, dir });
    expect(again.isError).toBe(true);
    expect(again.text).toMatch(/already exists; pass overwrite:true/);
  });

  it('outputPath saves one id; several or a relative path are refused', async () => {
    await serve();
    dir = await mkdtemp(join(tmpdir(), 'penpot-assets-'));
    const one = await h!.callTool('download_asset', { id: B, outputPath: join(dir, 'photo.jpeg') });
    expect(one.isError, one.text).toBe(false);
    expect(await readFile(join(dir, 'photo.jpeg'))).toEqual(JPEG);
    // png bytes asked for as .jpg: saved as .png, and said so
    const png = await h!.callTool('download_asset', { id: A, outputPath: join(dir, 'hero.jpg') });
    expect(png.isError, png.text).toBe(false);
    expect(png.text).toContain(`${join(dir, 'hero.png')} (image/png`);
    expect(png.text).toMatch(/saved as \.png, not \.jpg: the bytes are png/);
    expect(await readFile(join(dir, 'hero.png'))).toEqual(PNG);
    await expect(readFile(join(dir, 'hero.jpg'))).rejects.toThrow();
    const two = await h!.callTool('download_asset', {
      ids: [A, B],
      outputPath: join(dir, 'x.png'),
    });
    expect(two.text).toMatch(/outputPath takes one id/);
    const rel = await h!.callTool('download_asset', { id: A, dir: 'assets' });
    expect(rel.text).toMatch(/dir must be an absolute path/);
    const missing = await h!.callTool('download_asset', { id: uuid() });
    expect(missing.isError).toBe(true);
    expect(missing.text).toMatch(/Penpot asset fetch failed \(404\)/);
  });
});

describe('list_assets', () => {
  it('one compact line per asset, no JSON', async () => {
    await serve();
    const res = await h!.callTool('list_assets');
    expect(res.isError, res.text).toBe(false);
    expect(res.text).not.toContain('```json');
    expect(res.text).toMatch(
      new RegExp(`^${A} image/png 1×1 "hero" · used by "Hero photo" [0-9a-f-]{36}$`, 'm'),
    );
  });
});

describe('list_assets kind fonts', () => {
  it("lists the fonts the file's texts use and the team's custom fonts", async () => {
    const file = makeFile();
    (file as { teamId?: string }).teamId = 'team-1';
    const t = rect({ name: 'Title' }) as unknown as Record<string, unknown>;
    t['type'] = 'text';
    t['content'] = {
      type: 'root',
      children: [
        {
          type: 'paragraph-set',
          children: [
            {
              type: 'paragraph',
              children: [
                { text: 'Hi', fontFamily: 'Inter', fontWeight: '700' },
                { text: 'Yo', fontFamily: 'Inter', fontWeight: '400' },
                { text: '!', fontFamily: 'Brand Sans', fontWeight: '400', fontStyle: 'italic' },
              ],
            },
          ],
        },
      ],
    };
    seed(file, file.pageId, [t as never]);
    h = await createTestServer({ files: [file] });
    const font = (family: string, style: string, teamId = 'team-1') => ({
      teamId,
      fontId: family,
      fontFamily: family,
      fontWeight: 400,
      fontStyle: style,
    });
    h.penpotClient.fontVariants.push(
      font('Brand Sans', 'normal'),
      font('Brand Sans', 'italic'),
      font('Other', 'normal', 'team-2'),
    );
    const res = await h.callTool('list_assets', { kind: 'fonts', fileId: file.id });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toContain('used by its texts (2): Inter (400, 700) · Brand Sans (400 italic)');
    expect(res.text).toContain('team custom fonts (1): Brand Sans (400, 400 italic)');
    expect(res.text).not.toContain('Other');
    expect(res.text).toContain('Any Google Font also works');
  });
});
