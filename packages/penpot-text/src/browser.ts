/**
 * Headless Chromium page for measuring and rendering text.
 *
 * - The browser is the process-wide one for default flags
 *   (`@penpot-tools/chromium`, shared with html-to-penpot's measurement);
 *   this module keeps its own context and one page in it, JS disabled
 *   (`javaScriptEnabled:false`; Playwright's `page.evaluate` still runs our
 *   code, page scripts never run). The browser closes after its idle period;
 *   the next call opens a new context.
 * - Every request is aborted except fonts on {@link FONT_ORIGIN}, which are
 *   served from Node: fetched once from the Penpot instance (with the token
 *   for team fonts) and cached for the life of the process.
 * - Calls are serialised; each one sets the font source for its page load.
 */
import type { Page } from 'playwright';
import { sharedChromium } from '@penpot-tools/chromium';
import type { FontEntry, FontVariant } from './fonts/types.ts';
import { fontFaceRule, fontFileFor } from './fonts/urls.ts';

/** Fake origin pages load fonts from; never reaches the network. */
export const FONT_ORIGIN = 'http://penpot-fonts.invalid/';

export interface FaceUse {
  font: FontEntry;
  variant: FontVariant;
}

export const faceKey = (f: FaceUse) => `${f.font.id}|${f.variant.id}`;

export interface FontServingOptions {
  baseUrl: string;
  token?: string;
  fetch?: typeof globalThis.fetch;
}

type FontFile = { body: Buffer; type: string };
type FontSource = (path: string) => Promise<FontFile | null>;

/** Default flags: glyph advances as html-to-penpot measures them. */
const chromium = sharedChromium({ name: 'penpot-text' });
let pagePromise: Promise<Page> | null = null;
let queue: Promise<unknown> = Promise.resolve();
let currentSource: FontSource | null = null;
const fontCache = new Map<string, Promise<FontFile | null>>();

chromium.onClose(() => {
  pagePromise = null;
});

async function openPage(): Promise<Page> {
  const browser = await chromium.browser();
  const context = await browser.newContext({
    javaScriptEnabled: false,
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
  });
  try {
    await context.route('**/*', async (route) => {
      const url = route.request().url();
      if (url.startsWith(FONT_ORIGIN) && currentSource) {
        const file = await currentSource(url.slice(FONT_ORIGIN.length)).catch(() => null);
        if (file) {
          return route.fulfill({
            status: 200,
            body: file.body,
            headers: { 'content-type': file.type, 'access-control-allow-origin': '*' },
          });
        }
      }
      return route.abort();
    });
    return await context.newPage();
  } catch (err) {
    await context.close().catch(() => undefined);
    throw err;
  }
}

/**
 * Close the text measurer's page and, unless another user (html-to-penpot's
 * measurement) holds it, the shared Chromium (tests, CLIs). Safe to call when
 * nothing is open.
 */
export async function closeTextMeasurer(): Promise<void> {
  const p = pagePromise;
  pagePromise = null;
  if (p)
    await (
      await p.catch(() => null)
    )
      ?.context()
      .close()
      .catch(() => undefined);
  await chromium.close();
}

/** Run `fn` on the shared page with `source` serving fonts. Calls never overlap. */
export function withPage<T>(source: FontSource, fn: (page: Page) => Promise<T>): Promise<T> {
  const run = () =>
    chromium.use(async () => {
      let p = pagePromise;
      if (!p) {
        const opening = openPage();
        opening.catch(() => {
          if (pagePromise === opening) pagePromise = null;
        });
        pagePromise = p = opening;
      }
      const page = await p;
      currentSource = source;
      try {
        return await fn(page);
      } finally {
        currentSource = null;
      }
    });
  const p = queue.then(run, run);
  queue = p.catch(() => undefined);
  return p;
}

const MIME: Record<string, string> = {
  truetype: 'font/ttf',
  opentype: 'font/otf',
  woff: 'font/woff',
  woff2: 'font/woff2',
};

/**
 * `@font-face` CSS for `faces` (pointing at {@link FONT_ORIGIN}) plus the
 * source that serves exactly those files from the instance. `missing` holds
 * the face keys the catalog has no file for; `paths` maps face keys to the
 * file path `source` serves (to read the bytes from Node, e.g. for metrics).
 */
export function prepareFonts(
  faces: Iterable<FaceUse>,
  opts: FontServingOptions,
): { css: string; source: FontSource; missing: Set<string>; paths: Map<string, string> } {
  const base = opts.baseUrl.replace(/\/+$/, '');
  const fetchFn = opts.fetch ?? globalThis.fetch;
  const allowed = new Map<string, { url: string; auth: boolean; type: string }>();
  const rules: string[] = [];
  const missing = new Set<string>();
  const paths = new Map<string, string>();
  for (const face of faces) {
    const file = fontFileFor(face.font, face.variant, base);
    if (!file) {
      missing.add(faceKey(face));
      continue;
    }
    allowed.set(file.path, { url: file.url, auth: file.auth, type: MIME[file.format]! });
    paths.set(faceKey(face), file.path);
    rules.push(fontFaceRule(face.font, face.variant, FONT_ORIGIN + file.path, file.format));
  }
  const source: FontSource = (path) => {
    const entry = allowed.get(path);
    if (!entry) return Promise.resolve(null);
    let p = fontCache.get(entry.url);
    if (!p) {
      p = (async () => {
        const headers: Record<string, string> = {};
        if (entry.auth && opts.token) headers['authorization'] = `Token ${opts.token}`;
        const res = await fetchFn(entry.url, { headers });
        if (!res.ok) return null;
        return { body: Buffer.from(await res.arrayBuffer()), type: entry.type };
      })().catch(() => null);
      fontCache.set(entry.url, p);
      void p.then((r) => {
        if (!r) fontCache.delete(entry.url);
      });
    }
    return p;
  };
  return { css: rules.join('\n'), source, missing, paths };
}
