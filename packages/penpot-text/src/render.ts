/**
 * Draw text shapes from their `positionData` the way Penpot's SVG renderer
 * does (spec: frontend/src/app/main/ui/shapes/text/svg_text.cljs): one
 * `<text>` per entry at (`x`, `y`) with `dominant-baseline: ideographic`,
 * `textLength = width` + `lengthAdjust: spacingAndGlyphs`, and the entry's
 * font attributes. Fonts are the instance's files (see browser.ts).
 *
 * Useful as a visual check of what is stored ("is this really Inter 700
 * italic?") and as a cheap preview. Gradient fills are drawn with their first
 * stop; strokes, shadows and blurs are not drawn.
 */
import { captureWithRetry } from '@penpot-tools/chromium';
import type { Fill } from '@penpot-tools/converter/types';
import { faceKey, prepareFonts, withPage, type FaceUse } from './browser.ts';
import { penpotFontCatalog } from './fonts/catalog.ts';
import { DEFAULT_FONT_ID, parseFontStyle, parseFontWeight, pickVariant } from './fonts/resolve.ts';
import type { FontCatalog } from './fonts/types.ts';
import type { PositionDataEntry } from './measure.ts';

export interface RenderTextInput {
  positionData: readonly Partial<PositionDataEntry>[];
  /** Shape box, drawn as a dashed outline when `outline` is set. */
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

export interface RenderTextsOptions {
  baseUrl: string;
  token?: string;
  catalog?: FontCatalog;
  fetch?: typeof globalThis.fetch;
  /** Device scale factor of the screenshot. Default 2. */
  scale?: number;
  /** Margin around the union of all boxes, px. Default 16. */
  padding?: number;
  background?: string;
  /** Draw each shape box. Default true. */
  outline?: boolean;
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function fillCss(fills: readonly Fill[] | undefined): { color: string; opacity: number } {
  const f = fills?.[0];
  if (!f) return { color: '#000000', opacity: 1 };
  if (f.fillColor) return { color: f.fillColor, opacity: f.fillOpacity ?? 1 };
  const stop = f.fillColorGradient?.stops[0];
  return stop
    ? { color: stop.color, opacity: stop.opacity * (f.fillOpacity ?? 1) }
    : { color: '#000000', opacity: 1 };
}

/** PNG of the given texts drawn from their position-data. */
export async function renderTextsToPng(
  texts: readonly RenderTextInput[],
  opts: RenderTextsOptions,
): Promise<Buffer> {
  const catalog = opts.catalog ?? penpotFontCatalog();
  const pad = opts.padding ?? 16;
  const faces = new Map<string, FaceUse>();
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const grow = (x: number, y: number, w: number, h: number) => {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + w);
    maxY = Math.max(maxY, y + h);
  };

  const parts: string[] = [];
  for (const t of texts) {
    if (t.x !== undefined && t.y !== undefined && t.width !== undefined && t.height !== undefined) {
      grow(t.x, t.y, t.width, t.height);
      if (opts.outline !== false) {
        parts.push(
          `<rect x="${t.x}" y="${t.y}" width="${t.width}" height="${t.height}" fill="none" stroke="#7b61ff" stroke-width="0.5" stroke-dasharray="3 2"/>`,
        );
      }
    }
    for (const e of t.positionData) {
      const font =
        catalog.byId.get(e.fontId ?? DEFAULT_FONT_ID) ?? catalog.byId.get(DEFAULT_FONT_ID)!;
      const variant =
        font.variants.find((v) => v.id === e.fontVariantId) ??
        pickVariant(font, parseFontWeight(e.fontWeight), parseFontStyle(e.fontStyle)).variant;
      const face = { font, variant };
      faces.set(faceKey(face), face);
      const x = e.x ?? 0;
      const y = e.y ?? 0;
      const w = e.width ?? 0;
      const h = e.height ?? 0;
      grow(x, y - h, w, h);
      const rtl = e.direction === 'rtl';
      const { color, opacity } = fillCss(e.fills);
      const style = [
        `font-family:"${font.family}"`,
        `font-size:${e.fontSize ?? '14px'}`,
        `font-weight:${variant.weight}`,
        `font-style:${variant.style}`,
        `text-transform:${e.textTransform ?? 'none'}`,
        `text-decoration:${e.textDecoration ?? 'none'}`,
        `letter-spacing:${e.letterSpacing ?? '0px'}`,
        `direction:${rtl ? 'rtl' : 'ltr'}`,
        'white-space:pre',
      ].join(';');
      parts.push(
        `<text x="${rtl ? x + w : x}" y="${y}" dominant-baseline="ideographic" textLength="${w}" lengthAdjust="spacingAndGlyphs" fill="${esc(color)}" fill-opacity="${opacity}" style="${esc(style)}">${esc(e.text ?? '')}</text>`,
      );
    }
  }
  if (!Number.isFinite(minX)) {
    minX = minY = 0;
    maxX = maxY = 1;
  }
  const vx = Math.floor(minX - pad);
  const vy = Math.floor(minY - pad);
  const vw = Math.ceil(maxX + pad) - vx;
  const vh = Math.ceil(maxY + pad) - vy;

  const { css, source } = prepareFonts(faces.values(), opts);
  const html =
    `<!doctype html><html><head><meta charset="utf-8"><style>${css}\nhtml,body{margin:0;background:${opts.background ?? '#ffffff'}}</style></head><body>` +
    `<svg xmlns="http://www.w3.org/2000/svg" width="${vw}" height="${vh}" viewBox="${vx} ${vy} ${vw} ${vh}">${parts.join('')}</svg></body></html>`;

  return withPage(source, async (page) => {
    const scale = opts.scale ?? 2;
    await page.setViewportSize({ width: Math.min(vw, 8000), height: Math.min(vh, 8000) });
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluate(
      async (descs: string[]) => {
        await Promise.all(descs.map((d) => document.fonts.load(d).catch(() => [])));
        await document.fonts.ready;
      },
      [...faces.values()].map(
        (f) => `${f.variant.style} ${f.variant.weight} 16px "${f.font.family}"`,
      ),
    );
    const svg = page.locator('svg');
    // deviceScaleFactor is per-context; emulate it with a CSS zoom on the SVG.
    if (scale !== 1) {
      await page.setViewportSize({
        width: Math.min(Math.ceil(vw * scale), 8000),
        height: Math.min(Math.ceil(vh * scale), 8000),
      });
      await svg.evaluate(
        (el, [w, h]) => {
          el.setAttribute('width', String(w));
          el.setAttribute('height', String(h));
        },
        [vw * scale, vh * scale] as [number, number],
      );
    }
    return captureWithRetry(() => svg.screenshot({ type: 'png' }));
  });
}
