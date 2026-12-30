/**
 * `toEditableMarkup`: the HTML `get_html({ editable: true })` returns and
 * `write_markup` accepts back.
 *
 * It is the converter's own output (same CSS, same structure, so every
 * improvement of the reader improves the writer) post-processed into the
 * dialect: declarations de-duplicated, hidden/locked flags and the Penpot
 * attributes CSS cannot carry moved into `data-*`, tokens shown as
 * `var(--token, value)`, span styles reduced to what differs from their
 * paragraph, long path data elided, compact formatting.
 *
 * The patch planner renders the current file with this same function and
 * diffs declarations, so the output must be deterministic for a given file.
 */
import { convertShape, type ConverterContext } from '@penpot-tools/converter';
import { cssVarIdent, extractTokens } from '@penpot-tools/converter/tokens';
import type { Shape } from '@penpot-tools/converter/types';
import type { ReplicaFile, Uuid } from '@penpot-tools/penpot-edit';
import { parseStyle, serializeStyle, splitTopLevel, type DeclMap } from './css.ts';
import { ATTR, ELIDED, LEGEND, formatTokenList } from './dialect.ts';
import { formatExtraStrokes } from './strokes.ts';
import { escapeAttr, escapeText, parseHtml, VOID_TAGS, type MElement, type MNode } from './html.ts';
import {
  boxOf,
  descendants,
  isRowFlex,
  layoutOf,
  pageObjects,
  rootIdOf,
  type Objects,
  type Rec,
  type ShapeRec,
} from './shapes.ts';

export interface EditableMarkupOptions {
  /** Page of `file` (default: the first page). Ignored when `source` is an objects map. */
  pageId?: Uuid;
  /** URL for an image media id. Default `penpot-media:<id>`. */
  resolveImageUrl?: (id: string) => string;
  /** token name → CSS value (default: `extractTokens(objects)`, like `get_html`). */
  tokens?: Map<string, string>;
  /** Prepend the legend comment. Default true. */
  legend?: boolean;
  /** Path `d` longer than this is elided (`d="…"`). Default 400. `Infinity` keeps all. */
  maxPathLength?: number;
  /** Newline + one-space indent per level. Default true. */
  indent?: boolean;
  /**
   * The renderer the user's editor runs (MCP `writeRenderer`; default wasm):
   * angled linear gradients are read as that renderer draws them, so the
   * markup shows the angle the user sees (converter `ConverterContext.renderer`).
   */
  renderer?: 'wasm' | 'svg';
}

export interface MarkupSource {
  objects: Objects;
  /** Library data, for typography / component names. */
  file?: ReplicaFile;
}

export const DEFAULT_IMAGE_URL = (id: string) => `penpot-media:${id}`;

function sourceOf(
  source: ReplicaFile | MarkupSource | { objects: unknown },
  pageId?: Uuid,
): MarkupSource {
  if ('data' in source && (source as ReplicaFile).data?.pagesIndex) {
    const file = source as ReplicaFile;
    const pid = pageId ?? file.data.pages[0]!;
    return { objects: pageObjects(file, pid), file };
  }
  return source as MarkupSource;
}

/**
 * Editable markup for `rootIds` (shape ids; the page's root frame id or an
 * empty list = the whole page).
 */
export async function toEditableMarkup(
  source: ReplicaFile | MarkupSource | { objects: unknown },
  rootIds: readonly string[],
  opts: EditableMarkupOptions = {},
): Promise<string> {
  const nodes = await editableNodes(sourceOf(source, opts.pageId), rootIds, opts);
  const body = printNodes(nodes, opts.indent !== false ? 0 : -1);
  return opts.legend === false ? body : `${LEGEND}\n${body}`;
}

/** The dialect AST (no legend) — what the planner diffs against. */
export async function editableNodes(
  src: MarkupSource,
  rootIds: readonly string[],
  opts: EditableMarkupOptions = {},
): Promise<MNode[]> {
  const { objects } = src;
  const rootId = rootIdOf(objects);
  const pageMode = rootIds.length === 0 || rootIds.includes(rootId);
  // Render with every shape visible: `hidden` becomes `data-hidden` instead
  // of `display:none` (which would overwrite `display:flex`).
  const visible: Record<string, Shape> = {};
  for (const [id, s] of Object.entries(objects)) {
    visible[id] = (s['hidden'] ? { ...s, hidden: false } : s) as unknown as Shape;
  }
  const ctx: ConverterContext = {
    resolveImageUrl: opts.resolveImageUrl ?? DEFAULT_IMAGE_URL,
    tokens: opts.tokens ?? extractTokens(objects as unknown as Record<string, Shape>),
    format: false,
    // every path keeps its own element and data-id (edited in place)
    svgGroups: false,
    ...(opts.renderer ? { renderer: opts.renderer } : {}),
  };
  const ids = pageMode ? [rootId] : [...rootIds];
  let html = '';
  for (const id of ids) {
    const shape = visible[id];
    if (!shape) throw new Error(`shape ${id} not found`);
    html += (await convertShape(shape, visible, ctx)).html;
  }
  const parsed = parseHtml(html);
  const deco = new Decorator(src, opts);
  for (const n of parsed.nodes) if (n.type === 'element') deco.element(n, null);
  for (const n of parsed.nodes) if (n.type === 'element') addInheritedTextHint(n, objects);
  return parsed.nodes;
}

// ---------------------------------------------------------------------------

const TEXTISH_SKIP_TAGS = new Set(['p', 'span']);

class Decorator {
  constructor(
    private readonly src: MarkupSource,
    private readonly opts: EditableMarkupOptions,
  ) {}

  element(el: MElement, parentShape: ShapeRec | null): void {
    const id = el.attrs.get(ATTR.id);
    const shape = id ? this.src.objects[id] : undefined;
    if (!shape) {
      // Inner content of an svg / defs: only elide paths.
      this.content(el);
      return;
    }
    this.shape(el, shape, parentShape);
    if (shape.type === 'text') {
      this.text(el);
      return;
    }
    if (el.tag === 'svg' || shape.type === 'svg-raw') {
      for (const c of el.children) if (c.type === 'element') this.content(c);
      return;
    }
    for (const c of el.children) if (c.type === 'element') this.element(c, shape);
  }

  private content(el: MElement): void {
    if (el.tag === 'path') {
      const d = el.attrs.get('d');
      const max = this.opts.maxPathLength ?? 400;
      if (d && d.length > max) el.attrs.set('d', ELIDED);
    }
    for (const c of el.children) if (c.type === 'element') this.content(c);
  }

  private shape(el: MElement, shape: ShapeRec, parent: ShapeRec | null): void {
    const style = parseStyle(el.attrs.get('style'));
    const old = el.attrs;
    const attrs = new Map<string, string>();
    attrs.set(ATTR.id, shape.id);
    // boards are the common case: an existing layer without data-type is one
    if (shape.type !== 'frame') attrs.set(ATTR.type, shape.type);
    const name = old.get(ATTR.name);
    if (name !== undefined) attrs.set(ATTR.name, name);
    if (shape['hidden']) attrs.set(ATTR.hidden, '');
    if (shape['blocked']) attrs.set(ATTR.locked, '');
    if (shape.type === 'bool' && shape['boolType']) attrs.set(ATTR.bool, String(shape['boolType']));
    if (shape.type === 'group' && shape['maskedGroup'] === true) attrs.set(ATTR.mask, '');

    const parentLayout = layoutOf(parent ?? undefined);
    const ownLayout = layoutOf(shape);
    const h = shape['layoutItemHSizing'] as string | undefined;
    const v = shape['layoutItemVSizing'] as string | undefined;
    // An auto-width text hugs its content on both axes whatever it says
    // (data-grow): `auto auto` is implied and left out.
    const impliedByGrow =
      shape.type === 'text' && shape['growType'] === 'auto-width' && h === 'auto' && v === 'auto';
    if (
      (parentLayout || ownLayout) &&
      ((h && h !== 'fix') || (v && v !== 'fix')) &&
      !impliedByGrow
    ) {
      attrs.set(ATTR.sizing, `${h ?? 'fix'} ${v ?? 'fix'}`);
    }
    if (shape.type === 'text') {
      const g = shape['growType'] as string | undefined;
      if (g === 'auto-width' || g === 'auto-height') attrs.set(ATTR.grow, g);
      const typo = this.typographyName(shape);
      if (typo) attrs.set(ATTR.typography, typo);
    }
    const comp = this.componentInfo(shape);
    if (comp) {
      // a main: data-main="Name"; a variant main of its set: data-main="" (the set names it)
      if (!shape['mainInstance']) attrs.set(ATTR.component, comp.name);
      else
        attrs.set(
          ATTR.main,
          comp.variant &&
            parent?.['isVariantContainer'] === true &&
            parent['id'] === shape['variantId']
            ? ''
            : comp.name,
        );
      if (comp.variant) attrs.set(ATTR.variant, comp.variant);
    }
    if (shape['isVariantContainer'] === true) attrs.set(ATTR.variants, String(shape['name'] ?? ''));

    // Style clean-up.
    tidyStyle(style);
    relaxLayoutSizes(style, shape, parent);
    const subtreeStyles = shape.type === 'text' ? collectStyles(el.children) : '';
    const unexpressed = applyTokenVars(shape, style, subtreeStyles);
    if (Object.keys(unexpressed).length) attrs.set(ATTR.tokens, formatTokenList(unexpressed));
    const extra = formatExtraStrokes(shape['strokes'] as Rec[] | undefined, {
      ...boxOf(shape),
      ...(this.opts.renderer ? { renderer: this.opts.renderer } : {}),
    });
    if (extra) attrs.set(ATTR.strokes, extra);

    for (const [k, val] of old) {
      if (k.startsWith('data-') || k === 'style') continue;
      if (k === 'xmlns' || k === 'alt') continue;
      if (k === 'overflow' && el.tag === 'svg') continue;
      if ((k === 'width' || k === 'height') && (el.tag === 'img' || el.tag === 'svg')) continue;
      attrs.set(k, val);
    }
    compactStyle(style);
    const s = serializeStyle(style);
    if (s) attrs.set('style', s);
    el.attrs = attrs;
  }

  private text(el: MElement): void {
    for (const p of el.children) {
      if (p.type !== 'element') continue;
      const pStyle = parseStyle(p.attrs.get('style'));
      tidyStyle(pStyle);
      setStyle(p, pStyle);
      for (const span of p.children) {
        if (span.type !== 'element' || !TEXTISH_SKIP_TAGS.has(span.tag)) continue;
        const sStyle = parseStyle(span.attrs.get('style'));
        tidyStyle(sStyle);
        for (const [k, val] of [...sStyle]) {
          if (pStyle.get(k) === val) sStyle.delete(k);
        }
        // Paragraph-level properties on a span are inert.
        sStyle.delete('text-align');
        sStyle.delete('line-height');
        setStyle(span, sStyle);
      }
      // A span that restates its paragraph is just text.
      p.children = p.children.flatMap((c) =>
        c.type === 'element' && c.tag === 'span' && c.attrs.size === 0 ? c.children : [c],
      );
      // CSS defaults on the paragraph (after the spans were compared to it:
      // a span that differs keeps its own value)
      // (right to left, an absent text-align is right)
      for (const [k, v] of TEXT_DEFAULTS)
        if (pStyle.get(k) === v && !(k === 'text-align' && pStyle.get('direction') === 'rtl'))
          pStyle.delete(k);
      compactStyle(pStyle);
      setStyle(p, pStyle);
    }
  }

  private typographyName(shape: ShapeRec): string | undefined {
    const content = shape['content'] as { children?: unknown[] } | undefined;
    const ids = new Set<string>();
    let leaves = 0;
    const walk = (n: unknown) => {
      if (!n || typeof n !== 'object') return;
      const r = n as Record<string, unknown>;
      if (typeof r['text'] === 'string') {
        leaves++;
        ids.add(String(r['typographyRefId'] ?? ''));
        return;
      }
      for (const c of (r['children'] as unknown[] | undefined) ?? []) walk(c);
    };
    walk(content);
    if (leaves === 0 || ids.size !== 1) return undefined;
    const id = [...ids][0]!;
    if (!id) return undefined;
    const typo = this.src.file?.data.typographies?.[id];
    return typo ? joinPath(typo.path, typo.name) : `id:${id}`;
  }

  private componentInfo(shape: ShapeRec): { name: string; variant?: string } | undefined {
    const cid = shape['componentId'] as string | undefined;
    // every instance root: top copies, nested copies (no `componentRoot`), mains
    if (!cid) return undefined;
    const comp = this.src.file?.data.components?.[cid] as
      | (Record<string, unknown> & { name?: string; path?: string })
      | undefined;
    const name = comp?.name ? joinPath(comp.path, comp.name) : `id:${cid}`;
    const props = comp?.['variantProperties'] as Array<{ name: string; value: string }> | undefined;
    const variant = props?.length ? props.map((p) => `${p.name}=${p.value}`).join(', ') : undefined;
    return variant ? { name, variant } : { name };
  }
}

/**
 * Inside a flex/grid board, sizes the layout decides are written the CSS way
 * instead of the converter's px: `fill` = `flex:1` on the main axis,
 * `align-self:stretch` across (no length); `auto` (hug) = no length on the
 * main axis, `fit-content` across. Text grow types count as hugging their
 * content (auto-width: both axes, auto-height: the height). Fixed sizes,
 * absolutely positioned children and children of plain boards keep px.
 */
function relaxLayoutSizes(style: DeclMap, shape: ShapeRec, parent: ShapeRec | null): void {
  const pl = layoutOf(parent ?? undefined);
  if (!pl || shape['layoutItemAbsolute']) return;
  const row = pl === 'flex' && isRowFlex(parent ?? undefined);
  const grow = shape.type === 'text' ? (shape['growType'] as string | undefined) : undefined;
  for (const axis of ['h', 'v'] as const) {
    const dim = axis === 'h' ? 'width' : 'height';
    let sizing = String(shape[axis === 'h' ? 'layoutItemHSizing' : 'layoutItemVSizing'] ?? 'fix');
    // An auto-width text is as wide and tall as its content, whatever its
    // sizing says; an auto-height one as tall.
    if (grow === 'auto-width' || (grow === 'auto-height' && axis === 'v' && sizing !== 'fill')) {
      sizing = 'auto';
    }
    if (sizing === 'fix') continue;
    const main = pl === 'flex' && (row ? axis === 'h' : axis === 'v');
    if (sizing === 'fill') {
      if (main) {
        if (!style.has('flex')) style.set('flex', '1');
        style.delete(dim);
      } else {
        style.delete(dim);
        if (pl === 'flex' && !style.has('align-self')) style.set('align-self', 'stretch');
      }
    } else if (main) style.delete(dim);
    else style.set(dim, 'fit-content');
  }
}

/**
 * The text style new layers inherit: the target's dominant `font-family` and
 * `color` (by characters of its texts) on each top-level element, like CSS
 * inheritance. On boards these declarations are inheritance-only: the patch
 * planner never writes them.
 */
function addInheritedTextHint(el: MElement, objects: Objects): void {
  const id = el.attrs.get(ATTR.id);
  const shape = id ? objects[id] : undefined;
  if (!shape || shape.type === 'text' || el.tag === 'svg') return;
  const families = new Map<string, number>();
  const colors = new Map<string, number>();
  const add = (m: Map<string, number>, k: unknown, n: number) => {
    if (typeof k === 'string' && k) m.set(k, (m.get(k) ?? 0) + n);
  };
  for (const d of descendants(objects, shape.id)) {
    const s = objects[d];
    if (s?.type !== 'text') continue;
    const walk = (node: unknown) => {
      if (!node || typeof node !== 'object') return;
      const r = node as Record<string, unknown>;
      if (typeof r['text'] === 'string') {
        const n = r['text'].length;
        add(families, r['fontFamily'], n);
        const f = (r['fills'] as Array<Record<string, unknown>> | undefined)?.[0];
        if (f?.['fillColor'] && (f['fillOpacity'] ?? 1) === 1)
          add(colors, String(f['fillColor']).toLowerCase(), n);
        return;
      }
      for (const c of (r['children'] as unknown[] | undefined) ?? []) walk(c);
    };
    walk(s['content']);
  }
  const top = (m: Map<string, number>) =>
    [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0];
  const family = top(families);
  const color = top(colors);
  if (!family && !color) return;
  const style = parseStyle(el.attrs.get('style'));
  if (family && !style.has('font-family'))
    style.set('font-family', `'${family.replace(/'/g, '')}'`);
  if (color && !style.has('color')) style.set('color', color);
  compactStyle(style);
  el.attrs.set('style', serializeStyle(style));
}

function joinPath(path: string | null | undefined, name: string): string {
  const p = (path ?? '').trim();
  return p ? `${p} / ${name}` : name;
}

function setStyle(el: MElement, style: DeclMap): void {
  const s = serializeStyle(style);
  if (s) el.attrs.set('style', s);
  else el.attrs.delete('style');
}

/**
 * Paragraph declarations equal to the CSS initial value: the patch reads an
 * absent one as that value (text-align left, weight 400, …).
 */
const TEXT_DEFAULTS: ReadonlyArray<[string, string]> = [
  ['text-align', 'left'],
  ['font-weight', '400'],
  ['font-style', 'normal'],
  ['letter-spacing', '0px'],
  ['text-decoration', 'none'],
];

/** CSS generic families and keywords: a family with these names keeps its quotes. */
const FAMILY_KEYWORDS =
  /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|math|emoji|fangsong|inherit|initial|unset|revert|default)$/i;

/**
 * Shorter, equivalent CSS (the token cost of every patch round trip):
 * - flex boards drop what CSS already defaults to (`flex-direction:row`,
 *   `justify-content:flex-start`, `align-items:stretch`, `flex-wrap:nowrap`);
 * - 4-value boxes (padding, margin, border-radius, border-width) use the
 *   CSS shorthand rules (`8px 12px 8px 12px` → `8px 12px`);
 * - a single plain font family loses its quotes.
 * The patch planner reads every omitted value back as the same default.
 */
export function compactStyle(style: DeclMap): void {
  if (style.get('display') === 'flex') {
    for (const [k, v] of [
      ['flex-direction', 'row'],
      ['justify-content', 'flex-start'],
      ['align-items', 'stretch'],
      ['flex-wrap', 'nowrap'],
    ] as const)
      if (style.get(k) === v) style.delete(k);
  }
  for (const k of ['padding', 'margin', 'border-radius', 'border-width']) {
    const v = style.get(k);
    if (v !== undefined) style.set(k, compactBox(v));
  }
  const ff = style.get('font-family');
  if (ff) {
    const m = /^'([A-Za-z][A-Za-z-]*)'$/.exec(ff);
    if (m && !FAMILY_KEYWORDS.test(m[1]!)) style.set('font-family', m[1]!);
  }
}

/** `a b a b` → `a b`, `a a a a` → `a` (CSS box shorthand rules). */
function compactBox(v: string): string {
  const p: string[] = splitTopLevel(v.trim(), ' ');
  if (p.length !== 4) return v;
  let n = 4;
  if (p[1] === p[3]) n = 3;
  if (n === 3 && p[0] === p[2]) n = 2;
  if (n === 2 && p[0] === p[1]) n = 1;
  return p.slice(0, n).join(' ');
}

/** Declarations that only restate CSS / Penpot defaults. */
function tidyStyle(style: DeclMap): void {
  if (style.get('border-radius') === '0px') style.delete('border-radius');
  if (style.get('text-transform') === 'none') style.delete('text-transform');
  if (style.get('display') === 'none') style.delete('display');
  for (const p of ['margin', 'padding', 'gap']) if (style.get(p) === '0px') style.delete(p);
}

// ---------------------------------------------------------------------------
// Tokens shown as var()
// ---------------------------------------------------------------------------

const cssVar = (name: string, fallback: string) => `var(--${cssVarIdent(name)}, ${fallback})`;

/**
 * Rewrite declarations to `var(--token, value)` for the applied tokens the
 * converter does not express (it handles `fill` and `strokeColor`). Returns
 * the applied tokens still not visible in the style.
 */
function collectStyles(nodes: readonly MNode[]): string {
  let out = '';
  for (const n of nodes) {
    if (n.type !== 'element') continue;
    out += `${n.attrs.get('style') ?? ''};${collectStyles(n.children)}`;
  }
  return out;
}

function applyTokenVars(shape: ShapeRec, style: DeclMap, extraStyles = ''): Record<string, string> {
  const applied = { ...((shape['appliedTokens'] as Record<string, string> | undefined) ?? {}) };
  const left: Record<string, string> = {};
  const has = (prop: string) => style.has(prop) && !/var\(/.test(style.get(prop)!);
  const take = (...slots: string[]) => slots.forEach((s) => delete applied[s]);
  const same = (...slots: string[]) => {
    const v = applied[slots[0]!];
    return v !== undefined && slots.every((s) => applied[s] === v) ? v : undefined;
  };

  // fill / strokeColor: visible when the converter emitted a var().
  const styleText = `${[...style.values()].join(';')};${extraStyles}`;
  for (const slot of ['fill', 'strokeColor']) {
    const t = applied[slot];
    if (t && styleText.includes(`var(--${cssVarIdent(t)}`)) take(slot);
  }
  const r = same('r1', 'r2', 'r3', 'r4');
  if (r && has('border-radius') && splitTopLevel(style.get('border-radius')!, ' ').length === 1) {
    style.set('border-radius', cssVar(r, style.get('border-radius')!));
    take('r1', 'r2', 'r3', 'r4');
  }
  const gap = same('rowGap', 'columnGap');
  if (gap && has('gap')) {
    style.set('gap', cssVar(gap, style.get('gap')!));
    take('rowGap', 'columnGap');
  }
  if (applied['rowGap'] && has('row-gap')) {
    style.set('row-gap', cssVar(applied['rowGap'], style.get('row-gap')!));
    take('rowGap');
  }
  if (applied['columnGap'] && has('column-gap')) {
    style.set('column-gap', cssVar(applied['columnGap'], style.get('column-gap')!));
    take('columnGap');
  }
  const pad = same('p1', 'p2', 'p3', 'p4');
  if (pad && has('padding') && splitTopLevel(style.get('padding')!, ' ').length === 1) {
    style.set('padding', cssVar(pad, style.get('padding')!));
    take('p1', 'p2', 'p3', 'p4');
  }
  const simple: Array<[string, string]> = [
    ['opacity', 'opacity'],
    ['width', 'width'],
    ['height', 'height'],
    ['layoutItemMinW', 'min-width'],
    ['layoutItemMaxW', 'max-width'],
    ['layoutItemMinH', 'min-height'],
    ['layoutItemMaxH', 'max-height'],
  ];
  for (const [slot, prop] of simple) {
    const t = applied[slot];
    if (t && has(prop) && /px$|^\d/.test(style.get(prop)!)) {
      style.set(prop, cssVar(t, style.get(prop)!));
      take(slot);
    }
  }
  // Border width: Penpot ≥ 2.19 keys it per side (`strokeWidthTop/Right/
  // Bottom/Left`, as the import writes); older files use `strokeWidth`. One
  // token on every side is the CSS `border` width.
  const sides = ['strokeWidthTop', 'strokeWidthRight', 'strokeWidthBottom', 'strokeWidthLeft'];
  const perSide = same(...sides);
  const legacy = applied['strokeWidth'];
  const sw = perSide ?? (sides.some((k) => applied[k]) ? undefined : legacy);
  if (sw && has('border')) {
    const parts = splitTopLevel(style.get('border')!, ' ');
    if (parts.length >= 1 && /px$/.test(parts[0]!)) {
      parts[0] = cssVar(sw, parts[0]!);
      style.set('border', parts.join(' '));
      if (perSide) take(...sides);
      // a legacy key naming another token stays visible in data-tokens
      if (legacy === sw) take('strokeWidth');
    }
  }
  // per-side borders (`border-bottom: 1px solid …`): each side's own token
  ['top', 'right', 'bottom', 'left'].forEach((side, i) => {
    const key = sides[i]!;
    const t = applied[key];
    const prop = `border-${side}`;
    if (!t || !has(prop)) return;
    const parts = splitTopLevel(style.get(prop)!, ' ');
    if (parts.length >= 1 && parts[0]!.endsWith('px')) {
      parts[0] = cssVar(t, parts[0]!);
      style.set(prop, parts.join(' '));
      take(key);
    }
  });
  for (const [k, v] of Object.entries(applied)) if (v) left[k] = v;
  return left;
}

// ---------------------------------------------------------------------------
// Printing
// ---------------------------------------------------------------------------

/** Print the AST; `depth < 0` = no newlines. Text content is printed inline. */
export function printNodes(nodes: readonly MNode[], depth = 0): string {
  let out = '';
  for (const n of nodes) out += printNode(n, depth);
  return depth >= 0 ? out.replace(/^\n/, '') : out;
}

function attrsOf(el: MElement): string {
  let s = '';
  for (const [k, v] of el.attrs)
    s += v === '' && k !== 'style' ? ` ${k}` : ` ${k}="${escapeAttr(v)}"`;
  return s;
}

function printInline(n: MNode): string {
  if (n.type === 'text') return escapeText(n.text);
  const lower = n.tag.toLowerCase();
  if (VOID_TAGS.has(lower)) return `<${n.tag}${attrsOf(n)}>`;
  if (
    n.children.length === 0 &&
    /^(path|circle|ellipse|rect|line|polyline|polygon|stop|use|image)$/i.test(n.tag)
  ) {
    return `<${n.tag}${attrsOf(n)}/>`;
  }
  return `<${n.tag}${attrsOf(n)}>${n.children.map(printInline).join('')}</${n.tag}>`;
}

function printNode(n: MNode, depth: number): string {
  if (n.type === 'text') return n.text.trim() ? escapeText(n.text) : '';
  const isShape = n.attrs.has(ATTR.id);
  const inlineBody =
    !isShape ||
    n.attrs.get(ATTR.type) === 'text' ||
    n.tag === 'svg' ||
    n.attrs.get(ATTR.type) === 'svg-raw' ||
    n.children.every((c) => c.type === 'text');
  const nl = depth >= 0 ? `\n${' '.repeat(depth)}` : '';
  if (inlineBody) return `${nl}${printInline(n)}`;
  const inner = n.children.map((c) => printNode(c, depth >= 0 ? depth + 1 : -1)).join('');
  return `${nl}<${n.tag}${attrsOf(n)}>${inner}${nl}</${n.tag}>`;
}
