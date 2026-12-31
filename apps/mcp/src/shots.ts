/**
 * Screenshots for tools: Penpot's own renderer first (the only image that
 * shows our real mistakes: fonts, rotation, layout), the converter preview
 * as a fallback, always labelled APPROXIMATE so the agent does not take it
 * as proof.
 */
import { buildPenpotFontsCss, convertPage, convertShape } from '@penpot-tools/converter';
import type { ConverterContext } from '@penpot-tools/converter';
import { extractTokens, tokensToCss } from '@penpot-tools/converter/tokens';
import type { Page, Shape } from '@penpot-tools/converter/types';
import { writeRenderer, type ReplicaFile } from '@penpot-tools/penpot-edit';
import { approximateCaveats, imageIdsOf, inlineImages, shapesUnder } from './approx-images.ts';
import { imageUrlFor } from './penpot-api.ts';
import { canRenderWithPenpot } from './render/capabilities.ts';
import {
  isPenpotRenderError,
  prewarmPenpotRenderer,
  renderWithPenpot,
} from './render/penpot-render.ts';
import type { PlanShape, RenderRegion } from './render/plan.ts';
import type { EngineContext } from './runtime.ts';
import {
  DEFAULT_SCREENSHOT_MAX_HEIGHT,
  DEFAULT_SCREENSHOT_MAX_WIDTH,
  renderScreenshot,
  sliceHint,
  type McpContentBlock,
  type ScreenshotOutput,
} from './screenshot.ts';

export interface ShotRequest {
  ctx: EngineContext;
  fileId: string;
  pageId: string;
  /** Objects to render; empty = every top-level layer of the page. */
  ids: string[];
  /** File for the converter fallback (default: the replica). Required for dry runs. */
  file?: ReplicaFile;
  /** Skip Penpot's renderer (dry runs: nothing is saved, Penpot cannot draw it). */
  approximateOnly?: string;
  maxWidth?: number;
  maxHeight?: number;
  /** Device px per design px. Default 1. */
  scale?: number;
  /** Ignore the caps (outputPath). */
  fullSize?: boolean;
  /** Only this window, in design px from the content's top-left. */
  region?: RenderRegion;
  /** Only this box of the page (page design px): a write's touched boards. */
  crop?: { x: number; y: number; width: number; height: number };
}

export interface Shot {
  output: ScreenshotOutput;
  approximate: boolean;
  /** One line: who rendered it, size, why approximate. */
  caption: string;
}

/** Start Penpot's renderer in the background (write calls that will want a screenshot). */
export function prewarmRenderer(ctx: EngineContext): void {
  void canRenderWithPenpot(ctx.baseUrl, ctx.token)
    .then((cap) => (cap.ok ? prewarmPenpotRenderer(ctx.baseUrl, ctx.token) : false))
    .catch(() => false);
}

function pngSize(buf: Buffer): { width: number; height: number } {
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/** Penpot's canvas colour when a page has no background of its own. */
export const PENPOT_CANVAS = '#E8E9EA';

/**
 * What a page or several layers are composed on: the page's background (else
 * Penpot's canvas), as in the editor. Left transparent, the space between
 * boards reads as black in most image viewers. One layer stays transparent,
 * like a Penpot PNG export.
 */
export function shotBackground(
  file: ReplicaFile,
  pageId: string,
  ids: readonly string[],
): string | undefined {
  if (ids.length === 1) return undefined;
  const page = file.data.pagesIndex[pageId as never] as unknown as
    | { background?: unknown; options?: { background?: unknown } }
    | undefined;
  const bg = page?.background ?? page?.options?.background;
  return typeof bg === 'string' && /^#[0-9a-f]{3,8}$/i.test(bg) ? bg : PENPOT_CANVAS;
}

/**
 * Penpot's renders by what they show: the same file revision, page, layers,
 * window and size render the same picture, so a repeat is served from here
 * (per process, LRU, bounded by count and bytes, entries expire: a team font
 * or an image uploaded later changes no revision).
 */
const SHOT_CACHE_MAX = 24;
const SHOT_CACHE_BYTES = 48 * 1024 * 1024;
const SHOT_CACHE_TTL_MS = 10 * 60_000;
const shotCache = new Map<string, { shot: Shot; at: number; bytes: number }>();
let shotCacheBytes = 0;

function cacheGet(key: string): Shot | undefined {
  const hit = shotCache.get(key);
  if (!hit) return undefined;
  shotCache.delete(key);
  if (Date.now() - hit.at > SHOT_CACHE_TTL_MS) {
    shotCacheBytes -= hit.bytes;
    return undefined;
  }
  shotCache.set(key, hit); // most recent last
  return hit.shot;
}

function cachePut(key: string, shot: Shot): void {
  const bytes = shot.output.base64.length;
  if (bytes > SHOT_CACHE_BYTES / 4) return;
  const old = shotCache.get(key);
  if (old) {
    shotCache.delete(key);
    shotCacheBytes -= old.bytes;
  }
  shotCache.set(key, { shot, at: Date.now(), bytes });
  shotCacheBytes += bytes;
  for (const [k, v] of shotCache) {
    if (shotCache.size <= SHOT_CACHE_MAX && shotCacheBytes <= SHOT_CACHE_BYTES) break;
    shotCache.delete(k);
    shotCacheBytes -= v.bytes;
  }
}

/** Empty the render cache (tests). */
export function clearShotCache(): void {
  shotCache.clear();
  shotCacheBytes = 0;
}

/** What a Penpot render of `req` depends on, at the file's revision `revn`. */
function shotKey(req: ShotRequest, revn: number, maxW: number, maxH: number): string {
  return JSON.stringify([
    req.ctx.baseUrl,
    req.ctx.token,
    req.fileId,
    req.pageId,
    revn,
    req.ids,
    req.region ?? null,
    req.crop ?? null,
    req.scale ?? 1,
    !!req.fullSize,
    req.fullSize ? 0 : maxW,
    req.fullSize ? 0 : maxH,
  ]);
}

export async function takeShot(req: ShotRequest): Promise<Shot> {
  const maxW = req.maxWidth ?? DEFAULT_SCREENSHOT_MAX_WIDTH;
  const maxH = req.maxHeight ?? DEFAULT_SCREENSHOT_MAX_HEIGHT;
  let reason = req.approximateOnly;
  // the revision Penpot will render (the store checks it is current)
  const file = reason
    ? undefined
    : (req.file ?? (await req.ctx.store.get(req.fileId as never).catch(() => undefined)));
  const revn = file?.revn;
  const key = revn === undefined ? undefined : shotKey(req, revn, maxW, maxH);
  const cached = key ? cacheGet(key) : undefined;
  if (cached)
    return { ...cached, caption: `${cached.caption}; same render as before (revn ${revn})` };
  if (!reason) {
    const cap = await canRenderWithPenpot(req.ctx.baseUrl, req.ctx.token);
    if (!cap.ok) reason = `Penpot renderer unavailable: ${cap.reason}`;
    else {
      try {
        const background =
          req.ids.length === 1
            ? undefined
            : shotBackground(
                file ?? (await req.ctx.store.get(req.fileId as never)),
                req.pageId,
                req.ids,
              );
        // as they are now: a write replaces layers in the replica
        const pageObjects = file?.data.pagesIndex[req.pageId as never]?.objects;
        const r = await renderWithPenpot({
          ...(pageObjects ? { pageObjects: { ...pageObjects } as Record<string, PlanShape> } : {}),
          ...(background ? { background } : {}),
          baseUrl: req.ctx.baseUrl,
          token: req.ctx.token,
          fileId: req.fileId,
          pageId: req.pageId,
          ...(req.ids.length === 1
            ? { objectId: req.ids[0] }
            : req.ids.length
              ? { objectIds: req.ids }
              : {}),
          scale: req.scale ?? 1,
          ...(req.fullSize ? {} : { maxWidth: maxW, maxHeight: maxH }),
          ...(req.region ? { region: req.region } : {}),
          ...(req.crop && !req.region ? { pageRegion: req.crop } : {}),
        });
        const { width, height } = pngSize(r.png);
        const notes = [...(r.fitNote ? [r.fitNote] : []), ...r.warnings];
        const shrunk = r.scale < (req.scale ?? 1) - 1e-6;
        const output: ScreenshotOutput = {
          base64: r.png.toString('base64'),
          width: Math.round(r.region?.width ?? width / r.scale),
          height: Math.round(r.region?.height ?? height / r.scale),
          fullWidth: Math.round(r.content.width),
          fullHeight: Math.round(r.content.height),
          trimmed: false,
          ...(r.region ? { region: r.region } : {}),
          scale: r.scale,
          pixelWidth: width,
          pixelHeight: height,
        };
        // a crop is the changed boards: no slices of the neighbours to page through
        const cropped = !!req.crop && !req.region && !!r.region;
        const hint = cropped
          ? ''
          : sliceHint(output, {
              shrunk: shrunk && output.scale < 1,
              maxWidth: maxW,
              maxHeight: maxH,
            });
        const shot: Shot = {
          approximate: false,
          output,
          caption:
            `Rendered by Penpot (${r.renderer} renderer, ${r.timings.totalMs} ms)` +
            (cropped ? ', cropped to the changed boards' : '') +
            (shrunk ? `, scaled to ${r.scale.toFixed(2)}x to fit` : '') +
            (hint ? `; ${hint}` : '') +
            (notes.length
              ? ` — ${notes.map((w) => (w.length > 160 ? `${w.slice(0, 157)}…` : w)).join('; ')}`
              : ''),
        };
        // a render with warnings (blocked requests, missing fonts…) may differ next time
        if (key && !r.warnings.length) cachePut(key, shot);
        return shot;
      } catch (err) {
        // A region past the content's edge fails the same way in the fallback.
        if (isPenpotRenderError(err) && err.code === 'invalid-input') throw err;
        reason = `Penpot render failed: ${(err as Error).message}`;
      }
    }
  }
  const { output, caveats } = await converterShot(req, maxW, maxH);
  const cropped = !!req.crop && !req.region && !!output.region;
  const shrunk = output.scale < (req.scale ?? 1) - 1e-6;
  const hint = cropped
    ? ''
    : sliceHint(output, { shrunk: shrunk && output.scale < 1, maxWidth: maxW, maxHeight: maxH });
  return {
    approximate: true,
    output,
    caption:
      `APPROXIMATE preview (penpot-tools converter, not Penpot's renderer; ${reason}) — do not treat it as proof` +
      (caveats.length ? `; not drawn as in Penpot: ${caveats.join('; ')}` : '') +
      '; a blank area is not proof a layer is empty (read it with get_html)' +
      (cropped ? '; cropped to the changed boards' : '') +
      (shrunk ? `; scaled to ${output.scale.toFixed(2)}x to fit` : '') +
      (hint ? `; ${hint}` : ''),
  };
}

async function converterShot(
  req: ShotRequest,
  maxWidth: number,
  maxHeight: number,
): Promise<{ output: ScreenshotOutput; caveats: string[] }> {
  const file = req.file ?? (await req.ctx.store.get(req.fileId as never));
  const page = file.data.pagesIndex[req.pageId as never] as unknown as Page | undefined;
  if (!page) throw new Error(`page ${req.pageId} not found`);
  const tokens = extractTokens(page.objects);
  // the preview page has no token: it is served the images fetched with it
  const drawn = shapesUnder(page.objects, req.ids.length === 1 ? req.ids : undefined);
  const images = await inlineImages(req.ctx.token, imageIdsOf(drawn));
  const cctx: ConverterContext = {
    resolveImageUrl: imageUrlFor,
    tokens,
    format: false,
    inferWrapFromPositions: true,
    renderer: await writeRenderer(req.ctx.client, file.teamId as never),
  };
  const shape = req.ids.length === 1 ? (page.objects[req.ids[0]!] as Shape | undefined) : undefined;
  const { html, fonts } = shape
    ? await convertShape(shape, page.objects, cctx)
    : await convertPage(page, cctx);
  const fontsCss = await buildPenpotFontsCss(fonts, { baseUrl: req.ctx.baseUrl }).catch(() => '');
  const output = await renderScreenshot({
    html,
    tokensCss: tokensToCss(tokens),
    fontsCss,
    maxWidth,
    maxHeight,
    scale: req.scale,
    fullSize: req.fullSize,
    region: req.region,
    ...(req.crop && !req.region ? { pageRegion: req.crop } : {}),
    assets: new Map([...images.bytes].map(([id, a]) => [imageUrlFor(id), a])),
  });
  return { output, caveats: approximateCaveats(page.objects, drawn, images) };
}

/** Caption + image blocks (`image`: the picture in another format, e.g. JPEG). */
export function shotContent(
  shot: Shot,
  what: string,
  image?: { base64: string; mimeType: 'image/png' | 'image/jpeg' | 'image/webp' },
): McpContentBlock[] {
  const o = shot.output;
  const size = o.trimmed
    ? `${o.width}×${o.height} px, trimmed from ${o.fullWidth}×${o.fullHeight}`
    : `${o.pixelWidth}×${o.pixelHeight} px`;
  return [
    { type: 'text', text: `${what}: ${shot.caption} (${size})` },
    { type: 'image', data: image?.base64 ?? o.base64, mimeType: image?.mimeType ?? 'image/png' },
  ];
}
