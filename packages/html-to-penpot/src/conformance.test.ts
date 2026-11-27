/**
 * Live conformance against a real Penpot. Skipped unless
 * `PENPOT_CONFORMANCE=1`:
 *
 *   PENPOT_CONFORMANCE=1 npx vitest run src/conformance.test.ts
 *
 * Writes an original design (a settings panel: rotated badge, SVG icon,
 * multi-style text with Inter 700 italic + underline, a grid of gradient
 * cards, shadows, a per-side border, a blur) into a throwaway file next to an
 * existing shape, reads it back and checks the key attributes, renders it
 * with Penpot's own renderer, screenshots the HTML in Chromium with the same
 * fonts, and compares the two images. The images land in
 * `tmp/verify/builder/` (git-ignored). The file is deleted afterwards.
 *
 * Env: `PENPOT_BASE_URL` / `PENPOT_TOKEN` (default: the viewer's
 * `~/.config/penpot-tools/state.json`), `PENPOT_CONFORMANCE_PROJECT`.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { afterAll, describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/converter/types';
import { closeTextMeasurer } from '@penpot-tools/penpot-text';
import { validateChanges } from '@penpot-tools/penpot-model';
import { PenpotClient } from '../../penpot-edit/src/client/index.ts';
import {
  closePenpotRenderer,
  renderWithPenpot,
} from '../../../apps/mcp/src/render/penpot-render.ts';
import { htmlToChanges, PREFLIGHT_CSS, penpotFontsCss } from './index';
import { SETTINGS_PANEL_HTML } from './__fixtures__/settings-panel';

const ENABLED = process.env['PENPOT_CONFORMANCE'] === '1';
const PROJECT_ID =
  process.env['PENPOT_CONFORMANCE_PROJECT'] ?? '08e7d139-a774-812a-8009-01b8a3e029e3';
const ROOT = '00000000-0000-0000-0000-000000000000' as Uuid;
const OUT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../../tmp/verify/builder');

function credentials(): { baseUrl: string; token: string } {
  let state: { token?: string; baseUrl?: string } = {};
  try {
    state = JSON.parse(readFileSync(join(homedir(), '.config/penpot-tools/state.json'), 'utf8'));
  } catch {
    /* env only */
  }
  const token = process.env['PENPOT_TOKEN'] ?? state.token;
  const baseUrl = (process.env['PENPOT_BASE_URL'] ?? 'http://localhost:3450').replace(/\/+$/, '');
  if (!token) throw new Error('No Penpot token (PENPOT_TOKEN or the viewer state file).');
  return { baseUrl, token };
}

interface Diff {
  ratio: number;
  width: number;
  height: number;
  diffPng: Buffer;
}

/** Pixel diff of two PNGs on white (canvas in a throwaway page; our own content). */
async function pixelDiff(
  a: Buffer,
  b: Buffer,
  offset: { x: number; y: number } = { x: 0, y: 0 },
  threshold = 64,
): Promise<Diff> {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const out = await page.evaluate(
      async ([da, db, th, ox, oy]) => {
        const load = (src: string) =>
          new Promise<HTMLImageElement>((res, rej) => {
            const img = new Image();
            img.onload = () => res(img);
            img.onerror = rej;
            img.src = src;
          });
        const [ia, ib] = await Promise.all([load(da as string), load(db as string)]);
        // Compare over A's area; B is shifted by -offset (its crop origin).
        const w = ia.width;
        const h = ia.height;
        const draw = (img: HTMLImageElement, dx: number, dy: number) => {
          const c = document.createElement('canvas');
          c.width = w;
          c.height = h;
          const ctx = c.getContext('2d')!;
          ctx.fillStyle = '#fff';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, dx, dy);
          return ctx.getImageData(0, 0, w, h).data;
        };
        // Auto offset (negative ox): the board is the box of B's opaque
        // pixels (the render is transparent around it, shadows are translucent).
        let bx = ox as number;
        let by = oy as number;
        if (bx < 0) {
          const c = document.createElement('canvas');
          c.width = ib.width;
          c.height = ib.height;
          const ctx = c.getContext('2d')!;
          ctx.drawImage(ib, 0, 0);
          const d = ctx.getImageData(0, 0, ib.width, ib.height).data;
          let minX = Infinity;
          let minY = Infinity;
          for (let y = 0; y < ib.height; y++)
            for (let x = 0; x < ib.width; x++)
              if (d[(y * ib.width + x) * 4 + 3]! > 250) {
                if (x < minX) minX = x;
                if (y < minY) minY = y;
              }
          bx = Number.isFinite(minX) ? minX : 0;
          by = Number.isFinite(minY) ? minY : 0;
        }
        const pa = draw(ia, 0, 0);
        const pb = draw(ib, -bx, -by);
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d')!;
        const outImg = ctx.createImageData(w, h);
        let bad = 0;
        for (let i = 0; i < pa.length; i += 4) {
          const d = Math.max(
            Math.abs(pa[i]! - pb[i]!),
            Math.abs(pa[i + 1]! - pb[i + 1]!),
            Math.abs(pa[i + 2]! - pb[i + 2]!),
          );
          const g = (pa[i]! + pa[i + 1]! + pa[i + 2]!) / 3;
          if (d > (th as number)) {
            bad++;
            outImg.data.set([255, 0, 0, 255], i);
          } else outImg.data.set([g, g, g, 90], i);
        }
        ctx.putImageData(outImg, 0, 0);
        return { ratio: bad / (w * h), width: w, height: h, url: c.toDataURL('image/png') };
      },
      [
        `data:image/png;base64,${a.toString('base64')}`,
        `data:image/png;base64,${b.toString('base64')}`,
        threshold,
        Math.round(offset.x),
        Math.round(offset.y),
      ] as const,
    );
    return {
      ratio: out.ratio,
      width: out.width,
      height: out.height,
      diffPng: Buffer.from(out.url.split(',')[1]!, 'base64'),
    };
  } finally {
    await browser.close();
  }
}

/** A small two-colour PNG (drawn in a throwaway page). */
async function makePng(width: number, height: number): Promise<Buffer> {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const url = await page.evaluate(
      ([w, h]) => {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d')!;
        const g = ctx.createLinearGradient(0, 0, w, h);
        g.addColorStop(0, '#0ea5e9');
        g.addColorStop(1, '#f43f5e');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(w / 2, h / 2, h / 4, 0, Math.PI * 2);
        ctx.fill();
        return c.toDataURL('image/png');
      },
      [width, height] as const,
    );
    return Buffer.from(url.split(',')[1]!, 'base64');
  } finally {
    await browser.close();
  }
}

/** Chromium screenshot of the HTML with the measurement preflight and Penpot's fonts. */
async function screenshotHtml(html: string, baseUrl: string): Promise<Buffer> {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1200, height: 1400 },
      deviceScaleFactor: 1,
    });
    await page.setContent(
      `<!doctype html><html><head><meta charset="utf-8"><style>${PREFLIGHT_CSS}</style><style>${penpotFontsCss(html, baseUrl)}</style>` +
        `<style>body{background:transparent}#root{position:relative;display:inline-block}</style></head><body><div id="root">${html}</div></body></html>`,
      { waitUntil: 'load' },
    );
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    const el = page.locator('#root > *').first();
    return await el.screenshot({ omitBackground: true });
  } finally {
    await browser.close();
  }
}

describe.skipIf(!ENABLED)('html-to-penpot live conformance', () => {
  afterAll(async () => {
    await closePenpotRenderer();
    await closeTextMeasurer();
  });

  it('writes the settings panel, reads it back, and Penpot renders what Chromium renders', async () => {
    const { baseUrl, token } = credentials();
    const client = new PenpotClient({ baseUrl, token });
    const created = await client.createFile(
      PROJECT_ID as Uuid,
      `html-to-penpot conformance ${new Date().toISOString()}`,
    );
    const fileId = created.id;
    try {
      let file = await client.getFile(fileId);
      const pageId = file.data.pages[0] as Uuid;

      // An existing shape on the page: the new board must land right of it, on top.
      const blockerId = '7a1f0c11-0000-4000-8000-00000000b10c' as Uuid;
      const blocker = {
        id: blockerId,
        name: 'Existing content',
        type: 'rect',
        parentId: ROOT,
        frameId: ROOT,
        x: 0,
        y: 0,
        width: 300,
        height: 300,
        rotation: 0,
        selrect: { x: 0, y: 0, width: 300, height: 300, x1: 0, y1: 0, x2: 300, y2: 300 },
        points: [
          { x: 0, y: 0 },
          { x: 300, y: 0 },
          { x: 300, y: 300 },
          { x: 0, y: 300 },
        ],
        transform: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
        transformInverse: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
        fills: [{ fillColor: '#cbd5e1', fillOpacity: 1 }],
        strokes: [],
      };
      await client.updateFile({
        fileId,
        revn: file.revn,
        vern: file.vern,
        features: file.features,
        changes: [
          {
            type: 'add-obj',
            id: blockerId,
            pageId,
            parentId: ROOT,
            frameId: ROOT,
            obj: blocker,
          } as never,
        ],
      });
      file = await client.getFile(fileId);
      const objects = (
        file.data.pagesIndex[pageId] as unknown as { objects: Record<string, never> }
      ).objects;

      // An uploaded picture in the header: object-fit: cover → image fill
      // with keepAspectRatio. Chromium shows the same bytes from a data: URL.
      const png = await makePng(96, 48);
      const media = await client.uploadMedia(fileId, png, 'avatar.png', 'image/png');
      const avatar = `<img data-name="Avatar" src="data:image/png;base64,${png.toString('base64')}" data-penpot-media-id="${media.id}" data-penpot-media-width="96" data-penpot-media-height="48" style="width:44px; height:44px; border-radius:22px; object-fit:cover; margin-left:auto;">`;
      const html = SETTINGS_PANEL_HTML.replace(
        '<div data-name="Beta badge"',
        '<div data-name="Beta badge"',
      ).replace(/(<div data-name="Titles"[\s\S]*?<\/div>)/, `$1${avatar}`);
      const bundle = await htmlToChanges(html, {
        pageId,
        penpotBaseUrl: baseUrl,
        penpotToken: token,
        existingObjects: objects,
      });
      const validation = validateChanges(bundle.changes);
      expect(validation).toEqual({ ok: true });
      console.log(`warnings:\n${bundle.warnings.map((w) => `  - ${w}`).join('\n') || '  (none)'}`);

      await client.updateFile({
        fileId,
        revn: file.revn,
        vern: file.vern,
        features: file.features,
        changes: bundle.changes as never,
      });
      file = await client.getFile(fileId);
      const stored = (
        file.data.pagesIndex[pageId] as unknown as {
          objects: Record<string, Record<string, unknown>>;
        }
      ).objects;
      const byName = (name: string) => Object.values(stored).find((o) => o['name'] === name)!;

      // Layer order + placement: on top of the existing rect, to its right.
      const rootShapes = stored[ROOT]!['shapes'] as Uuid[];
      expect(rootShapes[rootShapes.length - 1]).toBe(bundle.rootShapeId);
      const board = stored[bundle.rootShapeId]!;
      expect(board['x']).toBeGreaterThanOrEqual(300);

      // Rotation: CSS rotate(12deg) → Penpot 12 with a matching transform.
      const badge = byName('Beta badge');
      expect(badge['rotation']).toBe(12);
      expect((badge['transform'] as { b: number }).b).toBeCloseTo(
        Math.sin((12 * Math.PI) / 180),
        6,
      );

      // Text: Inter 700 italic underline with real font ids and position-data.
      const emphasis = byName('Emphasis');
      const leaf = (
        emphasis['content'] as never as {
          children: { children: { children: Record<string, string>[] }[] }[];
        }
      ).children[0]!.children[0]!.children[0]!;
      expect(leaf).toMatchObject({
        fontId: 'gfont-inter',
        fontFamily: 'Inter',
        fontVariantId: '700italic',
        fontWeight: '700',
        fontStyle: 'italic',
        textDecoration: 'underline',
      });
      expect((emphasis['positionData'] as unknown[]).length).toBeGreaterThan(0);
      const intro = byName('Intro');
      const introLeaves = (
        intro['content'] as never as {
          children: { children: { children: Record<string, string>[] }[] }[];
        }
      ).children[0]!.children[0]!.children;
      expect(introLeaves.length).toBeGreaterThanOrEqual(5);
      expect(byName('Subtitle')['content']).toBeDefined();

      // SVG → real paths with content.
      const gear = byName('Gear icon');
      expect(gear['type']).toBe('group');
      const kids = (gear['shapes'] as Uuid[]).map((id) => stored[id]!);
      expect(kids.some((k) => k['type'] === 'path' && k['content'])).toBe(true);

      // Grid: 2 columns of 1fr, the plan card spans both.
      const cards = byName('Cards');
      expect(cards['layout']).toBe('grid');
      expect(cards['layoutGridColumns']).toEqual([
        { type: 'flex', value: 1 },
        { type: 'flex', value: 1 },
      ]);
      const toggleRow = byName('Toggle row');
      expect((toggleRow['strokes'] as Record<string, number>[])[0]).toMatchObject({
        strokeWidthBottom: 2,
        strokeWidthTop: 0,
      });

      // Picture: a rect with an image fill that covers its box.
      const avatarShape = byName('Avatar');
      expect(avatarShape['type']).toBe('rect');
      expect(
        (avatarShape['fills'] as Record<string, Record<string, unknown>>[])[0]!['fillImage'],
      ).toMatchObject({
        id: media.id,
        keepAspectRatio: true,
      });

      // Flex layer order: Penpot lays out the LAST of `shapes` first.
      const header = byName('Header');
      const headerNames = (header['shapes'] as Uuid[]).map((id) => stored[id]!['name']);
      expect(headerNames).toEqual(['Avatar', 'Titles', 'Gear icon']);

      // Visual comparison.
      mkdirSync(OUT_DIR, { recursive: true });
      const htmlPng = await screenshotHtml(html, baseUrl);
      const render = await renderWithPenpot({
        baseUrl,
        token,
        fileId,
        pageId,
        objectId: bundle.rootShapeId,
        scale: 1,
      });
      writeFileSync(join(OUT_DIR, 'settings-panel.html.png'), htmlPng);
      writeFileSync(join(OUT_DIR, 'settings-panel.penpot.png'), render.png);
      // The render covers the board plus its shadow; crop it to the board
      // (found as the box of its opaque pixels).
      const diff = await pixelDiff(htmlPng, render.png, { x: -1, y: -1 });
      writeFileSync(join(OUT_DIR, 'settings-panel.diff.png'), diff.diffPng);
      writeFileSync(
        join(OUT_DIR, 'settings-panel.json'),
        JSON.stringify(
          {
            renderer: render.renderer,
            renderWarnings: render.warnings,
            diffRatio: diff.ratio,
            size: [diff.width, diff.height],
            warnings: bundle.warnings,
          },
          null,
          2,
        ),
      );
      console.log(
        `renderer=${render.renderer} diff=${(diff.ratio * 100).toFixed(2)}% (${diff.width}×${diff.height}) → ${OUT_DIR}`,
      );
      expect(diff.ratio).toBeLessThan(0.04);
    } finally {
      await client.deleteFile(fileId).catch(() => undefined);
    }
  }, 180_000);
});
