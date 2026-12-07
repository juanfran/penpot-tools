/**
 * List markers (`::marker`) as real elements, run in the measuring page
 * before the walker. Chromium draws a list item's bullet or number as
 * pseudo content no DOM API reports, and Penpot text has no lists, so the
 * walker would drop it. Each marker becomes an element holding the text
 * Chromium draws (`• `, `1. `, `"✓ "`, `::marker { content }`), in the
 * marker's colour and font, placed where Chromium places it:
 *
 * - `outside` (the default): the item becomes a flex row of a fixed-width
 *   marker text (`Marker`) and a block wrapper holding the item's content
 *   (filling the row, so wrapped lines keep their hanging indent). The row
 *   grows into its start margin by as far as Chromium hangs the marker (an
 *   authored width grows by as much); an item painting a box keeps it and
 *   hangs the marker out by a negative margin instead. The marker is moved down to the first line's
 *   baseline. Symbol markers (disc, circle, square, disclosure) hang
 *   `⌊ascent·2/3⌋ + 8`px before the content (Chromium `ListMarker`), others
 *   their own width.
 * - `inside`: an inline run at the start of the item's text; letter spacing
 *   gives it the room Chromium's marker takes, so the text after it does
 *   not move.
 *
 * `list-style: none` (the preflight's default for `ul`/`ol`) writes nothing.
 * Returns the count (one warning per import, built by the caller) and the
 * values only approximated (list-style-image, unknown counter styles).
 */
export const LIST_MARKERS_SOURCE = String.raw`
(() => {
  const inner = document.getElementById('penpot-inner') || document.body;
  if (!inner) return { count: 0, samples: [], notes: [] };
  const items = Array.from(inner.querySelectorAll('*')).filter((el) =>
    getComputedStyle(el).display.indexOf('list-item') !== -1,
  );
  if (!items.length) return { count: 0, samples: [], notes: [] };

  // Ordinals: the list-item counter, per parent (ol start/reversed, li value).
  const ordinal = new Map();
  const byParent = new Map();
  for (const li of items) {
    const p = li.parentElement;
    if (!byParent.has(p)) byParent.set(p, []);
    byParent.get(p).push(li);
  }
  for (const [p, list] of byParent) {
    const isOl = p && p.tagName === 'OL';
    const reversed = isOl && p.hasAttribute('reversed');
    const startAttr = isOl ? parseInt(p.getAttribute('start') || '', 10) : NaN;
    const start = Number.isFinite(startAttr) ? startAttr : reversed ? list.length : 1;
    const step = reversed ? -1 : 1;
    let n = start - step;
    for (const li of list) {
      const v = li.tagName === 'LI' ? parseInt(li.getAttribute('value') || '', 10) : NaN;
      n = Number.isFinite(v) ? v : n + step;
      ordinal.set(li, n);
    }
  }

  function alpha(n, letters) {
    if (n < 1) return String(n);
    let s = '';
    while (n > 0) {
      n--;
      s = letters[n % letters.length] + s;
      n = Math.floor(n / letters.length);
    }
    return s;
  }
  function roman(n) {
    if (n < 1 || n > 3999) return String(n);
    const t = [[1000,'m'],[900,'cm'],[500,'d'],[400,'cd'],[100,'c'],[90,'xc'],[50,'l'],[40,'xl'],[10,'x'],[9,'ix'],[5,'v'],[4,'iv'],[1,'i']];
    let s = '';
    for (const [v, r] of t) while (n >= v) { s += r; n -= v; }
    return s;
  }
  // A CSS string token ("✓ ", with \" and \2713 escapes).
  function cssString(tok) {
    const body = tok.slice(1, -1);
    return body.replace(/\\([0-9a-fA-F]{1,6}) ?|\\(.)/g, (m, hex, ch) =>
      hex ? String.fromCodePoint(parseInt(hex, 16)) : ch,
    );
  }
  function strings(value) {
    const toks = value.match(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\S+/g) || [];
    if (!toks.length || toks.some((t) => t[0] !== '"' && t[0] !== "'")) return null;
    return toks.map(cssString).join('');
  }
  const SYMBOLS = { disc: '•', circle: '◦', square: '▪', 'disclosure-open': '▾', 'disclosure-closed': '▸' };
  const LATIN = 'abcdefghijklmnopqrstuvwxyz';
  const GREEK = 'αβγδεζηθικλμνξοπρστυφχψω';
  function markerOf(type, n) {
    if (SYMBOLS[type]) return { text: SYMBOLS[type] + ' ', symbol: true };
    if (type[0] === '"' || type[0] === "'") return { text: cssString(type), symbol: false };
    let s = null;
    if (type === 'decimal') s = String(n);
    else if (type === 'decimal-leading-zero') s = n >= 0 && n < 10 ? '0' + n : String(n);
    else if (type === 'lower-alpha' || type === 'lower-latin') s = alpha(n, LATIN);
    else if (type === 'upper-alpha' || type === 'upper-latin') s = alpha(n, LATIN).toUpperCase();
    else if (type === 'lower-roman') s = roman(n);
    else if (type === 'upper-roman') s = roman(n).toUpperCase();
    else if (type === 'lower-greek') s = alpha(n, GREEK);
    if (s !== null) return { text: s + '. ', symbol: false };
    return { text: n + '. ', symbol: false, approx: type };
  }

  function firstText(el) {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let t;
    while ((t = w.nextNode())) if (t.data.trim()) return t;
    return null;
  }
  // Inline start of the first glyph of \`el\`'s text (null when it has none).
  function firstGlyphEdge(t, rtl) {
    if (!t) return null;
    const i = t.data.search(/\S/);
    const r = document.createRange();
    r.setStart(t, i);
    r.setEnd(t, i + 1);
    const b = r.getBoundingClientRect();
    return rtl ? b.right : b.left;
  }
  // Baseline of the line holding \`node\` (a zero-size inline-block probe before it).
  function baselineAt(node) {
    const probe = document.createElement('span');
    probe.style.cssText = 'display:inline-block;width:0;height:0;padding:0;margin:0;border:0;vertical-align:baseline';
    node.parentNode.insertBefore(probe, node);
    const y = probe.getBoundingClientRect().top;
    probe.remove();
    return y;
  }
  function isTransparent(c) {
    return !c || c === 'transparent' || c === 'rgba(0, 0, 0, 0)';
  }
  function markerStyle(mk) {
    return 'color:' + mk.color + ';font-family:' + mk.fontFamily + ';font-size:' + mk.fontSize +
      ';font-weight:' + mk.fontWeight + ';font-style:' + mk.fontStyle +
      ';letter-spacing:' + mk.letterSpacing + ';text-transform:none;text-decoration:none;';
  }

  let count = 0;
  const samples = [];
  const notes = [];
  for (const li of items) {
    const cs = getComputedStyle(li);
    const mk = getComputedStyle(li, '::marker');
    if (mk.content === 'none') continue;
    let m = null;
    if (mk.content && mk.content !== 'normal') {
      const s = strings(mk.content);
      if (s !== null) m = { text: s, symbol: false, content: true };
      else if (notes.indexOf('::marker content ' + mk.content) === -1)
        notes.push('::marker content ' + mk.content);
    }
    if (!m) {
      if (cs.listStyleType === 'none') {
        if (cs.listStyleImage !== 'none') notes.push('list-style-image (no list-style-type)');
        continue;
      }
      m = markerOf(cs.listStyleType, ordinal.get(li));
      if (m.approx && notes.indexOf('list-style-type ' + m.approx) === -1)
        notes.push('list-style-type ' + m.approx + ' (written as decimal)');
      if (cs.listStyleImage !== 'none' && notes.indexOf('list-style-image') === -1)
        notes.push('list-style-image');
    }
    if (!m.text) continue;
    const rtl = cs.direction === 'rtl';
    const marker = document.createElement('penpot-marker');
    marker.textContent = m.text;
    const inside = cs.listStylePosition === 'inside';
    // Collapsible white space at the start of the item stays collapsed.
    if (inside && li.firstChild && li.firstChild.nodeType === 3 && !/pre/.test(cs.whiteSpace))
      li.firstChild.data = li.firstChild.data.replace(/^[ \t\n\r\f]+/, '');
    const t0 = inside ? firstText(li) : null;
    const before = inside ? firstGlyphEdge(t0, rtl) : null;
    li.style.setProperty('list-style', 'none', 'important');

    if (inside) {
      const t = t0;
      marker.style.cssText = markerStyle(mk);
      li.insertBefore(marker, li.firstChild);
      const after = firstGlyphEdge(t, rtl);
      if (before !== null && after !== null) {
        const extra = rtl ? after - before : before - after;
        const chars = Array.from(m.text).length;
        if (Math.abs(extra) > 0.01 && chars)
          marker.style.letterSpacing = (parseFloat(mk.letterSpacing) || 0) + extra / chars + 'px';
      }
    } else {
      let inset;
      if (m.symbol && !m.content) {
        const c = document.createElement('canvas').getContext('2d');
        c.font = mk.fontStyle + ' ' + mk.fontWeight + ' ' + mk.fontSize + ' ' + mk.fontFamily;
        const ascent = Math.round(c.measureText(m.text).fontBoundingBoxAscent);
        inset = Math.floor((ascent * 2) / 3) + 8;
      }
      const r = li.getBoundingClientRect();
      const start = rtl
        ? r.right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight)
        : r.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft);
      const content = document.createElement('penpot-li');
      content.setAttribute('aria-label', 'Content');
      content.style.cssText = 'display:block;flex:1 1 0;min-width:0;margin:0;padding:0';
      while (li.firstChild) content.appendChild(li.firstChild);
      marker.setAttribute('data-name', 'Marker');
      marker.style.cssText = markerStyle(mk) + ';display:block;flex:none;margin:0;padding:0';
      li.appendChild(marker);
      li.appendChild(content);
      for (const [k, v] of [['display', 'flex'], ['flex-direction', 'row'], ['flex-wrap', 'nowrap'], ['align-items', 'flex-start'], ['justify-content', 'flex-start'], ['gap', '0px']])
        li.style.setProperty(k, v, 'important');
      // Its width with the suffix space (Chromium's marker is white-space:pre);
      // the box keeps it once the space collapses.
      marker.style.whiteSpace = 'pre';
      const width = marker.getBoundingClientRect().width;
      marker.style.whiteSpace = '';
      if (inset === undefined) inset = width;
      marker.style.width = Math.max(width, inset) + 'px';
      if (width > inset) marker.style.marginInlineEnd = inset - width + 'px';
      // The row takes the marker in: the item's start margin gives it the
      // room (a designer's bullet + label row, nothing sticking out), the
      // content stays put. An item that paints a box would grow visibly:
      // its marker hangs out by a negative margin instead, as in CSS.
      const painted = !isTransparent(cs.backgroundColor) || cs.backgroundImage !== 'none' ||
        cs.boxShadow !== 'none' ||
        ['Top', 'Right', 'Bottom', 'Left'].some((k) => parseFloat(cs['border' + k + 'Width']) > 0);
      const side = rtl ? 'margin-right' : 'margin-left';
      const edge = () => {
        const b = content.getBoundingClientRect();
        return rtl ? b.right : b.left;
      };
      let grown = false;
      if (!painted) {
        const m0 = parseFloat(rtl ? cs.marginRight : cs.marginLeft) || 0;
        li.style.setProperty(side, m0 - inset + 'px', 'important');
        // An authored width moves instead of growing: widen it by the marker.
        if (Math.abs(edge() - start) > 0.5) li.style.setProperty('width', r.width + inset + 'px', 'important');
        grown = Math.abs(edge() - start) <= 0.5;
        if (!grown) {
          li.style.removeProperty(side);
          li.style.removeProperty('width');
        }
      }
      if (!grown) marker.style.marginInlineStart = -inset + 'px';
      const t = firstText(content);
      if (t) {
        const dy = baselineAt(t) - baselineAt(marker.firstChild);
        if (Math.abs(dy) >= 0.5) marker.style.marginTop = dy + 'px';
      }
    }
    count++;
    if (samples.length < 3 && samples.indexOf(m.text.trim()) === -1) samples.push(m.text.trim());
  }
  document.documentElement.getBoundingClientRect();
  return { count, samples, notes };
})();
`.trim();

/** The import's one line about the markers written (and what was approximated). */
export function listMarkerWarning(r: {
  count: number;
  samples: string[];
  notes: string[];
}): string[] {
  if (!r.count && !r.notes.length) return [];
  const what = r.samples.map((s) => `"${s}"`).join(', ');
  const lines: string[] = [];
  if (r.count)
    lines.push(
      `${r.count} list marker(s) (${what}) written as text layers, placed as the browser draws them: Penpot text has no lists`,
    );
  if (r.notes.length) lines.push(`list markers approximated: ${r.notes.join('; ')}`);
  return lines;
}
