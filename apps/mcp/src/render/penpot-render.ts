/**
 * Screenshots drawn by the Penpot instance itself.
 *
 * Drives the instance's public `render.html?route=objects` page (the page
 * Penpot's exporter screenshots) in an isolated headless Chromium. Auth is
 * the personal access token, injected as `Authorization: Token …` into the
 * page's same-origin API and asset requests, so no session cookie is needed.
 *
 * Nothing of Penpot is imported: we only load its page over HTTP and read
 * the DOM it produces (`#screenshot-<id>`: an `<svg>` for the SVG renderer, a
 * `<canvas>` whose id is set after drawing for the wasm renderer).
 *
 * Any failure is a `PenpotRenderError` with a `code`; callers fall back to
 * the converter preview and mark it approximate.
 */
import type { Page, Request, Response } from 'playwright';
import { renderBrowser, type RenderContext } from './browser.ts';
import {
  callInPage,
  COMPOSE_SOURCE,
  MEASURE_SOURCE,
  SETTLE_SOURCE,
  STATUS_SOURCE,
  SVG_EXPORT_SOURCE,
  TRIGGER_SOURCE,
} from './page-scripts.ts';
import {
  buildRenderQuery,
  chooseRenderer,
  clampRegion,
  errorCodeForStatus,
  fitToMaxSize,
  isMeaningfulFailure,
  layoutObjects,
  pageRegionIn,
  paintOrder,
  parsePenpotLocation,
  parseViewBox,
  PenpotRenderError,
  readPngSize,
  ROOT_ID,
  rootChildren,
  shortUrl,
  wasmRenderScale,
  type Box,
  type PenpotLocation,
  type PenpotRenderer,
  type PlacedObject,
  type PlanShape,
  type RenderLimit,
  type RenderRegion,
  type RendererChoice,
} from './plan.ts';
import { fetchPageObjects, fetchTeamFeatures } from './rpc.ts';

export { PenpotRenderError, isPenpotRenderError } from './plan.ts';
export type { PenpotRenderErrorCode, PenpotRenderer, RendererChoice } from './plan.ts';

export interface RenderWithPenpotOptions {
  /** Penpot instance, e.g. `http://localhost:3450` or `https://design.penpot.app`. */
  baseUrl: string;
  /** Personal access token. Sent only to `baseUrl`. */
  token: string;
  fileId: string;
  pageId: string;
  /** One board/shape. */
  objectId?: string;
  /**
   * Several objects, composed at their canvas positions in paint order.
   * With neither `objectId` nor `objectIds`, every visible top-level shape
   * of the page is rendered (the page region they cover).
   */
  objectIds?: string[];
  /** Device pixels per design px. Default 1. */
  scale?: number;
  /** Largest side of the PNG in device px; the render is shrunk to fit. */
  maxSize?: number;
  /** Width / height caps of the PNG in device px, each on its own (with `maxSize`, the smaller wins). */
  maxWidth?: number;
  maxHeight?: number;
  /** Only this window of the content (design px from its top-left), clipped in the page. */
  region?: RenderRegion;
  /**
   * Only this box of the page (canvas design px), clamped to the content;
   * ignored with `region`. Composite renders use it to show what changed
   * without the whole of the neighbours drawn over it.
   */
  pageRegion?: Box;
  /** `auto` (default) uses wasm when the team has `render-wasm/v1`, like the editor. */
  renderer?: RendererChoice;
  /** CSS colour under the render. Default transparent, like a Penpot PNG export. */
  background?: string;
  /** Whole-render deadline. Default 45 s (a cold dev build needs several seconds). */
  timeoutMs?: number;
}

export interface PenpotRenderResult {
  png: Buffer;
  /** PNG size in device pixels. */
  width: number;
  height: number;
  /** Device pixels per design px actually used (lower than `scale` when `maxSize` shrank it). */
  scale: number;
  /** Canvas-space box the PNG covers, in design px, when known. */
  bounds?: Box;
  /** Size of the whole content in design px (the PNG may show only `region` of it). */
  content: { width: number; height: number };
  /** The window shown, clamped, in design px from the content's top-left (with `region`). */
  region?: Box;
  renderer: PenpotRenderer;
  objectIds: string[];
  warnings: string[];
  timings: {
    totalMs: number;
    /** Whether a pre-loaded render page was used. */
    warm: boolean;
    /** Milliseconds per phase: api, draw (until Penpot drew every object), settle, capture. */
    phases: Record<string, number>;
  };
}

const DEFAULT_TIMEOUT_MS = 45_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class Deadline {
  readonly at: number;
  constructor(ms: number) {
    this.at = Date.now() + ms;
  }
  left(): number {
    return Math.max(1, this.at - Date.now());
  }
  check(what: string): void {
    if (Date.now() >= this.at) {
      throw new PenpotRenderError('timeout', `Penpot render timed out while ${what}.`);
    }
  }
}

/** Errors raised because the wasm renderer could not start (WebGL missing, …). */
const wasmInitErrors = new WeakSet<Error>();

/** Network bookkeeping for one page: in-flight requests and failures. */
class NetTracker {
  readonly inflight = new Set<Request>();
  seq = 0;
  readonly warnings = new Set<string>();
  readonly blockedHosts = new Set<string>();
  fatal: PenpotRenderError | null = null;
  private waiters: Array<() => void> = [];
  private failWaiters: Array<(e: PenpotRenderError) => void> = [];

  constructor(
    page: Page,
    private readonly loc: PenpotLocation,
  ) {
    page.on('request', (req) => {
      const from = req.redirectedFrom();
      if (from) this.inflight.delete(from);
      this.inflight.add(req);
      this.seq++;
    });
    page.on('requestfinished', (req) => this.done(req));
    page.on('requestfailed', (req) => {
      const text = req.failure()?.errorText ?? 'failed';
      if (/BLOCKED_BY_CLIENT/i.test(text)) {
        try {
          this.blockedHosts.add(new URL(req.url()).host);
        } catch {
          /* ignore */
        }
      } else if (isMeaningfulFailure(req.url(), this.loc, text)) {
        this.warnings.add(`${req.method()} ${shortUrl(req.url())} failed (${text}).`);
      }
      this.done(req);
    });
    page.on('response', (res) => this.onResponse(res));
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const text = msg.text();
      if (/Error initializing canvas context|viewer-canvas-failed|WebGL/i.test(text)) {
        const err = new PenpotRenderError('render-failed', `Penpot wasm renderer failed: ${text}`);
        wasmInitErrors.add(err);
        this.fail(err);
      }
    });
    page.on('pageerror', (err) => {
      this.warnings.add(`Page error in Penpot render: ${err.message.slice(0, 300)}`);
    });
  }

  private onResponse(res: Response): void {
    const status = res.status();
    if (status < 400) return;
    const url = res.url();
    if (/\/(get-page|get-font-variants)(\?|$)/.test(new URL(url).pathname + '?')) {
      const code = errorCodeForStatus(status);
      this.fail(
        new PenpotRenderError(
          code,
          `Penpot render page could not load the design (HTTP ${status} on ${shortUrl(url)})` +
            (code === 'unauthorized' ? ': the access token was rejected by the page API.' : '.'),
        ),
      );
      return;
    }
    if (isMeaningfulFailure(url, this.loc)) {
      this.warnings.add(`${res.request().method()} ${shortUrl(url)} → HTTP ${status}.`);
    }
  }

  private done(req: Request): void {
    this.inflight.delete(req);
    if (this.inflight.size === 0) {
      const ws = this.waiters;
      this.waiters = [];
      for (const w of ws) w();
    }
  }

  fail(err: PenpotRenderError): void {
    if (this.fatal) return;
    this.fatal = err;
    const ws = this.failWaiters;
    this.failWaiters = [];
    for (const w of ws) w(err);
  }

  /**
   * Settle like `p`, unless a fatal failure is seen first. Both sides get a
   * handler, so whichever loses never surfaces as an unhandled rejection.
   */
  race<T>(p: Promise<T>): Promise<T> {
    p.catch(() => undefined);
    const failed = new Promise<never>((_, reject) => {
      if (this.fatal) reject(this.fatal);
      else this.failWaiters.push(reject);
    });
    failed.catch(() => undefined);
    return Promise.race([p, failed]);
  }

  idle(deadline: Deadline): Promise<void> {
    if (this.inflight.size === 0) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const pending = [...this.inflight].map((r) => shortUrl(r.url())).slice(0, 5);
        reject(
          new PenpotRenderError(
            'timeout',
            `Penpot render timed out waiting for ${this.inflight.size} request(s): ${pending.join(', ')}`,
          ),
        );
      }, deadline.left());
      this.waiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

interface Measured {
  id: string;
  kind: 'svg' | 'canvas' | 'missing';
  width?: number;
  height?: number;
  viewBox?: string | null;
}

interface PreparedTarget {
  objectIds: string[];
  objects: Record<string, PlanShape>;
}

async function prepareTarget(
  loc: PenpotLocation,
  opts: RenderWithPenpotOptions,
): Promise<PreparedTarget> {
  const single = opts.objectId ?? (opts.objectIds?.length === 1 ? opts.objectIds[0] : undefined);
  if (single) {
    const { objects } = await fetchPageObjects(loc, opts.token, opts.fileId, opts.pageId, single);
    if (!objects?.[single]) {
      throw new PenpotRenderError('not-found', `Shape ${single} not found on page ${opts.pageId}.`);
    }
    return { objectIds: [single], objects };
  }
  const { objects } = await fetchPageObjects(loc, opts.token, opts.fileId, opts.pageId);
  if (!objects?.[ROOT_ID]) {
    throw new PenpotRenderError(
      'not-found',
      `Page ${opts.pageId} not found in file ${opts.fileId}.`,
    );
  }
  let ids: string[];
  if (opts.objectIds && opts.objectIds.length > 0) {
    const missing = opts.objectIds.filter((id) => !objects[id]);
    if (missing.length) {
      throw new PenpotRenderError(
        'not-found',
        `Shape(s) not found on page ${opts.pageId}: ${missing.join(', ')}.`,
      );
    }
    ids = paintOrder([...new Set(opts.objectIds)], objects);
  } else {
    ids = rootChildren(objects);
    if (ids.length === 0) {
      throw new PenpotRenderError('not-found', `Page ${opts.pageId} has no visible shapes.`);
    }
  }
  return { objectIds: ids, objects };
}

function validate(opts: RenderWithPenpotOptions): void {
  for (const [k, v] of [
    ['fileId', opts.fileId],
    ['pageId', opts.pageId],
    ['objectId', opts.objectId],
    ...(opts.objectIds ?? []).map((id) => ['objectIds', id] as const),
  ] as const) {
    if (v !== undefined && !UUID_RE.test(v)) {
      throw new PenpotRenderError('invalid-input', `${k} must be a UUID, got "${v}".`);
    }
  }
  if (!opts.token)
    throw new PenpotRenderError('invalid-input', 'A Penpot access token is required.');
  const scale = opts.scale ?? 1;
  if (!(scale > 0 && scale <= 8)) {
    throw new PenpotRenderError('invalid-input', `scale must be in (0, 8], got ${scale}.`);
  }
  if (opts.background !== undefined && !/^[#\w\s(),.%-]{1,64}$/.test(opts.background)) {
    throw new PenpotRenderError(
      'invalid-input',
      `background must be a CSS colour, got "${opts.background}".`,
    );
  }
  for (const k of ['maxSize', 'maxWidth', 'maxHeight'] as const) {
    const v = opts[k];
    if (v !== undefined && !(v >= 1))
      throw new PenpotRenderError('invalid-input', `${k} must be ≥ 1, got ${v}.`);
  }
}

/** The PNG caps of `opts`: per axis, the smaller of `maxSize` and `maxWidth` / `maxHeight`. */
function renderLimit(opts: RenderWithPenpotOptions): RenderLimit | undefined {
  const min = (a?: number, b?: number) =>
    a === undefined ? b : b === undefined ? a : Math.min(a, b);
  const width = min(opts.maxSize, opts.maxWidth);
  const height = min(opts.maxSize, opts.maxHeight);
  if (width === undefined && height === undefined) return undefined;
  return {
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
  };
}

/** `width 800 × height 2000`, for the shrink note. */
function limitText(opts: RenderWithPenpotOptions): string {
  const l = renderLimit(opts);
  if (!l || typeof l === 'number') return 'the caps';
  return [
    l.width !== undefined ? `width ${l.width}` : '',
    l.height !== undefined ? `height ${l.height}` : '',
  ]
    .filter(Boolean)
    .join(' × ');
}

/** Start the render on `page`: trigger on a warm page, else navigate. */
async function startRender(
  page: Page,
  warm: boolean,
  loc: PenpotLocation,
  query: string,
  deadline: Deadline,
  warnings: string[],
): Promise<void> {
  if (warm) {
    try {
      await callInPage(page, TRIGGER_SOURCE, query);
      return;
    } catch (err) {
      warnings.push(
        `Warm render trigger failed, reloaded the page instead (${err instanceof Error ? err.message : String(err)}).`,
      );
    }
  }
  let res;
  try {
    res = await page.goto(`${loc.renderUrl}?${query}`, {
      waitUntil: 'commit',
      timeout: deadline.left(),
    });
  } catch (err) {
    throw new PenpotRenderError(
      'unavailable',
      `Could not open ${loc.renderUrl}: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
  if (!res || !res.ok()) {
    throw new PenpotRenderError(
      'unavailable',
      `${loc.renderUrl} answered HTTP ${res?.status() ?? '?'}; this instance does not serve Penpot's render page.`,
    );
  }
}

/**
 * Wait until Penpot drew every object; returns the ids drawn. `partial`:
 * at the deadline, the ones drawn by then (one layer Penpot cannot draw
 * must not hold the others back) — still a timeout when none is.
 */
async function waitForObjects(
  page: Page,
  ids: string[],
  tag: 'svg' | 'canvas',
  tracker: NetTracker,
  deadline: Deadline,
  partial = false,
): Promise<string[]> {
  const poll = (async () => {
    for (;;) {
      const status = (await callInPage(page, STATUS_SOURCE, { ids, tag })) as {
        present: number;
        drawn: string[];
        error: string | null;
      };
      if (status.error) {
        throw new PenpotRenderError('render-failed', `Penpot render page: ${status.error}`);
      }
      if (status.present === ids.length) return status.drawn;
      if (partial && status.drawn.length && Date.now() >= deadline.at) return status.drawn;
      deadline.check(
        `waiting for Penpot to draw ${ids.length - status.present} of ${ids.length} object(s)`,
      );
      await new Promise((r) => setTimeout(r, 25));
    }
  })();
  return tracker.race(poll);
}

async function settle(
  page: Page,
  ids: string[],
  tracker: NetTracker,
  deadline: Deadline,
): Promise<{ failedFonts: string[] }> {
  for (let round = 0; round < 50; round++) {
    await tracker.race(tracker.idle(deadline));
    const seq = tracker.seq;
    const res = (await callInPage(page, SETTLE_SOURCE, ids)) as { failedFonts: string[] };
    if (tracker.fatal) throw tracker.fatal;
    if (tracker.inflight.size === 0 && tracker.seq === seq) return res;
    deadline.check('waiting for fonts and images');
  }
  throw new PenpotRenderError('timeout', 'Penpot render never settled (requests kept starting).');
}

interface PageRun {
  page: Page;
  tracker: NetTracker;
  warm: boolean;
  rc: RenderContext;
  /** The objects drawn (all of them unless `partial`). */
  drawn: string[];
}

/** Open a page in `rc`, start the render, wait until every object is drawn. */
async function runRender(
  rc: RenderContext,
  query: string,
  ids: string[],
  tag: 'svg' | 'canvas',
  deadline: Deadline,
  warnings: string[],
  abortOn: Promise<unknown>,
  partial = false,
): Promise<PageRun> {
  const { page, warm } = await rc.acquire();
  const tracker = new NetTracker(page, rc.loc);
  // The API pre-flight runs alongside; its failure (not found, bad token)
  // ends the wait at once instead of at the deadline.
  abortOn.catch((err: unknown) =>
    tracker.fail(
      err instanceof PenpotRenderError
        ? err
        : new PenpotRenderError('unavailable', err instanceof Error ? err.message : String(err)),
    ),
  );
  try {
    await startRender(page, warm, rc.loc, query, deadline, warnings);
    const drawn = await waitForObjects(page, ids, tag, tracker, deadline, partial);
    return { page, tracker, warm, rc, drawn };
  } catch (err) {
    await page.close().catch(() => undefined);
    throw err;
  }
}

function release(run: PageRun): void {
  void run.page.close().catch(() => undefined);
  // Pre-load the next page once this render is out of the way.
  setImmediate(() => run.rc.prewarm());
}

async function renderWith(
  renderer: PenpotRenderer,
  loc: PenpotLocation,
  opts: RenderWithPenpotOptions,
  ids: string[],
  targetP: Promise<PreparedTarget>,
  deadline: Deadline,
  warnings: string[],
  phases: Record<string, number>,
): Promise<Omit<PenpotRenderResult, 'timings' | 'warnings'> & { warm: boolean }> {
  let mark = performance.now();
  const lap = (name: string) => {
    const now = performance.now();
    phases[name] = Math.round((phases[name] ?? 0) + now - mark);
    mark = now;
  };
  const scale = opts.scale ?? 1;
  // SVG scales with the device pixel ratio; wasm draws its canvas at `scale` itself.
  const dpr = renderer === 'svg' ? scale : 1;
  const renderScale = renderer === 'wasm' ? wasmRenderScale(scale, ids.length) : 1;
  const rc = await renderBrowser.context(loc, opts.token, dpr);
  const query = buildRenderQuery({
    fileId: opts.fileId,
    pageId: opts.pageId,
    objectIds: ids,
    renderer,
    scale: renderScale,
  });
  // A wasm canvas has no viewBox, so it does not say how far shadows, blur
  // or overflowing children pushed its box past the selrect. With several
  // objects to place, draw them with the SVG renderer first on the same
  // page (same data, ~50 ms), read the viewBoxes, then redraw with wasm.
  const svgFirst = renderer === 'wasm' && ids.length > 1;
  const svgOffsets = new Map<string, { x: number; y: number }>();
  const firstQuery = svgFirst
    ? buildRenderQuery({
        fileId: opts.fileId,
        pageId: opts.pageId,
        objectIds: ids,
        renderer: 'svg',
      })
    : query;
  const run = await runRender(
    rc,
    firstQuery,
    ids,
    renderer === 'wasm' && !svgFirst ? 'canvas' : 'svg',
    deadline,
    warnings,
    targetP,
  );
  try {
    if (svgFirst) {
      for (const m of (await callInPage(run.page, MEASURE_SOURCE, ids)) as Measured[]) {
        const vb = parseViewBox(m.viewBox);
        if (vb) svgOffsets.set(m.id, { x: vb.x, y: vb.y });
      }
      await callInPage(run.page, TRIGGER_SOURCE, query);
      await waitForObjects(run.page, ids, 'canvas', run.tracker, deadline);
    }
    const target = await targetP;
    lap('draw');
    const { failedFonts } = await settle(run.page, ids, run.tracker, deadline);
    lap('settle');
    for (const f of failedFonts) warnings.push(`Font "${f}" failed to load in the Penpot render.`);

    const measured = (await callInPage(run.page, MEASURE_SOURCE, ids)) as Measured[];
    const placed: PlacedObject[] = [];
    let offsetsKnown = true;
    for (const m of measured) {
      if (m.kind === 'missing' || !m.width || !m.height) {
        throw new PenpotRenderError('render-failed', `Penpot drew nothing for shape ${m.id}.`);
      }
      const sel = target.objects[m.id]?.selrect;
      const width = m.kind === 'canvas' ? m.width / renderScale : m.width;
      const height = m.kind === 'canvas' ? m.height / renderScale : m.height;
      const vb = parseViewBox(m.viewBox) ?? svgOffsets.get(m.id);
      // A single canvas larger than its selrect: the PNG is right, only its
      // canvas position is unknown.
      if (
        m.kind === 'canvas' &&
        !vb &&
        (!sel || Math.abs(width - sel.width) > 0.5 || Math.abs(height - sel.height) > 0.5)
      ) {
        offsetsKnown = false;
      }
      placed.push({
        id: m.id,
        x: sel?.x ?? 0,
        y: sel?.y ?? 0,
        vbX: vb?.x ?? 0,
        vbY: vb?.y ?? 0,
        width,
        height,
      });
    }
    const layout = layoutObjects(placed);
    const content = { width: layout.bounds.width, height: layout.bounds.height };
    const region = opts.region
      ? clampRegion(opts.region, content.width, content.height)
      : opts.pageRegion
        ? pageRegionIn(opts.pageRegion, layout.bounds)
        : undefined;
    const view = region ?? { x: 0, y: 0, ...content };
    const fit = fitToMaxSize(view.width, view.height, scale, renderLimit(opts));
    // CSS px per design px inside the page.
    const k = renderer === 'svg' ? fit.fit : fit.effectiveScale;
    // A region shifts the objects; the composite's overflow clips the rest.
    await callInPage(run.page, COMPOSE_SOURCE, {
      placements: layout.placements.map((p) => ({
        ...p,
        left: p.left - view.x,
        top: p.top - view.y,
      })),
      k,
      width: fit.pixelWidth / dpr,
      height: fit.pixelHeight / dpr,
      background: opts.background ?? null,
    });
    const png = await run.page.locator('#penpot-tools-composite').screenshot({
      type: 'png',
      omitBackground: !opts.background,
      animations: 'disabled',
      timeout: deadline.left(),
    });
    const size = readPngSize(png);
    lap('capture');
    if (fit.fit < 1) {
      warnings.push(
        `Shrunk to ${size.width}×${size.height} px (${fit.effectiveScale.toFixed(3)}x) to fit ${limitText(opts)}.`,
      );
    }
    for (const w of run.tracker.warnings) warnings.push(w);
    if (run.tracker.blockedHosts.size) {
      warnings.push(
        `Blocked requests to ${[...run.tracker.blockedHosts].join(', ')} (only ${loc.origin} is reachable from the render).`,
      );
    }
    return {
      png,
      width: size.width,
      height: size.height,
      scale: fit.effectiveScale,
      bounds: offsetsKnown
        ? { ...view, x: layout.bounds.x + view.x, y: layout.bounds.y + view.y }
        : undefined,
      content,
      ...(region ? { region } : {}),
      renderer,
      objectIds: ids,
      warm: run.warm,
    };
  } finally {
    release(run);
  }
}

/**
 * Render one board/shape, several objects, or a whole page with the Penpot
 * instance's own renderer. Throws `PenpotRenderError` when it cannot.
 */
export async function renderWithPenpot(opts: RenderWithPenpotOptions): Promise<PenpotRenderResult> {
  const t0 = performance.now();
  validate(opts);
  const loc = parsePenpotLocation(opts.baseUrl);
  const deadline = new Deadline(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const warnings: string[] = [];

  renderBrowser.begin();
  try {
    const wantsFeatures = !opts.renderer || opts.renderer === 'auto';
    const featuresP = wantsFeatures
      ? fetchTeamFeatures(loc, opts.token, opts.fileId)
      : Promise.resolve(undefined);
    const targetP = prepareTarget(loc, opts);
    targetP.catch(() => undefined);
    // One object: draw while the pre-flight read runs (it only adds the
    // canvas position and a fast not-found). Several: the read picks them.
    const single = opts.objectId ?? (opts.objectIds?.length === 1 ? opts.objectIds[0] : undefined);
    const ids = single ? [single] : (await targetP).objectIds;
    const renderer = chooseRenderer(opts.renderer, await featuresP);
    const phases: Record<string, number> = { api: Math.round(performance.now() - t0) };
    let result;
    try {
      result = await renderWith(renderer, loc, opts, ids, targetP, deadline, warnings, phases);
    } catch (err) {
      if (renderer === 'wasm' && wasmInitErrors.has(err as Error) && opts.renderer !== 'wasm') {
        warnings.push(
          `Penpot's wasm renderer is not available in headless Chromium here (${(err as Error).message}); used its SVG renderer instead.`,
        );
        result = await renderWith('svg', loc, opts, ids, targetP, deadline, warnings, phases);
      } else {
        throw err;
      }
    }
    const { warm, ...rest } = result;
    return {
      ...rest,
      warnings,
      timings: { totalMs: Math.round(performance.now() - t0), warm, phases },
    };
  } catch (err) {
    if (err instanceof PenpotRenderError) throw err;
    const message = err instanceof Error ? err.message : String(err);
    if (err instanceof Error && err.name === 'TimeoutError') {
      throw new PenpotRenderError('timeout', `Penpot render timed out: ${message}`, { cause: err });
    }
    throw new PenpotRenderError('render-failed', `Penpot render failed: ${message}`, {
      cause: err,
    });
  } finally {
    renderBrowser.end();
  }
}

export interface RenderEachOptions {
  baseUrl: string;
  token: string;
  fileId: string;
  pageId: string;
  /** The objects, each rendered on its own (transparent background). */
  objectIds: string[];
  /** `png`: the team's renderer (as the editor); `svg`: Penpot's SVG renderer's DOM. */
  format: 'png' | 'svg';
  /** Device pixels per design px (png). Default 1. */
  scale?: number;
  renderer?: RendererChoice;
  /** Objects per page load. Default 24. */
  chunk?: number;
  /** Deadline per page load. Default 45 s. */
  timeoutMs?: number;
  /**
   * Deadline of a layer rendered alone, after its chunk failed (one layer
   * Penpot cannot render must not take the others down). Default 15 s.
   */
  layerTimeoutMs?: number;
  /**
   * When the whole call must be done (epoch ms; default 60 s from its
   * start): layers not tried by then come back with an `error` starting
   * "not tried". A caller rendering several pages passes one shared value.
   */
  endAt?: number;
}

export interface RenderEachItem {
  id: string;
  png?: Buffer;
  svg?: string;
  /** Pixels (png) or design px (svg). */
  width: number;
  height: number;
  /** svg: `<text>` / `<foreignObject>` texts in it, the fonts they name, images not inlined. */
  texts?: number;
  foreign?: number;
  fonts?: string[];
  failedImages?: number;
  /** This object failed; the others are still rendered. */
  error?: string;
  /** Not drawn when its chunk's time was up (the others drawn were kept): worth a try alone. */
  timedOut?: boolean;
}

export interface RenderEachResult {
  renderer: PenpotRenderer;
  items: RenderEachItem[];
  warnings: string[];
  totalMs: number;
}

/** Capturing the objects drawn when their chunk's wait timed out. */
const CAPTURE_MS = 10_000;

/** Deadline of a layer rendered alone after its chunk failed. */
const LAYER_TIMEOUT_MS = 15_000;

/** A whole render call, first attempts and retries alike (an MCP call must end). */
export const RENDER_BUDGET_MS = 60_000;

/** A chunk's try (the page load): well under the budget, the rest is for retries. */
export const CHUNK_TRY_MS = 20_000;

/** Less time than this left: the rest is not tried. */
const MIN_TRY_MS = 2_000;

export interface IsolateOptions {
  /** Deadline of a layer rendered alone. */
  layerMs: number;
  /** Deadline of a chunk (the page load) when the budget allows it. */
  chunkMs: number;
  /** When everything must be done (epoch ms, `now`'s clock). */
  endAt: number;
  now?: () => number;
}

/**
 * `ids` rendered `size` at a time by `render`, each chunk within `chunkMs`
 * (a short first try: one layer Penpot cannot draw must not eat the
 * budget). What a chunk did not draw in time (`timedOut`; the ones drawn
 * are kept), or a chunk that failed outright, is rendered again one layer
 * at a time (deadline `layerMs`), so a bad layer costs only itself and
 * good ones render by Penpot whatever their order. Every try gets at most
 * the time left before `endAt`; what is not tried in time — or after two
 * layers in a row failed alone — comes back with an `error` starting "not
 * tried". Throws for invalid input, and when nothing renders at all before
 * the budget runs out (the page is broken, not a layer).
 */
export async function renderIsolated(
  ids: string[],
  size: number,
  render: (chunk: string[], timeoutMs?: number) => Promise<RenderEachItem[]>,
  o: IsolateOptions,
  warnings: string[],
): Promise<RenderEachItem[]> {
  const now = o.now ?? Date.now;
  const start = now();
  const left = () => o.endAt - now();
  const items: RenderEachItem[] = [];
  let rendered = 0;
  let firstErr: unknown;
  let stop = '';
  let budget = false;
  const skip = (list: string[]) => {
    for (const id of list) items.push({ id, width: 0, height: 0, error: stop });
  };
  const budgetGone = () => {
    if (left() >= MIN_TRY_MS) return false;
    if (!stop) {
      stop = `not tried: the render's time budget (${Math.round((o.endAt - start) / 1000)} s) was used up`;
      budget = true;
    }
    return true;
  };
  const invalid = (err: unknown) =>
    err instanceof PenpotRenderError && err.code === 'invalid-input';
  for (let i = 0; i < ids.length; i += size) {
    const chunk = ids.slice(i, i + size);
    if (stop || budgetGone()) {
      skip(chunk);
      continue;
    }
    let alone: string[];
    try {
      const got = await render(chunk, Math.min(o.chunkMs, left()));
      const late = got.filter((x) => x.timedOut);
      const done = got.filter((x) => !x.timedOut);
      rendered += done.filter((x) => !x.error).length;
      items.push(...done);
      if (!late.length) continue;
      alone = late.map((x) => x.id);
      warnings.push(
        `Penpot did not draw ${alone.length} of ${chunk.length} layer(s) in time; tried them one at a time.`,
      );
    } catch (err) {
      if (invalid(err)) throw err;
      firstErr ??= err;
      const msg = err instanceof Error ? err.message : String(err);
      if (chunk.length === 1) {
        items.push({ id: chunk[0]!, width: 0, height: 0, error: msg });
        continue;
      }
      warnings.push(
        `Penpot's render of ${chunk.length} layers together failed (${msg}); rendered them one at a time.`,
      );
      alone = chunk;
    }
    let inARow = 0;
    for (const [k, id] of alone.entries()) {
      if (inARow >= 2) {
        // nothing rendered at all: the page is broken, not two layers
        if (!rendered) throw firstErr;
        stop = 'not tried: 2 layers in a row failed alone before it';
      }
      if (stop || budgetGone()) {
        skip(alone.slice(k));
        break;
      }
      try {
        const got = await render([id], Math.min(o.layerMs, left()));
        rendered += got.filter((x) => !x.error).length;
        items.push(...got.map(({ timedOut: _t, ...x }) => x));
        inARow = 0;
      } catch (err) {
        if (invalid(err)) throw err;
        firstErr ??= err;
        inARow++;
        items.push({
          id,
          width: 0,
          height: 0,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }
  // nothing rendered and the budget did not cut it short: the page is broken
  if (!rendered && firstErr && !budget) throw firstErr;
  if (stop)
    warnings.push(
      `${items.filter((x) => x.error?.startsWith('not tried')).length} layer(s) ${stop.slice('not tried: '.length)}: not rendered by Penpot.`,
    );
  // keep the caller's order
  const at = new Map(ids.map((id, k) => [id, k]));
  return items.sort((a, b) => (at.get(a.id) ?? 0) - (at.get(b.id) ?? 0));
}

/**
 * Render each object on its own — the files an export writes — loading the
 * render page once per `chunk` objects instead of once per object. PNG with
 * the team's renderer (wasm falls back to SVG as in `renderWithPenpot`);
 * SVG: the cleaned `<svg>` Penpot's SVG renderer drew (what its exporter
 * serialises). Throws `PenpotRenderError` when the page cannot render at all;
 * a single object that fails is an item with `error`.
 */
export async function renderEachWithPenpot(opts: RenderEachOptions): Promise<RenderEachResult> {
  const t0 = performance.now();
  validate({ ...opts, objectId: undefined });
  const loc = parsePenpotLocation(opts.baseUrl);
  const warnings: string[] = [];
  renderBrowser.begin();
  try {
    const features =
      opts.format === 'png' && (!opts.renderer || opts.renderer === 'auto')
        ? await fetchTeamFeatures(loc, opts.token, opts.fileId)
        : undefined;
    let renderer: PenpotRenderer =
      opts.format === 'svg' ? 'svg' : chooseRenderer(opts.renderer, features);
    const target = await prepareTarget(loc, { ...opts, objectId: undefined });
    const items: RenderEachItem[] = [];
    const size = opts.chunk ?? 24;
    const ids = [...new Set(opts.objectIds)];
    const render = async (chunk: string[], timeoutMs?: number) => {
      const o = timeoutMs ? { ...opts, timeoutMs } : opts;
      try {
        return await renderChunk(renderer, loc, o, chunk, target, warnings);
      } catch (err) {
        if (renderer === 'wasm' && wasmInitErrors.has(err as Error) && opts.renderer !== 'wasm') {
          warnings.push(
            `Penpot's wasm renderer is not available in headless Chromium here (${(err as Error).message}); used its SVG renderer instead.`,
          );
          renderer = 'svg';
          return renderChunk(renderer, loc, o, chunk, target, warnings);
        }
        throw err;
      }
    };
    items.push(
      ...(await renderIsolated(
        ids,
        size,
        render,
        {
          layerMs: opts.layerTimeoutMs ?? LAYER_TIMEOUT_MS,
          chunkMs: Math.min(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, CHUNK_TRY_MS),
          endAt: opts.endAt ?? Date.now() + RENDER_BUDGET_MS,
        },
        warnings,
      )),
    );
    return { renderer, items, warnings, totalMs: Math.round(performance.now() - t0) };
  } catch (err) {
    if (err instanceof PenpotRenderError) throw err;
    throw new PenpotRenderError(
      'render-failed',
      `Penpot render failed: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  } finally {
    renderBrowser.end();
  }
}

interface SvgExport {
  svg: string;
  texts: number;
  foreign: number;
  fonts: string[];
  failedImages: number;
}

async function renderChunk(
  renderer: PenpotRenderer,
  loc: PenpotLocation,
  opts: RenderEachOptions,
  ids: string[],
  target: PreparedTarget,
  warnings: string[],
): Promise<RenderEachItem[]> {
  const deadline = new Deadline(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const scale = opts.format === 'png' ? (opts.scale ?? 1) : 1;
  const dpr = renderer === 'svg' ? scale : 1;
  const renderScale = renderer === 'wasm' ? wasmRenderScale(scale, ids.length) : 1;
  const rc = await renderBrowser.context(loc, opts.token, dpr);
  const query = buildRenderQuery({
    fileId: opts.fileId,
    pageId: opts.pageId,
    objectIds: ids,
    renderer,
    scale: renderScale,
  });
  // several objects: at the deadline, keep the ones drawn
  const run = await runRender(
    rc,
    query,
    ids,
    renderer === 'wasm' ? 'canvas' : 'svg',
    deadline,
    warnings,
    Promise.resolve(target),
    ids.length > 1,
  );
  const drawn = new Set(run.drawn);
  const out: RenderEachItem[] = ids
    .filter((id) => !drawn.has(id))
    .map((id) => ({
      id,
      width: 0,
      height: 0,
      error: `Penpot did not draw it within ${Math.round((opts.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 1000)} s`,
      timedOut: true,
    }));
  const ready = ids.filter((id) => drawn.has(id));
  // the wait used the deadline up: capturing what was drawn gets its own
  const capture = out.length ? new Deadline(CAPTURE_MS) : deadline;
  try {
    try {
      const { failedFonts } = await settle(run.page, ready, run.tracker, capture);
      for (const f of failedFonts)
        warnings.push(`Font "${f}" failed to load in the Penpot render.`);
    } catch (err) {
      // an object still loading must not cost the ones drawn
      if (!out.length) throw err;
    }
    const measured = (await callInPage(run.page, MEASURE_SOURCE, ready)) as Measured[];
    for (const m of measured) {
      if (m.kind === 'missing' || !m.width || !m.height) {
        out.push({ id: m.id, width: 0, height: 0, error: 'Penpot drew nothing for it.' });
        continue;
      }
      try {
        if (opts.format === 'svg') {
          const r = (await callInPage(run.page, SVG_EXPORT_SOURCE, m.id)) as SvgExport | null;
          if (!r) throw new Error('no <svg> for it in the render page');
          out.push({
            id: m.id,
            width: m.width,
            height: m.height,
            ...r,
            svg: tidySvgNumbers(r.svg),
          });
          continue;
        }
        const width = m.kind === 'canvas' ? m.width / renderScale : m.width;
        const height = m.kind === 'canvas' ? m.height / renderScale : m.height;
        const fit = fitToMaxSize(width, height, scale);
        const k = renderer === 'svg' ? 1 : fit.effectiveScale;
        await callInPage(run.page, COMPOSE_SOURCE, {
          placements: [{ id: m.id, left: 0, top: 0, width, height }],
          k,
          width: fit.pixelWidth / dpr,
          height: fit.pixelHeight / dpr,
          background: null,
        });
        const png = await run.page.locator('#penpot-tools-composite').screenshot({
          type: 'png',
          omitBackground: true,
          animations: 'disabled',
          timeout: capture.left(),
        });
        const px = readPngSize(png);
        out.push({ id: m.id, png, width: px.width, height: px.height });
      } catch (err) {
        out.push({
          id: m.id,
          width: 0,
          height: 0,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    for (const w of run.tracker.warnings) if (!warnings.includes(w)) warnings.push(w);
    return out;
  } finally {
    release(run);
  }
}

/** Geometry attributes whose numbers an exported SVG rounds. */
const SVG_NUMBER_ATTRS =
  /\s(d|points|transform|viewBox|x|y|x1|x2|y1|y2|cx|cy|r|rx|ry|width|height|stroke-width|offset|fx|fy)="([^"]*)"/g;

/**
 * Coordinates in an exported SVG to 3 decimals (svgo's default), trailing
 * zeros dropped: Penpot's float noise (`59.643310546875`) out of geometry
 * attributes. Attribute values only: text content is left alone.
 */
export function tidySvgNumbers(svg: string): string {
  const round = (v: string) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return v;
    const r = Math.round(n * 1000) / 1000;
    return String(Object.is(r, -0) ? 0 : r);
  };
  return svg.replace(
    SVG_NUMBER_ATTRS,
    (_m, name: string, value: string) =>
      ` ${name}="${value.replace(/-?(?:\d+\.\d+|\.\d+|\d+)(?:e-?\d+)?/gi, round)}"`,
  );
}

/**
 * Start the browser and pre-load a render page for this instance and token,
 * so the next `renderWithPenpot` (at `scale` 1, or any scale with the wasm
 * renderer) skips the page load. Fire-and-forget: never rejects; resolves to
 * whether a warm page is ready.
 */
export async function prewarmPenpotRenderer(baseUrl: string, token: string): Promise<boolean> {
  let loc: PenpotLocation;
  try {
    loc = parsePenpotLocation(baseUrl);
  } catch {
    return false;
  }
  renderBrowser.begin();
  try {
    const rc = await renderBrowser.context(loc, token, 1);
    rc.prewarm();
    return await rc.whenWarm();
  } catch {
    return false;
  } finally {
    renderBrowser.end();
  }
}

/** Close the render browser now (tests, shutdown). Safe to call repeatedly. */
export function closePenpotRenderer(): Promise<void> {
  return renderBrowser.close();
}
