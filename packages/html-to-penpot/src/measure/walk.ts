/**
 * Tags whose content must not become Penpot shapes. Most are `display:none`
 * by user-agent default (`<style>`, `<script>`, `<head>`, ...), but the walker
 * still picks them up via `getBoundingClientRect()` returning 0×0 *and*
 * `textContent` returning their inner CSS / JS source — which then
 * materialises as a stray text shape on the canvas.
 *
 * Exported so it can be unit-tested without booting Playwright.
 */
export const NON_RENDERABLE_TAGS = [
  'style',
  'script',
  'meta',
  'link',
  'head',
  'title',
  'noscript',
  'template',
  'base',
] as const;

/** Computed-style keys the walker copies onto every node (`PickedComputedStyle`). */
export const STYLE_KEYS = [
  'display',
  'position',
  'transform',
  'opacity',
  'mixBlendMode',
  'filter',
  'backdropFilter',
  'visibility',
  'backgroundColor',
  'backgroundImage',
  'backgroundSize',
  'backgroundPosition',
  'backgroundRepeat',
  'backgroundClip',
  'borderTopWidth',
  'borderRightWidth',
  'borderBottomWidth',
  'borderLeftWidth',
  'borderTopColor',
  'borderRightColor',
  'borderBottomColor',
  'borderLeftColor',
  'borderTopStyle',
  'borderRightStyle',
  'borderBottomStyle',
  'borderLeftStyle',
  'borderTopLeftRadius',
  'borderTopRightRadius',
  'borderBottomRightRadius',
  'borderBottomLeftRadius',
  'outlineWidth',
  'outlineStyle',
  'outlineColor',
  'outlineOffset',
  'boxShadow',
  'boxSizing',
  'clipPath',
  'maskImage',
  'flexDirection',
  'flexWrap',
  'justifyContent',
  'alignItems',
  'alignContent',
  'alignSelf',
  'justifyItems',
  'justifySelf',
  'rowGap',
  'columnGap',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
  'marginTop',
  'marginRight',
  'marginBottom',
  'marginLeft',
  'gridTemplateColumns',
  'gridTemplateRows',
  'gridTemplateAreas',
  'gridAutoRows',
  'gridAutoColumns',
  'gridRowStart',
  'gridRowEnd',
  'gridColumnStart',
  'gridColumnEnd',
  'gridAutoFlow',
  'order',
  'zIndex',
  'fontFamily',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'lineHeight',
  'letterSpacing',
  'color',
  'textAlign',
  'textTransform',
  'textDecorationLine',
  'textOverflow',
  'textShadow',
  'whiteSpace',
  'direction',
  'verticalAlign',
  'overflowX',
  'overflowY',
  'objectFit',
  'objectPosition',
  'flexGrow',
  'flexShrink',
  'flexBasis',
  'width',
  'height',
  'minWidth',
  'maxWidth',
  'minHeight',
  'maxHeight',
] as const;

/**
 * Properties whose *specified* value the builder needs (the computed value is
 * always resolved px): an authored `width` means "fixed", none means "hug".
 */
export const AUTHORED_KEYS = [
  'width',
  'height',
  'min-width',
  'max-width',
  'min-height',
  'max-height',
  'flex-basis',
  'line-height',
  'grid-template-columns',
  'grid-template-rows',
  'grid-template-areas',
  'grid-auto-rows',
  'grid-auto-columns',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  // insets of positioned elements (constraints: `build/constraints.ts`)
  'left',
  'right',
  'top',
  'bottom',
] as const;

/**
 * Source of the in-page DOM walker. This file is read as a string by the
 * headless driver and injected into the page via `page.evaluate(walkSource)`.
 *
 * It MUST be self-contained — no imports, no closure references — because it
 * runs in the browser context where TypeScript types are erased and our
 * package's runtime is not available. Page scripts never run (JavaScript is
 * disabled for the page); `evaluate` still works through DevTools.
 *
 * Geometry: every element's CSS transform is read first, then all transforms
 * are switched off so `getBoundingClientRect()` returns the untransformed
 * layout box. Transforms do not take part in layout, so this changes no
 * position, only what we read; an element that was a containing block only
 * because of its transform gets `position: relative` to stay one. The builder
 * re-applies each transform (around its origin) with penpot-geom.
 */
/**
 * Marks a `<style>` of default values a caller gives elements (the markup
 * import's variants: `width: fit-content` so a set does not stretch them).
 * It lays out like any sheet, and the walker reads its rules as authored
 * values below every author rule and inline style (a class beats it), never
 * as token sources.
 */
export const DEFAULTS_ATTR = 'data-penpot-defaults';

export const WALKER_SOURCE = `
(() => {
  const NON_RENDERABLE = ${JSON.stringify(NON_RENDERABLE_TAGS)};
  const STYLE_KEYS = ${JSON.stringify(STYLE_KEYS)};
  const AUTHORED_KEYS = ${JSON.stringify(AUTHORED_KEYS)};
  // Replaced elements: never text, never inside a text run.
  const LEAF_TAGS = ['img','svg','input','select','textarea','video','canvas','iframe','object','embed','audio','math','picture'];
  // Not part of a text run either (they are boxes of their own).
  const NOT_INLINE_TAGS = LEAF_TAGS.concat(['button','table']);

  const inner = document.getElementById('penpot-inner');
  if (!inner) return { nodes: [], warnings: [], origin: { x: 0, y: 0 } };
  const all = Array.from(inner.querySelectorAll('*'));

  // ── 1. Transforms, read before switching them off. ────────────────────
  function parseAngle(v) {
    const m = String(v).match(/(-?[0-9.]+(?:e-?[0-9]+)?)(deg|rad|turn|grad)?/);
    if (!m) return 0;
    const n = parseFloat(m[1]);
    const u = m[2] || 'deg';
    if (u === 'rad') return n * 180 / Math.PI;
    if (u === 'turn') return n * 360;
    if (u === 'grad') return n * 0.9;
    return n;
  }
  const transforms = new Map();
  for (const el of all) {
    const cs = getComputedStyle(el);
    const t = cs.transform, tr = cs.translate, ro = cs.rotate, sc = cs.scale;
    const has = (v) => v && v !== 'none';
    if (!has(t) && !has(tr) && !has(ro) && !has(sc)) continue;
    let m = new DOMMatrix();
    let is3d = false;
    const r = el.getBoundingClientRect();
    if (has(tr)) {
      const parts = tr.split(/ +/);
      const len = (s, base) => s && s.endsWith('%') ? parseFloat(s) / 100 * base : parseFloat(s || '0');
      if (parts[2] && parseFloat(parts[2]) !== 0) is3d = true;
      m = m.translate(len(parts[0], el.offsetWidth) || 0, len(parts[1], el.offsetHeight) || 0);
    }
    if (has(ro)) {
      const parts = ro.split(/ +/);
      if (parts.length > 1 && parts[0] !== 'z') is3d = true;
      m = m.rotate(parseAngle(parts[parts.length - 1]));
    }
    if (has(sc)) {
      const parts = sc.split(/ +/).map(parseFloat);
      m = m.scale(parts[0], parts.length > 1 ? parts[1] : parts[0]);
    }
    if (has(t)) {
      const tm = new DOMMatrix(t);
      if (!tm.is2D) is3d = true;
      m = m.multiply(tm);
    }
    const o = cs.transformOrigin.split(/ +/).map(parseFloat);
    transforms.set(el, {
      m: { a: m.a, b: m.b, c: m.c, d: m.d, e: m.e, f: m.f },
      origin: { x: o[0] || 0, y: o[1] || 0 },
      is3d,
      wasStatic: cs.position === 'static',
    });
  }
  for (const [el, t] of transforms) {
    // A transformed element is the containing block of its absolute/fixed
    // descendants; keep it one once the transform is gone.
    if (t.wasStatic) el.style.setProperty('position', 'relative');
  }
  const off = document.createElement('style');
  off.setAttribute('data-penpot-walker', '');
  off.textContent = '#penpot-inner, #penpot-inner * { transform: none !important; translate: none !important; rotate: none !important; scale: none !important; }';
  document.head.appendChild(off);

  // ── 2. Authored values from the CSSOM (inline style wins). ────────────
  const rules = [];
  // Rules of our own sheets (forced typography): authored values, never tokens.
  const notTokenRules = new Set();
  // Rules of a caller's defaults sheet (\`${DEFAULTS_ATTR}\`): authored, below every author rule.
  const defaultRules = new Set();
  function collectRules(list, own, defaults) {
    for (const rule of Array.from(list || [])) {
      if (rule.type === 1) {
        rules.push(rule);
        if (own || defaults) notTokenRules.add(rule);
        if (defaults) defaultRules.add(rule);
      } else if (rule.type === 4) {
        try { if (window.matchMedia(rule.media.mediaText).matches) collectRules(rule.cssRules, own, defaults); } catch (e) {}
      } else if (rule.cssRules) collectRules(rule.cssRules, own, defaults);
    }
  }
  for (const sheet of Array.from(document.styleSheets)) {
    const owner = sheet.ownerNode;
    if (owner && owner.hasAttribute && (owner.hasAttribute('data-penpot-preflight') || owner.hasAttribute('data-penpot-walker') || owner.hasAttribute('data-penpot-fonts'))) continue;
    const own = !!(owner && owner.hasAttribute && (owner.hasAttribute('data-penpot-typography') || owner.hasAttribute('data-penpot-tokens')));
    const defaults = !!(owner && owner.hasAttribute && owner.hasAttribute('${DEFAULTS_ATTR}'));
    try { collectRules(sheet.cssRules, own, defaults); } catch (e) {}
  }
  // A rule whose declarations (custom properties aside) use var(): only then
  // do the nodes carry their matched rules for the token linker.
  const customProp = /(^|;)\\s*--[^:;]+:[^;]*/g;
  const varRules = rules.some((r) => !notTokenRules.has(r) && (r.style.cssText || '').replace(customProp, '').indexOf('var(') >= 0);
  function specificity(sel) {
    const s = sel.replace(/::?[a-zA-Z-]+\\(/g, '(');
    const ids = (s.match(/#[\\w-]+/g) || []).length;
    const cls = (s.match(/(\\.[\\w-]+|\\[[^\\]]*\\]|:[\\w-]+)/g) || []).length;
    const tags = (s.replace(/#[\\w-]+|\\.[\\w-]+|\\[[^\\]]*\\]|:[\\w-]+/g, ' ').match(/[a-zA-Z][\\w-]*/g) || []).length;
    return ids * 10000 + cls * 100 + tags;
  }
  function splitSelectors(text) {
    const out = []; let depth = 0; let cur = '';
    for (const ch of text) {
      if (ch === '(' || ch === '[') depth++;
      if (ch === ')' || ch === ']') depth--;
      if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
      cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }
  // The rules matching an element, with their specificity and source order.
  const matchCache = new Map();
  function matchedRules(el) {
    let out = matchCache.get(el);
    if (out) return out;
    out = [];
    rules.forEach((rule, order) => {
      let spec = -1;
      for (const sel of splitSelectors(rule.selectorText || '')) {
        try { if (el.matches(sel)) spec = Math.max(spec, specificity(sel)); } catch (e) {}
      }
      if (spec >= 0) out.push({ rule, spec, order });
    });
    matchCache.set(el, out);
    return out;
  }
  // Declarations of the author rules matching el, in cascade order (lowest
  // first), for the token linker; null when no rule of the page uses var().
  function tokenRulesOf(el) {
    if (!varRules) return null;
    const out = matchedRules(el)
      .filter((m) => !notTokenRules.has(m.rule))
      .sort((a, b) => a.spec - b.spec || a.order - b.order)
      .map((m) => m.rule.style.cssText)
      .filter((t) => !!t);
    return out.length ? out : null;
  }
  // An inline <svg> goes to the builder as markup, which cannot see the
  // page's <style> rules: the paint properties a matched rule sets on the
  // svg or an element inside it are written into that element's style
  // (inline style already wins; a declared var() stays a var() for the
  // token linker, anything else is the computed value the browser drew).
  const SVG_PAINT = ['fill', 'stroke', 'stroke-width', 'fill-opacity', 'stroke-opacity', 'opacity',
    'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-miterlimit',
    'fill-rule', 'color', 'display', 'visibility'];
  function svgOuterOf(svg) {
    if (!rules.length) return svg.outerHTML;
    const src = [svg].concat(Array.from(svg.querySelectorAll('*')));
    const clone = svg.cloneNode(true);
    const dst = [clone].concat(Array.from(clone.querySelectorAll('*')));
    let changed = false;
    src.forEach((el, i) => {
      const matched = matchedRules(el);
      if (!matched.length) return;
      const decls = [];
      for (const p of SVG_PAINT) {
        if (el.style && el.style.getPropertyValue(p)) continue;
        let win = null;
        for (const m of matched) {
          const v = m.rule.style.getPropertyValue(p);
          if (!v) continue;
          const rank = (m.rule.style.getPropertyPriority(p) === 'important' ? 1e9 : 0) + m.spec * 1e4 + m.order;
          if (!win || win.rank <= rank) win = { v: v.trim(), rank };
        }
        if (!win) continue;
        const v = win.v.indexOf('var(') >= 0 ? win.v : getComputedStyle(el).getPropertyValue(p).trim();
        if (v) decls.push(p + ':' + v);
      }
      if (!decls.length || !dst[i]) return;
      const prev = dst[i].getAttribute('style');
      const base = prev ? prev.trim() : '';
      dst[i].setAttribute('style', (base && base[base.length - 1] !== ';' ? base + ';' : base) + decls.join(';'));
      changed = true;
    });
    // a rule of the svg's own <style> that only paints is now in every
    // element it matched: left in, the builder's simpler selector support
    // would report it as ignored though the browser applied it
    const dstStyles = Array.from(clone.querySelectorAll('style'));
    Array.from(svg.querySelectorAll('style')).forEach((st, i) => {
      const sheet = st.sheet;
      const dst = dstStyles[i];
      if (!sheet || !dst) return;
      const keep = [];
      let dropped = false;
      for (const r of Array.from(sheet.cssRules)) {
        const props = r.type === 1 ? Array.from(r.style) : [];
        if (props.length && props.every((p) => SVG_PAINT.indexOf(p) >= 0)) dropped = true;
        else keep.push(r.cssText);
      }
      if (!dropped) return;
      if (keep.length) dst.textContent = keep.join(' ');
      else dst.remove();
      changed = true;
    });
    return changed ? clone.outerHTML : svg.outerHTML;
  }
  function authoredOf(el) {
    const best = {};
    for (const { rule, spec, order } of matchedRules(el)) {
      for (const k of AUTHORED_KEYS) {
        const v = rule.style.getPropertyValue(k);
        if (!v) continue;
        const imp = rule.style.getPropertyPriority(k) === 'important';
        const rank = defaultRules.has(rule) ? order - 1e8 : (imp ? 1e9 : 0) + spec * 1e4 + order;
        if (!best[k] || best[k].rank <= rank) best[k] = { v: v.trim(), rank };
      }
    }
    const out = {};
    for (const k of AUTHORED_KEYS) {
      const inline = el.style.getPropertyValue(k);
      const inlineImp = el.style.getPropertyPriority(k) === 'important';
      let v;
      if (inline && (!best[k] || best[k].rank < 1e9 || inlineImp)) v = inline.trim();
      else if (best[k]) v = best[k].v;
      if (v === undefined) continue;
      // what the layout used: var() substituted, whatever the name
      if (v.indexOf('var(') >= 0) v = resolveVars(el, v);
      if (v !== null) out[k] = v;
    }
    return out;
  }
  // var() as Chromium substitutes it: the element's custom property, else
  // the fallback, innermost first. null when nothing resolves: the
  // declaration is invalid at computed-value time and the property is unset.
  function resolveVars(el, v) {
    let cs = null;
    for (let guard = 0; guard < 32; guard++) {
      const at = v.lastIndexOf('var(');
      if (at < 0) return v;
      let depth = 0, comma = -1, end = -1;
      for (let i = at + 4; i < v.length; i++) {
        const ch = v[i];
        if (ch === '(') depth++;
        else if (ch === ')') { if (depth === 0) { end = i; break; } depth--; }
        else if (ch === ',' && depth === 0 && comma < 0) comma = i;
      }
      if (end < 0) return null;
      const name = v.slice(at + 4, comma < 0 ? end : comma).trim();
      cs = cs || getComputedStyle(el);
      let sub = name.startsWith('--') ? cs.getPropertyValue(name).trim() : '';
      if (!sub && comma >= 0) sub = v.slice(comma + 1, end).trim();
      if (!sub) return null;
      v = v.slice(0, at) + sub + v.slice(end + 1);
    }
    return null;
  }

  // ── 3. Origin: top-left of every visible layout box. ──────────────────
  let minLeft = Infinity, minTop = Infinity;
  for (const el of all) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    if (r.left < minLeft) minLeft = r.left;
    if (r.top < minTop) minTop = r.top;
  }
  if (!Number.isFinite(minLeft)) {
    const cRect = inner.getBoundingClientRect();
    minLeft = cRect.left;
    minTop = cRect.top;
  }

  const nodes = [];
  const warnings = [];
  const tagRe = /^[a-zA-Z][a-zA-Z0-9-]*$/;

  function pickStyle(el) {
    const cs = getComputedStyle(el);
    const out = {};
    for (const k of STYLE_KEYS) out[k] = cs[k] || '';
    return out;
  }

  function pickDataAttrs(el) {
    const out = {};
    const attrs = el.attributes;
    for (let i = 0; i < attrs.length; i++) {
      const a = attrs[i];
      if (a.name.indexOf('data-') === 0) out[a.name] = a.value;
    }
    return out;
  }

  function isTransparent(c) {
    return !c || c === 'transparent' || c === 'rgba(0, 0, 0, 0)';
  }
  function hasBox(cs) {
    if (!isTransparent(cs.backgroundColor) || (cs.backgroundImage && cs.backgroundImage !== 'none')) return true;
    for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
      if (parseFloat(cs['border' + side + 'Width']) > 0 && cs['border' + side + 'Style'] !== 'none') return true;
      if (parseFloat(cs['padding' + side]) > 0) return true;
    }
    return cs.boxShadow && cs.boxShadow !== 'none';
  }
  function sideSpacedInline(el) {
    return Array.from(el.children).some((c) => {
      const cs = getComputedStyle(c);
      if (cs.display !== 'inline') return false;
      return ['Left', 'Right'].some((k) => Math.abs(parseFloat(cs['margin' + k]) || 0) > 0.5 || (parseFloat(cs['padding' + k]) || 0) > 0.5);
    });
  }
  function hasMargins(cs) {
    return ['Top', 'Right', 'Bottom', 'Left'].some((s) => parseFloat(cs['margin' + s]) !== 0);
  }

  // Inline formatting content: text, <br> and inline elements (any depth).
  // \`lenient\`: an inline element with its own box (a badge with a
  // background) still counts; its box is lost (warned by the builder).
  function isInlineEl(el, lenient) {
    const tag = el.tagName.toLowerCase();
    if (tag === 'br') return true;
    if (NOT_INLINE_TAGS.indexOf(tag) !== -1) return false;
    if (NON_RENDERABLE.indexOf(tag) !== -1) return true;
    const cs = getComputedStyle(el);
    if (cs.display !== 'inline' && cs.display !== 'contents') return false;
    if (!lenient && hasBox(cs)) return false;
    return inlineOnly(el, lenient);
  }
  function inlineOnly(el, lenient) {
    for (const c of Array.from(el.childNodes)) {
      if (c.nodeType === 1 && !isInlineEl(c, lenient)) return false;
    }
    return true;
  }
  function namedDescendant(el) {
    return !!el.querySelector('[data-name], [data-id], [data-type]');
  }
  function hasLooseText(el) {
    for (const c of Array.from(el.childNodes)) {
      if (c.nodeType === 3 && (c.textContent || '').trim()) return true;
    }
    return false;
  }
  function hasText(el) {
    return (el.textContent || '').trim().length > 0;
  }
  // Paragraph collapse: block children that are themselves plain text lines
  // (no box, no margins) stack exactly like Penpot paragraphs do.
  function paragraphChildren(el, forced) {
    const kids = Array.from(el.children).filter((c) => NON_RENDERABLE.indexOf(c.tagName.toLowerCase()) === -1);
    if (kids.length === 0) return null;
    for (const c of Array.from(el.childNodes)) {
      if (c.nodeType === 3 && (c.textContent || '').trim()) return null;
    }
    for (const k of kids) {
      const cs = getComputedStyle(k);
      if (cs.display !== 'block') return null;
      if (!inlineOnly(k, true)) return null;
      if (!forced && (k.tagName.toLowerCase() !== 'p' || hasBox(cs) || hasMargins(cs))) return null;
      if (!forced && k.attributes.length > 0) {
        // Anything with its own name/id/class is a layer the author wants.
        for (const a of Array.from(k.attributes)) if (a.name !== 'style') return null;
      }
    }
    return kids;
  }

  function runStyle(el, root) {
    const cs = getComputedStyle(el);
    const deco = new Set();
    let bg = '';
    let va = '';
    for (let cur = el; cur; cur = cur.parentElement) {
      const ccs = getComputedStyle(cur);
      for (const d of (ccs.textDecorationLine || '').split(' ')) if (d && d !== 'none') deco.add(d);
      if (cur === root) break;
      if (!bg && !isTransparent(ccs.backgroundColor)) bg = ccs.backgroundColor;
      if (!va && ccs.verticalAlign && ccs.verticalAlign !== 'baseline') va = ccs.verticalAlign;
    }
    const out = {
      fontFamily: cs.fontFamily,
      fontSize: cs.fontSize,
      fontWeight: cs.fontWeight,
      fontStyle: cs.fontStyle,
      color: cs.color,
      letterSpacing: cs.letterSpacing,
      textTransform: cs.textTransform,
      textDecoration: Array.from(deco).join(' ') || 'none',
    };
    if (bg) out.inlineBackground = bg;
    if (va) out.inlineVerticalAlign = va;
    return out;
  }

  // Every run remembers its element (\`el\`) and the block it is laid out in
  // (\`block\`: the text root, or the collapsed paragraph it belongs to) so
  // the used line height of each paragraph can be measured.
  function collectRuns(el, root, runs, paragraphs, block) {
    const ws = getComputedStyle(el).whiteSpace;
    const keepSpaces = ws === 'pre' || ws === 'pre-wrap' || ws === 'break-spaces';
    const keepBreaks = keepSpaces || ws === 'pre-line';
    for (const c of Array.from(el.childNodes)) {
      if (c.nodeType === 3) {
        let t = c.textContent || '';
        if (!keepBreaks) t = t.replace(/[ \\t\\n\\r\\f]+/g, ' ');
        else if (!keepSpaces) t = t.replace(/[ \\t\\r\\f]+/g, ' ').replace(/ ?\\n ?/g, '\\n');
        if (!t) continue;
        const st = runStyle(el, root);
        const lines = t.split('\\n');
        lines.forEach((line, i) => {
          if (i > 0) runs.push({ text: '\\n', style: st, hard: true, el, block });
          if (line) runs.push({ text: line, style: st, collapse: !keepSpaces, el, block });
        });
      } else if (c.nodeType === 1) {
        const tag = c.tagName.toLowerCase();
        if (NON_RENDERABLE.indexOf(tag) !== -1) continue;
        if (tag === 'br') { runs.push({ text: '\\n', style: runStyle(el, root), hard: true, el, block }); continue; }
        if (paragraphs && paragraphs.indexOf(c) !== -1) {
          if (runs.length) runs.push({ text: '\\n', style: runStyle(c, root), hard: true, el: c, block: c });
          collectRuns(c, root, runs, null, c);
          continue;
        }
        collectRuns(c, root, runs, null, block);
      }
    }
  }

  // CSS white-space collapsing across run boundaries + trimming at line edges.
  function normalizeRuns(runs) {
    const out = [];
    let lineStart = true;
    let prevSpace = false;
    for (const r of runs) {
      if (r.text === '\\n') { trimEnd(out); out.push({ text: '\\n', style: r.style, block: r.block }); lineStart = true; prevSpace = false; continue; }
      let t = r.text;
      if (r.collapse) {
        if (lineStart || prevSpace) t = t.replace(/^ +/, '');
      }
      if (!t && r.text) continue;
      out.push({ text: t, style: r.style, collapse: r.collapse, el: r.el, block: r.block });
      if (t) { lineStart = false; prevSpace = r.collapse && t.endsWith(' '); }
    }
    trimEnd(out);
    return out.filter((r) => r.text !== '');
    function trimEnd(list) {
      for (let i = list.length - 1; i >= 0; i--) {
        const r = list[i];
        if (r.text === '\\n') break;
        if (!r.collapse) break;
        r.text = r.text.replace(/ +$/, '');
        if (r.text) break;
      }
    }
  }

  function lineBoxes(el) {
    const range = document.createRange();
    range.selectNodeContents(el);
    // The range also reports the border box of every element in it: a merged
    // block <p> spans all its lines and would fold them into one.
    const boxes = new Set();
    for (const d of el.querySelectorAll('*')) {
      const disp = getComputedStyle(d).display;
      if (disp.startsWith('inline') || disp === 'contents') continue;
      for (const r of d.getClientRects()) boxes.add(r.left + ',' + r.top + ',' + r.width + ',' + r.height);
    }
    const rects = Array.from(range.getClientRects()).filter(
      (r) => (r.width > 0 || r.height > 0) && !boxes.has(r.left + ',' + r.top + ',' + r.width + ',' + r.height),
    );
    const lines = [];
    for (const r of rects) {
      const hit = lines.find((l) => Math.min(l.bottom, r.bottom) - Math.max(l.top, r.top) > Math.min(l.bottom - l.top, r.height) / 2);
      if (hit) {
        hit.left = Math.min(hit.left, r.left); hit.right = Math.max(hit.right, r.right);
        hit.top = Math.min(hit.top, r.top); hit.bottom = Math.max(hit.bottom, r.bottom);
      } else lines.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
    }
    return lines;
  }

  function textOf(el, forcedText) {
    const tag = el.tagName.toLowerCase();
    if (LEAF_TAGS.indexOf(tag) !== -1) return null;
    if (!hasText(el)) return null;
    // Inline children the author named are layers of their own, unless they
    // sit in running text (loose text around them) or the type is forced.
    if (!forcedText && !hasLooseText(el) && namedDescendant(el)) return null;
    // Inline items spaced by their own side margins / padding (\`nav a { margin-left: 24px }\`):
    // one text would lose that spacing, so each is a text of its own, where the browser put it.
    if (!forcedText && !hasLooseText(el) && sideSpacedInline(el)) return null;
    let paragraphs = null;
    if (!inlineOnly(el, false) && !((hasLooseText(el) || forcedText) && inlineOnly(el, true))) {
      paragraphs = paragraphChildren(el, forcedText);
      if (!paragraphs) return null;
    }
    const raw = [];
    collectRuns(el, el, raw, paragraphs, el);
    const runs = normalizeRuns(raw);
    const text = runs.map((r) => r.text).join('');
    if (!text.replace(/\\n/g, '').trim()) return null;
    const lines = lineBoxes(el);
    const out = {
      runs: runs.map((r) => {
        const run = { text: r.text, style: r.style };
        // Inline styles between the text root and the run (outermost first):
        // the builder reads their var() tokens.
        const styles = [];
        const sources = [];
        for (let e = r.el; e && e !== el; e = e.parentElement) {
          const st = e.getAttribute && e.getAttribute('style');
          if (st) styles.unshift(st);
          const rs = e.matches ? tokenRulesOf(e) : null;
          if (rs) sources.unshift({ inline: st || '', rules: rs });
          else if (st) sources.unshift({ inline: st });
        }
        if (styles.length) run.inlineStyles = styles;
        // matched <style> rules too (only when the page's rules use var())
        if (sources.some((x) => x.rules)) run.tokenSources = sources;
        return run;
      }),
      text,
      lines: lines.length,
      width: lines.reduce((m, l) => Math.max(m, l.right - l.left), 0),
    };
    // \`line-height: normal\` has no number of its own: record the line box
    // height Chromium used for each paragraph (the builder stores it as a
    // ratio). Authored line heights keep their computed value.
    if (getComputedStyle(el).lineHeight === 'normal') out.lineHeights = paragraphLineHeights(el, runs);
    return out;
  }

  // Used line height of each paragraph of a \`line-height: normal\` text: a
  // one-line probe with the paragraph's block font (the strut) and every
  // run's font and text (fallback glyphs included), out of the layout.
  let probeHost = null;
  function copyFont(node, cs) {
    const s = node.style;
    s.fontFamily = cs.fontFamily;
    s.fontSize = cs.fontSize;
    s.fontWeight = cs.fontWeight;
    s.fontStyle = cs.fontStyle;
    s.fontStretch = cs.fontStretch;
    s.fontVariant = cs.fontVariant;
    s.fontVariationSettings = cs.fontVariationSettings;
    s.fontFeatureSettings = cs.fontFeatureSettings;
    s.lineHeight = cs.lineHeight;
    s.textTransform = cs.textTransform;
    s.letterSpacing = cs.letterSpacing;
  }
  function paragraphLineHeights(root, runs) {
    if (!probeHost) {
      probeHost = document.createElement('div');
      probeHost.setAttribute('data-penpot-probe', '');
      probeHost.setAttribute('style', 'position:absolute;left:0;top:0;width:max-content;visibility:hidden;pointer-events:none;margin:0;padding:0;border:0');
      document.body.appendChild(probeHost);
    }
    const paras = [{ block: (runs[0] && runs[0].block) || root, runs: [] }];
    for (const r of runs) {
      if (r.text === '\\n') paras.push({ block: r.block || root, runs: [] });
      else paras[paras.length - 1].runs.push(r);
    }
    return paras.map((p) => {
      const line = document.createElement('div');
      copyFont(line, getComputedStyle(p.block));
      line.style.whiteSpace = 'pre';
      line.style.display = 'block';
      if (!p.runs.length) line.textContent = '\\u200b';
      for (const r of p.runs) {
        const span = document.createElement('span');
        copyFont(span, getComputedStyle(r.el || p.block));
        span.style.verticalAlign = 'baseline';
        span.textContent = r.text;
        line.appendChild(span);
      }
      probeHost.appendChild(line);
      const h = line.getBoundingClientRect().height;
      probeHost.removeChild(line);
      return h;
    });
  }

  // Detects "orphan text": a non-whitespace text node living alongside block
  // children that are not paragraphs we can merge. Returns the dropped runs
  // so we can show them in the warning.
  function orphanTextRuns(el) {
    const runs = [];
    for (const c of Array.from(el.childNodes)) {
      if (c.nodeType !== Node.TEXT_NODE) continue;
      const t = c.textContent;
      if (t && t.trim().length > 0) runs.push(t.trim());
    }
    return runs.length ? runs : null;
  }

  function warnNoBox(tag, dataAttrs) {
    if (dataAttrs['data-id'] || dataAttrs['data-hidden'] !== undefined) {
      const label = dataAttrs['data-name'] ? '"' + dataAttrs['data-name'] + '"' : '<' + tag + '>';
      warnings.push(label + ' has no box (display:none or empty) and was skipped; a hidden layer needs a size: use visibility:hidden or data-hidden instead of display:none.');
    }
  }

  // ::before / ::after: generated content no DOM node holds, so it is no
  // layer. Every element whose pseudo-element draws something (text, or an
  // empty box with a background / border / shadow) is reported, never
  // dropped silently.
  const pseudoNotes = [];
  function notePseudo(el, dataAttrs, tag) {
    const parts = [];
    for (const which of ['::before', '::after']) {
      let cs;
      try { cs = getComputedStyle(el, which); } catch (e) { continue; }
      const content = cs.content;
      if (!content || content === 'none' || content === 'normal' || cs.display === 'none') continue;
      const empty = content === '""' || content === "''";
      if (!empty) {
        const shown = content.length > 30 ? content.slice(0, 29) + '…' : content;
        parts.push(which + ' ' + shown);
        continue;
      }
      const paints = [];
      const bg = cs.backgroundColor;
      if (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)') paints.push('background ' + bg);
      if (cs.backgroundImage && cs.backgroundImage !== 'none') paints.push('a background image');
      const bw = ['Top', 'Right', 'Bottom', 'Left'].some((side) => parseFloat(cs['border' + side + 'Width']) > 0 && cs['border' + side + 'Style'] !== 'none');
      if (bw) paints.push('a border');
      if (cs.boxShadow && cs.boxShadow !== 'none') paints.push('a shadow');
      if (!paints.length) continue;
      const w = parseFloat(cs.width);
      const h = parseFloat(cs.height);
      const size = isFinite(w) && isFinite(h) ? ' ' + Math.round(w * 100) / 100 + '×' + Math.round(h * 100) / 100 : '';
      parts.push(which + ' (an empty' + size + ' box with ' + paints.join(', ') + ')');
    }
    if (!parts.length) return;
    const attrs = dataAttrs || {};
    const name = attrs['data-name'] || el.getAttribute('data-name');
    const cls = el.classList && el.classList.length ? '.' + el.classList[0] : '';
    pseudoNotes.push((name ? '"' + name + '"' : '<' + tag + cls + '>') + ' ' + parts.join(' and '));
  }

  // Containing block of an absolute/fixed element (CSS 2 §10.1 + the
  // properties that make one): the element, or null for the import's own
  // top level (#penpot-inner, the page / the board imported into).
  const walkedIndex = new Map();
  function containingBlockOf(el, position) {
    for (let a = el.parentElement; a && a !== inner; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (position === 'absolute' && cs.position !== 'static') return a;
      if (transforms.has(a) || cs.filter !== 'none' || (cs.backdropFilter && cs.backdropFilter !== 'none')) return a;
      if (/paint|layout|strict|content/.test(cs.contain || '')) return a;
      if (/transform|filter|perspective/.test(cs.willChange || '')) return a;
    }
    return null;
  }

  function walk(el, parentIndex, path) {
    const tag = el.tagName ? el.tagName.toLowerCase() : 'div';
    if (!tagRe.test(tag)) return;
    if (NON_RENDERABLE.indexOf(tag) !== -1) return;

    const r = el.getBoundingClientRect();
    const dataAttrs = pickDataAttrs(el);
    // Skip elements that the browser laid out as zero-area (display:none,
    // visibility:collapse, empty inline flow, etc.). They have no visual
    // contribution and shouldn't materialise as Penpot shapes.
    if (r.width === 0 && r.height === 0) return warnNoBox(tag, dataAttrs);

    const rect = {
      x: r.left - minLeft,
      y: r.top - minTop,
      width: r.width,
      height: r.height,
    };

    const inlineStyle = el.getAttribute('style') || '';
    const node = {
      index: nodes.length,
      parentIndex,
      childIndices: [],
      semanticTag: tag,
      rect,
      offsetWidth: r.width,
      offsetHeight: r.height,
      computedStyle: pickStyle(el),
      dataAttrs,
      inlineStyle,
      domPath: path,
    };
    // Layer-name hints for elements without data-name (id > aria-label > first class).
    const hintId = (el.getAttribute('id') || '').trim();
    const hintAria = (el.getAttribute('aria-label') || '').trim();
    const hintClass = (el.classList && el.classList.length ? el.classList[0] : '') || '';
    if (hintId || hintAria || hintClass) {
      node.nameHints = {};
      if (hintId) node.nameHints.id = hintId;
      if (hintAria) node.nameHints.ariaLabel = hintAria;
      if (hintClass) node.nameHints.className = hintClass;
    }
    const tf = transforms.get(el);
    if (tf) {
      node.transform = tf.m;
      node.transformOrigin = tf.origin;
      if (tf.is3d) node.transform3d = true;
    }
    node.authored = authoredOf(el);
    const ruleStyles = tokenRulesOf(el);
    if (ruleStyles) node.ruleStyles = ruleStyles;

    if (dataAttrs['data-penpot-id']) node.preserveId = dataAttrs['data-penpot-id'];

    let isLeaf = false;
    if (tag === 'img') {
      const img = el;
      node.imageSrc = img.getAttribute('src') || '';
      const mediaId = img.getAttribute('data-penpot-media-id');
      if (mediaId) node.imageMediaId = mediaId;
      const mediaType = img.getAttribute('data-penpot-media-type');
      if (mediaType) node.imageMediaType = mediaType;
      if (img.naturalWidth) node.imageNaturalWidth = img.naturalWidth;
      if (img.naturalHeight) node.imageNaturalHeight = img.naturalHeight;
      const w = parseInt(img.getAttribute('data-penpot-media-width') || '', 10);
      const h = parseInt(img.getAttribute('data-penpot-media-height') || '', 10);
      if (!node.imageNaturalWidth && w) node.imageNaturalWidth = w;
      if (!node.imageNaturalHeight && h) node.imageNaturalHeight = h;
      isLeaf = true;
    } else if (tag === 'svg') {
      node.svgOuter = svgOuterOf(el);
      isLeaf = true;
    } else {
      const forcedText = dataAttrs['data-type'] === 'text';
      const text = textOf(el, forcedText);
      if (text) {
        node.textContent = text.text;
        node.textRuns = text.runs;
        node.textLines = text.lines;
        node.textWidth = text.width;
        if (text.lineHeights) node.textLineHeights = text.lineHeights;
        isLeaf = true;
      }
    }

    const position = getComputedStyle(el).position;
    if (position === 'absolute' || position === 'fixed') {
      const cb = containingBlockOf(el, position);
      if (!cb) node.containingIndex = null;
      else if (walkedIndex.has(cb)) node.containingIndex = walkedIndex.get(cb);
    }

    notePseudo(el, dataAttrs, tag);
    if (isLeaf && node.textRuns) for (const d of Array.from(el.querySelectorAll('*'))) notePseudo(d, null, d.tagName.toLowerCase());

    const myIndex = nodes.length;
    walkedIndex.set(el, myIndex);
    nodes.push(node);
    if (parentIndex !== null) nodes[parentIndex].childIndices.push(myIndex);

    if (!isLeaf) {
      const orphans = orphanTextRuns(el);
      if (orphans) {
        const label = dataAttrs['data-name']
          ? \`"\${dataAttrs['data-name']}" (<\${tag}>)\`
          : \`<\${tag}>\`;
        const preview = orphans.map((s) => s.length > 32 ? s.slice(0, 29) + '…' : s).join(' / ');
        warnings.push(
          \`Text dropped from \${label}: "\${preview}". Wrap the text in its own element (e.g. <span>) so it isn't lost between sibling tags.\`,
        );
      }
      Array.from(el.children).forEach((child, i) => walk(child, myIndex, path.concat(i)));
    }
  }

  Array.from(inner.children).forEach((child, i) => walk(child, null, [i]));
  if (probeHost) probeHost.remove();

  if (pseudoNotes.length) {
    warnings.push('::before / ::after are not layers in Penpot and were dropped: ' + pseudoNotes.slice(0, 5).join('; ') + (pseudoNotes.length > 5 ? '; +' + (pseudoNotes.length - 5) + ' more elements' : '') + '. To keep one, make it a real element (e.g. a <span> with that text, or an empty <div> with that size and background).');
  }

  // var() rules that style no layer (a state, a pseudo-element, the document
  // root): their tokens reach nothing. Said once, never dropped silently.
  if (varRules) {
    const hit = new Set();
    for (const list of matchCache.values()) for (const m of list) hit.add(m.rule);
    const missed = [];
    for (const rule of rules) {
      if (hit.has(rule) || notTokenRules.has(rule)) continue;
      const css = (rule.style.cssText || '').replace(customProp, '');
      if (css.indexOf('var(') < 0) continue;
      const sel = rule.selectorText || '';
      let why = null;
      if (/::?(before|after|marker|placeholder|selection|first-line|first-letter|backdrop|file-selector-button)\\b/i.test(sel)) why = 'a pseudo-element is not a layer';
      else if (/:(hover|focus|focus-visible|focus-within|active|visited|checked|disabled|target)\\b/i.test(sel)) why = 'Penpot has no interaction states';
      else {
        let any = null;
        try { any = document.querySelector(sel); } catch (e) {}
        if (any) why = any === document.documentElement || any === inner ? 'the document root is not a layer: set it on the top element' : 'the elements it styles are not layers';
      }
      if (!why) continue;
      const names = [];
      const re = /var\\(\\s*(--[A-Za-z0-9_\\-]+)/g;
      let mm;
      while ((mm = re.exec(css))) if (names.indexOf(mm[1]) < 0) names.push(mm[1]);
      missed.push({ sel, why, names });
    }
    if (missed.length) {
      const n = missed.reduce((a, m) => a + m.names.length, 0);
      warnings.push(n + ' var(--…) in <style> rules not linked: ' + missed.slice(0, 5).map((m) => '"' + m.sel + '" (' + m.names.join(', ') + '): ' + m.why).join('; ') + (missed.length > 5 ? '; +' + (missed.length - 5) + ' more rules' : '') + '.');
    }
  }

  return { nodes, warnings, origin: { x: minLeft, y: minTop } };
})();
`.trim();
