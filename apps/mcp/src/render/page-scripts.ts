/**
 * Scripts evaluated inside Penpot's `render.html`. Plain JS in strings on
 * purpose: the CLI and the scripts run through tsx, whose esbuild transform wraps named
 * functions in `__name(...)`, a helper that does not exist in the page.
 *
 * Each source is a function expression taking one JSON argument; run it
 * with `callInPage`.
 */
import type { Page } from 'playwright';

/**
 * Evaluate `source` (a function expression) applied to `arg`. The argument
 * is inlined as JSON, so it must be plain data.
 */
export function callInPage<T>(page: Page, source: string, arg?: unknown): Promise<T> {
  const json = arg === undefined ? '' : JSON.stringify(arg);
  return page.evaluate(`(${source})(${json})`) as Promise<T>;
}

/**
 * Where the page loads its build from, read off its own `import … from
 * "./js/render.js"`: `./js/`, or `./js/<version>/` on Penpot ≥ 2.21
 * (`frontend/scripts/asset-paths.js`).
 */
const JS_DIR = `(() => {
  for (const s of document.querySelectorAll('script[type=module]')) {
    const m = /from\\s*["'](\\.\\/js\\/(?:[^"'/]+\\/)?)render\\.js/.exec(s.textContent);
    if (m) return m[1];
  }
  return './js/';
})()`;

/**
 * Start a render on a page pre-loaded at `render.html?route=none`: swap the
 * query string and call the module's exported `init` again (the same call
 * the page's own inline `<script type="module">` makes on load). Resolves to
 * true, or rejects when the module layout is not the expected one, so the
 * caller can fall back to a plain navigation.
 */
export const TRIGGER_SOURCE = `async (query) => {
  history.replaceState(null, '', 'render.html?' + query);
  const mod = await import(${JS_DIR} + 'render.js');
  if (!mod || typeof mod.init !== 'function') throw new Error('render.js has no init export');
  mod.init();
  return true;
}`;

/** Resolves once the render module graph has been evaluated. */
export const MODULE_READY_SOURCE = `async () => {
  const mod = await import(${JS_DIR} + 'render.js');
  return !!mod && typeof mod.init === 'function';
}`;

/**
 * Compile Penpot's wasm renderer on a waiting page, so the render that takes
 * the page only instantiates it. Penpot's module fetches the binary and calls
 * \`WebAssembly.instantiateStreaming\`: for that URL both are answered from the
 * compiled module, everything else goes through. Resolves to false when the
 * page has no such module; the render then compiles it as always.
 */
export const COMPILE_WASM_SOURCE = `async () => {
  const map = document.querySelector('script[type=importmap]');
  const dir = ${JS_DIR};
  const name = dir + 'render-wasm.js';
  // a versioned directory needs no import map entry
  const js = dir !== './js/' ? name : map && (JSON.parse(map.textContent).imports || {})[name];
  if (!js || !js.includes('render-wasm.js')) return false;
  const abs = (u) => new URL(typeof u === 'string' ? u : u.url || String(u), location.href).href;
  const wasm = abs(js.replace('render-wasm.js', 'render-wasm.wasm'));
  await import(name);
  const module = await WebAssembly.compileStreaming(fetch(wasm));
  const fetched = new Response(null);
  const realFetch = window.fetch;
  const realInstantiate = WebAssembly.instantiateStreaming;
  window.fetch = function (input, init) {
    return abs(input) === wasm ? Promise.resolve(fetched) : realFetch.call(window, input, init);
  };
  WebAssembly.instantiateStreaming = async (source, imports) =>
    (await source) === fetched
      ? { module, instance: await WebAssembly.instantiate(module, imports) }
      : realInstantiate.call(WebAssembly, source, imports);
  return true;
}`;

/**
 * Progress of the render: how many of the requested objects are in the DOM
 * as `tag` (\`svg\`, or \`canvas\` whose id the wasm renderer only sets
 * after drawing), and Penpot's own error text when its render route failed.
 */
export const STATUS_SOURCE = `({ ids, tag }) => {
  let present = 0;
  const drawn = [];
  for (const id of ids) {
    const el = document.getElementById('screenshot-' + id);
    if (el && (!tag || el.tagName.toLowerCase() === tag)) {
      present++;
      drawn.push(id);
    }
  }
  const app = document.getElementById('app');
  const span = app && app.querySelector(':scope > span');
  const text = span ? (span.textContent || '') : '';
  return { present, drawn, error: text.startsWith('Unexpected error') ? text : null };
}`;

/**
 * Let fonts settle: force a layout so pending @font-face rules get
 * requested, load every family the rendered text uses, wait for
 * \`document.fonts.ready\`, then wait two frames so the last paint lands
 * (images are covered by the caller's network-idle check). Returns the
 * families whose faces failed to load.
 */
export const SETTLE_SOURCE = `async (ids) => {
  document.documentElement.getBoundingClientRect();
  const roots = ids.map((id) => document.getElementById('screenshot-' + id)).filter(Boolean);
  const specs = new Map();
  for (const root of roots) {
    for (const el of root.querySelectorAll('foreignObject *, text, tspan')) {
      const text = (el.textContent || '').trim();
      if (!text) continue;
      const cs = getComputedStyle(el);
      const family = (cs.fontFamily || '').split(',')[0].trim().replace(/^['"]|['"]$/g, '');
      if (!family) continue;
      const spec = (cs.fontStyle || 'normal') + ' ' + (cs.fontWeight || '400') + ' 16px "' + family + '"';
      const prev = specs.get(spec) || '';
      if (prev.length < 64) specs.set(spec, prev + text.slice(0, 64));
    }
  }
  try {
    await Promise.all([...specs].map(([spec, sample]) => document.fonts.load(spec, sample).catch(() => null)));
  } catch (e) {}
  try { await document.fonts.ready; } catch (e) {}
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const failed = new Set();
  for (const face of document.fonts) if (face.status === 'error') failed.add(face.family.replace(/^['"]|['"]$/g, ''));
  return { fontsStatus: document.fonts.status, failedFonts: [...failed] };
}`;

/**
 * Size and Penpot viewBox of each rendered object, in CSS px. For the wasm
 * renderer (a canvas) there is no viewBox and the size is the bitmap's.
 */
export const MEASURE_SOURCE = `(ids) => ids.map((id) => {
  const el = document.getElementById('screenshot-' + id);
  if (!el) return { id, kind: 'missing' };
  if (el.tagName.toLowerCase() === 'canvas') {
    return { id, kind: 'canvas', width: el.width, height: el.height, viewBox: null };
  }
  return {
    id,
    kind: 'svg',
    width: parseFloat(el.getAttribute('width') || '0'),
    height: parseFloat(el.getAttribute('height') || '0'),
    viewBox: el.getAttribute('viewBox'),
  };
})`;

/**
 * Move the rendered objects into one absolutely positioned box, scaled by
 * \`k\` CSS px per design px, so a single element screenshot covers them all
 * at their canvas positions (later entries paint on top). A box composed
 * before on the page is removed first (one object at a time: each export).
 */
export const COMPOSE_SOURCE = `({ placements, k, width, height, background }) => {
  const prev = document.getElementById('penpot-tools-composite');
  if (prev) prev.remove();
  const box = document.createElement('div');
  box.id = 'penpot-tools-composite';
  box.style.cssText = 'position:absolute;left:0;top:0;margin:0;padding:0;overflow:hidden;z-index:2147483647;' +
    'width:' + width + 'px;height:' + height + 'px;background:' + (background || 'transparent') + ';';
  for (const p of placements) {
    const el = document.getElementById('screenshot-' + p.id);
    if (!el) continue;
    el.style.position = 'absolute';
    el.style.left = (p.left * k) + 'px';
    el.style.top = (p.top * k) + 'px';
    el.style.width = (p.width * k) + 'px';
    el.style.height = (p.height * k) + 'px';
    el.style.margin = '0';
    box.appendChild(el);
  }
  document.documentElement.style.background = 'transparent';
  document.body.style.background = 'transparent';
  document.body.style.margin = '0';
  const app = document.getElementById('app');
  if (app) app.style.visibility = 'hidden';
  document.body.appendChild(box);
  return new Promise((r) => requestAnimationFrame(() => r(true)));
}`;

/**
 * One rendered object as a standalone SVG file (SVG renderer only): the
 * \`#screenshot-<id>\` element Penpot's exporter serialises, cloned and
 * cleaned — images inlined as data URIs (fetched through the page, so with
 * the token), ids nothing references, \`class\` attributes and empty
 * \`<defs>\` / \`<g>\` dropped outside text — and serialised as XML.
 * Returns the text with the number of texts (SVG \`<text>\`, HTML in
 * \`<foreignObject>\`), the font families they name (not embedded) and the
 * images that could not be inlined.
 */
export const SVG_EXPORT_SOURCE = `async (id) => {
  const src = document.getElementById('screenshot-' + id);
  if (!src || src.tagName.toLowerCase() !== 'svg') return null;
  const svg = src.cloneNode(true);
  let failedImages = 0;
  const toData = (blob) => new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(r.error);
    r.readAsDataURL(blob);
  });
  for (const img of svg.querySelectorAll('image')) {
    const href = img.getAttribute('href') || img.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
    if (!href || href.startsWith('data:')) continue;
    try {
      const res = await fetch(href);
      if (!res.ok) throw new Error(String(res.status));
      img.setAttribute('href', await toData(await res.blob()));
      img.removeAttributeNS('http://www.w3.org/1999/xlink', 'href');
    } catch (e) {
      failedImages++;
    }
  }
  // Every id something points at, read off the DOM: attribute values
  // (presentation attributes, inline style — Penpot's text fills and custom
  // strokes write fill: url("#id") there —, href / xlink:href) and <style>
  // text (url(#…) and #id selectors: an imported SVG's own stylesheet is
  // scoped as #shape-<id> { .cls-1 {…} }). The serialised string would
  // escape the quotes as &quot;.
  const urlRef = /url\\(\\s*(?:&quot;|['"])?#([^)'"&\\s]+)/g;
  // selectors only: url(…) and quoted strings (font names, data) out
  const cssSelectors = (text) => text.replace(/url\\([^)]*\\)/g, '').replace(/"[^"]*"|'[^']*'/g, '');
  const styleText = () =>
    [...svg.querySelectorAll('style')].map((el) => el.textContent || '').join(' ');
  const collectRefs = () => {
    const refs = new Set();
    for (const el of [svg, ...svg.querySelectorAll('*')]) {
      for (const a of el.attributes) {
        for (const m of a.value.matchAll(urlRef)) refs.add(m[1]);
        if (a.localName === 'href' && a.value.startsWith('#')) refs.add(a.value.slice(1));
      }
    }
    const css = styleText();
    for (const m of css.matchAll(urlRef)) refs.add(m[1]);
    for (const m of cssSelectors(css).matchAll(/#(-?[_a-zA-Z][\\w-]*)/g)) refs.add(m[1]);
    return refs;
  };
  const inText = (el) => !!el.closest('foreignObject');
  let topDefs;
  const rootDefs = () => {
    if (!topDefs) {
      topDefs = [...svg.children].find((c) => c.tagName.toLowerCase() === 'defs');
      if (!topDefs) {
        topDefs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
        svg.prepend(topDefs);
      }
    }
    return topDefs;
  };
  // paint servers, clips, masks, filters… nothing references (e.g. a text's
  // pattern); again until none goes, as a dropped one may hold the last
  // reference to another. What something references inside a dropped one
  // (a gradient in an unused mask) moves to the top <defs> first.
  const unrendered = 'defs > *, pattern, clipPath, mask, filter, linearGradient, radialGradient, symbol, marker';
  let refs = collectRefs();
  for (let dropped = true; dropped; ) {
    dropped = false;
    for (const el of [...svg.querySelectorAll(unrendered)]) {
      if (!svg.contains(el)) continue; // inside one removed already
      if (inText(el) || el.tagName.toLowerCase() === 'style') continue;
      if (el.id && refs.has(el.id)) continue;
      const used = [...el.querySelectorAll('[id]')].filter((d) => refs.has(d.id));
      for (const d of used) if (!used.some((o) => o !== d && o.contains(d))) rootDefs().append(d);
      el.remove();
      dropped = true;
    }
    if (dropped) refs = collectRefs();
  }
  // class attributes only where a <style> selects them
  const styled = new Set(
    [...cssSelectors(styleText()).matchAll(/\\.(-?[_a-zA-Z][\\w-]*)/g)].map((m) => m[1]),
  );
  for (const el of [svg, ...svg.querySelectorAll('*')]) {
    if (inText(el) && el.tagName.toLowerCase() !== 'foreignobject') continue;
    if (el.id && !refs.has(el.id)) el.removeAttribute('id');
    const keep = (el.getAttribute('class') || '').split(/\\s+/).filter((c) => styled.has(c));
    if (keep.length) el.setAttribute('class', keep.join(' '));
    else el.removeAttribute('class');
  }
  svg.removeAttribute('style');
  for (const d of [...svg.querySelectorAll('defs')]) if (!d.children.length && !inText(d)) d.remove();
  // unwrap attribute-less groups (deepest first)
  for (const g of [...svg.querySelectorAll('g')].reverse()) {
    if (g.attributes.length || inText(g)) continue;
    g.replaceWith(...g.childNodes);
  }
  const foreign = svg.querySelectorAll('foreignObject').length;
  const texts = svg.querySelectorAll('text').length;
  const fonts = new Set();
  for (const el of svg.querySelectorAll('text, tspan, foreignObject *')) {
    const f = (el.getAttribute('font-family') || el.style.fontFamily || '').split(',')[0].trim().replace(/^['"]|['"]$/g, '');
    if (f) fonts.add(f);
  }
  if (!svg.getAttribute('xmlns')) svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  return { svg: new XMLSerializer().serializeToString(svg), foreign, texts, fonts: [...fonts], failedImages };
}`;
