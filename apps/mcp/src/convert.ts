import { convertPage, convertShape, buildPenpotFontsCss } from '@penpot-tools/converter';
import type { ConverterContext, FontInfo } from '@penpot-tools/converter';
import { extractTokens, extractAllTokens, tokensToCss } from '@penpot-tools/converter/tokens';
import type { TokenInfo } from '@penpot-tools/converter/tokens';
import {
  pageToCode,
  shapeToCode,
  type CodeLibrary,
  type ComponentUse,
  type ComponentDef,
  type ShapeCodeFormat,
  type ShapeCodeStyling,
} from '@penpot-tools/converter/shape-code';
import {
  componentsOf,
  pluginNamespaces,
  resolveTokens,
  type ReplicaFile,
} from '@penpot-tools/penpot-edit';
import { readSemanticsFromDisk, type SemanticRule } from '@penpot-tools/converter/semantics-store';
import type { Page, Shape, ShapeType } from '@penpot-tools/converter/types';
import { CodeCache, stateOf } from './code-cache.ts';
import { getPenpotBase, imageUrlFor } from './penpot-api.ts';
import {
  engine,
  fileRenderer,
  layersUnder,
  linkedLibraries,
  loadPage as fetchPage,
  loadPageAt,
} from './runtime.ts';
import type { DesignCommentThread } from '@penpot-tools/converter/comments';
import { flowsOf, overviewPrototype, type Flow } from './prototype.ts';

/** Compact list of (family, weight, italic) tuples used by the page. Used to
 *  let the LLM know which fonts are involved without paying the ~35 KB
 *  @font-face block on every request. The full CSS is materialised on demand
 *  via `buildFontsCss` (still required by the screenshot pipeline). */
export interface FontUsage {
  family: string;
  weight: number;
  italic: boolean;
}

export interface PageHtmlBundle {
  pageName: string;
  html: string;
  /** Compact fonts summary — see `FontUsage`. */
  fontsUsed: FontUsage[];
  /** Lazy fetch of the full @font-face CSS (still needed by renderScreenshot
   *  and any caller that opted in via `includeFontsCss`). */
  buildFontsCss: () => Promise<string>;
  tokensCss: string;
}

function summariseFonts(fonts: readonly FontInfo[]): FontUsage[] {
  const seen = new Map<string, FontUsage>();
  for (const f of fonts) {
    const family = (f.fontFamily ?? '').replace(/^['"]|['"]$/g, '').trim();
    if (!family) continue;
    const weight = Number(f.fontWeight ?? 400) || 400;
    const italic = f.fontStyle === 'italic';
    const key = `${family}|${weight}|${italic}`;
    if (!seen.has(key)) seen.set(key, { family, weight, italic });
  }
  return [...seen.values()].sort((a, b) => a.family.localeCompare(b.family) || a.weight - b.weight);
}

export async function convertPageToHtml(
  token: string,
  fileId: string,
  pageId: string,
): Promise<PageHtmlBundle> {
  const page = await fetchPage(token, fileId, pageId);
  const tokens = extractTokens(page.objects);
  const ctx: ConverterContext = {
    resolveImageUrl: imageUrlFor,
    tokens,
    format: false,
    inferWrapFromPositions: true,
    renderer: await fileRenderer(token, fileId),
  };
  const { html, fonts } = await convertPage(page, ctx);
  return {
    pageName: page.name,
    html,
    fontsUsed: summariseFonts(fonts),
    buildFontsCss: () => buildPenpotFontsCss(fonts, { baseUrl: getPenpotBase() }),
    tokensCss: tokensToCss(tokens),
  };
}

export interface ShapeHtmlBundle extends PageHtmlBundle {
  shapeId: string;
  shapeName: string;
  shapeType: string;
}

export async function convertShapeToHtml(
  token: string,
  fileId: string,
  pageId: string,
  shapeId: string,
): Promise<ShapeHtmlBundle> {
  const page = await fetchPage(token, fileId, pageId);
  const shape = page.objects[shapeId];
  if (!shape) {
    throw new Error(`Shape ${shapeId} not found in page ${pageId}`);
  }
  const tokens = extractTokens(page.objects);
  const ctx: ConverterContext = {
    resolveImageUrl: imageUrlFor,
    tokens,
    format: false,
    inferWrapFromPositions: true,
    renderer: await fileRenderer(token, fileId),
  };
  const { html, fonts } = await convertShape(shape, page.objects, ctx);
  return {
    pageName: page.name,
    shapeId,
    shapeName: shape.name,
    shapeType: shape.type,
    html,
    fontsUsed: summariseFonts(fonts),
    buildFontsCss: () => buildPenpotFontsCss(fonts, { baseUrl: getPenpotBase() }),
    tokensCss: tokensToCss(tokens),
  };
}

export interface ShapeCodeBundle {
  pageName: string;
  shapeId: string;
  shapeName: string;
  shapeType: string;
  /** Formatted HTML or JSX with `class` / `className` references — no inline styles. */
  code: string;
  /** False when `formatWithin` left the code unformatted (it is over that budget). */
  formatted: boolean;
  /** CSS class definitions when `styling === 'css'`. Empty for tailwind. */
  css: string;
  fontsUsed: FontUsage[];
  buildFontsCss: () => Promise<string>;
  /** Echo of the format/styling used so callers can label their output. */
  format: ShapeCodeFormat;
  styling: ShapeCodeStyling;
  /** Shape id → class in `code` (css styling only). */
  classByShapeId: Record<string, string>;
  /** The fetched page, so callers can derive more context without refetching. */
  page: Page;
  /** The file revision `page` was read at. */
  revn: number;
  /** The shape and every layer under it when `page` was read. */
  shown: string[];
  /** `:root` vars the code uses + typography classes (see `ShapeCodeResult.designCss`). */
  designCss: string;
  /** Component copies in the code. */
  components: ComponentUse[];
  /** `components: 'reference'`: the definitions. */
  componentDefs: ComponentDef[];
  /** Repeated icons defined once. */
  iconDefs: number;
  /** Layer id → characters of its own export (converter `partSizes`). */
  sizeByShapeId: Record<string, number>;
}

export interface ShapeCodeOptions {
  format?: ShapeCodeFormat;
  styling?: ShapeCodeStyling;
  /** Keep `data-id` / `data-type` / `data-name` / `data-penpot-*` on the output. */
  includeDataAttrs?: boolean;
  /** Copies inline (default) or as references to one definition per component. */
  components?: 'inline' | 'reference';
  /**
   * Past this many characters unformatted, the code is left unformatted
   * (`formatted: false`): for an answer that is an outline past maxChars.
   */
  formatWithin?: number;
}

/**
 * Render a Penpot shape with the same pipeline the viewer's exporter uses:
 * convertShape with semantic-tag overrides → CSS classes (named after the
 * layer) or Tailwind utilities → strip `data-*` attrs → oxfmt format. Reads
 * per-file semantic rules from the same store the viewer writes to so both
 * tools agree on `<button>` / `<a>` / `<ul>` / … classifications.
 */
export async function convertShapeToCode(
  token: string,
  fileId: string,
  pageId: string,
  shapeId: string,
  options: ShapeCodeOptions = {},
): Promise<ShapeCodeBundle> {
  const { page, revn } = await loadPageAt(token, fileId, pageId);
  const shown = layersUnder(page.objects as never, [shapeId]);
  const shape = page.objects[shapeId];
  if (!shape) {
    throw new Error(`Shape ${shapeId} not found in page ${pageId}`);
  }
  const inputs = await codeInputs(token, fileId, page);
  const format = options.format ?? 'html';
  const styling = options.styling ?? 'css';
  const at = { scope: `${fileId}|${pageId}`, state: stateOf(page, revn) };
  const key = JSON.stringify([shapeId, format, styling, options, inputs.key]);
  return codeCache.get(at, key, async () => {
    const { renderer, rules } = inputs;
    const ctx: ConverterContext = {
      resolveImageUrl: imageUrlFor,
      tokens: extractTokens(page.objects),
      renderer,
    };
    const library = codeLibrary(inputs.files);
    const out = await shapeToCode(shape, page.objects, ctx, {
      format,
      styling,
      includeDataAttrs: options.includeDataAttrs,
      components: options.components,
      formatWithin: options.formatWithin,
      rules,
      library,
    });
    const { code, css, fonts, classByShapeId } = out;
    return {
      pageName: page.name,
      shapeId,
      shapeName: shape.name,
      shapeType: shape.type,
      code,
      formatted: out.formatted,
      css,
      fontsUsed: summariseFonts(fonts),
      buildFontsCss: () => buildPenpotFontsCss(fonts, { baseUrl: getPenpotBase() }),
      format,
      styling,
      classByShapeId,
      page,
      revn,
      shown,
      designCss: out.designCss,
      components: out.components,
      componentDefs: out.componentDefs,
      iconDefs: out.iconDefs,
      sizeByShapeId: out.sizeByShapeId,
    };
  });
}

export interface PageCodeBundle {
  pageName: string;
  /** Formatted HTML or JSX with `class` / `className` references — no inline styles. */
  code: string;
  /** False when `formatWithin` left the code unformatted (it is over that budget). */
  formatted: boolean;
  /** Class definitions when `styling === 'css'`. Empty for tailwind. */
  css: string;
  fontsUsed: FontUsage[];
  buildFontsCss: () => Promise<string>;
  format: ShapeCodeFormat;
  styling: ShapeCodeStyling;
  /** Shape id → class in `code` (css styling only). */
  classByShapeId: Record<string, string>;
  /** The fetched page, so callers can derive more context without refetching. */
  page: Page;
  /** The file revision `page` was read at. */
  revn: number;
  designCss: string;
  components: ComponentUse[];
  componentDefs: ComponentDef[];
  iconDefs: number;
  sizeByShapeId: Record<string, number>;
}

/**
 * Page-level mirror of `convertShapeToCode`. Runs the same export pipeline
 * (semantic-tag overrides → flatten text wrappers → CSS classes / Tailwind →
 * strip data-* → oxfmt) on every top-level board in one go, with shared
 * class state so identical declarations across boards collapse to a single
 * rule. Used when the MCP caller asks for the whole page.
 */
export async function convertPageToCode(
  token: string,
  fileId: string,
  pageId: string,
  options: ShapeCodeOptions = {},
): Promise<PageCodeBundle> {
  const { page, revn } = await loadPageAt(token, fileId, pageId);
  const inputs = await codeInputs(token, fileId, page);
  const format = options.format ?? 'html';
  const styling = options.styling ?? 'css';
  const at = { scope: `${fileId}|${pageId}`, state: stateOf(page, revn) };
  const key = JSON.stringify([null, format, styling, options, inputs.key]);
  return codeCache.get(at, key, async () => {
    const { renderer, rules } = inputs;
    const ctx: ConverterContext = {
      resolveImageUrl: imageUrlFor,
      tokens: extractTokens(page.objects),
      renderer,
    };
    const library = codeLibrary(inputs.files);
    const out = await pageToCode(page, ctx, {
      format,
      styling,
      includeDataAttrs: options.includeDataAttrs,
      components: options.components,
      formatWithin: options.formatWithin,
      rules,
      library,
    });
    const { code, css, fonts, classByShapeId } = out;
    return {
      pageName: page.name,
      code,
      formatted: out.formatted,
      css,
      fontsUsed: summariseFonts(fonts),
      buildFontsCss: () => buildPenpotFontsCss(fonts, { baseUrl: getPenpotBase() }),
      format,
      styling,
      classByShapeId,
      page,
      revn,
      designCss: out.designCss,
      components: out.components,
      componentDefs: out.componentDefs,
      iconDefs: out.iconDefs,
      sizeByShapeId: out.sizeByShapeId,
    };
  });
}

/**
 * Linked libraries per file, briefly: one get_html after another reuses
 * them. The most recently used files only (each entry holds whole replicas).
 */
const libraryCache = new Map<string, { at: number; libs: Promise<ReplicaFile[]> }>();
const LIBRARY_TTL_MS = 60_000;
const LIBRARY_CACHE_FILES = 8;

/** Files other than `fileId` the page's layers take components, colours or typographies from. */
function externalRefs(page: Page, fileId: string): boolean {
  const keys = ['componentFile', 'fillColorRefFile', 'strokeColorRefFile', 'typographyRefFile'];
  const visit = (n: unknown): boolean => {
    if (!n || typeof n !== 'object') return false;
    if (Array.isArray(n)) return n.some(visit);
    const r = n as Record<string, unknown>;
    for (const k of keys) if (typeof r[k] === 'string' && r[k] !== fileId) return true;
    return ['fills', 'strokes', 'content', 'children'].some((k) => visit(r[k]));
  };
  return Object.values(page.objects).some(visit);
}

/** Builds of a page or layer, reused while nothing they read changed. */
const codeCache = new CodeCache();

/** What a build of `page` reads besides the page, and the key of its state. */
async function codeInputs(
  token: string,
  fileId: string,
  page: Page,
): Promise<{
  renderer: 'wasm' | 'svg';
  rules: SemanticRule[];
  files: ReplicaFile[];
  key: string;
}> {
  const [renderer, rules, files] = await Promise.all([
    fileRenderer(token, fileId),
    readSemanticsFromDisk(fileId),
    codeFiles(token, fileId, page),
  ]);
  return {
    renderer,
    rules,
    files,
    key: JSON.stringify([
      getPenpotBase(),
      renderer,
      rules,
      // a file's tokens source is attached to it without a new revision
      files.map((f) => [
        stateOf(f, f.revn),
        ...Object.values(f.tokenSources ?? {}).map((t) => stateOf(t)),
      ]),
    ]),
  };
}

/**
 * The files the code takes names from: the linked libraries when the page
 * uses them (best effort: a library that cannot be read is skipped), then
 * the file itself, whose own assets win.
 */
async function codeFiles(token: string, fileId: string, page: Page): Promise<ReplicaFile[]> {
  const ctx = await engine(token);
  const file = await ctx.store.get(fileId as never);
  let libs: ReplicaFile[] = [];
  if (externalRefs(page, fileId)) {
    let hit = libraryCache.get(fileId);
    if (!hit || Date.now() - hit.at > LIBRARY_TTL_MS)
      hit = { at: Date.now(), libs: linkedLibraries(ctx, fileId).catch(() => []) };
    // most recent last; the least recently used file goes past the cap
    libraryCache.delete(fileId);
    libraryCache.set(fileId, hit);
    for (const k of libraryCache.keys()) {
      if (libraryCache.size <= LIBRARY_CACHE_FILES) break;
      libraryCache.delete(k);
    }
    libs = await hit.libs;
  }
  return [...libs, file];
}

/** Library colours, typographies and components the code names things after ({@link codeFiles}). */
function codeLibrary(files: readonly ReplicaFile[]): CodeLibrary {
  const file = files.at(-1)!;
  const out: Required<CodeLibrary> = { colors: {}, typographies: {}, components: {}, tokens: {} };
  for (const f of files) {
    const data = f.data as unknown as CodeLibrary;
    Object.assign(out.colors, data.colors ?? {});
    Object.assign(out.typographies, data.typographies ?? {});
    Object.assign(out.components, componentsOf(f) as CodeLibrary['components']);
  }
  // what each token applies as now: the design block's values (a layer
  // storing another value keeps its literal)
  try {
    for (const [name, t] of resolveTokens(file))
      if (t.resolved !== undefined) out.tokens[name] = { type: t.type, resolved: t.resolved };
  } catch {
    // unresolvable tokens: the values the layers store stand in
  }
  return out;
}

export interface PageTokensBundle {
  pageName: string;
  tokens: TokenInfo[];
}

export async function getPageTokens(
  token: string,
  fileId: string,
  pageId: string,
): Promise<PageTokensBundle> {
  const page = await fetchPage(token, fileId, pageId);
  return { pageName: page.name, tokens: extractAllTokens(page.objects) };
}

export interface OverviewNode {
  id: string;
  name: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  text?: string;
  layout?: string;
  flags?: string[];
  /** Prototype links of the layer, compact (`click → navigate "Checkout"`). */
  interactions?: string[];
}

export interface OverviewMatch extends OverviewNode {
  parentId: string;
  /** Name-based breadcrumb. IDs remain the stable lookup key. */
  path: string;
  componentId?: string;
  mediaId?: string;
  tokens?: string[];
}

export interface PageOverview {
  pageName: string;
  pageId: string;
  fileId: string;
  /** The file revision the overview was built from. */
  revn?: number;
  totalShapes: number;
  typeCounts: Partial<Record<ShapeType, number>>;
  commonNames: { name: string; count: number }[];
  fontsUsed: string[];
  tokenSummary: { name: string; category: string; usageCount: number }[];
  /** Prototype flows of the page: name and starting board. */
  flows?: { name: string; startId: string; start: string }[];
  /** Ruler guides of the page (`pages` add-guide…): position on the page, board-relative too. */
  guides?: {
    id: string;
    axis: 'x' | 'y';
    position: number;
    board?: { id: string; name: string; offset: number };
  }[];
  /** Namespaces of the page's plugin data (`pages` set-plugin-data). */
  pluginData?: string[];
  search?: {
    query?: string;
    queryFields?: OverviewQueryField[];
    types?: ShapeType[];
    scopeId?: string;
    matched: number;
    returned: number;
    truncated: boolean;
  };
  matches?: OverviewMatch[];
  /** One line per design-comment thread on the page (open and resolved). */
  comments?: OverviewComment[];
  /** Set when the comment threads could not be loaded. */
  commentsError?: string;
}

export interface OverviewComment {
  seqn: number;
  resolved: boolean;
  /** Anchor layer; absent when the pin sits on empty canvas. */
  shapeId?: string;
  path?: string;
  /** Canvas pins only: names of the top-level boards right next to the pin. */
  nearBoards?: string[];
  /** First comment, truncated. Use `get_comments` / `get_html` for the full thread. */
  preview: string;
  commentCount: number;
}

export type OverviewQueryField = 'name' | 'text' | 'path';

/** Truncate to N chars and append `…` so the response stays compact. */
function truncate(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) + '…' : text;
}

export function collectText(shape: Shape, max: number): string | undefined {
  if (shape.type !== 'text') return undefined;
  const content = (shape as Shape & { content?: { children?: unknown[] } }).content;
  if (!content?.children) return undefined;
  const out: string[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    const n = node as { text?: string; children?: unknown[] };
    if (typeof n.text === 'string') out.push(n.text);
    if (Array.isArray(n.children)) n.children.forEach(walk);
  };
  walk(content);
  const joined = out.join(' ').trim();
  return joined ? truncate(joined, max) : undefined;
}

const TEXT_PREVIEW_CHARS = 80;
const COMMENT_PREVIEW_CHARS = 140;

export function childIds(shape: Shape): string[] {
  return 'shapes' in shape && Array.isArray(shape.shapes) ? shape.shapes : [];
}

/** Penpot stores the layout type as `layout` (the converter's types say `layoutType`). */
function layoutOf(shape: Shape): 'flex' | 'grid' | undefined {
  if (shape.type !== 'frame') return undefined;
  const raw = (shape as { layout?: unknown }).layout ?? shape.layoutType;
  return raw === 'flex' || raw === 'grid' ? raw : undefined;
}

/**
 * Children in the order the tree lists them: a flex board's in visual
 * (layout) order — Penpot stores row / column children last-first, which is
 * also how its layers panel shows them; `*-reverse` already in visual order —
 * any other container's back to front (paint order, as stored).
 */
export function listedChildIds(shape: Shape): string[] {
  const ids = childIds(shape);
  if (layoutOf(shape) !== 'flex') return ids;
  const dir = (shape as { layoutFlexDir?: string }).layoutFlexDir ?? 'row';
  return dir.endsWith('-reverse') ? ids : [...ids].reverse();
}

export function descendantCount(objects: Record<string, Shape>, shape: Shape): number {
  let count = 0;
  const visit = (id: string): void => {
    const child = objects[id];
    if (!child) return;
    count += 1;
    childIds(child).forEach(visit);
  };
  childIds(shape).forEach(visit);
  return count;
}

/** Overview flags; `proto` = the layer's {@link overviewPrototype} (computed once per node). */
export function shapeFlags(
  shape: Shape,
  proto?: { flags: string[]; interactions?: string[] },
): string[] | undefined {
  const flags: string[] = [];
  if (shape.hidden) flags.push('hidden');
  if (shape.locked) flags.push('locked');
  if (shape.blocked) flags.push('blocked');
  if (shape.componentRoot) flags.push('component-root');
  if (shape.mainInstance) flags.push('main-instance');
  if (shape.remoteSynced) flags.push('remote-synced');
  // what the type alone does not say: a bool's operation, a masked group
  // (its first child is the mask)
  if (shape.type === 'bool' && shape.boolType) flags.push(`bool:${shape.boolType}`);
  if (shape.type === 'group' && shape.maskedGroup === true) flags.push('masked');
  // mirrored (edit flip / set flipX), layout grids, plugin data: not in the markup
  const extra = shape as {
    flipX?: boolean;
    flipY?: boolean;
    grids?: { type: string; params?: { size?: number | null } }[];
    pluginData?: Record<string, unknown>;
  };
  if (extra.flipX) flags.push('flipX');
  if (extra.flipY) flags.push('flipY');
  if (extra.grids?.length)
    flags.push(
      `grids:${extra.grids.map((g) => `${g.type}${g.params?.size != null ? `×${g.params.size}` : ''}`).join(',')}`,
    );
  const ns = pluginNamespaces(extra.pluginData);
  if (ns.length) flags.push(`pluginData:${ns.join(',')}`);
  // prototype: flow start, export presets, a top-level board left out of view mode
  if (proto) flags.push(...proto.flags);
  return flags.length > 0 ? flags : undefined;
}

/** Prototype fields of a layer (flags + compact links), once per overview node. */
export function shapePrototype(shape: Shape, page: Page, flows?: readonly Flow[]) {
  return overviewPrototype(page, shape as never, flows);
}

export function shapeLayout(shape: Shape): string | undefined {
  const layout = layoutOf(shape);
  if (!layout) return undefined;
  const dir = (shape as { layoutFlexDir?: string }).layoutFlexDir ?? 'row';
  return layout === 'flex' ? `flex:${dir}` : 'grid';
}

function baseOverviewNode(shape: Shape, page: Page, flows: readonly Flow[]): OverviewNode {
  const node: OverviewNode = {
    id: shape.id,
    name: shape.name,
    type: shape.type,
    x: Math.round(shape.selrect.x),
    y: Math.round(shape.selrect.y),
    width: Math.round(shape.selrect.width),
    height: Math.round(shape.selrect.height),
  };
  const text = collectText(shape, TEXT_PREVIEW_CHARS);
  if (text) node.text = text;
  const layout = shapeLayout(shape);
  if (layout) node.layout = layout;
  const proto = shapePrototype(shape, page, flows);
  const flags = shapeFlags(shape, proto);
  if (flags) node.flags = flags;
  if (proto?.interactions) node.interactions = proto.interactions;
  return node;
}

export interface OverviewOptions {
  /** Case-insensitive AND search across the selected query fields. */
  query?: string;
  /** Fields searched by `query`. Defaults to layer name and text. */
  queryFields?: OverviewQueryField[];
  /** Return only these Penpot node types. */
  types?: ShapeType[];
  /** Limit search to this node and its descendants. */
  scopeId?: string;
  /** Maximum number of flat search matches returned. Defaults to 50. */
  maxResults?: number;
  /** Anchored design-comment threads; adds a `comments` list. */
  comments?: DesignCommentThread[];
}

function normaliseFontFamily(value: string): string {
  return value.trim().replace(/^(["'])(.*)\1$/, '$2');
}

function collectDocumentOrder(objects: Record<string, Shape>, root: Shape | undefined): string[] {
  const ordered: string[] = [];
  const seen = new Set<string>();
  const visit = (id: string): void => {
    if (seen.has(id)) return;
    const shape = objects[id];
    if (!shape) return;
    seen.add(id);
    ordered.push(id);
    childIds(shape).forEach(visit);
  };
  if (root) childIds(root).forEach(visit);
  for (const id of Object.keys(objects)) {
    if (id !== root?.id) visit(id);
  }
  return ordered;
}

export function ancestorNames(
  objects: Record<string, Shape>,
  shape: Shape,
  rootId?: string,
): string[] {
  const names: string[] = [];
  const seen = new Set<string>([shape.id]);
  let parentId: string | undefined = shape.parentId;
  while (parentId && parentId !== rootId && !seen.has(parentId)) {
    seen.add(parentId);
    const parent: Shape | undefined = objects[parentId];
    if (!parent) break;
    names.unshift(parent.name);
    parentId = parent.parentId;
  }
  return names;
}

function tokenNames(shape: Shape): string[] | undefined {
  if (!shape.appliedTokens) return undefined;
  const names = [
    ...new Set(
      Object.values(shape.appliedTokens).filter((v): v is string => typeof v === 'string'),
    ),
  ];
  return names.length > 0 ? names.sort() : undefined;
}

function buildMatch(
  objects: Record<string, Shape>,
  shape: Shape,
  rootId: string | undefined,
  page: Page,
  flows: readonly Flow[],
): OverviewMatch {
  const node = baseOverviewNode(shape, page, flows);
  const match: OverviewMatch = {
    ...node,
    parentId: shape.parentId,
    path: [...ancestorNames(objects, shape, rootId), shape.name].join(' > '),
  };
  if (shape.componentId) match.componentId = shape.componentId;
  if (shape.type === 'image' && shape.metadata?.id) match.mediaId = shape.metadata.id;
  const tokens = tokenNames(shape);
  if (tokens) match.tokens = tokens;
  return match;
}

/** Pure page summariser, exported so the context-budget behaviour is unit-testable. */
export function buildPageOverview(
  page: Page,
  fileId: string,
  pageId: string,
  options: OverviewOptions = {},
): PageOverview {
  const root = Object.values(page.objects).find((s) => s.parentId === s.id);

  const typeCounts: Partial<Record<ShapeType, number>> = {};
  const nameCounts = new Map<string, number>();
  for (const shape of Object.values(page.objects)) {
    if (shape.id === root?.id) continue;
    typeCounts[shape.type] = (typeCounts[shape.type] ?? 0) + 1;
    nameCounts.set(shape.name, (nameCounts.get(shape.name) ?? 0) + 1);
  }
  const commonNames = [...nameCounts]
    .filter(([, count]) => count > 1)
    .sort(([nameA, countA], [nameB, countB]) => countB - countA || nameA.localeCompare(nameB))
    .slice(0, 15)
    .map(([name, count]) => ({ name, count }));

  const aggregateTokens = new Map<string, { name: string; category: string; usageCount: number }>();
  for (const token of extractAllTokens(page.objects)) {
    const key = `${token.category}\0${token.name}`;
    const current = aggregateTokens.get(key);
    if (current) current.usageCount += token.usageCount;
    else
      aggregateTokens.set(key, {
        name: token.name,
        category: token.category,
        usageCount: token.usageCount,
      });
  }
  const tokenSummary = [...aggregateTokens.values()]
    .sort((a, b) => b.usageCount - a.usageCount || a.name.localeCompare(b.name))
    .slice(0, 30);

  const fontSet = new Set<string>();
  for (const shape of Object.values(page.objects)) {
    if (shape.type !== 'text') continue;
    const content = (shape as Shape & { content?: { children?: unknown[] } }).content;
    const walk = (node: unknown): void => {
      if (!node || typeof node !== 'object') return;
      const n = node as { fontFamily?: string; children?: unknown[] };
      if (typeof n.fontFamily === 'string' && n.fontFamily) {
        fontSet.add(normaliseFontFamily(n.fontFamily));
      }
      if (Array.isArray(n.children)) n.children.forEach(walk);
    };
    walk(content);
  }

  const result: PageOverview = {
    pageName: page.name,
    pageId,
    fileId,
    totalShapes: Math.max(0, Object.keys(page.objects).length - (root ? 1 : 0)),
    typeCounts,
    commonNames,
    fontsUsed: Array.from(fontSet).filter(Boolean).sort(),
    tokenSummary,
  };
  const flows = flowsOf(page);
  if (flows.length)
    result.flows = flows.map((f) => ({
      name: f.name,
      startId: f.startingFrame,
      start: page.objects[f.startingFrame]?.name ?? '(missing board)',
    }));
  const guides = Object.values(
    ((page as unknown as { guides?: Record<string, Record<string, unknown>> }).guides ??
      {}) as Record<string, { id: string; axis: 'x' | 'y'; position: number; frameId?: string }>,
  ).sort((a, b) => a.axis.localeCompare(b.axis) || a.position - b.position);
  if (guides.length)
    result.guides = guides.map((g) => {
      const b = g.frameId ? page.objects[g.frameId] : undefined;
      return {
        id: g.id,
        axis: g.axis,
        position: g.position,
        ...(b
          ? {
              board: {
                id: b.id,
                name: b.name,
                offset: g.position - (g.axis === 'x' ? b.selrect.x : b.selrect.y),
              },
            }
          : {}),
      };
    });
  const pagePlugin = pluginNamespaces(
    (page as unknown as { pluginData?: Record<string, unknown> }).pluginData,
  );
  if (pagePlugin.length) result.pluginData = pagePlugin;

  if (options.comments && options.comments.length > 0) {
    result.comments = options.comments.map((t) => ({
      seqn: t.seqn,
      resolved: t.resolved,
      ...(t.anchor.shapeId ? { shapeId: t.anchor.shapeId, path: t.anchor.path } : {}),
      ...(t.anchor.nearBoards?.length
        ? { nearBoards: t.anchor.nearBoards.map((b) => b.name) }
        : {}),
      preview: truncate(t.comments[0]?.text.replace(/\s+/g, ' ') ?? '', COMMENT_PREVIEW_CHARS),
      commentCount: t.commentCount,
    }));
  }

  const query = options.query?.trim();
  const queryFields: OverviewQueryField[] = options.queryFields?.length
    ? [...new Set(options.queryFields)]
    : ['name', 'text'];
  const types = options.types?.length ? [...new Set(options.types)] : undefined;
  const searchRequested = !!query || !!types || !!options.scopeId;
  if (!searchRequested) return result;

  const documentOrder = collectDocumentOrder(page.objects, root);
  let allowedIds: Set<string> | undefined;
  if (options.scopeId) {
    allowedIds = new Set<string>();
    const visit = (id: string): void => {
      const shape = page.objects[id];
      if (!shape || allowedIds!.has(id)) return;
      allowedIds!.add(id);
      childIds(shape).forEach(visit);
    };
    visit(options.scopeId);
  }
  const queryTerms = query?.toLocaleLowerCase().split(/\s+/).filter(Boolean) ?? [];
  const typeSet = types ? new Set<ShapeType>(types) : undefined;
  const matchedShapes = documentOrder
    .filter((id) => !allowedIds || allowedIds.has(id))
    .map((id) => page.objects[id]!)
    .filter((shape) => !typeSet || typeSet.has(shape.type))
    .filter((shape) => {
      if (queryTerms.length === 0) return true;
      const fields: Record<OverviewQueryField, string> = {
        name: shape.name,
        text: collectText(shape, Number.POSITIVE_INFINITY) ?? '',
        path: [...ancestorNames(page.objects, shape, root?.id), shape.name].join(' > '),
      };
      const haystack = queryFields
        .map((field) => fields[field])
        .join(' ')
        .toLocaleLowerCase();
      return queryTerms.every((term) => haystack.includes(term));
    });
  const maxResults = Math.max(1, Math.min(options.maxResults ?? 50, 200));
  const matches = matchedShapes
    .slice(0, maxResults)
    .map((shape) => buildMatch(page.objects, shape, root?.id, page, flows));
  result.search = {
    ...(query ? { query } : {}),
    ...(query ? { queryFields } : {}),
    ...(types ? { types } : {}),
    ...(options.scopeId ? { scopeId: options.scopeId } : {}),
    matched: matchedShapes.length,
    returned: matches.length,
    truncated: matchedShapes.length > matches.length,
  };
  result.matches = matches;
  return result;
}
