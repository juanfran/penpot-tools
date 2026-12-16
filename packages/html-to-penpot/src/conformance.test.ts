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
 * `~/.config/penpot-tools/state.json`), `PENPOT_TEST_PROJECT_ID`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { afterAll, describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/converter/types';
import { closeTextMeasurer } from '@penpot-tools/penpot-text';
import { validateChanges } from '@penpot-tools/penpot-model';
import { PenpotClient } from '../../penpot-edit/src/client/index.ts';
import { withLayout } from '../../penpot-edit/src/layout/index.ts';
import { conformanceEnv } from '../../penpot-edit/src/testing/conformance-env.ts';
import {
  closePenpotRenderer,
  renderWithPenpot,
} from '../../../apps/mcp/src/render/penpot-render.ts';
import { htmlToChanges, PREFLIGHT_CSS, penpotFontsCss } from './index';
import { SETTINGS_PANEL_HTML } from './__fixtures__/settings-panel';

const CONF = conformanceEnv();
const ENABLED = CONF.enabled;
const PROJECT_ID = CONF.projectId;
const ROOT = '00000000-0000-0000-0000-000000000000' as Uuid;
const OUT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../../tmp/verify/builder');

function credentials(): { baseUrl: string; token: string } {
  return { baseUrl: CONF.baseUrl, token: CONF.token() };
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

      // SVG → a board with the svg's box holding real paths with content.
      const gear = byName('Gear icon');
      expect(gear['type']).toBe('frame');
      expect(gear['fills']).toEqual([]);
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
      // The avatar's margin-left:auto → an End group filling the rest of the row.
      expect(headerNames).toEqual(['End group', 'Titles', 'Gear icon']);
      const endGroup = byName('End group');
      expect(endGroup).toMatchObject({ layoutItemHSizing: 'fill', layoutJustifyContent: 'end' });
      expect(byName('Avatar')['parentId']).toBe(endGroup['id']);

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

  it('stores padded buttons as hugging flex boards that match their labels', async () => {
    const { baseUrl, token } = credentials();
    const client = new PenpotClient({ baseUrl, token });
    const created = await client.createFile(
      PROJECT_ID as Uuid,
      `html-to-penpot buttons ${new Date().toISOString()}`,
    );
    const fileId = created.id;
    try {
      let file = await client.getFile(fileId);
      const pageId = file.data.pages[0] as Uuid;
      const html = `<div data-name="Actions" style="width:360px; display:flex; gap:12px; padding:16px; background:#0f172a; font-family:Inter">
  <div data-name="Choose plan" style="padding:10px 16px; border-radius:8px; background:#6366f1"><p data-name="Choose plan label" style="font-weight:700; font-size:14px; line-height:1.2; color:#fff">Choose plan</p></div>
  <a data-name="Details" style="padding:9px 15px; border:1px solid #6366f1; border-radius:8px; color:#6366f1; font-weight:700; font-size:14px; line-height:1.2">Details</a>
  <div data-name="Badge" style="padding:4px 10px; border-radius:999px; background:#f59e0b; transform:rotate(-8deg); align-self:center"><p data-name="Badge label" style="font-weight:700; font-size:12px; color:#111827">Popular</p></div>
</div>`;
      const bundle = await htmlToChanges(html, {
        pageId,
        penpotBaseUrl: baseUrl,
        penpotToken: token,
        rootPosition: { x: 0, y: 0 },
      });
      expect(validateChanges(bundle.changes)).toEqual({ ok: true });
      // As every write does (executeWrite): Penpot's layout after the edit.
      // The bordered button stores its authored padding (the stroke takes no
      // room), so the layout pass is what makes it hug label + padding.
      const laid = await withLayout(file, bundle.changes as never);
      await client.updateFile({
        fileId,
        revn: file.revn,
        vern: file.vern,
        features: file.features,
        changes: laid.changes as never,
      });
      file = await client.getFile(fileId);
      const stored = (
        file.data.pagesIndex[pageId] as unknown as {
          objects: Record<string, Record<string, unknown>>;
        }
      ).objects;
      const byName = (name: string) => Object.values(stored).find((o) => o['name'] === name)!;
      const n = (o: Record<string, unknown>, k: string) => o[k] as number;
      const pad = (o: Record<string, unknown>) =>
        o['layoutPadding'] as { p1: number; p2: number; p3: number; p4: number };

      // Each button is a one-child flex board that hugs its label: its stored
      // size is what Penpot computes from the label plus the padding.
      for (const [name, label] of [
        ['Choose plan', 'Choose plan label'],
        ['Details', 'Details text'],
        ['Badge', 'Badge label'],
      ] as const) {
        const b = byName(name);
        const t = byName(label);
        expect(b).toMatchObject({ layout: 'flex', layoutItemHSizing: 'auto' });
        expect(t).toMatchObject({ growType: 'auto-width', layoutItemHSizing: 'auto' });
        expect(n(b, 'width')).toBeCloseTo(n(t, 'width') + pad(b).p2 + pad(b).p4, 6);
        expect(n(t, 'x') - n(b, 'x')).toBeCloseTo(pad(b).p4, 6);
      }
      // The row follows: each button starts gap px after the previous one.
      const choose = byName('Choose plan');
      expect(n(byName('Details'), 'x')).toBeCloseTo(n(choose, 'x') + n(choose, 'width') + 12, 6);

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
      writeFileSync(join(OUT_DIR, 'buttons.html.png'), htmlPng);
      writeFileSync(join(OUT_DIR, 'buttons.penpot.png'), render.png);
      const diff = await pixelDiff(htmlPng, render.png, { x: -1, y: -1 });
      writeFileSync(join(OUT_DIR, 'buttons.diff.png'), diff.diffPng);
      console.log(`buttons diff=${(diff.ratio * 100).toFixed(2)}% (${diff.width}×${diff.height})`);
      // A small image that is mostly glyph edges, and the buttons are where
      // Penpot's wider label metrics put them (1–3px right of Chromium's).
      expect(diff.ratio).toBeLessThan(0.06);
    } finally {
      await client.deleteFile(fileId).catch(() => undefined);
    }
  }, 180_000);

  it('writes list markers as text where Chromium draws them', async () => {
    const { baseUrl, token } = credentials();
    const client = new PenpotClient({ baseUrl, token });
    const created = await client.createFile(
      PROJECT_ID as Uuid,
      `html-to-penpot list markers ${new Date().toISOString()}`,
    );
    const fileId = created.id;
    try {
      let file = await client.getFile(fileId);
      const pageId = file.data.pages[0] as Uuid;
      const html = `<div data-name="Pricing" style="width:280px;padding:24px;background:#fff;font-family:Inter;font-size:15px;color:#111827;display:flex;flex-direction:column;gap:14px">
  <p data-name="Plan" style="font-size:20px;font-weight:700">Pro</p>
  <ul data-name="Features" style="list-style:disc;padding-left:22px;display:flex;flex-direction:column;gap:6px">
    <li>Unlimited projects</li><li>Priority support with a long line that wraps</li><li>Custom domains</li>
  </ul>
  <ol data-name="Steps" style="list-style:decimal;padding-left:24px"><li>Sign up</li><li>Invite the team</li></ol>
  <button style="font-family:Arial;font-size:15px;padding:10px 16px;border-radius:8px;background:#111827;color:#fff">Start trial</button>
</div>`;
      const bundle = await htmlToChanges(html, {
        pageId,
        penpotBaseUrl: baseUrl,
        penpotToken: token,
        rootPosition: { x: 0, y: 0 },
      });
      expect(validateChanges(bundle.changes)).toEqual({ ok: true });
      expect(bundle.warnings.filter((w) => /list marker/.test(w))).toHaveLength(1);
      expect(bundle.warnings.filter((w) => /"Arial"/.test(w))).toEqual([
        expect.stringMatching(/1 text uses "Arimo": <button> "Start trial"$/),
      ]);
      const laid = await withLayout(file, bundle.changes as never);
      await client.updateFile({
        fileId,
        revn: file.revn,
        vern: file.vern,
        features: file.features,
        changes: laid.changes as never,
      });
      file = await client.getFile(fileId);
      const stored = Object.values(
        (
          file.data.pagesIndex[pageId] as unknown as {
            objects: Record<string, Record<string, unknown>>;
          }
        ).objects,
      );
      expect(stored.filter((o) => o['name'] === 'Marker')).toHaveLength(5);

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
      writeFileSync(join(OUT_DIR, 'list-markers.html.png'), htmlPng);
      writeFileSync(join(OUT_DIR, 'list-markers.penpot.png'), render.png);
      const diff = await pixelDiff(htmlPng, render.png, { x: -1, y: -1 });
      writeFileSync(join(OUT_DIR, 'list-markers.diff.png'), diff.diffPng);
      console.log(
        `list markers diff=${(diff.ratio * 100).toFixed(2)}% (${diff.width}×${diff.height})`,
      );
      // Mostly glyph edges, like the buttons: rows and markers land on
      // Chromium's pixels, Penpot rasterises Inter thinner (4.7% on CI).
      expect(diff.ratio).toBeLessThan(0.06);
    } finally {
      await client.deleteFile(fileId).catch(() => undefined);
    }
  }, 180_000);

  it('places grid items with spans where Chromium does, and Penpot lays them out the same', async () => {
    const { baseUrl, token } = credentials();
    const client = new PenpotClient({ baseUrl, token });
    const created = await client.createFile(
      PROJECT_ID as Uuid,
      `html-to-penpot grid spans ${new Date().toISOString()}`,
    );
    const fileId = created.id;
    try {
      let file = await client.getFile(fileId);
      const pageId = file.data.pages[0] as Uuid;
      // The designer report's grid: 1fr 2fr 120px, spans, a row-locked item
      // that makes an implicit 4th column, a full-width banner.
      const html = `<div data-name="Grid spans" style="display:grid;grid-template-columns:1fr 2fr 120px;gap:8px;width:600px;box-sizing:border-box;padding:16px;background:#f1f5f9">
  <div data-name="Feature" style="grid-column:span 2;background:#fca5a5;height:60px"></div>
  <div data-name="Tall" style="grid-row:span 2;background:#93c5fd"></div>
  <div data-name="Second row" style="grid-row:2;background:#86efac;height:60px"></div>
  <div data-name="Card" style="background:#fde68a;height:60px"></div>
  <div data-name="Wide" style="grid-column:span 2;background:#c4b5fd;height:60px"></div>
  <div data-name="Banner" style="grid-column:1 / -1;grid-row:2;background:#f9a8d4;height:40px"></div>
</div>`;
      const bundle = await htmlToChanges(html, {
        pageId,
        penpotBaseUrl: baseUrl,
        penpotToken: token,
        rootPosition: { x: 0, y: 0 },
      });
      expect(validateChanges(bundle.changes)).toEqual({ ok: true });
      expect(bundle.warnings.join('\n')).toMatch(/the items need 4: 1 column/);
      const laid = await withLayout(file, bundle.changes as never);
      await client.updateFile({
        fileId,
        revn: file.revn,
        vern: file.vern,
        features: file.features,
        changes: laid.changes as never,
      });
      file = await client.getFile(fileId);
      const objects = (
        file.data.pagesIndex[pageId] as unknown as {
          objects: Record<string, Record<string, any>>;
        }
      ).objects;
      const grid = objects[bundle.rootShapeId]!;
      const place = (name: string) => {
        const id = Object.values(objects).find((o) => o['name'] === name)!['id'];
        const c = Object.values(grid['layoutGridCells'] as Record<string, any>).find((x) =>
          x.shapes.includes(id),
        );
        return `${c.row}/${c.column} ${c.rowSpan}x${c.columnSpan}`;
      };
      expect(['Feature', 'Tall', 'Second row', 'Card', 'Wide', 'Banner'].map(place)).toEqual([
        '1/1 1x2',
        '3/1 2x1',
        '2/4 1x1',
        '3/2 1x1',
        '3/3 1x2',
        '2/1 1x3',
      ]);
      expect(grid['layoutGridRows']).toHaveLength(4);
      expect(grid['layoutGridColumns']).toHaveLength(4);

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
      writeFileSync(join(OUT_DIR, 'grid-spans.html.png'), htmlPng);
      writeFileSync(join(OUT_DIR, 'grid-spans.penpot.png'), render.png);
      const diff = await pixelDiff(htmlPng, render.png);
      writeFileSync(join(OUT_DIR, 'grid-spans.diff.png'), diff.diffPng);
      console.log(
        `grid spans diff=${(diff.ratio * 100).toFixed(2)}% (${diff.width}×${diff.height})`,
      );
      // flat boxes, no text: every cell lands on Chromium's pixels
      expect(diff.ratio).toBeLessThan(0.01);
    } finally {
      await client.deleteFile(fileId).catch(() => undefined);
    }
  }, 180_000);

  it('stores inline SVG gradients as gradient fills/strokes that Penpot draws like Chromium', async () => {
    const { baseUrl, token } = credentials();
    const client = new PenpotClient({ baseUrl, token });
    const created = await client.createFile(
      PROJECT_ID as Uuid,
      `html-to-penpot svg gradients ${new Date().toISOString()}`,
    );
    const fileId = created.id;
    try {
      let file = await client.getFile(fileId);
      const pageId = file.data.pages[0] as Uuid;
      // objectBoundingBox on a triangle, a diagonal on a non-square rect and
      // a radial on an ellipse (both differ from a naive unit-box mapping),
      // a rotated userSpaceOnUse stroke.
      const html = `<div data-name="Gradients" style="width:260px; height:140px; padding:10px; background:#ffffff">
  <svg data-name="Art" width="240" height="120" viewBox="0 0 240 120"><defs>
    <linearGradient id="tip" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffd166"/><stop offset="1" stop-color="#ef476f"/></linearGradient>
    <linearGradient id="diag" x2="1" y2="1"><stop offset="0" stop-color="#0ea5e9"/><stop offset="0.5" style="stop-color:#22c55e; stop-opacity:0.6"/><stop offset="1" stop-color="#1e293b"/></linearGradient>
    <radialGradient id="glow" cx="0.4" cy="0.5" r="0.6"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#7c3aed"/></radialGradient>
    <linearGradient id="us" gradientUnits="userSpaceOnUse" x1="150" y1="70" x2="230" y2="110" gradientTransform="rotate(15 190 90)"><stop offset="0" stop-color="#f43f5e"/><stop offset="1" stop-color="#14b8a6"/></linearGradient>
  </defs>
    <path id="pen-tip" d="M10 110 L40 10 L70 110 Z" fill="url(#tip)"/>
    <rect id="card" x="80" y="20" width="60" height="90" fill="url(#diag)"/>
    <ellipse id="orb" cx="190" cy="35" rx="45" ry="25" fill="url(#glow)"/>
    <path id="swoosh" d="M150 80 Q190 125 230 80" fill="none" stroke="url(#us)" stroke-width="10"/>
  </svg>
</div>`;
      const bundle = await htmlToChanges(html, {
        pageId,
        penpotBaseUrl: baseUrl,
        penpotToken: token,
        rootPosition: { x: 0, y: 0 },
      });
      expect(validateChanges(bundle.changes)).toEqual({ ok: true });
      expect(bundle.warnings.filter((w) => /gradient/i.test(w))).toEqual([]);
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
      const sent = (name: string) => bundle.shapes.find((s) => s['name'] === name)!;
      // Stored as sent: real gradients, nothing flattened.
      for (const name of ['pen-tip', 'card', 'orb'])
        expect(byName(name)['fills']).toEqual(sent(name)['fills']);
      expect(byName('swoosh')['strokes']).toMatchObject([
        { strokeColorGradient: { type: 'linear' } },
      ]);
      expect(byName('orb')['fills']).toMatchObject([{ fillColorGradient: { type: 'radial' } }]);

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
      writeFileSync(join(OUT_DIR, 'svg-gradients.html.png'), htmlPng);
      writeFileSync(join(OUT_DIR, 'svg-gradients.penpot.png'), render.png);
      // A stricter colour threshold than the other suites: a misplaced
      // gradient shifts whole areas by far more than 24 levels.
      const diff = await pixelDiff(htmlPng, render.png, { x: -1, y: -1 }, 24);
      writeFileSync(join(OUT_DIR, 'svg-gradients.diff.png'), diff.diffPng);
      console.log(
        `svg gradients renderer=${render.renderer} diff=${(diff.ratio * 100).toFixed(2)}% (${diff.width}×${diff.height})`,
      );
      expect(diff.ratio).toBeLessThan(0.03);
    } finally {
      await client.deleteFile(fileId).catch(() => undefined);
    }
  }, 180_000);

  it('places offset-origin viewBoxes (meet, slice, none) where Chromium draws them', async () => {
    // Design trial round 4: a wave cropped with viewBox="0 132 560 164" in a
    // 358×164 box at top:-44px, inside a card that clips.
    const { baseUrl, token } = credentials();
    const client = new PenpotClient({ baseUrl, token });
    const created = await client.createFile(
      PROJECT_ID as Uuid,
      `html-to-penpot svg viewBox ${new Date().toISOString()}`,
    );
    const fileId = created.id;
    try {
      let file = await client.getFile(fileId);
      const pageId = file.data.pages[0] as Uuid;
      const wave = (name: string, attrs: string) =>
        `<svg data-name="${name}" ${attrs}>` +
        '<rect x="0" y="0" width="560" height="296" fill="#9ad9d2"/>' +
        '<circle cx="420" cy="170" r="30" fill="#f6c453"/>' +
        '<path d="M0 200 C 120 160 240 240 560 190 L 560 296 L 0 296 Z" fill="#0a5c59"/>' +
        '</svg>';
      const card = (name: string, attrs: string) =>
        `<div data-name="${name} card" style="position:relative;width:358px;height:120px;overflow:hidden;background:#ffffff;flex:none">${wave(
          name,
          `style="position:absolute;left:0;top:-44px" ${attrs}`,
        )}</div>`;
      const html = `<div data-name="Viewboxes" style="display:flex;flex-direction:column;gap:12px;padding:12px;width:382px;background:#f1f5f9">
  ${card('Meet', 'width="358" height="164" viewBox="0 132 560 164"')}
  ${card('Slice', 'width="358" height="164" viewBox="40 132 400 164" preserveAspectRatio="xMinYMid slice"')}
  ${card('None', 'width="358" height="164" viewBox="0 132 560 164" preserveAspectRatio="none"')}
</div>`;
      const bundle = await htmlToChanges(html, {
        pageId,
        penpotBaseUrl: baseUrl,
        penpotToken: token,
        rootPosition: { x: 0, y: 0 },
      });
      expect(validateChanges(bundle.changes)).toEqual({ ok: true });
      expect(bundle.warnings.join('\n')).toContain('viewBox "0 132 560 164" in a 358×164 box');
      await client.updateFile({
        fileId,
        revn: file.revn,
        vern: file.vern,
        features: file.features,
        changes: bundle.changes as never,
      });
      file = await client.getFile(fileId);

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
      writeFileSync(join(OUT_DIR, 'svg-viewbox.html.png'), htmlPng);
      writeFileSync(join(OUT_DIR, 'svg-viewbox.penpot.png'), render.png);
      const diff = await pixelDiff(htmlPng, render.png, { x: -1, y: -1 }, 24);
      writeFileSync(join(OUT_DIR, 'svg-viewbox.diff.png'), diff.diffPng);
      console.log(
        `svg viewBox renderer=${render.renderer} diff=${(diff.ratio * 100).toFixed(2)}% (${diff.width}×${diff.height})`,
      );
      expect(diff.ratio).toBeLessThan(0.02);
    } finally {
      await client.deleteFile(fileId).catch(() => undefined);
    }
  }, 180_000);
});
