/**
 * Top-level layout of a markup import (`MeasureInput.tops`).
 *
 * `page` (markup import on a page), in the page ({@link TOPS_SOURCE}):
 * - Separate boards, side by side, only for top-level elements that are
 *   clearly artboards: an authored width (px, `fit-content`…), inline-level,
 *   a picture, `data-viewport`, a component (`data-main`, `data-variants`, a
 *   copy). A lone text hugs too.
 * - Anything else is one flowing document (a block without a width:
 *   `header`/`main`/`footer`, sections, two texts): its elements are imported
 *   as ONE page board (`data-penpot-doc`, named `rootName`, `<body data-name>`
 *   else `Page`), `page` px wide (`<body data-viewport>`, else 1440), a flex
 *   column when that keeps the CSS flow (block children, no collapsing
 *   margins; else a plain board), holding the document's positioned
 *   elements too. A document of one element is that element, at that width.
 * - Artboards hug their content in a grid column of their own (their
 *   `data-viewport`, else `page` px; `justify-items: start`). One that
 *   cannot hug (`fr` / `%` grid columns, `%` flex children: Penpot would
 *   collapse it) or that measures ~0 wide is fixed at its max-content width
 *   (at most its column), else at its column.
 * - `left` / `top` (not both 0) on an artboard: placed at those page
 *   coordinates (absolute, fixed or static); else it goes in the row.
 *
 * `hug` (into a board): in-flow elements are measured in a `flex-start`
 * column of the board's content width: artboard-like ones hug, flowing
 * ones stretch to that width (`stretch`: a plain board or flex column),
 * the ones that cannot hug are fixed as above.
 *
 * Node side, {@link packTops} moves every row element (and its subtree) so
 * they sit side by side, `gap` apart, top-aligned at `at`.
 */
import type { MeasuredNode } from '../types';

/** `data-viewport="1440"`: the width a top-level element (a screen) is laid out in. */
export const VIEWPORT_ATTR = 'data-viewport';
/** Set on top-level elements measured hugging their content (`tops`). */
export const HUG_ATTR = 'data-penpot-hug';
/** Set on the top-level elements laid out side by side on the page (`tops: page`). */
export const ROW_ATTR = 'data-penpot-row';
/** The page board holding a flowing document's elements (`tops: page`). */
export const DOC_ATTR = 'data-penpot-doc';
/** A lone flowing element laid out at the page width (`tops: page`). */
export const PAGE_ATTR = 'data-penpot-page';
/** A top-level element fixed instead of hugging: `fr` (cannot hug) or `empty` (~0 wide). */
export const FIXED_ATTR = 'data-penpot-fixed';
/** A top-level element placed at its `left` / `top` page coordinates. */
export const ANCHORED_ATTR = 'data-penpot-anchored';

/** Width of a page or screen without `data-viewport` (a desktop page). */
export const DEFAULT_PAGE_WIDTH = 1440;

/** A positive px width, else undefined. */
export function viewportOf(v: string | undefined | null): number | undefined {
  const n = v == null ? NaN : parseFloat(String(v).trim());
  return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
}

const attrOf = (tag: string, name: string): string | undefined => {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return m ? (m[1] ?? m[2] ?? m[3]) : undefined;
};

const bodyTag = (html: string) => html.match(/<body\b[^>]*>/i)?.[0];

/** `<body data-viewport="N">`: the page width. */
export function bodyViewport(html: string): number | undefined {
  const body = bodyTag(html);
  return body ? viewportOf(attrOf(body, VIEWPORT_ATTR)) : undefined;
}

/** `<body>`'s `data-name` and `style` (the page board of a flowing document takes them). */
export function bodyAttrs(html: string): { name?: string; style?: string } {
  const body = bodyTag(html);
  if (!body) return {};
  const name = attrOf(body, 'data-name');
  const style = attrOf(body, 'style');
  return { ...(name ? { name } : {}), ...(style ? { style } : {}) };
}

const VOID = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'source',
  'track',
  'wbr',
]);

/** The opening tags of the top-level elements of the body's content. */
function topLevelTags(html: string): string[] {
  const body = html.match(/<body\b[^>]*>([\s\S]*?)(<\/body>|$)/i)?.[1] ?? html;
  const src = body
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(style|script|textarea|title|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  const out: string[] = [];
  let depth = 0;
  for (const m of src.matchAll(/<(\/?)([a-zA-Z][\w:-]*)\b[^>]*?(\/?)>/g)) {
    const [tag, close, name, self] = m;
    if (close) {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0) out.push(tag);
    if (!self && !VOID.has(name!.toLowerCase())) depth++;
  }
  return out;
}

/** The `data-viewport` values of the top-level elements, distinct, in order. */
export function viewportsIn(html: string): number[] {
  const out: number[] = [];
  for (const tag of topLevelTags(html)) {
    const v = viewportOf(attrOf(tag, VIEWPORT_ATTR));
    if (v !== undefined && !out.includes(v)) out.push(v);
  }
  return out;
}

/**
 * Rects in page coordinates: every node shifted by `origin` (the walker's
 * content top-left), then each row element (`ROW_ATTR`) with its subtree
 * moved to its slot: left to right in document order, `gap` apart, its
 * border box's top at `at.y`.
 */
export function packTops(
  nodes: readonly MeasuredNode[],
  origin: { x: number; y: number },
  at: { x: number; y: number },
  gap: number,
): MeasuredNode[] {
  const out = nodes.map((n) => ({
    ...n,
    rect: { ...n.rect, x: n.rect.x + origin.x, y: n.rect.y + origin.y },
  }));
  // The walk is pre-order: a top-level element's subtree runs up to the next one.
  const tops = out.filter((n) => n.parentIndex === null);
  let cursor = at.x;
  for (let t = 0; t < tops.length; t++) {
    const top = tops[t]!;
    if (top.dataAttrs[ROW_ATTR] === undefined) continue;
    const dx = cursor - top.rect.x;
    const dy = at.y - top.rect.y;
    const end = tops[t + 1]?.index ?? out.length;
    for (let i = top.index; i < end; i++) {
      const r = out[i]!.rect;
      out[i]!.rect = { ...r, x: r.x + dx, y: r.y + dy };
    }
    cursor += slotWidth(top.rect.width) + gap;
  }
  return out;
}

/** A row slot's width: the box's, whole px (float noise ignored). */
export function slotWidth(width: number): number {
  return Math.ceil(width - 0.01);
}

/** Options of {@link TOPS_SOURCE}. */
export type TopsOptions =
  | {
      mode: 'page';
      /** Width of the page board / an artboard's column without `data-viewport`. */
      page: number;
      docName: string;
      bodyStyle?: string;
    }
  | {
      mode: 'hug';
      width: number;
      /** The board is sized by the content (positioned elements): no width set. */
      sized: boolean;
      /** Flowing elements stretch to the width (a plain board or flex column). */
      stretch: boolean;
    };

/**
 * The in-page half: `(${TOPS_SOURCE})(options)`. A string, like
 * `WALKER_SOURCE`, so its helpers keep their names under any bundler
 * (tsx's `keepNames` wraps named functions in an `__name` call the page does
 * not define).
 */
export const TOPS_SOURCE = String.raw`(opts) => {
  const inner = document.getElementById('penpot-inner');
  if (!inner) return null;
  const SKIP = ['style', 'script', 'link', 'meta', 'title', 'template', 'base', 'noscript'];
  const STRONG = ['data-main', 'data-variants', 'data-component', 'data-penpot-decl', 'data-penpot-instance', 'data-viewport'];
  const PICTURES = ['svg', 'img', 'video', 'canvas', 'picture', 'iframe'];
  const BLOCKS = ['block', 'flex', 'grid', 'list-item', 'flow-root'];

  // Authored values (inline wins; else the matching rule of highest specificity, as the walker).
  const rules = [];
  function collect(list) {
    for (const rule of Array.from(list || [])) {
      if (rule.type === 1) rules.push(rule);
      else if (rule.type === 4) {
        try { if (window.matchMedia(rule.media.mediaText).matches) collect(rule.cssRules); } catch (e) {}
      } else if (rule.cssRules) collect(rule.cssRules);
    }
  }
  for (const sheet of Array.from(document.styleSheets)) {
    const owner = sheet.ownerNode;
    if (owner && owner.hasAttribute && (owner.hasAttribute('data-penpot-preflight') || owner.hasAttribute('data-penpot-walker') || owner.hasAttribute('data-penpot-fonts'))) continue;
    try { collect(sheet.cssRules); } catch (e) {}
  }
  function specificity(sel) {
    const s = sel.replace(/::?[a-zA-Z-]+\(/g, '(');
    const ids = (s.match(/#[\w-]+/g) || []).length;
    const cls = (s.match(/(\.[\w-]+|\[[^\]]*\]|:[\w-]+)/g) || []).length;
    const tags = (s.replace(/#[\w-]+|\.[\w-]+|\[[^\]]*\]|:[\w-]+/g, ' ').match(/[a-zA-Z][\w-]*/g) || []).length;
    return ids * 10000 + cls * 100 + tags;
  }
  function authored(el, prop) {
    let best = '';
    let rank = -1;
    rules.forEach((rule, order) => {
      const v = rule.style.getPropertyValue(prop);
      if (!v) return;
      let spec = -1;
      for (const sel of String(rule.selectorText || '').split(',')) {
        try { if (el.matches(sel.trim())) spec = Math.max(spec, specificity(sel)); } catch (e) {}
      }
      if (spec < 0) return;
      const r = (rule.style.getPropertyPriority(prop) === 'important' ? 1e9 : 0) + spec * 1e4 + order;
      if (r >= rank) { rank = r; best = v.trim(); }
    });
    const inline = el.style.getPropertyValue(prop);
    if (inline && (rank < 1e9 || el.style.getPropertyPriority(prop) === 'important')) return inline.trim();
    return best;
  }
  function fixedLength(v) {
    return !!v && !/^(auto|none|initial|inherit|unset|revert|revert-layer)$/i.test(v) && !/%|content|stretch|fill-available/i.test(v);
  }
  function contentLength(v) {
    return /^(fit-content|min-content|max-content)/i.test(v || '');
  }
  function textOnly(el) {
    if (!(el.textContent || '').trim()) return false;
    return Array.from(el.children).every((c) => c.tagName.toLowerCase() === 'br' || getComputedStyle(c).display.indexOf('inline') === 0);
  }
  // Penpot cannot hug fr / % grid tracks, nor % children of a flex box: it would collapse them.
  function cannotHug(el) {
    const cs = getComputedStyle(el);
    if (cs.display.indexOf('grid') >= 0) {
      const tracks = authored(el, 'grid-template-columns') + ' ' + authored(el, 'grid-auto-columns');
      if (/fr|%|auto-fill|auto-fit/.test(tracks)) return true;
    }
    if (cs.display.indexOf('flex') >= 0) {
      for (const c of Array.from(el.children)) {
        const p = getComputedStyle(c).position;
        if (p === 'absolute' || p === 'fixed') continue;
        if (/%/.test(authored(c, 'width'))) return true;
      }
    }
    return false;
  }
  function kindOf(el, cs) {
    if (STRONG.some((a) => el.hasAttribute(a))) return 'strong';
    const w = authored(el, 'width');
    if (cs.display.indexOf('inline') === 0 || PICTURES.includes(el.tagName.toLowerCase()) || fixedLength(w) || contentLength(w)) return 'sized';
    if (textOnly(el)) return 'text';
    return 'flow';
  }
  function nonZero(v) {
    return v !== 'auto' && Math.abs(parseFloat(v) || 0) > 0.5;
  }

  const items = [];
  for (const el of Array.from(inner.children)) {
    if (SKIP.includes(el.tagName.toLowerCase())) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none') continue;
    const pos = cs.position;
    const out = pos === 'absolute' || pos === 'fixed';
    const offsets = cs.left !== 'auto' || cs.top !== 'auto';
    const positioned = out || (offsets && pos === 'static');
    items.push({
      el,
      kind: kindOf(el, cs),
      positioned,
      anchored: positioned && (nonZero(cs.left) || nonZero(cs.top)),
      fixed: pos === 'fixed',
    });
  }
  const reflow = () => document.documentElement.getBoundingClientRect();

  // Fixes the hugging elements that cannot hug, or measured ~0 wide.
  function fixCollapsed(list, column) {
    for (const { el } of list) {
      // a width of its own does not hug
      if (fixedLength(authored(el, 'width'))) continue;
      const fr = cannotHug(el);
      if (!fr && el.getBoundingClientRect().width >= 1) continue;
      const col = column(el);
      el.style.setProperty('width', 'max-content', 'important');
      reflow();
      const max = el.getBoundingClientRect().width;
      const w = max >= 1 ? Math.min(col, Math.ceil(max)) : col;
      el.style.setProperty('width', w + 'px', 'important');
      el.removeAttribute('data-penpot-hug');
      el.setAttribute('data-penpot-fixed', fr ? 'fr' : 'empty');
    }
    reflow();
  }

  if (opts.mode === 'hug') {
    inner.style.display = 'flex';
    inner.style.flexDirection = 'column';
    inner.style.alignItems = 'flex-start';
    if (!opts.sized) inner.style.width = opts.width + 'px';
    const hugging = [];
    for (const it of items) {
      if (it.positioned) continue;
      if (it.kind === 'flow' && opts.stretch) {
        it.el.style.setProperty('align-self', 'stretch');
        continue;
      }
      it.el.setAttribute('data-penpot-hug', '');
      hugging.push(it);
    }
    reflow();
    fixCollapsed(hugging, () => opts.width);
    return { mode: 'hug' };
  }

  // page
  const flows = items.filter((i) => !i.positioned && i.kind === 'flow').length;
  const texts = items.filter((i) => !i.positioned && i.kind === 'text').length;
  const doc = flows > 0 || texts > 1;
  const members = doc ? items.filter((i) => i.kind !== 'strong') : [];
  let single = null;
  let wrap = null;
  if (members.length === 1 && !members[0].positioned) {
    single = members[0].el;
    single.setAttribute('data-penpot-page', '');
  } else if (members.length > 1) {
    wrap = document.createElement('div');
    wrap.setAttribute('data-penpot-doc', '');
    wrap.setAttribute('data-name', opts.docName);
    if (opts.bodyStyle) wrap.style.cssText = opts.bodyStyle;
    const body = getComputedStyle(document.body);
    if (!wrap.style.backgroundColor && !wrap.style.backgroundImage && !wrap.style.background) {
      wrap.style.backgroundColor = body.backgroundColor;
      if (body.backgroundImage && body.backgroundImage !== 'none') wrap.style.backgroundImage = body.backgroundImage;
    }
    for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
      if (!wrap.style['padding' + side] && parseFloat(body['padding' + side]) > 0) wrap.style['padding' + side] = body['padding' + side];
    }
    document.body.style.padding = '0';
    const flowing = members.filter((m) => !m.positioned);
    let flexOk = flowing.every((m) => BLOCKS.includes(getComputedStyle(m.el).display));
    for (let i = 1; flexOk && i < flowing.length; i++) {
      const a = parseFloat(getComputedStyle(flowing[i - 1].el).marginBottom) || 0;
      const b = parseFloat(getComputedStyle(flowing[i].el).marginTop) || 0;
      if (a !== 0 && b !== 0) flexOk = false;
    }
    wrap.style.setProperty('position', 'relative');
    wrap.style.setProperty('box-sizing', 'border-box');
    wrap.style.setProperty('width', opts.page + 'px');
    wrap.style.setProperty('display', flexOk ? 'flex' : 'flow-root');
    if (flexOk) wrap.style.setProperty('flex-direction', 'column');
    inner.insertBefore(wrap, members[0].el);
    for (const m of members) {
      wrap.appendChild(m.el);
      if (m.fixed) m.el.style.setProperty('position', 'absolute', 'important');
    }
  }

  const row = [];
  for (const it of items) {
    if (it.el === single) { row.push({ el: it.el, hug: false }); continue; }
    if (wrap && members.includes(it)) continue;
    if (it.anchored) {
      if (getComputedStyle(it.el).position !== 'absolute') it.el.style.setProperty('position', 'absolute', 'important');
      it.el.setAttribute('data-penpot-anchored', '');
      continue;
    }
    if (it.positioned) {
      // no left/top: nothing anchors it on the page, it goes in the row
      it.el.style.setProperty('position', 'relative', 'important');
      for (const k of ['left', 'top', 'right', 'bottom']) it.el.style.setProperty(k, 'auto', 'important');
    }
    row.push({ el: it.el, hug: true });
  }
  if (wrap) {
    const at = Array.from(inner.children).indexOf(wrap);
    const k = row.findIndex((r) => Array.from(inner.children).indexOf(r.el) > at);
    row.splice(k < 0 ? row.length : k, 0, { el: wrap, hug: false });
  }
  const column = (el) => {
    const v = parseFloat(el.getAttribute('data-viewport') || '');
    return v > 0 ? Math.round(v) : opts.page;
  };
  inner.style.display = 'grid';
  inner.style.gridAutoFlow = 'column';
  inner.style.justifyItems = 'start';
  inner.style.alignItems = 'start';
  inner.style.width = 'max-content';
  inner.style.gridTemplateColumns = row.map((r) => column(r.el) + 'px').join(' ');
  row.forEach((r, i) => {
    r.el.style.setProperty('grid-column', String(i + 1), 'important');
    r.el.style.setProperty('grid-row', '1', 'important');
    r.el.setAttribute('data-penpot-row', '');
    if (r.el === single) r.el.style.setProperty('justify-self', 'stretch', 'important');
    if (r.hug) r.el.setAttribute('data-penpot-hug', '');
  });
  reflow();
  fixCollapsed(row.filter((r) => r.hug), column);
  return { mode: 'page', doc: !!wrap, single: !!single };
}`;
