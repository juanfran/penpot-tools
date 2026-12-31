/**
 * Text elements of the dialect ⇄ Penpot text `content`.
 *
 * A text element is `<div data-type="text">` (or a new element holding only
 * inline content) whose `<p>` children are paragraphs and whose `<span>`s
 * (and b/strong/i/em/u/s) are styled runs. Editing an existing text works on
 * a copy of its stored `content`: only the leaves and paragraph attributes
 * whose text or declarations changed are rewritten, so font ids, typography
 * refs, keys and everything else untouched survive byte for byte.
 */
import { randomUUID } from 'node:crypto';
import {
  PENPOT_TEXT_DEFAULTS,
  buildTextContent,
  normalizeParagraphs,
  parseFontWeight,
  penpotFontCatalog,
  resolveFont,
  type FontCatalog,
  type ResolvedFont,
  type TextModel,
  type TextParagraphModel,
  type TextStyle,
} from '@penpot-tools/penpot-text';
import {
  parseColor,
  parseNumber,
  parsePx,
  parseStyle,
  parseVar,
  round,
  splitTopLevel,
  valuesEqual,
  type DeclMap,
} from './css.ts';
import { COPY_BULLETS_NOTE, isBullet, listMarker, losesBullets } from '@penpot-tools/penpot-edit';
import { INHERITED_TEXT_PROPS, PARAGRAPH_PROPS, TEXT_PROPS } from './dialect.ts';
import type { MElement, MNode } from './html.ts';
import { resolveVars, type TokenResolver } from './map.ts';
import type { Rec } from './shapes.ts';

export interface TextLeafM {
  text: string;
  /** Effective declarations (paragraph ⊕ inline elements). */
  decls: DeclMap;
}

export interface TextParaM {
  decls: DeclMap;
  leaves: TextLeafM[];
}

const INLINE_TAGS = new Set([
  'span',
  'b',
  'strong',
  'i',
  'em',
  'u',
  's',
  'del',
  'strike',
  'a',
  'small',
  'code',
  'mark',
  'label',
  'sub',
  'sup',
  'font',
]);
const PARA_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'div', 'blockquote']);
const LIST_TAGS = new Set(['ul', 'ol']);
const isBlock = (n: MNode): n is MElement => n.type === 'element' && PARA_TAGS.has(n.tag);
const isList = (n: MNode): n is MElement => n.type === 'element' && LIST_TAGS.has(n.tag);
/** Block tags that read as paragraphs of a new text (not div: a div of divs is a board). */
const TEXT_BLOCK_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote']);

export function isInlineTag(tag: string): boolean {
  return INLINE_TAGS.has(tag.toLowerCase()) || tag.toLowerCase() === 'br';
}

/** True when an element only holds inline content (text, spans, br). */
export function isInlineOnly(el: MElement): boolean {
  return el.children.every((c) => c.type === 'text' || (isInlineTag(c.tag) && isInlineOnly(c)));
}

/** True when the element looks like text: inline-only content with some text, or `<p>`s of it. */
export function looksLikeText(el: MElement): boolean {
  const hasText = (n: MNode): boolean =>
    n.type === 'text' ? n.text.trim() !== '' : n.children.some(hasText);
  if (!hasText(el)) return false;
  if (isInlineOnly(el)) return true;
  // `<div><p>…</p><p>…</p></div>`: paragraphs of one text (the reader's own form).
  return el.children.every(
    (c) =>
      (c.type === 'text' && !c.text.trim()) ||
      (c.type === 'element' &&
        (isInlineTag(c.tag) ||
          (TEXT_BLOCK_TAGS.has(c.tag) &&
            isInlineOnly(c) &&
            (hasText(c) || c.children.some((x) => x.type === 'element' && x.tag === 'br'))))),
  );
}

function textDecls(style: DeclMap, only: ReadonlySet<string> = TEXT_PROPS): DeclMap {
  const out: DeclMap = new Map();
  for (const [k, v] of style)
    if (only.has(k)) out.set(k === 'text-decoration-line' ? 'text-decoration' : k, v);
  if (only.has(LIST)) {
    out.delete(LIST);
    const list = listStyle(style);
    if (list) out.set(LIST, list);
  }
  return out;
}

const LIST = 'list-style-type';

/** The list marker a style asks for (`list-style-type`, or in `list-style`). */
function listStyle(style: DeclMap): string | undefined {
  const own = style.get(LIST) ?? style.get('list-style');
  return own === undefined ? undefined : listMarker(own);
}

const TAG_STYLE: Record<string, Array<[string, string]>> = {
  b: [['font-weight', '700']],
  strong: [['font-weight', '700']],
  i: [['font-style', 'italic']],
  em: [['font-style', 'italic']],
  u: [['text-decoration', 'underline']],
  s: [['text-decoration', 'line-through']],
  del: [['text-decoration', 'line-through']],
  strike: [['text-decoration', 'line-through']],
};

/**
 * Paragraphs of a text element. `inherited` = text declarations cascading
 * from ancestors (new texts); the element's own text declarations apply too.
 */
export function readTextParagraphs(el: MElement, inherited: DeclMap = new Map()): TextParaM[] {
  const base = new Map([
    ...inherited,
    ...textDecls(parseStyle(el.attrs.get('style')), INHERITED_TEXT_PROPS),
  ]);
  const marker = listStyle(parseStyle(el.attrs.get('style')));
  const hasBlocks = el.children.some((c) => isBlock(c) || isList(c));
  if (!hasBlocks) return inlineParagraphs(el.children, withMarker(base, marker));
  const paras: TextParaM[] = [];
  /**
   * What a block holds, in order: its text, blocks and lists are paragraphs
   * one after another. `bullet` goes on the first one.
   */
  const contents = (
    nodes: readonly MNode[],
    decls: DeclMap,
    item: string | undefined,
    bullet?: { marker?: string },
  ) => {
    let loose: MNode[] = [];
    const take = () => {
      const own = bullet?.marker;
      delete bullet?.marker;
      return own;
    };
    const flush = () => {
      if (loose.some((n) => n.type === 'element' || n.text.trim()))
        paras.push(...inlineParagraphs(loose, withMarker(decls, take())));
      loose = [];
    };
    for (const c of nodes) {
      if (isList(c)) {
        flush();
        take();
        list(c, decls);
      } else if (isBlock(c)) {
        flush();
        block(c, decls, item, bullet);
      } else loose.push(c);
    }
    flush();
  };
  const list = (el: MElement, decls: DeclMap, given?: string) => {
    const own = textDecls(parseStyle(el.attrs.get('style')));
    const kind = own.get(LIST) ?? given ?? (el.tag === 'ol' ? 'decimal' : 'disc');
    own.delete(LIST);
    contents(el.children, new Map([...decls, ...own]), kind);
  };
  /** `item`: the marker of the list a `<li>` is in; `bullet`: the one of the item `c` opens. */
  const block = (
    c: MElement,
    decls: DeclMap,
    item: string | undefined,
    bullet?: { marker?: string },
  ) => {
    const pd = new Map([...decls, ...textDecls(parseStyle(c.attrs.get('style')))]);
    const own = pd.get(LIST) ?? (c.tag === 'li' ? (item ?? 'disc') : undefined);
    pd.delete(LIST);
    const marks = own === undefined ? bullet : { marker: own };
    if (c.children.some((n) => isList(n) || isBlock(n))) {
      contents(c.children, pd, item, marks);
      return;
    }
    paras.push(...inlineParagraphs(c.children, withMarker(pd, marks?.marker)));
    if (bullet) delete bullet.marker;
  };
  contents(el.children, base, marker ?? (el.tag === 'ol' ? 'decimal' : undefined));
  return paras;
}

/** The declarations of a paragraph with its list marker (`none` = no declaration). */
function withMarker(decls: DeclMap, marker: string | undefined): DeclMap {
  if (marker === undefined || marker === 'none') return decls;
  return new Map([...decls, [LIST, marker]]);
}

function inlineParagraphs(nodes: readonly MNode[], pDecls: DeclMap): TextParaM[] {
  // A <br> inside a list item goes on under it: the next line has no bullet.
  const nextDecls = new Map([...pDecls].filter(([k]) => k !== LIST));
  const paras: TextParaM[] = [{ decls: pDecls, leaves: [] }];
  const walk = (list: readonly MNode[], decls: DeclMap) => {
    list.forEach((n, i) => {
      if (n.type === 'text') {
        if (n.text) paras[paras.length - 1]!.leaves.push({ text: n.text, decls });
        return;
      }
      const tag = n.tag.toLowerCase();
      if (tag === 'br') {
        // A trailing <br> does not open a new line (HTML semantics).
        const trailing = list.slice(i + 1).every((x) => x.type === 'text' && !x.text.trim());
        if (!trailing) paras.push({ decls: nextDecls, leaves: [] });
        return;
      }
      const own = new Map(decls);
      for (const [k, v] of TAG_STYLE[tag] ?? []) own.set(k, v);
      for (const [k, v] of textDecls(parseStyle(n.attrs.get('style')))) own.set(k, v);
      walk(n.children, own);
    });
  };
  walk(nodes, pDecls);
  return paras;
}

const SPAN_BOX_PROPS =
  /^(background(-color|-image)?|border(-.*)?|outline(-.*)?|box-shadow|padding(-.*)?|margin(-.*)?|opacity|text-shadow)$/;

/**
 * What a text's inline elements (`<span>`, `<b>`…) and paragraphs declare
 * that Penpot cannot keep inside a text (a background, a border, padding…),
 * worded as the import warns it (html-to-penpot `build/text.ts`). The text
 * is written without them.
 */
export function droppedRunStyles(el: MElement): string[] {
  const out = new Set<string>();
  const walk = (list: readonly MNode[], top: boolean) => {
    for (const n of list) {
      if (n.type !== 'element') continue;
      const tag = n.tag.toLowerCase();
      const where = top && PARA_TAGS.has(tag) ? 'a paragraph' : 'an inline span';
      const style = parseStyle(n.attrs.get('style'));
      const bg = ['background', 'background-color', 'background-image'].find((p) => {
        const v = style.get(p);
        return v !== undefined && !/^(none|transparent|initial|unset)$/i.test(v.trim());
      });
      if (bg) {
        out.add(
          `a background on ${where} (${bg}:${style.get(bg)}) is not supported inside a Penpot text; dropped`,
        );
      }
      const va = style.get('vertical-align');
      if (va !== undefined && va.trim() !== 'baseline')
        out.add(`vertical-align "${va}" on ${where} is not supported; drawn on the baseline`);
      const box = [...style.keys()].filter(
        (p) => SPAN_BOX_PROPS.test(p) && !p.startsWith('background'),
      );
      if (box.length)
        out.add(
          `${box.map((p) => `${p}:${style.get(p)}`).join(', ')} on ${where} skipped (no Penpot equivalent inside a text)`,
        );
      walk(n.children, false);
    }
  };
  walk(el.children, true);
  return [...out];
}

/** Whitespace-collapsed text, for comparisons. */
export function normText(s: string): string {
  return s.replace(/[ \t\r\n\f]+/g, ' ');
}

function declsEqual(a: DeclMap, b: DeclMap, props: ReadonlySet<string>): boolean {
  for (const p of props) if (!valuesEqual(p, a.get(p), b.get(p))) return false;
  return true;
}

const LEAF_PROPS = new Set(
  [...TEXT_PROPS].filter((p) => !PARAGRAPH_PROPS.has(p) && p !== 'text-decoration-line'),
);

/** Collapse whitespace like the browser (`white-space: normal`) across a paragraph's leaves. */
function collapseParagraph(leaves: TextLeafM[]): TextLeafM[] {
  const out = leaves.map((l) => ({ ...l, text: normText(l.text) }));
  for (let i = 1; i < out.length; i++) {
    if (out[i - 1]!.text.endsWith(' ') && out[i]!.text.startsWith(' '))
      out[i]!.text = out[i]!.text.slice(1);
  }
  if (out[0]) out[0].text = out[0].text.replace(/^ /, '');
  const last = out[out.length - 1];
  if (last) last.text = last.text.replace(/ $/, '');
  return out;
}

export function textsEqual(a: TextParaM[], b: TextParaM[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((pa, i) => {
    const pb = b[i]!;
    if (!declsEqual(pa.decls, pb.decls, PARAGRAPH_PROPS)) return false;
    const la = collapseParagraph(pa.leaves).filter((l) => l.text !== '');
    const lb = collapseParagraph(pb.leaves).filter((l) => l.text !== '');
    if (la.length !== lb.length) return false;
    return la.every(
      (l, j) => l.text === lb[j]!.text && declsEqual(l.decls, lb[j]!.decls, LEAF_PROPS),
    );
  });
}

// ---------------------------------------------------------------------------
// CSS → text style values
// ---------------------------------------------------------------------------

export interface TextMapContext {
  tokens: TokenResolver;
  label: string;
  errors: string[];
  warnings: string[];
  catalog?: FontCatalog;
  /**
   * Paragraphs whose line height is CSS `normal` (written, or left out on a
   * new text / removed from an existing one, as in a browser). They hold
   * Penpot's default 1.2 until the planner measures the font's normal line
   * height (penpot-text `measureNormalLineHeights`, the importer's rule).
   * `explicit`: `line-height: normal` was written.
   */
  normalLineHeights?: Array<{ para: Rec; explicit: boolean }>;
  /** The file is of Penpot ≥ 2.21, whose texts have bullets. */
  bullets?: boolean;
  /** The text belongs to a component copy, with these overrides. */
  copyTouched?: readonly string[];
}

/** Whether a paragraph takes Penpot's bullet for the list marker it asks for; warns what differs. */
function bulletOf(marker: string | undefined, ctx: TextMapContext): boolean {
  if (marker === undefined || marker === 'none') return false;
  const warn = (w: string) => {
    const line = `${ctx.label}: ${w}`;
    if (!ctx.warnings.includes(line)) ctx.warnings.push(line);
  };
  if (!isBullet(marker)) {
    warn(
      `list-style-type "${marker}": Penpot has no numbered lists; written without numbers (put them in the text)`,
    );
    return false;
  }
  if (!ctx.bullets) {
    warn(
      'bullets not written: the texts of this Penpot have none (they need 2.21); put "• " in the text',
    );
    return false;
  }
  if (marker !== 'disc') warn(`list-style-type "${marker}" drawn as disc, Penpot's only bullet`);
  return true;
}

function px(v: string, ctx: TextMapContext, prop: string, fontSize?: number): number | null {
  const r = resolveVars(v, ctx);
  const n = parsePx(r);
  if (n !== null) return n;
  const em = /^(-?[\d.]+)em$/.exec(r.trim());
  if (em && fontSize) return parseFloat(em[1]!) * fontSize;
  ctx.errors.push(`${ctx.label}: ${prop} "${v}" must be px`);
  return null;
}

function lineHeightOf(v: string, fontSize: number, ctx: TextMapContext): number | 'normal' | null {
  const r = resolveVars(v, ctx).trim();
  if (r === 'normal') return 'normal';
  const n = parseNumber(r);
  if (n !== null) return n;
  const p = parsePx(r);
  if (p !== null && fontSize > 0) return round(p / fontSize, 3);
  if (r.endsWith('%')) return parseFloat(r) / 100;
  ctx.errors.push(`${ctx.label}: line-height "${v}" must be unitless, px or %`);
  return null;
}

function fontFamilyOf(v: string, ctx: TextMapContext): string {
  return splitTopLevel(resolveVars(v, ctx), ',')
    .map((s) => s.trim().replace(/^["']|["']$/g, ''))
    .filter(Boolean)
    .join(', ');
}

function colorFill(v: string, ctx: TextMapContext): Rec | null {
  const c = parseColor(resolveVars(v, ctx));
  if (!c) {
    ctx.errors.push(`${ctx.label}: color "${v}" is not a colour`);
    return null;
  }
  return { fillColor: c.hex, fillOpacity: round(c.alpha) };
}

const decorationOf = (v: string) =>
  /underline/.test(v) ? 'underline' : /line-through/.test(v) ? 'line-through' : 'none';

const transformOf = (v: string) =>
  v === 'uppercase' || v === 'lowercase' || v === 'capitalize' ? v : 'none';

/** Neutral text style for a new text (penpot-text resolves fonts). */
export function declsToTextStyle(decls: DeclMap, ctx: TextMapContext): TextStyle {
  const s: TextStyle = {};
  const fs = decls.get('font-size');
  if (fs !== undefined) {
    const n = px(fs, ctx, 'font-size');
    if (n !== null) s.fontSize = n;
  }
  const size = s.fontSize ?? 14;
  const ff = decls.get('font-family');
  if (ff !== undefined) s.fontFamily = fontFamilyOf(ff, ctx);
  const fw = decls.get('font-weight');
  if (fw !== undefined) s.fontWeight = String(parseFontWeight(resolveVars(fw, ctx)));
  const fst = decls.get('font-style');
  if (fst !== undefined) s.fontStyle = /italic|oblique/.test(fst) ? 'italic' : 'normal';
  const lh = decls.get('line-height');
  if (lh !== undefined) {
    const n = lineHeightOf(lh, size, ctx);
    // `normal`: left to the paragraph (see buildNewTextContent)
    if (n !== null && n !== 'normal') s.lineHeight = n;
  }
  const ls = decls.get('letter-spacing');
  if (ls !== undefined && ls !== 'normal') {
    const n = px(ls, ctx, 'letter-spacing', size);
    if (n !== null) s.letterSpacing = n;
  }
  const td = decls.get('text-decoration');
  if (td !== undefined) s.textDecoration = decorationOf(td);
  const tt = decls.get('text-transform');
  if (tt !== undefined) s.textTransform = transformOf(tt);
  const c = decls.get('color');
  if (c !== undefined) {
    const f = colorFill(c, ctx);
    if (f) s.fills = [{ color: f['fillColor'] as string, opacity: f['fillOpacity'] as number }];
  }
  return s;
}

function alignOf(v: string | undefined): TextParagraphModel['align'] | undefined {
  if (v === undefined) return undefined;
  if (v === 'center' || v === 'right' || v === 'justify') return v;
  if (v === 'end') return 'right';
  return 'left';
}

/** The paragraph's align: CSS's start side when it gives none (right in `direction: rtl`). */
function paragraphAlign(decls: DeclMap): TextParagraphModel['align'] | undefined {
  return alignOf(
    decls.get('text-align') ?? (decls.get('direction') === 'rtl' ? 'right' : undefined),
  );
}

/** Content of a new text from its paragraphs. */
export function buildNewTextContent(
  paras: TextParaM[],
  opts: { verticalAlign?: 'top' | 'center' | 'bottom' },
  ctx: TextMapContext,
): { content: Rec; fillToken?: string } {
  let fillToken: string | undefined;
  const model: TextModel = {
    ...(opts.verticalAlign ? { verticalAlign: opts.verticalAlign } : {}),
    paragraphs: paras.map((p) => {
      const leaves = collapseParagraph(p.leaves).filter(
        (l, i, all) => l.text !== '' || all.length === 1,
      );
      for (const l of leaves) {
        const ref = l.decls.has('color') ? parseVar(l.decls.get('color')!) : null;
        if (ref) fillToken = ctx.tokens.tokenName(ref.name);
      }
      const pStyle = declsToTextStyle(p.decls, ctx);
      return {
        ...(paragraphAlign(p.decls) ? { align: paragraphAlign(p.decls) } : {}),
        ...(p.decls.get('direction') === 'rtl' ? { direction: 'rtl' as const } : {}),
        ...(bulletOf(p.decls.get(LIST), ctx) ? { bullet: true } : {}),
        style: pStyle,
        leaves: leaves.length
          ? leaves.map((l) => ({ text: l.text, style: declsToTextStyle(l.decls, ctx) }))
          : [{ text: '' }],
      };
    }),
  };
  const built = buildTextContent(model, ctx.catalog ? { catalog: ctx.catalog } : {});
  for (const w of built.warnings) ctx.warnings.push(`${ctx.label}: ${w}`);
  // Paragraphs without a line height of their own (none written, or
  // `normal`) are CSS `normal`: queued for measurement, like the importer.
  if (ctx.normalLineHeights) {
    const out = paragraphsOf(built.content as unknown as Node);
    let k = 0;
    model.paragraphs.forEach((mp, i) => {
      const n = normalizeParagraphs([mp]).length;
      const decl = paras[i]!.decls.get('line-height');
      const size = mp.style?.fontSize ?? 14;
      const isNormal =
        mp.style?.lineHeight === undefined &&
        mp.leaves[0]?.style?.lineHeight === undefined &&
        (decl === undefined || lineHeightOf(decl, size, ctx) === 'normal');
      for (let j = 0; j < n; j++) {
        const slot = out[k++];
        if (slot && isNormal)
          ctx.normalLineHeights!.push({ para: slot.para, explicit: decl !== undefined });
      }
    });
  }
  return { content: built.content as unknown as Rec, ...(fillToken ? { fillToken } : {}) };
}

// ---------------------------------------------------------------------------
// Editing existing content
// ---------------------------------------------------------------------------

type Node = Rec & { children?: Node[]; text?: string };

function paragraphsOf(content: Node): Array<{ set: Node; para: Node }> {
  const out: Array<{ set: Node; para: Node }> = [];
  for (const set of content.children ?? [])
    for (const para of set.children ?? []) out.push({ set, para });
  return out;
}

/**
 * Which content leaves render each baseline leaf: the converter merges
 * adjacent unstyled leaves into one text run, so one markup leaf can stand for
 * several stored leaves. Null when the texts do not line up.
 */
function groupLeaves(leaves: Node[], base: TextLeafM[]): number[][] | null {
  const groups: number[][] = [];
  let k = 0;
  for (const b of base) {
    const g: number[] = [];
    let acc = '';
    while (k < leaves.length && (acc.length < b.text.length || (b.text === '' && g.length === 0))) {
      acc += String(leaves[k]!.text ?? '');
      g.push(k++);
    }
    if (acc !== b.text) return null;
    groups.push(g);
  }
  if (groups.length === 0) return leaves.length ? [leaves.map((_, i) => i)] : [];
  while (k < leaves.length) {
    if (String(leaves[k]!.text ?? '') !== '') return null;
    groups[groups.length - 1]!.push(k++);
  }
  return groups;
}

const newKey = () => randomUUID().replace(/-/g, '').slice(0, 11);

export interface TextEditResult {
  content: Rec;
  /** appliedTokens.fill edit: token name, null = remove, undefined = untouched. */
  fillToken?: string | null;
}

/**
 * Apply the difference `basePars → newPars` to a copy of `content`.
 * `basePars` is how the current content reads in the markup.
 */
export function editTextContent(
  content: Rec,
  basePars: TextParaM[],
  newPars: TextParaM[],
  ctx: TextMapContext,
): TextEditResult {
  const root = structuredClone(content) as Node;
  const slots = paragraphsOf(root);
  if (slots.length === 0) {
    const built = buildNewTextContent(newPars, {}, ctx);
    return { content: built.content, fillToken: built.fillToken ?? null };
  }
  let fillToken: string | null | undefined;
  const outParas: Array<{ set: Node; para: Node }> = [];
  newPars.forEach((np, i) => {
    const si = Math.min(i, slots.length - 1);
    const bi = Math.min(i, basePars.length - 1);
    const slot = slots[si]!;
    const bp = basePars[bi] ?? { decls: new Map(), leaves: [] };
    const para = structuredClone(slot.para);
    const origLeaves = (slot.para.children ?? []) as Node[];
    const groups = groupLeaves(origLeaves, bp.leaves) ?? [origLeaves.map((_, j) => j)];
    if (i >= slots.length && para['key']) para['key'] = newKey();
    // paragraph-level declarations
    let lineHeightSet = false;
    for (const prop of PARAGRAPH_PROPS) {
      if (valuesEqual(prop, np.decls.get(prop), bp.decls.get(prop))) continue;
      applyParagraphProp(para, prop, np.decls.get(prop), np, ctx);
      if (prop === 'line-height') lineHeightSet = true;
    }
    const samePosition = i < slots.length && i < basePars.length;
    const nLeaves = collapseParagraphKeep(np.leaves, bp.leaves);
    const leavesOut: Node[] = [];
    nLeaves.forEach((nl, j) => {
      const gj = Math.min(j, groups.length - 1);
      const bl = bp.leaves[Math.min(j, bp.leaves.length - 1)];
      const group = groups[gj] ?? [];
      const unchanged =
        samePosition &&
        j < bp.leaves.length &&
        j < groups.length &&
        bl !== undefined &&
        normText(bl.text) === normText(nl.text) &&
        declsEqual(bl.decls, nl.decls, LEAF_PROPS);
      if (unchanged && group.length) {
        for (const k of group) leavesOut.push(structuredClone(origLeaves[k]!));
        return;
      }
      const tplIdx = group.find((k) => String(origLeaves[k]!.text ?? '') !== '') ?? group[0] ?? 0;
      const leaf = structuredClone(origLeaves[tplIdx] ?? origLeaves[0] ?? {}) as Node;
      leaf.text = nl.text;
      if (!unchanged && leaf['key'] && (j >= groups.length || !samePosition))
        leaf['key'] = newKey();
      const baseDecls = bl?.decls ?? bp.decls;
      for (const prop of LEAF_PROPS) {
        if (valuesEqual(prop, nl.decls.get(prop), baseDecls.get(prop))) continue;
        const r = applyLeafProp(leaf, prop, nl.decls.get(prop), nl.decls, ctx);
        if (r !== undefined) fillToken = r;
      }
      leavesOut.push(leaf);
    });
    if (leavesOut.length === 0) {
      const leaf = structuredClone(origLeaves[0] ?? {}) as Node;
      leaf.text = '';
      leavesOut.push(leaf);
    }
    para.children = leavesOut;
    if (lineHeightSet) {
      // the paragraph's new line height (and its typography detach) on every leaf
      for (const leaf of leavesOut) {
        if ('lineHeight' in leaf) leaf['lineHeight'] = para['lineHeight'];
        detachTypography(leaf, ctx, 'line-height');
      }
    }
    // The paragraph mirrors its first leaf's font set (Penpot editor rule).
    const first = leavesOut[0]!;
    for (const k of [
      'fontId',
      'fontFamily',
      'fontVariantId',
      'fontSize',
      'fontWeight',
      'fontStyle',
      'letterSpacing',
      'textDecoration',
      'textTransform',
      'fills',
      'typographyRefId',
      'typographyRefFile',
    ]) {
      if (k in para && k in first && JSON.stringify(para[k]) !== JSON.stringify(first[k])) {
        const firstOrig = (slot.para.children as Node[] | undefined)?.[0];
        // Only follow when the leaf's attribute was edited.
        if (!firstOrig || JSON.stringify(firstOrig[k]) !== JSON.stringify(first[k]))
          para[k] = structuredClone(first[k]);
      }
    }
    outParas.push({ set: slot.set, para });
  });
  // Rebuild sets: keep the original set objects in order.
  const sets = (root.children ?? []) as Node[];
  if (newPars.length === slots.length) {
    for (const set of sets) set.children = [];
    for (const { set, para } of outParas) set.children!.push(para);
    root.children = sets.filter((s) => (s.children ?? []).length > 0);
  } else {
    const set = sets[0]!;
    set.children = outParas.map((p) => p.para);
    root.children = [set];
  }
  if (ctx.copyTouched && losesBullets(ctx.copyTouched, content, root))
    ctx.warnings.push(`${ctx.label}: ${COPY_BULLETS_NOTE}`);
  return { content: root, ...(fillToken !== undefined ? { fillToken } : {}) };
}

/** Collapse whitespace of edited leaves only; leaves identical to the base keep their text. */
function collapseParagraphKeep(leaves: TextLeafM[], base: TextLeafM[]): TextLeafM[] {
  const collapsed = collapseParagraph(leaves);
  return leaves
    .map((l, j) => {
      const b = base[j];
      if (b && normText(b.text) === normText(l.text)) return { ...l, text: b.text };
      return collapsed[j]!;
    })
    .filter((l, j, all) => l.text !== '' || all.length === 1 || leaves[j]!.text === '');
}

function applyParagraphProp(
  para: Node,
  prop: string,
  value: string | undefined,
  np: TextParaM,
  ctx: TextMapContext,
): void {
  if (prop === 'text-align' || prop === 'direction') {
    para['textAlign'] = paragraphAlign(np.decls) ?? 'left';
    if (prop === 'direction') para['textDirection'] = value === 'rtl' ? 'rtl' : 'ltr';
  } else if (prop === LIST) {
    if (bulletOf(value, ctx)) para['listStyleType'] = 'disc';
    else if (para['listStyleType'] === 'disc') para['listStyleType'] = 'none';
  } else if (prop === 'line-height') {
    const size =
      Number(
        np.leaves[0]?.decls.get('font-size')
          ? parsePx(np.leaves[0]!.decls.get('font-size')!)
          : para['fontSize'],
      ) || 14;
    const v = value === undefined ? 'normal' : lineHeightOf(value, size, ctx);
    if (v === null) return;
    // `normal` (written, or the declaration removed): measured by the planner.
    const n = v === 'normal' ? PENPOT_TEXT_DEFAULTS.lineHeight : v;
    if (v === 'normal') ctx.normalLineHeights?.push({ para, explicit: value !== undefined });
    para['lineHeight'] = String(n);
    for (const leaf of (para.children ?? []) as Node[])
      if ('lineHeight' in leaf) leaf['lineHeight'] = String(n);
    // a typography value set by value detaches the library typography
    // (Penpot, on any typography value); the leaves follow in editTextContent
    detachTypography(para, ctx, prop);
  }
}

function detachTypography(leaf: Node, ctx?: TextMapContext, prop?: string): void {
  if (leaf['typographyRefId'] !== undefined) {
    if (ctx && prop && typeof leaf['typographyRefId'] === 'string') {
      // as Penpot's detach: say so (once per text), and how to link it again
      const w = `${ctx.label}: ${prop} set by value detached it from its library typography; set data-typography (or library apply-typography) to link it again`;
      if (
        !ctx.warnings.some(
          (x) =>
            x.startsWith(`${ctx.label}: `) && x.includes('detached it from its library typography'),
        )
      )
        ctx.warnings.push(w);
    }
    leaf['typographyRefId'] = null;
    leaf['typographyRefFile'] = null;
  }
}

/** Returns a fill token edit for `color`, else undefined. */
function applyLeafProp(
  leaf: Node,
  prop: string,
  value: string | undefined,
  all: DeclMap,
  ctx: TextMapContext,
): string | null | undefined {
  const catalog = ctx.catalog ?? penpotFontCatalog();
  switch (prop) {
    case 'font-size': {
      if (value === undefined) return;
      const n = px(value, ctx, 'font-size');
      if (n !== null) leaf['fontSize'] = String(n);
      detachTypography(leaf, ctx, prop);
      return;
    }
    case 'letter-spacing': {
      const n =
        value === undefined || value === 'normal'
          ? 0
          : px(value, ctx, 'letter-spacing', Number(leaf['fontSize']) || 14);
      if (n !== null) leaf['letterSpacing'] = String(n);
      detachTypography(leaf, ctx, prop);
      return;
    }
    case 'text-decoration':
      leaf['textDecoration'] = value === undefined ? 'none' : decorationOf(value);
      return;
    case 'text-transform':
      leaf['textTransform'] = value ? transformOf(value) : 'none';
      detachTypography(leaf, ctx, prop);
      return;
    case 'color': {
      if (value === undefined) return;
      const f = colorFill(value, ctx);
      if (f) leaf['fills'] = [f];
      const ref = parseVar(value);
      return ref ? ctx.tokens.tokenName(ref.name) : null;
    }
    case 'font-family':
    case 'font-weight':
    case 'font-style': {
      const family =
        prop === 'font-family' && value
          ? fontFamilyOf(value, ctx)
          : String(leaf['fontFamily'] ?? 'sourcesanspro');
      const weight =
        prop === 'font-weight'
          ? String(parseFontWeight(value ?? '400'))
          : all.get('font-weight')
            ? String(parseFontWeight(all.get('font-weight')!))
            : String(leaf['fontWeight'] ?? '400');
      const style =
        prop === 'font-style'
          ? value && /italic|oblique/.test(value)
            ? 'italic'
            : 'normal'
          : String(leaf['fontStyle'] ?? 'normal');
      const custom = String(leaf['fontId'] ?? '').startsWith('custom-');
      if (custom && prop !== 'font-family') {
        // Team fonts are not in the builtin catalog unless the caller passed it.
        const r = ctx.catalog ? resolveFont({ family, weight, style }, catalog) : null;
        if (r && r.fontId === leaf['fontId']) setFont(leaf, r);
        else {
          leaf['fontWeight'] = weight;
          leaf['fontStyle'] = style;
          ctx.warnings.push(
            `${ctx.label}: team font "${family}" ${weight} ${style}: variant not verified (pass the team font catalog)`,
          );
        }
      } else {
        const r = resolveFont({ family, weight, style }, catalog);
        if (r.warning) ctx.warnings.push(`${ctx.label}: ${r.warning}`);
        setFont(leaf, r);
      }
      detachTypography(leaf, ctx, prop);
      return;
    }
  }
  return undefined;
}

function setFont(leaf: Node, r: ResolvedFont): void {
  leaf['fontId'] = r.fontId;
  leaf['fontFamily'] = r.fontFamily;
  leaf['fontVariantId'] = r.fontVariantId;
  leaf['fontWeight'] = r.fontWeight;
  leaf['fontStyle'] = r.fontStyle;
}

export function removeTypography(content: Rec): Rec {
  const root = structuredClone(content) as Node;
  for (const { para } of paragraphsOf(root))
    for (const leaf of [para, ...((para.children ?? []) as Node[])]) detachTypography(leaf);
  return root;
}

/** `content.verticalAlign` from the text element's flex trio. */
export function verticalAlignOf(decls: DeclMap): 'top' | 'center' | 'bottom' {
  if (decls.get('display') !== 'flex') return 'top';
  const jc = decls.get('justify-content');
  if (jc === 'center') return 'center';
  if (jc === 'flex-end' || jc === 'end') return 'bottom';
  return 'top';
}
