/**
 * Small tolerant XML parser, enough for inline SVG: elements, attributes
 * (double, single or unquoted values), text, CDATA, comments, processing
 * instructions and DOCTYPE (skipped), the common named entities plus numeric
 * references. Mismatched or missing close tags are repaired instead of
 * failing; problems are reported through `warnings`.
 */

export interface XmlElement {
  type: 'element';
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
}

export interface XmlText {
  type: 'text';
  text: string;
}

export type XmlNode = XmlElement | XmlText;

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  copy: '©',
  reg: '®',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  laquo: '«',
  raquo: '»',
  middot: '·',
  bull: '•',
  euro: '€',
  times: '×',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
};

export function decodeEntities(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (m, body: string) => {
    if (body[0] === '#') {
      const code =
        body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : +body.slice(1);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? m;
  });
}

const NAME_RE = /[^\s=/>"'<]+/y;

/** Parse a document or fragment; returns a synthetic `#document` element holding the top-level nodes. */
export function parseXml(src: string, warnings?: string[]): XmlElement {
  const doc: XmlElement = { type: 'element', name: '#document', attrs: {}, children: [] };
  const stack: XmlElement[] = [doc];
  let i = 0;
  const n = src.length;
  const top = () => stack[stack.length - 1]!;
  const pushText = (text: string) => {
    if (text) top().children.push({ type: 'text', text });
  };

  while (i < n) {
    const lt = src.indexOf('<', i);
    if (lt === -1) {
      pushText(decodeEntities(src.slice(i)));
      break;
    }
    if (lt > i) pushText(decodeEntities(src.slice(i, lt)));
    i = lt;

    if (src.startsWith('<!--', i)) {
      const end = src.indexOf('-->', i + 4);
      i = end === -1 ? n : end + 3;
      continue;
    }
    if (src.startsWith('<![CDATA[', i)) {
      const end = src.indexOf(']]>', i + 9);
      pushText(src.slice(i + 9, end === -1 ? n : end));
      i = end === -1 ? n : end + 3;
      continue;
    }
    if (src.startsWith('<?', i)) {
      const end = src.indexOf('?>', i + 2);
      i = end === -1 ? n : end + 2;
      continue;
    }
    if (src.startsWith('<!', i)) {
      // DOCTYPE, possibly with an internal subset in brackets.
      let depth = 0;
      let j = i + 2;
      for (; j < n; j++) {
        const ch = src[j];
        if (ch === '[') depth++;
        else if (ch === ']') depth--;
        else if (ch === '>' && depth <= 0) break;
      }
      i = j + 1;
      continue;
    }
    if (src[i + 1] === '/') {
      const end = src.indexOf('>', i + 2);
      const name = src.slice(i + 2, end === -1 ? n : end).trim();
      i = end === -1 ? n : end + 1;
      const idx = stack.map((e) => e.name).lastIndexOf(name);
      if (idx > 0) {
        if (idx < stack.length - 1)
          warnings?.push(`xml: unclosed <${top().name}> closed by </${name}>`);
        stack.length = idx;
      } else {
        warnings?.push(`xml: stray </${name}> ignored`);
      }
      continue;
    }

    // Start tag.
    NAME_RE.lastIndex = i + 1;
    const nm = NAME_RE.exec(src);
    if (!nm) {
      pushText('<');
      i++;
      continue;
    }
    const el: XmlElement = { type: 'element', name: nm[0], attrs: {}, children: [] };
    i = NAME_RE.lastIndex;
    let selfClosing = false;
    while (i < n) {
      while (i < n && /\s/.test(src[i]!)) i++;
      if (src[i] === '>') {
        i++;
        break;
      }
      if (src[i] === '/' && src[i + 1] === '>') {
        selfClosing = true;
        i += 2;
        break;
      }
      if (src[i] === '<') break; // malformed: a new tag begins
      NAME_RE.lastIndex = i;
      const an = NAME_RE.exec(src);
      if (!an) {
        i++;
        continue;
      }
      i = NAME_RE.lastIndex;
      while (i < n && /\s/.test(src[i]!)) i++;
      let value = '';
      if (src[i] === '=') {
        i++;
        while (i < n && /\s/.test(src[i]!)) i++;
        const q = src[i];
        if (q === '"' || q === "'") {
          const end = src.indexOf(q, i + 1);
          value = src.slice(i + 1, end === -1 ? n : end);
          i = end === -1 ? n : end + 1;
        } else {
          const m = /[^\s>]*/y;
          m.lastIndex = i;
          const v = m.exec(src)![0];
          value = v.endsWith('/') && src[i + v.length] === '>' ? v.slice(0, -1) : v;
          i += value.length;
        }
      }
      if (!(an[0] in el.attrs)) el.attrs[an[0]] = decodeEntities(value);
    }
    top().children.push(el);
    if (!selfClosing) stack.push(el);
  }
  if (stack.length > 1)
    warnings?.push(
      `xml: unclosed <${stack
        .slice(1)
        .map((e) => e.name)
        .join('>, <')}>`,
    );
  return doc;
}

/** Depth-first search for the first element with this local name (namespace prefix ignored). */
export function findElement(root: XmlElement, localName: string): XmlElement | null {
  for (const c of root.children) {
    if (c.type !== 'element') continue;
    if (stripPrefix(c.name) === localName) return c;
    const found = findElement(c, localName);
    if (found) return found;
  }
  return null;
}

export function stripPrefix(name: string): string {
  const i = name.indexOf(':');
  return i === -1 ? name : name.slice(i + 1);
}

export function textContent(el: XmlElement): string {
  return el.children.map((c) => (c.type === 'text' ? c.text : textContent(c))).join('');
}
