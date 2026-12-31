/**
 * Text measurement + `position-data`, the way Penpot's SVG renderer computes
 * them (spec: frontend/src/app/main/ui/shapes/text/html_text.cljs + styles.cljs
 * for the DOM, frontend/src/app/util/text_svg_position.cljs +
 * text_position_data.js for the fragments, viewport_texts_html.cljs for the
 * auto-grow size).
 *
 * Each text is mounted as Penpot mounts it, in a `position:fixed` box at
 * (0, 0): `div.root` (flex, vertical-align → align-items) › `div.paragraph-set`
 * (inline-flex column) › `p.paragraph` (font-size 0, line-height) ›
 * `span.text-node` (font, size, letter-spacing, white-space). Fonts are the
 * files Penpot itself serves (see fonts/urls.ts), proxied through Playwright
 * routes from the instance; every other request is aborted and page scripts
 * never run (`javaScriptEnabled: false`; Playwright's `evaluate` still works).
 *
 * Position-data convention (one entry per line fragment per leaf):
 * - `x`, `width`: the fragment's client rect, `x` offset by the shape `x`.
 * - `y`: rect bottom (`top + height`) offset by the shape `y` — Penpot draws it
 *   with `dominant-baseline: ideographic`.
 * - `height`: the inline box content height (font ascent + descent), not the
 *   line-height.
 * - Coordinates are absolute and unrotated (shape `x`/`y` + local offset).
 * - `fontSize` / `letterSpacing` carry a `px` unit; the other font attributes
 *   are copied from the leaf.
 */
import type { Fill, TextContent } from '@penpot-tools/converter/types';
import { faceKey, prepareFonts, withPage, type FaceUse } from './browser.ts';
import { penpotFontCatalog } from './fonts/catalog.ts';
import { DEFAULT_FONT_ID, pickVariant, parseFontStyle, parseFontWeight } from './fonts/resolve.ts';
import { parseFontMetrics, type FontMetrics } from './fonts/metrics.ts';
import type { FontCatalog } from './fonts/types.ts';
import type { GrowType, PenpotTextContent } from './model.ts';

export interface MeasureTextInput {
  content: PenpotTextContent | TextContent;
  growType: GrowType;
  /** Box width. Required for `auto-height` and `fixed`; ignored by `auto-width`. */
  width?: number;
  /** Box height. Used by `fixed` (vertical alignment inside the box). */
  height?: number;
  /** Shape origin; position-data is absolute. Default 0. */
  x?: number;
  y?: number;
}

export interface PositionDataEntry {
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  direction: 'ltr' | 'rtl';
  fills: Fill[];
  fontId: string;
  fontFamily: string;
  fontVariantId: string;
  /** With unit: `"16px"`. */
  fontSize: string;
  fontWeight: string;
  fontStyle: string;
  lineHeight: string;
  /** With unit: `"0px"`. */
  letterSpacing: string;
  textAlign: string;
  textDirection: string;
  textDecoration: string;
  textTransform: string;
  typographyRefId: string | null;
  typographyRefFile: string | null;
}

export interface MeasuredText {
  /** Shape width after applying the grow type (auto-width: ceil of the content width). */
  width: number;
  /** Shape height after applying the grow type (auto-*: ceil of the content height). */
  height: number;
  /** Raw `.paragraph-set` box. */
  contentWidth: number;
  contentHeight: number;
  positionData: PositionDataEntry[];
  warnings: string[];
}

export interface TextMeasurerOptions {
  /** Penpot public URI the fonts are fetched from, e.g. `http://localhost:3450`. */
  baseUrl: string;
  /** Personal access token; only needed for team (custom) fonts under `/assets`. */
  token?: string;
  catalog?: FontCatalog;
  fetch?: typeof globalThis.fetch;
  /**
   * Which Penpot renderer to agree with where they differ. `wasm` (default,
   * the renderer of teams with the `render-wasm/v1` feature) breaks a word
   * that does not fit the box width; `svg` (Penpot's DOM/SVG renderer) lets it
   * overflow (`overflow-wrap: initial`). For `auto-width`, WASM also adds the
   * paragraph-set's 1px right margin to the width (`ceil(w) + 1`); the SVG
   * renderer stores `ceil(w)`.
   */
  renderer?: 'wasm' | 'svg';
}

// ---------------------------------------------------------------------------
// DOM generation (mirrors html_text.cljs / styles.cljs)
// ---------------------------------------------------------------------------

interface LeafLike {
  text?: string;
  [k: string]: unknown;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const attr = (s: string) => esc(s).replace(/"/g, '&quot;');
const cssStr = (s: string) => `"${s.replace(/["\\]/g, '\\$&')}"`;
const s = (v: unknown, d: string): string =>
  typeof v === 'string' && v !== '' ? v : typeof v === 'number' ? String(v) : d;

function faceFor(leaf: LeafLike, catalog: FontCatalog, warnings: string[]): FaceUse {
  const fontId = s(leaf['fontId'], DEFAULT_FONT_ID);
  let font = catalog.byId.get(fontId);
  if (!font) {
    warnings.push(
      `font "${fontId}" is not in the catalog; measured with ${DEFAULT_FONT_ID} (what Penpot falls back to)`,
    );
    font = catalog.byId.get(DEFAULT_FONT_ID) ?? catalog.fonts[0]!;
  }
  const variantId = s(leaf['fontVariantId'], '');
  const variant =
    font.variants.find((v) => v.id === variantId) ??
    pickVariant(
      font,
      parseFontWeight(s(leaf['fontWeight'], '400')),
      parseFontStyle(s(leaf['fontStyle'], 'normal')),
    ).variant;
  return { font, variant };
}

interface LeafRef {
  leaf: LeafLike;
  para: LeafLike;
  face: FaceUse;
}

function buildTextHtml(
  index: number,
  input: MeasureTextInput,
  catalog: FontCatalog,
  faces: Map<string, FaceUse>,
  usedFaces: Set<string>,
  leafRefs: LeafRef[],
  warnings: string[],
  overflowWrap: string,
): string {
  const autoWidth = input.growType === 'auto-width';
  const autoHeight = input.growType === 'auto-height' || autoWidth;
  // Skia's paragraph "rounding hack" (on in Penpot's WASM renderer) lays lines
  // out against floor(width); the DOM uses the fractional width.
  // Chromium also lets a line overflow by less than one LayoutUnit (1/64px)
  // where Skia wraps, so we take that unit off.
  const width =
    overflowWrap === 'initial'
      ? (input.width ?? 0)
      : Math.max(0, Math.floor(input.width ?? 0) - 1 / 64);
  const height = input.height ?? 0;
  const root = input.content as unknown as LeafLike & { children?: { children?: LeafLike[] }[] };
  const valign = s(root['verticalAlign'], 'top');
  const align = valign === 'center' ? 'center' : valign === 'bottom' ? 'flex-end' : 'flex-start';

  const paragraphs = (root.children ?? []).flatMap((set) => set.children ?? []);
  const parasHtml = paragraphs
    .map((para, paraIndex) => {
      const lineHeight = s(para['lineHeight'], '1.2');
      const textAlign = s(para['textAlign'], 'start');
      const dir = s(para['textDirection'], 'auto');
      const leaves = (para['children'] as LeafLike[] | undefined) ?? [];
      const spans = leaves
        .map((leaf) => {
          const face = faceFor(leaf, catalog, warnings);
          const { font, variant } = face;
          faces.set(faceKey(face), face);
          usedFaces.add(faceKey(face));
          const text = typeof leaf.text === 'string' ? leaf.text : '';
          const style = [
            `text-decoration:${s(leaf['textDecoration'], 'none')}`,
            `text-transform:${s(leaf['textTransform'], 'none')}`,
            `font-size:${s(leaf['fontSize'], '14')}px`,
            `overflow-wrap:${overflowWrap}`,
            'line-break:auto',
            // Skia lets trailing spaces hang at a wrap (CSS pre-wrap); Penpot's
            // DOM renderer uses break-spaces (spaces take room and wrap).
            `white-space:${autoWidth ? 'pre' : overflowWrap === 'initial' ? 'break-spaces' : 'pre-wrap'}`,
            'text-rendering:geometricPrecision',
            `letter-spacing:${s(leaf['letterSpacing'], '0')}px`,
            `font-family:${cssStr(font.family)}`,
            `font-style:${variant.style}`,
            `font-weight:${variant.weight}`,
          ].join(';');
          const ref = leafRefs.length;
          leafRefs.push({ leaf, para, face });
          return `<span class="text-node" data-leaf="${ref}" style="${attr(style)}">${esc(text === '' ? '\u00A0' : text)}</span>`;
        })
        .join('');
      return `<p class="paragraph" data-para="${paraIndex}" dir="${attr(dir)}" style="${attr(`font-size:0;line-height:${lineHeight};margin:0;text-align:${textAlign}`)}">${spans}</p>`;
    })
    .join('');

  const outer = `position:fixed;left:0;top:0;width:${autoWidth ? 100000 : width}px;height:${autoHeight ? 100000 : height}px`;
  const rootStyle = `height:${height}px;width:${width}px;display:flex;white-space:break-spaces;align-items:${align}`;
  const setStyle = `display:inline-flex;flex-direction:column;justify-content:inherit;${autoWidth ? '' : 'min-width:100%;'}margin-right:1px;vertical-align:top`;
  return (
    `<div class="text-node-html" data-index="${index}" data-grow="${input.growType}" style="${outer}">` +
    `<div class="root rich-text" style="${rootStyle}"><div class="paragraph-set" style="${setStyle}">${parasHtml}</div></div></div>`
  );
}

// ---------------------------------------------------------------------------
// In-page measurement (runs via page.evaluate; page scripts are disabled)
// ---------------------------------------------------------------------------

interface PageFragment {
  leaf: number;
  /** Paragraph index and line index (within the text), in DOM order. */
  para: number;
  line: number;
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  direction: string;
}

interface PageResult {
  index: number;
  contentWidth: number;
  contentHeight: number;
  fragments: PageFragment[];
}

interface PageOutput {
  results: PageResult[];
  failedFonts: string[];
}

async function inPageMeasure(
  fontsToLoad: [key: string, descriptor: string][],
): Promise<PageOutput> {
  const failedFonts: string[] = [];
  await Promise.all(
    fontsToLoad.map(async ([key, desc]) => {
      try {
        const loaded = await document.fonts.load(desc);
        if (loaded.length === 0 || loaded.some((f) => f.status !== 'loaded')) failedFonts.push(key);
      } catch {
        failedFonts.push(key);
      }
    }),
  );
  await document.fonts.ready;

  const containers = Array.from(document.querySelectorAll<HTMLElement>('.text-node-html'));
  // Phase 1: auto-grow size, then pin the root to it, as Penpot does after
  // `resize-text` (so vertical alignment is computed against the final box).
  const sizes = containers.map((c) => {
    const set = c.querySelector('.paragraph-set')!.getBoundingClientRect();
    return { width: set.width, height: set.height };
  });
  containers.forEach((c, i) => {
    const grow = c.dataset['grow'];
    const root = c.querySelector<HTMLElement>('.root')!;
    if (grow === 'auto-width') root.style.width = `${Math.ceil(sizes[i]!.width)}px`;
    if (grow === 'auto-width' || grow === 'auto-height') {
      root.style.height = `${Math.ceil(sizes[i]!.height)}px`;
    }
  });

  // Phase 2: fragments — grow a range one character at a time and cut when it
  // spans two client rects (a line break), like Penpot's parse-text-nodes.
  const rangeRects = (node: Text, start: number, end: number) => {
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    return Array.from(range.getClientRects()).filter((r) => r.width > 0);
  };

  const results = containers.map((c, i): PageResult => {
    const fragments: PageFragment[] = [];
    let line = -1;
    let lastPara = -1;
    let last: { cy: number; pitch: number } | null = null;
    for (const span of Array.from(c.querySelectorAll<HTMLElement>('.text-node'))) {
      const leaf = Number(span.dataset['leaf']);
      const para = Number(span.parentElement!.dataset['para']);
      const pitch =
        parseFloat(getComputedStyle(span).lineHeight) || span.getBoundingClientRect().height;
      let brokeInSpan = false;
      const direction = getComputedStyle(span).direction;
      const textAlign = getComputedStyle(span.parentElement!).textAlign;
      for (const node of Array.from(span.childNodes)) {
        if (node.nodeType !== Node.TEXT_NODE) continue;
        const textNode = node as Text;
        const content = textNode.textContent ?? '';
        let from = 0;
        let to = 0;
        let current = '';
        let prev: DOMRect | null = null;
        let safeguard = false;
        const push = (rect: DOMRect | null | undefined, text: string) => {
          if (!rect) return;
          const cy = rect.top + rect.height / 2;
          const prevFrag = fragments[fragments.length - 1];
          if (
            text.trim() === '' &&
            prevFrag &&
            prevFrag.leaf === leaf &&
            last &&
            Math.abs(cy - last.cy) <= 0.5 * Math.min(pitch, last.pitch)
          ) {
            // Whitespace hanging at the end of the previous fragment's line
            // (pre-wrap): it belongs to that fragment, as in Skia.
            const left = Math.min(prevFrag.x, rect.left);
            prevFrag.width = Math.max(prevFrag.x + prevFrag.width, rect.right) - left;
            prevFrag.x = left;
            prevFrag.text += text;
            return;
          }
          // New line: new paragraph, a wrap inside this span, or (between
          // spans) a centre that moved by a good part of a line pitch.
          if (
            para !== lastPara ||
            brokeInSpan ||
            !last ||
            Math.abs(cy - last.cy) > 0.5 * Math.min(pitch, last.pitch)
          ) {
            line++;
          }
          brokeInSpan = false;
          lastPara = para;
          last = { cy, pitch };
          fragments.push({
            leaf,
            para,
            line,
            x: rect.left,
            y: rect.top + rect.height,
            width: rect.width,
            height: rect.height,
            text,
            direction,
          });
        };
        while (to < content.length) {
          const rects = rangeRects(textNode, from, to + 1);
          const splitByWords = textAlign === 'justify' && content[to]!.trim() === '';
          if (rects.length > 1 && safeguard) {
            from++;
            to++;
            safeguard = false;
          } else if (rects.length > 1 || splitByWords) {
            push(prev, current);
            // Two rects on one line are two bidi runs (digits in an rtl
            // paragraph), not a wrap: a new fragment, the same line.
            const first = rects[0]!;
            const lastRect = rects[rects.length - 1]!;
            brokeInSpan =
              rects.length > 1 &&
              Math.abs(lastRect.top + lastRect.height / 2 - (first.top + first.height / 2)) >
                0.5 * pitch;
            if (splitByWords) to++;
            from = to;
            current = '';
            safeguard = true;
          } else {
            prev = rects[0] ?? prev;
            current += content[to];
            to++;
            safeguard = false;
          }
        }
        push(rangeRects(textNode, from, to)[0], current);
      }
    }
    return { index: i, contentWidth: sizes[i]!.width, contentHeight: sizes[i]!.height, fragments };
  });
  return { results, failedFonts };
}

// ---------------------------------------------------------------------------
// Skia line model (Penpot's WASM renderer)
// ---------------------------------------------------------------------------

/**
 * Vertical layout the way Skia's paragraph does it in Penpot's WASM renderer
 * (height override + half leading + the "rounding hack"):
 *
 * - each run: ascent/descent from the font (hhea), size `s`, line height
 *   `L = lineHeight · s`; half leading `e = (L − (asc + desc)) / 2`, so
 *   `asc' = asc + e`, `desc' = desc + e`;
 * - each line: `h = max asc' + max desc'`, stored height `H = round(h)`,
 *   baseline at `top + max asc' + (H − h)`;
 * - paragraph height = Σ H; a fragment's rect is the run's tight box
 *   (`baseline − asc` … `baseline + desc`).
 *
 * Line membership and x/width come from Chromium (same font files, same
 * breaks). Returns `null` when a font's metrics are unknown (we then keep
 * Chromium's own vertical numbers).
 */
function skiaLines(
  fragments: readonly PageFragment[],
  leafRefs: readonly LeafRef[],
  metrics: ReadonlyMap<string, FontMetrics | null>,
): { bottoms: number[]; heights: number[]; contentHeight: number } | null {
  interface Run {
    asc: number;
    desc: number;
    ascP: number;
    descP: number;
  }
  const runs: Run[] = [];
  for (const f of fragments) {
    const ref = leafRefs[f.leaf]!;
    const m = metrics.get(faceKey(ref.face));
    if (!m) return null;
    const size = parseFloat(s(ref.leaf['fontSize'], '14')) || 14;
    const lh = parseFloat(s(ref.para['lineHeight'], '1.2'));
    const asc = (m.ascender / m.unitsPerEm) * size;
    const desc = (m.descender / m.unitsPerEm) * size;
    const e = ((Number.isFinite(lh) ? lh : 1.2) * size - (asc + desc)) / 2;
    runs.push({ asc, desc, ascP: asc + e, descP: desc + e });
  }
  const lines = new Map<number, { ascP: number; descP: number }>();
  fragments.forEach((f, i) => {
    const l = lines.get(f.line) ?? { ascP: -Infinity, descP: -Infinity };
    l.ascP = Math.max(l.ascP, runs[i]!.ascP);
    l.descP = Math.max(l.descP, runs[i]!.descP);
    lines.set(f.line, l);
  });
  const baselines = new Map<number, number>();
  let top = 0;
  for (const idx of [...lines.keys()].sort((a, b) => a - b)) {
    const l = lines.get(idx)!;
    const h = l.ascP + l.descP;
    const H = Math.round(h);
    baselines.set(idx, top + l.ascP + (H - h));
    top += H;
  }
  return {
    bottoms: fragments.map((f, i) => baselines.get(f.line)! + runs[i]!.desc),
    heights: runs.map((r) => r.asc + r.desc),
    contentHeight: top,
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

const fontDescriptor = (f: FaceUse) =>
  `${f.variant.style} ${f.variant.weight} 16px ${cssStr(f.font.family)}`;

/**
 * Measure many texts in one page load. Results are in input order.
 * Concurrent calls are serialised on one shared, JS-disabled Chromium page.
 */
export function measureTexts(
  inputs: readonly MeasureTextInput[],
  opts: TextMeasurerOptions,
): Promise<MeasuredText[]> {
  if (inputs.length === 0) return Promise.resolve([]);
  const catalog = opts.catalog ?? penpotFontCatalog();
  const base = opts.baseUrl.replace(/\/+$/, '');
  const overflowWrap = opts.renderer === 'svg' ? 'initial' : 'break-word';

  const faces = new Map<string, FaceUse>();
  const leafRefs: LeafRef[] = [];
  const perText: string[][] = inputs.map(() => []);
  const perTextFaces: Set<string>[] = inputs.map(() => new Set());
  const bodies = inputs.map((input, i) => {
    if (input.growType !== 'auto-width' && input.width === undefined) {
      perText[i]!.push(`${input.growType} text measured without a width; assuming 0`);
    }
    return buildTextHtml(
      i,
      input,
      catalog,
      faces,
      perTextFaces[i]!,
      leafRefs,
      perText[i]!,
      overflowWrap,
    );
  });

  const { css, source, missing: missingFiles, paths } = prepareFonts(faces.values(), opts);
  const html =
    `<!doctype html><html><head><meta charset="utf-8"><style>${css}\n` +
    `html,body{margin:0;padding:0}.text-node{background-clip:text;-webkit-background-clip:text}</style></head>` +
    `<body>${bodies.join('')}</body></html>`;

  return withPage(source, async (page) => {
    await page.setContent(html, { waitUntil: 'load' });
    const fontsToLoad = [...faces]
      .filter(([k]) => !missingFiles.has(k))
      .map(([k, f]) => [k, fontDescriptor(f)] as [string, string]);
    // Sent as source with a `__name` shim: under tsx (the CLI and the scripts), esbuild's
    // keepNames wraps named functions in `__name(…)`, which the page lacks.
    const out = (await page.evaluate(
      `(() => { const __name = (f) => f; return (${inPageMeasure.toString()})(${JSON.stringify(fontsToLoad)}); })()`,
    )) as PageOutput;

    const failed = new Set(out.failedFonts);
    const faceName = (k: string) => {
      const f = faces.get(k)!;
      return `${f.font.name} ${f.variant.name} (${f.font.id}/${f.variant.id})`;
    };
    const fontWarnings = (keys: Set<string>) =>
      [...keys].flatMap((k) =>
        missingFiles.has(k)
          ? [`no font file for ${faceName(k)}; measured with a fallback font`]
          : failed.has(k)
            ? [`font ${faceName(k)} failed to load from ${base}; measured with a fallback font`]
            : [],
      );

    // Font metrics for the Skia line model (wasm renderer).
    const metrics = new Map<string, FontMetrics | null>();
    if (opts.renderer !== 'svg') {
      await Promise.all(
        [...paths].map(async ([key, path]) => {
          const file = failed.has(key) ? null : await source(path);
          metrics.set(key, file ? parseFontMetrics(file.body) : null);
        }),
      );
    }

    return out.results.map((r): MeasuredText => {
      const input = inputs[r.index]!;
      const ox = input.x ?? 0;
      const oy = input.y ?? 0;
      const skia = opts.renderer === 'svg' ? null : skiaLines(r.fragments, leafRefs, metrics);
      if (skia) {
        const valign = s((input.content as unknown as LeafLike)['verticalAlign'], 'top');
        const boxH =
          input.growType === 'fixed' ? (input.height ?? 0) : Math.ceil(skia.contentHeight);
        const offset =
          valign === 'center'
            ? (boxH - skia.contentHeight) / 2
            : valign === 'bottom'
              ? boxH - skia.contentHeight
              : 0;
        r.fragments.forEach((f, k) => {
          f.y = offset + skia.bottoms[k]!;
          f.height = skia.heights[k]!;
        });
        r.contentHeight = skia.contentHeight;
      }
      const positionData = r.fragments
        .filter((f) => {
          const t = leafRefs[f.leaf]!.leaf.text;
          return typeof t === 'string' && t !== '';
        })
        .map((f): PositionDataEntry => {
          const { leaf, para } = leafRefs[f.leaf]!;
          return {
            x: ox + f.x,
            y: oy + f.y,
            width: f.width,
            height: f.height,
            text: f.text,
            direction: f.direction === 'rtl' ? 'rtl' : 'ltr',
            fills:
              (leaf['fills'] as Fill[] | undefined) ??
              ([{ fillColor: '#000000', fillOpacity: 1 }] as Fill[]),
            fontId: s(leaf['fontId'], DEFAULT_FONT_ID),
            fontFamily: s(leaf['fontFamily'], 'sourcesanspro'),
            fontVariantId: s(leaf['fontVariantId'], 'regular'),
            fontSize: `${s(leaf['fontSize'], '14')}px`,
            fontWeight: s(leaf['fontWeight'], '400'),
            fontStyle: s(leaf['fontStyle'], 'normal'),
            lineHeight: s(para['lineHeight'], '1.2'),
            letterSpacing: `${s(leaf['letterSpacing'], '0')}px`,
            textAlign: s(para['textAlign'], 'left'),
            textDirection: s(para['textDirection'], 'ltr'),
            textDecoration: s(leaf['textDecoration'], 'none'),
            textTransform: s(leaf['textTransform'], 'none'),
            typographyRefId: (leaf['typographyRefId'] as string | undefined) ?? null,
            typographyRefFile: (leaf['typographyRefFile'] as string | undefined) ?? null,
          };
        });
      const autoWidth = input.growType === 'auto-width';
      const autoHeight = input.growType === 'auto-height' || autoWidth;
      return {
        // WASM reports ceil(intrinsic width) + the paragraph-set's 1px right
        // margin; the SVG renderer reads the paragraph-set rect (margin excluded).
        width: autoWidth
          ? Math.ceil(r.contentWidth) + (opts.renderer === 'svg' ? 0 : 1)
          : (input.width ?? 0),
        height: autoHeight ? Math.ceil(r.contentHeight) : (input.height ?? 0),
        contentWidth: r.contentWidth,
        contentHeight: r.contentHeight,
        positionData,
        warnings: [...perText[r.index]!, ...fontWarnings(perTextFaces[r.index]!)],
      };
    });
  });
}

/** Measure one text. See {@link measureTexts}. */
export async function measureText(
  input: MeasureTextInput,
  opts: TextMeasurerOptions,
): Promise<MeasuredText> {
  return (await measureTexts([input], opts))[0]!;
}

// ---------------------------------------------------------------------------
// CSS `line-height: normal`
// ---------------------------------------------------------------------------

export interface NormalLineHeight {
  /** Line box height (px) Chromium gives the paragraph with `line-height: normal`. */
  px: number;
  /** Penpot `lineHeight`: `px` over the paragraph's largest leaf font size, 3 decimals. */
  lineHeight: number;
  warnings: string[];
}

/**
 * What CSS `line-height: normal` means for Penpot paragraphs, which only
 * store a multiplier. Each paragraph is laid out on one line in Chromium with
 * Penpot's own font files: its own font (the strut) and every leaf's font and
 * text (fallback glyphs included), `line-height: normal` everywhere. The line
 * box height over the largest leaf size is the `lineHeight` that gives the
 * same line in Penpot (each line is `lineHeight × size` of its largest run).
 *
 * Same rule as the HTML importer (html-to-penpot's walker probe and
 * `paragraphLineHeights`), so `normal` means the same in patch and import.
 * `paragraphs` are Penpot content paragraphs (`fontId`, `fontVariantId`,
 * `fontSize`… and `children` leaves).
 */
export function measureNormalLineHeights(
  paragraphs: readonly unknown[],
  opts: TextMeasurerOptions,
): Promise<NormalLineHeight[]> {
  if (paragraphs.length === 0) return Promise.resolve([]);
  const catalog = opts.catalog ?? penpotFontCatalog();
  const faces = new Map<string, FaceUse>();
  const perPara: string[][] = paragraphs.map(() => []);
  const perParaFaces: Set<string>[] = paragraphs.map(() => new Set());
  const maxSizes: number[] = [];
  const font = (node: LeafLike, i: number) => {
    const face = faceFor(node, catalog, perPara[i]!);
    faces.set(faceKey(face), face);
    perParaFaces[i]!.add(faceKey(face));
    const size = parseFloat(s(node['fontSize'], '14')) || 14;
    return {
      size,
      css: [
        `font-family:${cssStr(face.font.family)}`,
        `font-style:${face.variant.style}`,
        `font-weight:${face.variant.weight}`,
        `font-size:${size}px`,
        `text-transform:${s(node['textTransform'], 'none')}`,
        'line-height:normal',
      ].join(';'),
    };
  };
  const bodies = paragraphs.map((p, i) => {
    const para = (p ?? {}) as LeafLike;
    const leaves = ((para['children'] as LeafLike[] | undefined) ?? []).filter(
      (l) => l && typeof l === 'object',
    );
    const strut = font(para, i);
    let max = 0;
    const spans = leaves.map((leaf) => {
      const f = font(leaf, i);
      max = Math.max(max, f.size);
      const text = typeof leaf.text === 'string' && leaf.text !== '' ? leaf.text : '​';
      return `<span style="${attr(f.css)};vertical-align:baseline">${esc(text)}</span>`;
    });
    maxSizes.push(max || strut.size);
    return (
      `<div class="nlh" style="${attr(strut.css)};position:absolute;left:0;top:0;white-space:pre;margin:0;padding:0">` +
      `${spans.join('') || '​'}</div>`
    );
  });
  const { css, source, missing } = prepareFonts(faces.values(), opts);
  const html =
    `<!doctype html><html><head><meta charset="utf-8"><style>${css}\nhtml,body{margin:0;padding:0}</style></head>` +
    `<body>${bodies.join('')}</body></html>`;
  return withPage(source, async (page) => {
    await page.setContent(html, { waitUntil: 'load' });
    const fontsToLoad = [...faces]
      .filter(([k]) => !missing.has(k))
      .map(([k, f]) => [k, fontDescriptor(f)] as [string, string]);
    const out = (await page.evaluate(
      `(async (fonts) => {
        const failed = [];
        await Promise.all(fonts.map(async ([key, desc]) => {
          try {
            const loaded = await document.fonts.load(desc);
            if (loaded.length === 0 || loaded.some((f) => f.status !== 'loaded')) failed.push(key);
          } catch (e) { failed.push(key); }
        }));
        await document.fonts.ready;
        return {
          failed,
          heights: Array.from(document.querySelectorAll('.nlh')).map((el) => el.getBoundingClientRect().height),
        };
      })(${JSON.stringify(fontsToLoad)})`,
    )) as { failed: string[]; heights: number[] };
    const failed = new Set(out.failed);
    return out.heights.map((px, i): NormalLineHeight => {
      const warnings = [...perPara[i]!];
      for (const k of perParaFaces[i]!) {
        if (missing.has(k) || failed.has(k)) {
          const f = faces.get(k)!;
          warnings.push(
            `line-height normal of ${f.font.name} ${f.variant.name} measured with a fallback font (font file unavailable)`,
          );
        }
      }
      return { px, lineHeight: Math.round((px / maxSizes[i]!) * 1000) / 1000, warnings };
    });
  });
}
