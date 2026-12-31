/**
 * Throwaway Penpot file for the render conformance test: one board with a
 * rotated rectangle and a text in a Google font. Built from hand-written
 * `add-obj` changes so the test does not depend on html-to-penpot.
 *
 * Talks to the instance over its RPC API with a personal access token; the
 * caller must delete the file with `deleteFixtureFile` afterwards.
 */
import { randomUUID } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { rawSave } from '../../../../packages/penpot-edit/src/testing/raw-save.ts';

const ROOT = '00000000-0000-0000-0000-000000000000';

/** Features sent on create/update, matching what the MCP sends. */
const FEATURES = [
  'design-tokens/v1',
  'variants/v1',
  'components/v2',
  'styles/v2',
  'fdata/objects-map',
  'fdata/path-data',
  'fdata/shape-data-type',
  'layout/grid',
  'plugins/runtime',
];

export interface FixtureFile {
  fileId: string;
  pageId: string;
  boardId: string;
  rectId: string;
  textId: string;
  /** Board geometry on the canvas. */
  board: { x: number; y: number; width: number; height: number };
  /** Unrotated rectangle (canvas coords) and its rotation in degrees. */
  rect: { x: number; y: number; width: number; height: number; rotation: number };
  text: { x: number; y: number; width: number; height: number; family: string };
  /**
   * Second top-level board, to the right of the first, for multi-object
   * renders. Carries a hard drop shadow (offset 10,10, no blur) so its
   * painted box is larger than its selrect.
   */
  side: { id: string; x: number; y: number; width: number; height: number; shadow: number };
  /** Rect inside the board filled with an uploaded magenta image (asset auth). */
  image: { id: string; x: number; y: number; width: number; height: number };
}

/** A solid-colour RGB PNG, built by hand (no image dependency). */
export function solidPng(width: number, height: number, rgb: [number, number, number]): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array(width).fill(rgb).flat())]);
  const raw = Buffer.concat(Array(height).fill(row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function uploadPng(
  baseUrl: string,
  token: string,
  fileId: string,
  png: Buffer,
): Promise<{ id: string; width: number; height: number; mtype: string }> {
  const form = new FormData();
  form.set('file-id', fileId);
  form.set('name', 'probe.png');
  form.set('is-local', 'true');
  form.set('content', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'probe.png');
  const res = await fetch(`${baseUrl}/api/rpc/command/upload-file-media-object`, {
    method: 'POST',
    headers: {
      Authorization: `Token ${token}`,
      Accept: 'application/json',
      'x-client': 'penpot-tools/dev',
    },
    body: form,
  });
  const text = await res.text();
  if (!res.ok)
    throw new Error(`upload-file-media-object failed (${res.status}): ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

async function rpc<T>(baseUrl: string, token: string, method: string, body: unknown): Promise<T> {
  const res = await fetch(`${baseUrl}/api/rpc/command/${method}`, {
    method: 'POST',
    headers: {
      Authorization: `Token ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'x-client': 'penpot-tools/dev',
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} failed (${res.status}): ${text.slice(0, 400)}`);
  return (text ? JSON.parse(text) : null) as T;
}

interface Pt {
  x: number;
  y: number;
}

function geometry(x: number, y: number, width: number, height: number, rotation = 0) {
  const rad = (rotation * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = x + width / 2;
  const cy = y + height / 2;
  const turn = (p: Pt): Pt => ({
    x: cx + (p.x - cx) * cos - (p.y - cy) * sin,
    y: cy + (p.x - cx) * sin + (p.y - cy) * cos,
  });
  const corners: Pt[] = [
    { x, y },
    { x: x + width, y },
    { x: x + width, y: y + height },
    { x, y: y + height },
  ];
  return {
    x,
    y,
    width,
    height,
    rotation,
    selrect: { x, y, width, height, x1: x, y1: y, x2: x + width, y2: y + height },
    points: corners.map(turn),
    transform: { a: cos, b: sin, c: -sin, d: cos, e: 0, f: 0 },
    transformInverse: { a: cos, b: -sin, c: sin, d: cos, e: 0, f: 0 },
  };
}

function textContent(text: string, family: string, fontId: string, size: number, color: string) {
  const style = {
    fontId,
    fontFamily: family,
    fontVariantId: 'regular',
    fontSize: String(size),
    fontWeight: '400',
    fontStyle: 'normal',
    lineHeight: '1.2',
    letterSpacing: '0',
    textDecoration: 'none',
    textTransform: 'none',
  };
  const fills = [{ fillColor: color, fillOpacity: 1 }];
  return {
    type: 'root',
    verticalAlign: 'top',
    children: [
      {
        type: 'paragraph-set',
        children: [
          {
            type: 'paragraph',
            ...style,
            textAlign: 'left',
            fills,
            children: [{ text, ...style, fills }],
          },
        ],
      },
    ],
  };
}

/**
 * Create a file in `projectId` holding:
 * - board "Render probe" 400×300 at (100, 80), white, clipping;
 * - rect "Rotated" 160×40 rotated 30°, red (#FF0000);
 * - text "Hello" in Pacifico 48px, blue (#0000FF);
 * - rect "Image" 60×40 filled with an uploaded magenta (#FF00FF) image;
 * - board "Side" 120×90 at (560, 80), green (#00AA00), hard black shadow at +10,+10.
 */
export async function createFixtureFile(
  baseUrl: string,
  token: string,
  projectId: string,
): Promise<FixtureFile> {
  const file = await rpc<{ id: string; revn: number; vern?: number; data: { pages: string[] } }>(
    baseUrl,
    token,
    'create-file',
    { name: `penpot-render-probe-${Date.now()}`, projectId, features: FEATURES },
  );
  const fileId = file.id;
  const pageId = file.data.pages[0]!;
  const boardId = randomUUID();
  const rectId = randomUUID();
  const textId = randomUUID();
  const sideId = randomUUID();
  const board = { x: 100, y: 80, width: 400, height: 300 };
  const rect = { x: 220, y: 170, width: 160, height: 40, rotation: 30 };
  const text = { x: 130, y: 280, width: 220, height: 70, family: 'Pacifico' };
  const side = { id: sideId, x: 560, y: 80, width: 120, height: 90, shadow: 10 };
  const imageId = randomUUID();
  const image = { id: imageId, x: 400, y: 100, width: 60, height: 40 };
  const media = await uploadPng(baseUrl, token, fileId, solidPng(8, 8, [255, 0, 255]));

  const base = { strokes: [], proportionLock: false };
  const changes = [
    {
      type: 'add-obj',
      id: boardId,
      pageId,
      parentId: ROOT,
      frameId: ROOT,
      obj: {
        id: boardId,
        name: 'Render probe',
        type: 'frame',
        parentId: ROOT,
        frameId: ROOT,
        ...geometry(board.x, board.y, board.width, board.height),
        fills: [{ fillColor: '#FFFFFF', fillOpacity: 1 }],
        ...base,
        shapes: [rectId, textId, imageId],
      },
    },
    {
      type: 'add-obj',
      id: rectId,
      pageId,
      parentId: boardId,
      frameId: boardId,
      obj: {
        id: rectId,
        name: 'Rotated',
        type: 'rect',
        parentId: boardId,
        frameId: boardId,
        ...geometry(rect.x, rect.y, rect.width, rect.height, rect.rotation),
        fills: [{ fillColor: '#FF0000', fillOpacity: 1 }],
        ...base,
      },
    },
    {
      type: 'add-obj',
      id: textId,
      pageId,
      parentId: boardId,
      frameId: boardId,
      obj: {
        id: textId,
        name: 'Hello',
        type: 'text',
        parentId: boardId,
        frameId: boardId,
        ...geometry(text.x, text.y, text.width, text.height),
        growType: 'fixed',
        content: textContent('Hello', text.family, 'gfont-pacifico', 48, '#0000FF'),
        fills: [],
        ...base,
      },
    },
    {
      type: 'add-obj',
      id: sideId,
      pageId,
      parentId: ROOT,
      frameId: ROOT,
      obj: {
        id: sideId,
        name: 'Side',
        type: 'frame',
        parentId: ROOT,
        frameId: ROOT,
        ...geometry(side.x, side.y, side.width, side.height),
        fills: [{ fillColor: '#00AA00', fillOpacity: 1 }],
        shadow: [
          {
            id: randomUUID(),
            style: 'drop-shadow',
            offsetX: side.shadow,
            offsetY: side.shadow,
            blur: 0,
            spread: 0,
            hidden: false,
            color: { color: '#000000', opacity: 1 },
          },
        ],
        ...base,
        shapes: [],
      },
    },
    {
      type: 'add-obj',
      id: imageId,
      pageId,
      parentId: boardId,
      frameId: boardId,
      obj: {
        id: imageId,
        name: 'Image',
        type: 'rect',
        parentId: boardId,
        frameId: boardId,
        ...geometry(image.x, image.y, image.width, image.height),
        fills: [
          {
            fillOpacity: 1,
            fillImage: {
              id: media.id,
              width: media.width,
              height: media.height,
              mtype: media.mtype,
              keepAspectRatio: false,
            },
          },
        ],
        ...base,
      },
    },
  ];
  await rawSave((method, body) => rpc<{ rejected?: unknown }>(baseUrl, token, method, body), {
    id: fileId,
    revn: file.revn,
    vern: file.vern ?? 0,
    sessionId: randomUUID(),
    features: FEATURES,
    changes,
  });
  return { fileId, pageId, boardId, rectId, textId, board, rect, text, side, image };
}

export async function deleteFixtureFile(
  baseUrl: string,
  token: string,
  fileId: string,
): Promise<void> {
  await rpc(baseUrl, token, 'delete-file', { id: fileId });
}
