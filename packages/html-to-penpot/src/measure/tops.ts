/**
 * Top-level layout of a markup import (`MeasureInput.tops`).
 *
 * `page` (markup import on a page), in the page ({@link TOPS_SOURCE}):
 * - Separate boards, side by side, only for top-level elements that are
 *   clearly artboards: an authored width (px, `fit-content`…), inline-level,
 *   a picture, `data-viewport`, a component (`data-main`, `data-variants`, a
 *   copy). A lone text hugs too.
 * - Anything else is one flowing document (a block without a width:
 *   `header`/`main`/`footer`, sections, two texts): the document's own
 *   `<body>` (its class, style and data attributes kept, so `body > x`
 *   rules apply) is ONE page board (`data-penpot-doc`, named `rootName`,
 *   `<body data-name>` else `Page`), `page` px wide (`<body
 *   data-viewport>`, else 1440), holding the document's positioned elements
 *   too. A body without a display of its own is a flex column when that
 *   lays its elements out exactly as the CSS flow does (positions compared;
 *   a `margin: 0 auto` block keeps its width), else a plain board. The
 *   artboards move out of it, keeping what they inherited from it. A body
 *   that paints or lays out something (padding, background, flex / grid,
 *   a size) is the page board even around one element; else a document of
 *   one element is that element, at that width.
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

/** `<body>`'s `data-name` (the page board's name). */
export function bodyAttrs(html: string): { name?: string } {
  const body = bodyTag(html);
  const name = body ? attrOf(body, 'data-name') : undefined;
  return name ? { name } : {};
}

/** `data-viewport="1440x900"`: the screen height, when given. */
export function viewportHeightOf(v: string | undefined | null): number | undefined {
  const m = /^\s*\d+(?:\.\d+)?(?:px)?\s*[x×]\s*(\d+(?:\.\d+)?)/i.exec(v ?? '');
  const n = m ? parseFloat(m[1]!) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
}

/**
 * The height of a screen `width` px wide (what `vh` resolves against): a
 * phone 19.5:9 (390 → 844), a tablet 3:4 (768 → 1024), a desktop 900.
 */
export function screenHeight(width: number): number {
  if (width < 600) return Math.round((width * 844) / 390);
  if (width < 1024) return Math.round((width * 4) / 3);
  return 900;
}

/** The page's screen height: `data-viewport="WxH"` on `<body>` or a top-level element, else {@link screenHeight}. */
export function screenHeightIn(html: string, width: number): number {
  const body = bodyTag(html);
  const tags = [...(body ? [body] : []), ...topLevelTags(html)];
  for (const t of tags) {
    const h = viewportHeightOf(attrOf(t, VIEWPORT_ATTR));
    if (h !== undefined) return h;
  }
  return screenHeight(width);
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
  // a page import's content is in the document's own <body>
  const inner = opts.mode === 'page' ? document.body : document.getElementById('penpot-inner');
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
    if (owner && owner.hasAttribute && (owner.hasAttribute('data-penpot-preflight') || owner.hasAttribute('data-penpot-walker') || owner.hasAttribute('data-penpot-defaults') || owner.hasAttribute('data-penpot-fonts'))) continue;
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

  // page: <body> is the page board, unless nothing flows in it
  const html = document.documentElement;
  const body = inner;
  const bcs = getComputedStyle(body);
  const sides = ['Top', 'Right', 'Bottom', 'Left'];
  const setLength = (v) => !!v && !/^(auto|none|initial|inherit|unset|revert|revert-layer)$/i.test(v);
  const transparent = (cs) => cs.backgroundColor === 'rgba(0, 0, 0, 0)' && cs.backgroundImage === 'none';
  // a body that draws or lays something out is the page board even around a single element
  const bodyStyled =
    body.hasAttribute('data-name') ||
    !['block', 'flow-root'].includes(bcs.display) ||
    !transparent(bcs) ||
    sides.some((k) => parseFloat(bcs['padding' + k]) > 0 || parseFloat(bcs['border' + k + 'Width']) > 0) ||
    (bcs.boxShadow && bcs.boxShadow !== 'none') ||
    ['width', 'max-width', 'height', 'min-height'].some((p) => setLength(authored(body, p)));
  const flows = items.filter((i) => !i.positioned && i.kind === 'flow').length;
  const texts = items.filter((i) => !i.positioned && i.kind === 'text').length;
  const others = items.filter((i) => i.kind !== 'strong');
  const doc = flows > 0 || texts > 1 || (bodyStyled && others.length > 0);
  const members = doc ? others : [];
  let single = null;
  let board = null;
  if (members.length === 1 && !members[0].positioned && !bodyStyled) {
    single = members[0].el;
    single.setAttribute('data-penpot-page', '');
  } else if (members.length) board = body;

  // Inherited values (and custom properties) body gives the elements moved out of it.
  const INHERITED = ['color', 'font-family', 'font-size', 'font-style', 'font-weight', 'font-stretch', 'font-variant', 'font-feature-settings', 'font-variation-settings', 'line-height', 'letter-spacing', 'word-spacing', 'text-align', 'text-transform', 'text-indent', 'text-shadow', 'white-space', 'direction', 'visibility', 'list-style-type', 'list-style-position', 'list-style-image', 'tab-size', 'hyphens', 'word-break', 'overflow-wrap', '-webkit-text-fill-color', 'text-rendering', 'border-collapse', 'border-spacing', 'quotes'];
  function inheritedProps() {
    const out = INHERITED.slice();
    const add = (style) => { for (let i = 0; i < style.length; i++) if (style[i].indexOf('--') === 0 && !out.includes(style[i])) out.push(style[i]); };
    for (const rule of rules) {
      let hit = false;
      for (const sel of String(rule.selectorText || '').split(',')) {
        try { if (body.matches(sel.trim())) hit = true; } catch (e) {}
      }
      if (hit) add(rule.style);
    }
    add(body.style);
    return out;
  }
  // Moves el out of <body> (in front of it or after it), keeping what it inherited from it.
  function moveOut(el, before, props) {
    const cs = getComputedStyle(el);
    const was = props.map((p) => cs.getPropertyValue(p));
    if (before) html.insertBefore(el, body);
    else html.appendChild(el);
    const now = getComputedStyle(el);
    props.forEach((p, i) => {
      if (now.getPropertyValue(p) === was[i]) return;
      let v = was[i];
      // a unitless line height scales with the element's own font size
      if (p === 'line-height' && !authored(el, p) && authored(body, p)) v = authored(body, p);
      el.style.setProperty(p, v);
    });
  }

  // A flex column when it lays the members out exactly as the CSS flow does
  // (no collapsing margins, no auto margins shrinking a block), else plain.
  function keepsFlow(box, list) {
    const flowing = list.filter((m) => !m.positioned).map((m) => m.el);
    if (!flowing.every((el) => BLOCKS.includes(getComputedStyle(el).display))) return false;
    const rectOf = (el) => el.getBoundingClientRect();
    box.style.setProperty('display', 'flow-root', 'important');
    reflow();
    const before = flowing.map(rectOf);
    const bs = getComputedStyle(box);
    const contentWidth = box.clientWidth - parseFloat(bs.paddingLeft) - parseFloat(bs.paddingRight);
    box.style.setProperty('display', 'flex', 'important');
    box.style.setProperty('flex-direction', 'column', 'important');
    reflow();
    const near = (a, b) => Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.width - b.width) < 0.5 && Math.abs(a.height - b.height) < 0.5;
    const moved = () => flowing.filter((el, i) => !near(rectOf(el), before[i]));
    const pinned = [];
    for (const el of moved()) {
      const i = flowing.indexOf(el);
      if (!/auto/.test(authored(el, 'margin-left') + ' ' + authored(el, 'margin-right'))) continue;
      // a flex item with auto margins shrinks to its content: keep the block's width
      // (one as wide as the box just stretches: no auto margins)
      const full = before[i].width >= contentWidth - 0.5;
      const props = full
        ? ['margin-left', 'margin-right', 'box-sizing']
        : ['width', 'max-width', 'min-width', 'box-sizing'];
      pinned.push({ el, saved: props.map((p) => [p, el.style.getPropertyValue(p), el.style.getPropertyPriority(p)]) });
      if (full) {
        el.style.setProperty('margin-left', '0px', 'important');
        el.style.setProperty('margin-right', '0px', 'important');
      } else {
        el.style.setProperty('width', before[i].width + 'px', 'important');
        el.style.setProperty('max-width', 'none', 'important');
        el.style.setProperty('min-width', '0', 'important');
      }
      el.style.setProperty('box-sizing', 'border-box', 'important');
    }
    if (pinned.length) reflow();
    if (moved().length === 0) return true;
    for (const { el, saved } of pinned) {
      for (const [p, v, prio] of saved) {
        if (v) el.style.setProperty(p, v, prio);
        else el.style.removeProperty(p);
      }
    }
    box.style.setProperty('display', 'flow-root', 'important');
    box.style.removeProperty('flex-direction');
    reflow();
    return false;
  }

  if (board) {
    const props = inheritedProps();
    const first = members[0].el;
    for (const it of items) {
      if (it.kind !== 'strong') continue;
      moveOut(it.el, !!(it.el.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING), props);
    }
    html.id = 'penpot-inner';
    body.setAttribute('data-penpot-doc', '');
    body.setAttribute('data-name', opts.docName);
    // a body without a background shows the html's (browsers paint it on the whole page)
    if (transparent(bcs)) {
      const hcs = getComputedStyle(html);
      body.style.setProperty('background-color', hcs.backgroundColor);
      if (hcs.backgroundImage !== 'none') body.style.setProperty('background-image', hcs.backgroundImage);
    }
    if (bcs.position === 'static') body.style.setProperty('position', 'relative');
    if (!fixedLength(authored(body, 'width'))) body.style.setProperty('width', opts.page + 'px');
    // height:100% of the measuring page is not the content's height
    if (/%/.test(authored(body, 'height'))) body.style.setProperty('height', 'auto', 'important');
    for (const m of members) if (m.fixed) m.el.style.setProperty('position', 'absolute', 'important');
    if (['block', 'flow-root'].includes(bcs.display)) keepsFlow(body, members);
  } else {
    // nothing flows: the elements are the boards, side by side
    body.id = 'penpot-inner';
    body.style.setProperty('display', 'contents', 'important');
  }

  const row = [];
  for (const it of items) {
    if (it.el === single) { row.push({ el: it.el, hug: false }); continue; }
    if (board && members.includes(it)) continue;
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
    // a screen (data-viewport) without a width of its own is that wide
    const screen = it.el.hasAttribute('data-viewport') && !it.positioned && !authored(it.el, 'width');
    row.push({ el: it.el, hug: !screen, screen });
  }
  if (board) {
    const order = Array.from(html.children);
    const at = order.indexOf(board);
    const k = row.findIndex((r) => order.indexOf(r.el) > at);
    row.splice(k < 0 ? row.length : k, 0, { el: board, hug: false });
  }
  const column = (el) => {
    const v = parseFloat(el.getAttribute('data-viewport') || '');
    return v > 0 ? Math.round(v) : opts.page;
  };
  html.style.setProperty('display', 'grid', 'important');
  html.style.setProperty('grid-auto-flow', 'column', 'important');
  html.style.setProperty('justify-items', 'start', 'important');
  html.style.setProperty('align-items', 'start', 'important');
  html.style.setProperty('width', 'max-content', 'important');
  html.style.setProperty('grid-template-columns', row.map((r) => column(r.el) + 'px').join(' '), 'important');
  row.forEach((r, i) => {
    r.el.style.setProperty('grid-column', String(i + 1), 'important');
    r.el.style.setProperty('grid-row', '1', 'important');
    r.el.setAttribute('data-penpot-row', '');
    if (r.el === single || r.screen) r.el.style.setProperty('justify-self', 'stretch', 'important');
    if (r.hug) r.el.setAttribute('data-penpot-hug', '');
  });
  reflow();
  fixCollapsed(row.filter((r) => r.hug), column);
  return { mode: 'page', doc: !!board, single: !!single };
}`;
