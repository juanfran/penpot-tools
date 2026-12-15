/**
 * The converter (APPROXIMATE) preview draws what Penpot draws where it can:
 * images (Penpot wants the token for them, the preview page has none, so
 * they are fetched with it and served to the page), stacked fills in
 * Penpot's order; and its caption names what it cannot draw (an image it
 * could not fetch, a mask whose alpha Penpot uses), so a blank area is not
 * read as an empty layer.
 */
import { deflateSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { frame, group, makeFile, rect, seed, uuid } from '@penpot-tools/penpot-edit/testing';
import { decodePng, pixelAt } from './render/png.ts';
import type { EngineContext } from './runtime.ts';
import { takeShot } from './shots.ts';

const BASE = 'http://penpot.test';

/** A solid w×h PNG. */
function solidPng(w: number, h: number, [r, g, b]: [number, number, number]): Buffer {
  const crc = (buf: Buffer) => {
    let c = ~0;
    for (const byte of buf) {
      c ^= byte;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array(w).fill([r, g, b]).flat())]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.concat(Array(h).fill(row)))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const GREEN = solidPng(4, 4, [0, 200, 0]);
const image = (id: string) => ({
  fillImage: { id, width: 4, height: 4, mtype: 'image/png', keepAspectRatio: true },
  fillOpacity: 1,
});

function scene(imageId: string) {
  const file = makeFile();
  const board = frame({ name: 'Board', x: 0, y: 0, width: 400, height: 100 });
  const at = (x: number) => ({
    x,
    y: 0,
    width: 100,
    height: 100,
    parentId: board.id,
    frameId: board.id,
  });
  // image fill over a dark colour: fills[0] is the top one in Penpot
  const imgOver = rect({
    name: 'ImgOverColor',
    ...at(0),
    fills: [image(imageId), { fillColor: '#222222', fillOpacity: 1 }],
  });
  const redOver = rect({
    name: 'RedOverBlue',
    ...at(100),
    fills: [
      { fillColor: '#ee3333', fillOpacity: 1 },
      { fillColor: '#3333ee', fillOpacity: 1 },
    ],
  });
  // an image masked by an ellipse-less rect, and a mask that is an image (Penpot uses its alpha)
  const maskGroup = group({ name: 'Masked', ...at(200), maskedGroup: true });
  const mask = rect({
    name: 'MaskImg',
    ...at(200),
    parentId: maskGroup.id,
    fills: [image(imageId)],
  });
  const content = rect({
    name: 'Purple',
    ...at(200),
    parentId: maskGroup.id,
    fills: [{ fillColor: '#9900ff', fillOpacity: 1 }],
  });
  seed(file, file.pageId, [board, imgOver, redOver, maskGroup, mask, content]);
  return { file, board: board.id };
}

const ctx = {
  baseUrl: BASE,
  token: 'tok',
  store: { get: async () => undefined },
  // no `editorRenderer`: the default (wasm) renderer
  client: {},
} as unknown as EngineContext;

let assetCalls: Array<{ url: string; auth: string | null }> = [];
let assetStatus = 200;
const realFetch = globalThis.fetch;

beforeEach(() => {
  vi.stubEnv('PENPOT_BASE_URL', BASE);
  assetCalls = [];
  assetStatus = 200;
  vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (!u.startsWith(`${BASE}/assets/`)) return realFetch(url, init);
    assetCalls.push({ url: u, auth: new Headers(init?.headers).get('authorization') });
    return assetStatus === 200
      ? new Response(new Uint8Array(GREEN), {
          status: 200,
          headers: { 'content-type': 'image/png' },
        })
      : new Response('', { status: assetStatus });
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('APPROXIMATE preview', () => {
  it('draws images (fetched with the token) and stacked fills in Penpot order', async () => {
    const imageId = uuid();
    const { file, board } = scene(imageId);
    const shot = await takeShot({
      ctx,
      file,
      fileId: file.id,
      pageId: file.pageId,
      ids: [board],
      approximateOnly: 'test',
    });
    expect(shot.approximate).toBe(true);
    expect(assetCalls).toEqual([
      { url: `${BASE}/assets/by-file-media-id/${imageId}`, auth: 'Token tok' },
    ]);
    const png = decodePng(Buffer.from(shot.output.base64, 'base64'));
    expect(pixelAt(png, 50, 50).slice(0, 3)).toEqual([0, 200, 0]); // the image, not #222
    expect(pixelAt(png, 150, 50).slice(0, 3)).toEqual([0xee, 0x33, 0x33]); // the top fill
    expect(pixelAt(png, 250, 50).slice(0, 3)).toEqual([0x99, 0x00, 0xff]);
    expect(shot.caption).toContain(
      'not drawn as in Penpot: 1 mask with an image, gradient, text or translucent mask layer',
    );
    expect(shot.caption).not.toMatch(/image not drawn/);
    expect(shot.caption).toContain('a blank area is not proof a layer is empty');
  }, 30_000);

  it('names the images it could not fetch', async () => {
    assetStatus = 404;
    const { file, board } = scene(uuid());
    const shot = await takeShot({
      ctx,
      file,
      fileId: file.id,
      pageId: file.pageId,
      ids: [board],
      approximateOnly: 'test',
    });
    expect(shot.caption).toMatch(
      /1 image not drawn \(blank where Penpot shows it\): Penpot asset fetch failed \(404\)/,
    );
  }, 30_000);
});
