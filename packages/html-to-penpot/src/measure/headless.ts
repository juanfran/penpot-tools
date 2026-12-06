import { sharedChromium, type Browser } from '@penpot-tools/chromium';
import type { MeasuredNode } from '../types';
import { WALKER_SOURCE } from './walk';
import { LIST_MARKERS_SOURCE, listMarkerWarning } from './list-markers';
import { packTops } from './tops';
import { autoFontsCssFor, type FetchOptions } from './font-loader';
import {
  blockedRequestWarnings,
  isAllowedMeasureRequest,
  MEASURE_CSP,
  sanitizeMarkup,
  SANITIZE_DOM_SOURCE,
  type MeasureNetworkPolicy,
} from './sandbox';

export type { MeasureNetworkPolicy } from './sandbox';

/**
 * Tailwind v3 preflight reset (as `apps/mcp/src/screenshot.ts`), except for
 * the root `line-height`, which stays the browser's `normal`: unstyled text
 * lays out as in a plain page, and the walker records the line box Chromium
 * used so the builder stores exactly that (`build/text.ts`
 * `paragraphLineHeights`).
 */
export const PREFLIGHT_CSS = `
*, ::before, ::after {
  box-sizing: border-box;
  border-width: 0;
  border-style: solid;
  border-color: currentColor;
}
html {
  -webkit-text-size-adjust: 100%;
  -moz-tab-size: 4;
  tab-size: 4;
  font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji";
  font-feature-settings: normal;
  font-variation-settings: normal;
}
body { margin: 0; line-height: inherit; background: transparent; }
hr { height: 0; color: inherit; border-top-width: 1px; }
h1, h2, h3, h4, h5, h6 { font-size: inherit; font-weight: inherit; }
a { color: inherit; text-decoration: inherit; }
b, strong { font-weight: bolder; }
blockquote, dl, dd, h1, h2, h3, h4, h5, h6, hr, figure, p, pre { margin: 0; }
fieldset { margin: 0; padding: 0; }
legend { padding: 0; }
ol, ul, menu { list-style: none; margin: 0; padding: 0; }
img, svg, video, canvas, audio, iframe, embed, object { display: block; vertical-align: middle; }
img, video { max-width: 100%; height: auto; }
[hidden] { display: none; }
`.trim();

/**
 * Width of the measuring viewport (`MeasureInput.maxWidth` / `BuildContext.maxWidth`
 * override it): what a top-level block without a width of its own takes.
 */
export const DEFAULT_VIEWPORT_WIDTH = 2400;

/**
 * The process-wide Chromium for default flags (`@penpot-tools/chromium`),
 * shared with penpot-text; each measurement opens its own sandboxed context.
 * Default flags on purpose: font hinting stays on, as every measurement has
 * been taken (`--font-render-hinting=none` changes glyph advances, which is
 * why the MCP's renders run in another browser).
 */
const chromium = sharedChromium({ name: 'html-to-penpot measure' });

let signalsHooked = false;
function hookSignals(): void {
  if (signalsHooked) return;
  signalsHooked = true;
  process.once('SIGINT', () => {
    void chromium.close();
    process.exit(130);
  });
  process.once('SIGTERM', () => {
    void chromium.close();
    process.exit(143);
  });
}

export interface MeasureInput {
  html: string;
  tokensCss?: string;
  fontsCss?: string;
  /** Rules that must win over the page's own (library typographies forced with `!important`). */
  extraCss?: string;
  /** Font families `extraCss` uses: loaded like the page's own (`autoLoadFonts`). */
  extraFamilies?: string[];
  background?: string;
  maxWidth?: number;
  maxHeight?: number;
  /**
   * When the caller hasn't supplied `fontsCss`, scan the inline styles for
   * `font-family` declarations and fetch a matching `@font-face` block from
   * Google Fonts so geometry is measured against the real font. Default true.
   * Tests can opt out with `false` to keep measurement offline.
   */
  autoLoadFonts?: boolean;
  /** Test hook — overrides the global fetch / UA / timeout used by the loader. */
  fontFetch?: FetchOptions;
  /**
   * What the sandboxed page may load besides `data:`/`blob:` and Google
   * Fonts (see `measure/sandbox.ts`). Every other request is aborted and
   * reported in `warnings`.
   */
  network?: MeasureNetworkPolicy;
  /**
   * CSS sizes (for the element's own `box-sizing`) forced on elements (by `MeasuredNode.domPath`) before
   * measuring: the text-fitting pass gives texts the size Penpot's text layout
   * computes, so boxes that hug them come out as Penpot lays them out. Not
   * visible to the walker as authored values.
   */
  sizeOverrides?: ReadonlyArray<SizeOverride>;
  /**
   * The top-level elements are children of a board of this size without a
   * layout (no flow in Penpot): a static one with `left`/`top`, or a `fixed`
   * one (no viewport in Penpot), is measured as `position:absolute` (marked
   * `data-penpot-placed`, `="fixed"`), and when any top-level
   * element is positioned the content's containing block takes this size, so
   * `right`/`bottom`/`%` resolve against the board (`MeasureOutput.placed`).
   */
  container?: {
    width: number;
    height: number;
    /** The board has a flex / grid layout: static elements stay in the flow, only absolute / fixed ones are positioned. */
    layout?: boolean;
    /** The board's padding (CSS px): in-flow elements are measured in its content box. */
    padding?: { top: number; right: number; bottom: number; left: number };
  };
  /**
   * How the top-level elements are laid out (markup import, `measure/tops.ts`):
   * - `page`: each one is a board of its own on the page. In-flow ones are
   *   measured hugging their content (no authored width → fit-content, wrapping
   *   at their `data-viewport` or `track` px; `100%` = that width) and come out
   *   side by side, `gap` apart, from `at` (page coordinates). One with
   *   `left` / `top` (static, absolute or fixed) is placed at those page
   *   coordinates. Node rects are page coordinates (`origin` 0,0).
   * - `hug`: in-flow ones hug their content (no stretch to the measuring
   *   viewport) within `width` px (the board imported into), stacked.
   * In-flow top-level elements measured this way carry `data-penpot-hug`.
   */
  tops?:
    | { mode: 'page'; at: { x: number; y: number }; gap: number; track: number }
    | { mode: 'hug'; width: number };
}

export interface SizeOverride {
  path: readonly number[];
  width?: number;
  height?: number;
  /** `flex-shrink: 0` (a Penpot item that hugs never shrinks). */
  noShrink?: boolean;
  /** `align-self` (a text sized to its content, placed like its text-align). */
  alignSelf?: string;
}

/** `:nth-child` selector of an element under `#penpot-inner`. */
function pathSelector(path: readonly number[]): string {
  return ['#penpot-inner', ...path.map((i) => `:nth-child(${Math.floor(i) + 1})`)].join(' > ');
}

/** The stylesheet forcing `overrides` (px `width`/`height`). */
export function sizeOverridesCss(overrides: ReadonlyArray<SizeOverride>): string {
  return overrides
    .filter((o) => o.width !== undefined || o.height !== undefined || o.noShrink || o.alignSelf)
    .map((o) => {
      const decls: string[] = o.noShrink ? ['flex-shrink: 0 !important'] : [];
      if (o.alignSelf) decls.push(`align-self: ${o.alignSelf} !important`);
      if (o.width !== undefined)
        decls.push(
          `width: ${o.width}px !important`,
          'min-width: 0 !important',
          'max-width: none !important',
        );
      if (o.height !== undefined)
        decls.push(
          `height: ${o.height}px !important`,
          'min-height: 0 !important',
          'max-height: none !important',
        );
      return `${pathSelector(o.path)} { ${decls.join('; ')}; }`;
    })
    .join('\n');
}

export interface MeasureOutput {
  nodes: MeasuredNode[];
  /**
   * In-page warnings: silent drops the walker spotted (orphan text, ...),
   * what the sandbox removed (scripts, handlers, embeds) and every request it
   * blocked.
   */
  warnings: string[];
  /** URLs the sandbox refused to load, deduplicated, in request order. */
  blockedRequests: string[];
  /** Where the content's top-left (every `rect` is relative to it) is in its containing block. */
  origin: { x: number; y: number };
  /** With `container`: a top-level element is positioned, so CSS coordinates place it. */
  placed: boolean;
}

/**
 * Unwrap a full HTML document into just its body contents. The LLM frequently
 * wraps a single root element in `<!DOCTYPE><html><body>…` even though the
 * tool only consumes a fragment — left as-is, the browser parser hoists those
 * tags out of `#penpot-inner` and we end up with stray nodes (or a
 * same-size duplicate frame). Strip the wrappers so the LLM's authored
 * fragment is the one and only top-level node.
 *
 * `<style>` blocks in `<head>` are kept (moved in front of the body content):
 * a document styled by class must measure the same as its inline-styled
 * twin. Everything else in `<head>` is dropped; {@link headWarnings} reports
 * the stylesheets among it.
 */
export function unwrapDocument(html: string): string {
  const s = html.replace(/<!DOCTYPE[^>]*>/i, '').trim();
  const styles = headStyles(s);
  const keep = (inner: string) => [...styles, inner.trim()].filter(Boolean).join('\n');
  // Pull <body>...</body> if present.
  const body = s.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  if (body) return keep(body[1]!);
  // Pull <html>...</html> if no <body>, minus its <head>.
  const htmlTag = s.match(/<html[^>]*>([\s\S]*?)<\/html>/i);
  if (htmlTag) return keep(htmlTag[1]!.replace(HEAD_RE, ''));
  return s;
}

const HEAD_RE = /<head\b[^>]*>[\s\S]*?<\/head>/i;

function headStyles(doc: string): string[] {
  const head = doc.match(HEAD_RE)?.[0];
  return head ? (head.match(/<style\b[^>]*>[\s\S]*?<\/style>/gi) ?? []) : [];
}

/**
 * What {@link unwrapDocument} drops from `<head>` that styled the page:
 * external stylesheets (`<link rel="stylesheet">`), which the measuring
 * sandbox would not load anyway.
 */
export function headWarnings(html: string): string[] {
  const head = html.match(HEAD_RE)?.[0];
  if (!head) return [];
  const links = (head.match(/<link\b[^>]*>/gi) ?? []).filter((l) =>
    /\brel\s*=\s*["']?[^"'>]*\bstylesheet\b/i.test(l),
  );
  if (!links.length) return [];
  const hrefs = links.map((l) => l.match(/\bhref\s*=\s*["']?([^"'\s>]+)/i)?.[1] ?? '?');
  return [
    `Ignored ${links.length} external stylesheet(s) in <head> (${hrefs.join(', ')}): ` +
      `the importer loads no external CSS. Put the rules in a <style> block or inline styles.`,
  ];
}

/** A declaration the font scanners read (`familiesInHtml`, `detectFontFamilies`). */
export function familyHint(family: string): string {
  return `<i style='font-family: "${family.replace(/["'<>]/g, '')}"'></i>`;
}

function buildDocument(
  { tokensCss, fontsCss, extraCss, background }: MeasureInput,
  inner: string,
): string {
  const bg = background ?? '#ffffff';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta http-equiv="Content-Security-Policy" content="${MEASURE_CSP}" />
<meta charset="utf-8" />
<style data-penpot-preflight>${PREFLIGHT_CSS}</style>
${tokensCss ? `<style data-penpot-tokens>${tokensCss}</style>` : ''}
${fontsCss ? `<style data-penpot-fonts>${fontsCss}</style>` : ''}
${extraCss ? `<style data-penpot-typography>${extraCss}</style>` : ''}
<style>
  html, body { background: ${bg}; }
  #penpot-root { position: relative; }
  #penpot-inner { position: relative; }
</style>
</head>
<body>
<div id="penpot-root">
  <div id="penpot-inner">${inner}</div>
</div>
</body>
</html>`;
}

/**
 * Renders `html` in headless Chromium, waits for fonts and images, and returns
 * a flat list of `MeasuredNode` (one per element) in document order.
 *
 * Coordinates in `node.rect` are already shifted so the bounding box of all
 * visible content sits at `(0, 0)` — the same trick the screenshot tool uses.
 */
/** The viewport width `measureHtml` lays out in. */
export function viewportWidth(maxWidth?: number): number {
  return Math.max(1, maxWidth ?? DEFAULT_VIEWPORT_WIDTH);
}

export async function measureHtml(input: MeasureInput): Promise<MeasureOutput> {
  const fontWarnings: string[] = [];
  // Resolve webfonts BEFORE booting Chromium so the @font-face block is part
  // of the document the browser parses on first paint — otherwise the first
  // layout uses the fallback metrics and the LLM gets text shapes whose
  // stored width is for the wrong font.
  let resolvedFontsCss = input.fontsCss;
  if (!resolvedFontsCss && input.autoLoadFonts !== false) {
    const scanned = [input.html, ...(input.extraFamilies ?? []).map(familyHint)].join('\n');
    const auto = await autoFontsCssFor(scanned, input.fontFetch);
    if (auto.css) {
      resolvedFontsCss = auto.css;
    } else if (auto.families.length > 0) {
      fontWarnings.push(
        `Could not auto-load webfont(s) ${auto.families.map((f) => `"${f}"`).join(', ')}; ` +
          `headless Chromium will fall back to its default sans-serif and the stored ` +
          `text geometry may not match the final render. Pass \`fontsCss\` to override.`,
      );
    }
  }

  const sanitized = sanitizeMarkup(unwrapDocument(input.html));
  hookSignals();
  return chromium.use((browser) =>
    measureIn(browser, input, sanitized, resolvedFontsCss, fontWarnings),
  );
}

async function measureIn(
  browser: Browser,
  input: MeasureInput,
  sanitized: ReturnType<typeof sanitizeMarkup>,
  resolvedFontsCss: string | undefined,
  fontWarnings: string[],
): Promise<MeasureOutput> {
  const blocked: string[] = [];
  const context = await browser.newContext({
    viewport: {
      width: viewportWidth(input.maxWidth),
      height: Math.max(1, input.maxHeight ?? 6000),
    },
    deviceScaleFactor: 1,
    // LLM-authored markup never runs. `page.evaluate` still works; see
    // `measure/sandbox.ts` for what that means for the waits below.
    javaScriptEnabled: false,
    serviceWorkers: 'block',
    acceptDownloads: false,
  });
  try {
    const policy = input.network ?? {};
    await context.route('**/*', (route) => {
      const req = route.request();
      if (isAllowedMeasureRequest(req.url(), req.method(), policy)) {
        return route.continue().catch(() => undefined);
      }
      if (!blocked.includes(req.url())) blocked.push(req.url());
      return route.abort('blockedbyclient').catch(() => undefined);
    });

    const page = await context.newPage();
    await page.setContent(buildDocument({ ...input, fontsCss: resolvedFontsCss }, sanitized.html), {
      waitUntil: 'load',
    });

    const sanitizeWarnings = (await page.evaluate(SANITIZE_DOM_SOURCE)) as string[];

    await page.evaluate(async () => {
      // See screenshot.ts for the rationale — `@font-face` is lazy, so we have
      // to force layout AND explicitly load every used family before measuring,
      // otherwise the first measurement uses a serif fallback and Penpot stores
      // the wrong text width/height.
      //
      // JavaScript is disabled for the page, so timers and event listeners
      // never fire here: only promise-based APIs (`fonts.load`, `img.decode`)
      // can be awaited.
      document.documentElement.getBoundingClientRect();
      try {
        await document.fonts.ready;
      } catch {
        /* ignore */
      }
      const families = new Set<string>();
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('*'))) {
        const cs = getComputedStyle(el);
        if (!cs.fontFamily) continue;
        const family = cs.fontFamily
          .split(',')[0]!
          .trim()
          .replace(/^['"]|['"]$/g, '');
        if (!family) continue;
        const weight = cs.fontWeight || '400';
        const style = cs.fontStyle || 'normal';
        families.add(`${style} ${weight} 1em "${family}"`);
      }
      try {
        await Promise.all([...families].map((spec) => document.fonts.load(spec)));
        await document.fonts.ready;
      } catch {
        /* ignore */
      }
      // `waitUntil: 'load'` already waited for the images in the markup;
      // `decode()` covers lazy ones and never hangs on a blocked request.
      await Promise.all(
        Array.from(document.images).map((img) => img.decode().catch(() => undefined)),
      );
    });

    // List markers are pseudo content the walker cannot see: real elements first.
    const markers = (await page.evaluate(LIST_MARKERS_SOURCE)) as {
      count: number;
      samples: string[];
      notes: string[];
    };

    const placed = input.container
      ? await page.evaluate(({ width, height, layout, padding }) => {
          const inner = document.getElementById('penpot-inner');
          if (!inner) return false;
          let positioned = false;
          for (const el of Array.from(inner.children) as HTMLElement[]) {
            const cs = getComputedStyle(el);
            if (cs.display === 'none') continue;
            const offsets = cs.left !== 'auto' || cs.top !== 'auto';
            // A board without layout has no flow; a layout board keeps static items in it.
            if (!layout && cs.position === 'static' && offsets) {
              el.style.setProperty('position', 'absolute');
              el.setAttribute('data-penpot-placed', '');
            }
            // `fixed` would resolve against the measuring viewport, far from
            // the board: Penpot has no viewport, so it sits in the board.
            if (cs.position === 'fixed') {
              el.style.setProperty('position', 'absolute', 'important');
              el.setAttribute('data-penpot-placed', 'fixed');
            }
            if (layout) {
              if (cs.position === 'absolute' || cs.position === 'fixed') positioned = true;
            } else if (cs.position !== 'static' && (cs.position !== 'relative' || offsets))
              positioned = true;
          }
          if (positioned) {
            inner.style.boxSizing = 'border-box';
            inner.style.width = `${width}px`;
            inner.style.height = `${height}px`;
            if (padding)
              inner.style.padding = `${padding.top}px ${padding.right}px ${padding.bottom}px ${padding.left}px`;
          }
          document.documentElement.getBoundingClientRect();
          return positioned;
        }, input.container)
      : false;

    const tops = input.tops;
    if (tops?.mode === 'hug' && !(placed && !input.container?.layout)) {
      // In-flow top-level elements hug their content within the board's width
      // (a plain board with positioned elements keeps the CSS flow instead).
      await page.evaluate(
        ({ width, sized }) => {
          const inner = document.getElementById('penpot-inner');
          if (!inner) return;
          inner.style.display = 'flex';
          inner.style.flexDirection = 'column';
          inner.style.alignItems = 'flex-start';
          if (!sized) inner.style.width = `${width}px`;
          for (const el of Array.from(inner.children) as HTMLElement[]) {
            const pos = getComputedStyle(el).position;
            if (pos !== 'absolute' && pos !== 'fixed') el.setAttribute('data-penpot-hug', '');
          }
          document.documentElement.getBoundingClientRect();
        },
        { width: tops.width, sized: placed },
      );
    } else if (tops?.mode === 'page') {
      // One grid column per in-flow top-level element (its `data-viewport`, else
      // `track` wide), items at the start: no width = fit-content. Those with
      // `left` / `top` are placed at those page coordinates (`#penpot-inner` is
      // at the document's origin). `measure/tops.ts` packs the columns.
      await page.evaluate(
        ({ track }) => {
          const inner = document.getElementById('penpot-inner');
          if (!inner) return;
          const SKIP = ['style', 'script', 'link', 'meta', 'title', 'template'];
          const flow: HTMLElement[] = [];
          for (const el of Array.from(inner.children) as HTMLElement[]) {
            if (SKIP.includes(el.tagName.toLowerCase())) continue;
            const cs = getComputedStyle(el);
            if (cs.display === 'none') continue;
            const pos = cs.position;
            const offsets = cs.left !== 'auto' || cs.top !== 'auto';
            if (offsets && pos !== 'relative' && pos !== 'sticky') {
              if (pos !== 'absolute') el.style.setProperty('position', 'absolute', 'important');
              continue;
            }
            if (pos === 'absolute' || pos === 'fixed') {
              // no left/top: nothing anchors it on the page, it goes in the row
              el.style.setProperty('position', 'relative', 'important');
              el.style.setProperty('right', 'auto', 'important');
              el.style.setProperty('bottom', 'auto', 'important');
            }
            flow.push(el);
          }
          inner.style.display = 'grid';
          inner.style.gridAutoFlow = 'column';
          inner.style.justifyItems = 'start';
          inner.style.alignItems = 'start';
          inner.style.width = 'max-content';
          // (no named helpers in here: tsx's keepNames would wrap them in an
          // `__name` call the page does not define)
          inner.style.gridTemplateColumns = flow
            .map((el) => {
              const v = parseFloat(el.getAttribute('data-viewport') ?? '');
              return `${v > 0 ? Math.round(v) : track}px`;
            })
            .join(' ');
          flow.forEach((el, i) => {
            el.style.setProperty('grid-column', String(i + 1), 'important');
            el.style.setProperty('grid-row', '1', 'important');
            el.setAttribute('data-penpot-hug', '');
          });
          document.documentElement.getBoundingClientRect();
        },
        { track: tops.track },
      );
    }

    if (input.sizeOverrides?.length) {
      // `data-penpot-walker`: the walker does not read it as authored CSS.
      await page.evaluate((css) => {
        const el = document.createElement('style');
        el.setAttribute('data-penpot-walker', '');
        el.textContent = css;
        document.head.appendChild(el);
        document.documentElement.getBoundingClientRect();
      }, sizeOverridesCss(input.sizeOverrides));
    }

    const result = (await page.evaluate(WALKER_SOURCE)) as {
      nodes: MeasuredNode[];
      warnings?: string[];
      origin: { x: number; y: number };
    } | null;

    if (!result || result.nodes.length === 0) {
      throw new Error('measureHtml: walker returned no nodes — empty or invalid HTML?');
    }

    const origin = result.origin ?? { x: 0, y: 0 };
    const pageTops = tops?.mode === 'page' ? tops : null;
    return {
      nodes: pageTops ? packTops(result.nodes, origin, pageTops.at, pageTops.gap) : result.nodes,
      warnings: [
        ...fontWarnings,
        ...headWarnings(input.html),
        ...sanitized.warnings,
        ...sanitizeWarnings,
        ...blockedRequestWarnings(blocked),
        ...listMarkerWarning(markers),
        ...(result.warnings ?? []),
      ],
      blockedRequests: [...blocked],
      origin: pageTops ? { x: 0, y: 0 } : origin,
      placed,
    };
  } finally {
    await context.close();
  }
}
