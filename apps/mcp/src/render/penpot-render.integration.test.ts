/**
 * Conformance test against a real Penpot instance. Skipped unless
 * `PENPOT_CONFORMANCE=1`.
 *
 *   PENPOT_CONFORMANCE=1 npx vitest run src/render/penpot-render.integration.test.ts
 *
 * Instance and token: `PENPOT_BASE_URL` / `PENPOT_TOKEN`, else the viewer's
 * state file (~/.config/penpot-tools/state.json). The throwaway file goes to
 * `PENPOT_CONFORMANCE_PROJECT` (default: the penpot-tools test Drafts
 * project) and is deleted afterwards.
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { canRenderWithPenpot } from './capabilities.ts';
import { createFixtureFile, deleteFixtureFile, type FixtureFile } from './conformance-fixture.ts';
import {
  closePenpotRenderer,
  isPenpotRenderError,
  prewarmPenpotRenderer,
  renderWithPenpot,
  type PenpotRenderer,
} from './penpot-render.ts';
import { decodePng, pixelAt, type DecodedPng } from './png.ts';

const ENABLED = process.env['PENPOT_CONFORMANCE'] === '1';
const PROJECT_ID =
  process.env['PENPOT_CONFORMANCE_PROJECT'] ?? '08e7d139-a774-812a-8009-01b8a3e029e3';

function credentials(): { baseUrl: string; token: string } {
  let state: { token?: string; baseUrl?: string } = {};
  try {
    const file =
      process.env['PENPOT_RANDOM_STATE_FILE'] ?? join(homedir(), '.config/penpot-tools/state.json');
    state = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    /* env only */
  }
  const token = process.env['PENPOT_TOKEN'] ?? state.token;
  const baseUrl = (
    process.env['PENPOT_BASE_URL'] ??
    state.baseUrl ??
    'http://localhost:3450'
  ).replace(/\/+$/, '');
  if (!token) throw new Error('No Penpot token (PENPOT_TOKEN or the viewer state file).');
  return { baseUrl, token };
}

type Rgba = [number, number, number, number];

function near(actual: Rgba, expected: Rgba, tolerance = 40): boolean {
  return actual.every((v, i) => Math.abs(v - expected[i]!) <= tolerance);
}

const RED: Rgba = [255, 0, 0, 255];
const WHITE: Rgba = [255, 255, 255, 255];
const MAGENTA: Rgba = [255, 0, 255, 255];
const GREEN: Rgba = [0, 170, 0, 255];
const BLACK: Rgba = [0, 0, 0, 255];

/** Board-relative probe points derived from the fixture geometry. */
function boardProbes(fx: FixtureFile) {
  const { rect, board, image } = fx;
  const cx = rect.x + rect.width / 2 - board.x;
  const cy = rect.y + rect.height / 2 - board.y;
  const rad = (rect.rotation * Math.PI) / 180;
  const along = rect.width / 2 - 10;
  return {
    rectCenter: [cx, cy] as const,
    // On the rotated long axis, outside the unrotated rect: red only if the
    // rotation was applied (clockwise, as Penpot draws a positive rotation).
    rotatedEnd: [cx + along * Math.cos(rad), cy + along * Math.sin(rad)] as const,
    // Inside the unrotated rect, outside the rotated one.
    unrotatedCorner: [rect.x - board.x + 4, rect.y - board.y + 3] as const,
    imageCenter: [
      image.x + image.width / 2 - board.x,
      image.y + image.height / 2 - board.y,
    ] as const,
    textBox: {
      x: fx.text.x - board.x,
      y: fx.text.y - board.y,
      width: fx.text.width,
      height: fx.text.height,
    },
  };
}

function countBlue(img: DecodedPng, box: { x: number; y: number; width: number; height: number }) {
  let n = 0;
  for (let y = box.y; y < box.y + box.height; y++) {
    for (let x = box.x; x < box.x + box.width; x++) {
      const [r, g, b, a] = pixelAt(img, x, y);
      if (b > 200 && r < 80 && g < 80 && a > 200) n++;
    }
  }
  return n;
}

describe.skipIf(!ENABLED)('renderWithPenpot against a live Penpot', () => {
  let creds: { baseUrl: string; token: string };
  let fx: FixtureFile | undefined;
  const timings: string[] = [];

  beforeAll(async () => {
    creds = credentials();
    const cap = await canRenderWithPenpot(creds.baseUrl, creds.token);
    expect(cap, JSON.stringify(cap)).toMatchObject({ ok: true });
    fx = await createFixtureFile(creds.baseUrl, creds.token, PROJECT_ID);
  }, 60_000);

  afterAll(async () => {
    await closePenpotRenderer();
    if (fx) await deleteFixtureFile(creds.baseUrl, creds.token, fx.fileId);
    if (timings.length) console.info(`[penpot-render timings]\n  ${timings.join('\n  ')}`);
  }, 60_000);

  for (const renderer of ['wasm', 'svg'] as PenpotRenderer[]) {
    it(`draws the board with ${renderer}: size, rotation, image, Google font`, async () => {
      const f = fx!;
      for (const pass of ['first', 'warm']) {
        if (pass === 'warm') await prewarmPenpotRenderer(creds.baseUrl, creds.token);
        const res = await renderWithPenpot({
          ...creds,
          fileId: f.fileId,
          pageId: f.pageId,
          objectId: f.boardId,
          renderer,
        });
        timings.push(
          `${renderer} board ${pass}: ${res.timings.totalMs} ms (warm page: ${res.timings.warm})`,
        );
        expect(res.renderer).toBe(renderer);
        expect([res.width, res.height]).toEqual([f.board.width, f.board.height]);
        expect(res.bounds).toEqual({
          x: f.board.x,
          y: f.board.y,
          width: f.board.width,
          height: f.board.height,
        });
        expect(res.warnings.filter((w) => /font|HTTP|failed/i.test(w))).toEqual([]);

        const img = decodePng(res.png);
        expect([img.width, img.height]).toEqual([f.board.width, f.board.height]);
        const p = boardProbes(f);
        expect(pixelAt(img, ...p.rectCenter)).toSatisfy((c: Rgba) => near(c, RED));
        expect(pixelAt(img, ...p.rotatedEnd)).toSatisfy((c: Rgba) => near(c, RED));
        expect(pixelAt(img, ...p.unrotatedCorner)).toSatisfy((c: Rgba) => near(c, WHITE));
        expect(pixelAt(img, ...p.imageCenter)).toSatisfy((c: Rgba) => near(c, MAGENTA));
        // "Hello" in 48px Pacifico paints a solid amount of blue ink.
        expect(countBlue(img, p.textBox)).toBeGreaterThan(800);
      }
    }, 120_000);

    it(`composes the page region with ${renderer}, shadow included`, async () => {
      const f = fx!;
      const res = await renderWithPenpot({
        ...creds,
        fileId: f.fileId,
        pageId: f.pageId,
        renderer,
      });
      timings.push(`${renderer} page: ${res.timings.totalMs} ms (warm page: ${res.timings.warm})`);
      // Penpot pads a shadowed object's export box beyond the shadow itself,
      // so check containment and probe pixels relative to the reported box.
      const b = res.bounds!;
      expect(b.x).toBeLessThanOrEqual(f.board.x);
      expect(b.y).toBeLessThanOrEqual(f.board.y);
      expect(b.x + b.width).toBeGreaterThanOrEqual(f.side.x + f.side.width + f.side.shadow);
      expect(b.y + b.height).toBeGreaterThanOrEqual(f.board.y + f.board.height);
      expect(res.objectIds).toEqual([f.boardId, f.side.id]);
      const img = decodePng(res.png);
      expect([img.width, img.height]).toEqual([Math.round(b.width), Math.round(b.height)]);
      const at = (x: number, y: number) => pixelAt(img, x - b.x, y - b.y);
      const { side, board } = f;
      expect(at(side.x + side.width / 2, side.y + side.height / 2)).toSatisfy((c: Rgba) =>
        near(c, GREEN),
      );
      // Shadow strip below-right of the side board.
      expect(at(side.x + side.width + 5, side.y + side.height + 5)).toSatisfy((c: Rgba) =>
        near(c, BLACK),
      );
      // Gap between the boards stays transparent.
      expect(at(board.x + board.width + 20, board.y + 10)[3]).toBe(0);
      // Board content lands where the board render put it.
      const p = boardProbes(f);
      expect(at(board.x + p.rotatedEnd[0], board.y + p.rotatedEnd[1])).toSatisfy((c: Rgba) =>
        near(c, RED),
      );
      expect(at(board.x + p.imageCenter[0], board.y + p.imageCenter[1])).toSatisfy((c: Rgba) =>
        near(c, MAGENTA),
      );
    }, 120_000);
  }

  it('renders at 2x and shrinks to maxSize', async () => {
    const f = fx!;
    const x2 = await renderWithPenpot({
      ...creds,
      fileId: f.fileId,
      pageId: f.pageId,
      objectId: f.boardId,
      scale: 2,
    });
    expect([x2.width, x2.height]).toEqual([f.board.width * 2, f.board.height * 2]);
    const p = boardProbes(f);
    const img2 = decodePng(x2.png);
    expect(pixelAt(img2, p.rotatedEnd[0] * 2, p.rotatedEnd[1] * 2)).toSatisfy((c: Rgba) =>
      near(c, RED),
    );

    const small = await renderWithPenpot({
      ...creds,
      fileId: f.fileId,
      pageId: f.pageId,
      objectId: f.boardId,
      maxSize: 200,
    });
    expect([small.width, small.height]).toEqual([200, 150]);
    expect(small.scale).toBeCloseTo(0.5);
    expect(small.warnings.some((w) => /maxSize/.test(w))).toBe(true);
  }, 120_000);

  it('fails with a typed error for a missing shape or a bad token', async () => {
    const f = fx!;
    const missing = await renderWithPenpot({
      ...creds,
      fileId: f.fileId,
      pageId: f.pageId,
      objectId: '00000000-0000-0000-0000-00000000beef',
    }).catch((e: unknown) => e);
    expect(isPenpotRenderError(missing) && missing.code).toBe('not-found');

    const badToken = await renderWithPenpot({
      ...creds,
      token: 'not-a-token',
      fileId: f.fileId,
      pageId: f.pageId,
      objectId: f.boardId,
    }).catch((e: unknown) => e);
    expect(isPenpotRenderError(badToken) && badToken.code).toBe('unauthorized');

    const cap = await canRenderWithPenpot(creds.baseUrl, 'not-a-token');
    expect(cap).toMatchObject({ ok: false, code: 'unauthorized' });
  }, 60_000);
});
