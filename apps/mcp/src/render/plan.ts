/**
 * Pure helpers for rendering through Penpot's own `render.html`: URL building,
 * request classification for the isolated browser, renderer choice, layout of
 * several objects on one canvas, size caps and error mapping. No I/O here, so
 * everything is unit-testable.
 */

export const ROOT_ID = '00000000-0000-0000-0000-000000000000';

/** Largest side, in device pixels, of a rendered PNG (PNG/Skia limit). */
export const MAX_RENDER_SIDE_PX = 32767;
/** Largest area, in device pixels, of a rendered PNG (~256 MB as RGBA). */
export const MAX_RENDER_PIXELS = 64_000_000;

export type PenpotRenderer = 'wasm' | 'svg';
export type RendererChoice = PenpotRenderer | 'auto';

export type PenpotRenderErrorCode =
  /** The instance does not serve a Penpot `render.html` (or is down). */
  | 'unavailable'
  /** The token was rejected (invalid, expired, or access tokens disabled). */
  | 'unauthorized'
  /** File, page or object does not exist (or the token cannot read it). */
  | 'not-found'
  /** Penpot's render page loaded but failed to draw. */
  | 'render-failed'
  /** Rendering did not finish in time. */
  | 'timeout'
  /** The result would exceed the PNG size limits. */
  | 'too-large'
  /** Headless Chromium could not be started. */
  | 'browser-unavailable'
  /** Bad arguments. */
  | 'invalid-input';

/** Typed failure: callers fall back to the converter preview on any of these. */
export class PenpotRenderError extends Error {
  readonly code: PenpotRenderErrorCode;
  constructor(code: PenpotRenderErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'PenpotRenderError';
    this.code = code;
  }
}

export function isPenpotRenderError(err: unknown): err is PenpotRenderError {
  return err instanceof PenpotRenderError;
}

/** Instance location split into the pieces the browser layer needs. */
export interface PenpotLocation {
  /** `scheme://host[:port]`, used for the request allowlist. */
  origin: string;
  /** Path prefix Penpot is served under, always ending in `/` (usually `/`). */
  basePath: string;
  /** Absolute URL of `render.html`. */
  renderUrl: string;
}

export function parsePenpotLocation(baseUrl: string): PenpotLocation {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new PenpotRenderError('invalid-input', `Invalid Penpot base URL "${baseUrl}".`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new PenpotRenderError('invalid-input', `Penpot base URL must be http(s): "${baseUrl}".`);
  }
  const basePath = url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`;
  return {
    origin: url.origin,
    basePath,
    renderUrl: `${url.origin}${basePath}render.html`,
  };
}

/** What the isolated browser does with a request. */
export type RequestPolicy =
  /** Same origin, Penpot API or storage: forward with `Authorization: Token`. */
  | 'auth'
  /** Same origin, static resource (JS, CSS, fonts, images of the app). */
  | 'pass'
  /** Anything else: aborted. */
  | 'block';

export function classifyRequest(url: string, loc: PenpotLocation): RequestPolicy {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 'block';
  }
  // data: / blob: URLs never reach the network layer of a route, but be safe.
  if (u.origin !== loc.origin) return 'block';
  const rel = u.pathname.startsWith(loc.basePath) ? u.pathname.slice(loc.basePath.length) : null;
  if (rel === null) return 'block';
  if (rel.startsWith('api/') || rel.startsWith('assets/')) return 'auth';
  return 'pass';
}

/**
 * Responses the browser layer may keep in memory and replay for later
 * renders. Penpot serves the dev build with `Cache-Control: no-store`, and
 * request interception disables Chromium's HTTP cache anyway, so without this
 * every render downloads fonts (and the 50 MB debug wasm) again.
 *
 * - `immutable`: content addressed by URL (Google font proxy, stored assets,
 *   versioned build files). Reused as is.
 * - `revalidate`: large build files of a dev build (`version=develop` or no
 *   version). Reused only while a HEAD request reports the same
 *   `Last-Modified` / `Content-Length` / `ETag`.
 * - `none`: never cached (API calls, HTML, everything small and unversioned).
 */
export type CachePolicy = 'immutable' | 'revalidate' | 'none';

export function cachePolicyFor(url: string, loc: PenpotLocation): CachePolicy {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 'none';
  }
  if (u.origin !== loc.origin || !u.pathname.startsWith(loc.basePath)) return 'none';
  const rel = u.pathname.slice(loc.basePath.length);
  if (rel.startsWith('internal/gfonts/')) return 'immutable';
  if (/^assets\/(by-id|by-file-media-id)\/[0-9a-f-]{36}(\/thumbnail)?$/i.test(rel)) {
    return 'immutable';
  }
  if (rel.startsWith('api/') || rel.endsWith('.html') || rel === '') return 'none';
  const version = u.searchParams.get('version');
  // `js/<version>/…` (Penpot ≥ 2.21); `js/worker/`, `js/cljs-runtime/` are not versions
  if (/^js\/(?=[^/]*\d)[\w.-]+\//.test(rel)) return 'immutable';
  const isWasm = rel.endsWith('.wasm');
  if (version && version !== 'develop') return 'immutable';
  return isWasm ? 'revalidate' : 'none';
}

export interface RenderUrlParams {
  fileId: string;
  pageId: string;
  objectIds: string[];
  renderer: PenpotRenderer;
  /** Only used by the wasm renderer (the SVG one scales with the device pixel ratio). */
  scale?: number;
}

/** Query string for `render.html?route=objects…`. */
export function buildRenderQuery(p: RenderUrlParams): string {
  const q = new URLSearchParams();
  q.set('file-id', p.fileId);
  q.set('page-id', p.pageId);
  q.set('route', 'objects');
  if (p.renderer === 'wasm') {
    q.set('wasm', 'true');
    if (p.scale !== undefined && p.scale !== 1) q.set('scale', String(p.scale));
  }
  for (const id of p.objectIds) q.append('object-id', id);
  return q.toString();
}

/**
 * Scale handed to Penpot's wasm renderer. A single object accepts any value;
 * several objects go through a path that parses it as an integer, so we ask
 * for the next integer and shrink the result in the page.
 */
export function wasmRenderScale(scale: number, objectCount: number): number {
  if (objectCount <= 1) return scale;
  return Math.max(1, Math.ceil(scale));
}

/** `auto` follows the team: wasm when it has the `render-wasm/v1` feature. */
export function chooseRenderer(
  requested: RendererChoice | undefined,
  teamFeatures: readonly string[] | undefined,
): PenpotRenderer {
  if (requested === 'wasm' || requested === 'svg') return requested;
  return teamFeatures?.includes('render-wasm/v1') ? 'wasm' : 'svg';
}

export function errorCodeForStatus(status: number): PenpotRenderErrorCode {
  if (status === 401 || status === 403) return 'unauthorized';
  if (status === 404) return 'not-found';
  return 'unavailable';
}

/** Minimal slice of a Penpot shape the planner needs. */
export interface PlanShape {
  id: string;
  name?: string;
  type?: string;
  parentId?: string;
  shapes?: string[];
  selrect?: { x: number; y: number; width: number; height: number };
  hidden?: boolean;
}

/** Top-level shapes of a page, bottom-most first (Penpot paint order). */
export function rootChildren(objects: Record<string, PlanShape>): string[] {
  const root = objects[ROOT_ID];
  const ids = root?.shapes ?? [];
  return ids.filter((id) => objects[id] && !objects[id]!.hidden);
}

/**
 * Sort `ids` into paint order (bottom-most first) using their position under
 * their parent. Objects from different parents keep the order of their
 * parents' first appearance in a depth-first walk from the root.
 */
export function paintOrder(ids: string[], objects: Record<string, PlanShape>): string[] {
  const rank = new Map<string, number>();
  let i = 0;
  const walk = (id: string, depth: number) => {
    if (depth > 200) return;
    rank.set(id, i++);
    for (const child of objects[id]?.shapes ?? []) walk(child, depth + 1);
  };
  walk(ROOT_ID, 0);
  return [...ids].sort((a, b) => (rank.get(a) ?? 1e12) - (rank.get(b) ?? 1e12));
}

/** One rendered object: where its selrect sits on the canvas and its painted box. */
export interface PlacedObject {
  id: string;
  /** Canvas position of the object's selrect top-left. */
  x: number;
  y: number;
  /** Penpot's render viewBox, relative to the selrect top-left (shadows make it negative). */
  vbX: number;
  vbY: number;
  width: number;
  height: number;
}

export interface CompositeLayout {
  /** Canvas-space box covering every object, in design px. */
  bounds: { x: number; y: number; width: number; height: number };
  /** Offset of each object inside the composite, in design px. */
  placements: Array<{ id: string; left: number; top: number; width: number; height: number }>;
}

export function layoutObjects(objects: PlacedObject[]): CompositeLayout {
  if (objects.length === 0) {
    throw new PenpotRenderError('invalid-input', 'Nothing to render: no objects.');
  }
  let l = Infinity;
  let t = Infinity;
  let r = -Infinity;
  let b = -Infinity;
  for (const o of objects) {
    const ox = o.x + o.vbX;
    const oy = o.y + o.vbY;
    l = Math.min(l, ox);
    t = Math.min(t, oy);
    r = Math.max(r, ox + o.width);
    b = Math.max(b, oy + o.height);
  }
  return {
    bounds: { x: l, y: t, width: r - l, height: b - t },
    placements: objects.map((o) => ({
      id: o.id,
      left: o.x + o.vbX - l,
      top: o.y + o.vbY - t,
      width: o.width,
      height: o.height,
    })),
  };
}

/** Parse an SVG `viewBox` attribute. */
export function parseViewBox(
  value: string | null | undefined,
): { x: number; y: number; width: number; height: number } | null {
  if (!value) return null;
  const n = value
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (n.length !== 4 || n.some((v) => !Number.isFinite(v))) return null;
  return { x: n[0]!, y: n[1]!, width: n[2]!, height: n[3]! };
}

/** A window of the rendered content in design px from its top-left; a missing side runs to the edge. */
export interface RenderRegion {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * `region` clamped to a `width`×`height` content box. Throws `invalid-input`
 * when it leaves nothing (starts past the content's edge).
 */
export function clampRegion(region: RenderRegion, width: number, height: number): Box {
  for (const [k, v] of Object.entries(region)) {
    if (v !== undefined && !(Number.isFinite(v) && v >= 0)) {
      throw new PenpotRenderError('invalid-input', `region.${k} must be a number ≥ 0, got ${v}.`);
    }
  }
  const x = Math.min(region.x ?? 0, width);
  const y = Math.min(region.y ?? 0, height);
  const w = Math.min(region.width ?? width - x, width - x);
  const h = Math.min(region.height ?? height - y, height - y);
  if (!(w > 0 && h > 0)) {
    throw new PenpotRenderError(
      'invalid-input',
      `region ${JSON.stringify(region)} is outside the content (${Math.round(width)}×${Math.round(height)} design px).`,
    );
  }
  return { x, y, width: w, height: h };
}

/**
 * A page box (canvas design px) as a window of content laid out at
 * `bounds`, clipped to it; undefined when it does not cut anything off
 * (covers the content) or misses it.
 */
export function pageRegionIn(page: Box, bounds: Box): Box | undefined {
  const x1 = Math.max(page.x, bounds.x);
  const y1 = Math.max(page.y, bounds.y);
  const x2 = Math.min(page.x + page.width, bounds.x + bounds.width);
  const y2 = Math.min(page.y + page.height, bounds.y + bounds.height);
  if (!(x2 > x1 && y2 > y1)) return undefined;
  const r = { x: x1 - bounds.x, y: y1 - bounds.y, width: x2 - x1, height: y2 - y1 };
  const whole =
    r.x < 0.5 &&
    r.y < 0.5 &&
    Math.abs(r.width - bounds.width) < 0.5 &&
    Math.abs(r.height - bounds.height) < 0.5;
  return whole ? undefined : r;
}

export interface FitResult {
  /** Factor applied on top of `scale` so the PNG fits `maxSize` (≤ 1). */
  fit: number;
  /** Device pixels per design px of the output. */
  effectiveScale: number;
  pixelWidth: number;
  pixelHeight: number;
}

/** Caps on the PNG, in device px: one for both sides, or one per axis. */
export type RenderLimit = number | { width?: number; height?: number };

/**
 * Output size for a `width`×`height` design-px box at `scale`, shrunk to fit
 * `limit` (a number: the largest side; `{width, height}`: each axis on its
 * own; device px). Throws `too-large` past the PNG limits.
 */
export function fitToMaxSize(
  width: number,
  height: number,
  scale: number,
  limit?: RenderLimit,
): FitResult {
  if (!(width > 0) || !(height > 0)) {
    throw new PenpotRenderError('render-failed', `Rendered box is empty (${width}×${height}).`);
  }
  const fullW = width * scale;
  const fullH = height * scale;
  const capW = typeof limit === 'number' ? limit : limit?.width;
  const capH = typeof limit === 'number' ? limit : limit?.height;
  const fit = Math.min(1, capW && capW > 0 ? capW / fullW : 1, capH && capH > 0 ? capH / fullH : 1);
  const pixelWidth = Math.max(1, Math.round(fullW * fit));
  const pixelHeight = Math.max(1, Math.round(fullH * fit));
  if (
    Math.max(pixelWidth, pixelHeight) > MAX_RENDER_SIDE_PX ||
    pixelWidth * pixelHeight > MAX_RENDER_PIXELS
  ) {
    throw new PenpotRenderError(
      'too-large',
      `Render would be ${pixelWidth}×${pixelHeight} px (limits: ${MAX_RENDER_SIDE_PX} px per side, ` +
        `${MAX_RENDER_PIXELS / 1e6} MP). Use a lower scale, a size cap, or a smaller object.`,
    );
  }
  return { fit, effectiveScale: scale * fit, pixelWidth, pixelHeight };
}

/** The size caps a caller can set on a render, in device px. */
export interface RenderCaps {
  /** Largest side. */
  maxSize?: number;
  maxWidth?: number;
  maxHeight?: number;
}

/** The PNG caps of `caps`: per axis, the smaller of `maxSize` and `maxWidth` / `maxHeight`. */
export function renderLimit(caps: RenderCaps): RenderLimit | undefined {
  const min = (a?: number, b?: number) =>
    a === undefined ? b : b === undefined ? a : Math.min(a, b);
  const width = min(caps.maxSize, caps.maxWidth);
  const height = min(caps.maxSize, caps.maxHeight);
  if (width === undefined && height === undefined) return undefined;
  return {
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
  };
}

/**
 * The caps the caller set, by option name (`maxSize 200`, `maxWidth 800 ×
 * maxHeight 2000`), for the shrink warning: it names what to raise.
 */
export function limitText(caps: RenderCaps): string {
  const set = (['maxSize', 'maxWidth', 'maxHeight'] as const)
    .filter((k) => caps[k] !== undefined)
    .map((k) => `${k} ${caps[k]}`);
  return set.length ? set.join(' × ') : 'the size caps';
}

/** Width and height from a PNG's IHDR chunk. */
export function readPngSize(png: Uint8Array): { width: number; height: number } {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (png.length < 24 || sig.some((v, i) => png[i] !== v)) {
    throw new Error('Not a PNG.');
  }
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/**
 * Requests whose failure changes what the render shows (worth a warning).
 *
 * A font request the page itself cancelled (`net::ERR_ABORTED`: Penpot's
 * workspace drops its `gfonts/css` fetch when the canvas takes over) is not
 * one: the render loads the faces it draws with on its own, and a face that
 * really fails is reported by the font check after the render.
 */
export function isMeaningfulFailure(url: string, loc: PenpotLocation, errorText = ''): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.origin !== loc.origin) return true;
  const rel = u.pathname.slice(loc.basePath.length);
  const font = rel.startsWith('internal/gfonts/') || rel.startsWith('fonts/');
  if (font && /ERR_ABORTED/i.test(errorText)) return false;
  return (
    rel.startsWith('api/') ||
    rel.startsWith('assets/') ||
    rel.startsWith('internal/gfonts/') ||
    rel.startsWith('fonts/') ||
    rel.endsWith('.wasm')
  );
}

/** URL without its query string, for warnings (asset URLs carry no secrets, but stay short). */
export function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return url.slice(0, 200);
  }
}
