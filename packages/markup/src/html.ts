/**
 * Small tolerant HTML parser and serializer for the markup dialect.
 *
 * Not a full HTML5 tree builder: no implied tags, no foster parenting. It
 * handles what LLM-written fragments and the converter's output contain:
 * elements, attributes (quoted, unquoted, boolean), void elements, `/>`
 * self-closing (needed for inline SVG), comments, doctype, entities and raw
 * text in `<script>`/`<style>`. `<html>`/`<head>`/`<body>` wrappers are
 * unwrapped. Mismatched closing tags close up to the nearest open match and
 * are reported in `errors`.
 */

export interface MElement {
  type: 'element';
  /** Tag name as written, lower-cased unless it is a known camelCase SVG tag. */
  tag: string;
  /** Attributes in source order. Names as written (lower-cased for HTML). */
  attrs: Map<string, string>;
  children: MNode[];
}

export interface MText {
  type: 'text';
  text: string;
}

export type MNode = MElement | MText;

export const VOID_TAGS = new Set([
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

const RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title']);

/** Elements that draw nothing and become no layer (a `<style>` still styles the import). */
const METADATA_TAGS = new Set(['style', 'link', 'meta', 'title', 'base', 'template']);

export function isMetadataElement(n: MNode): boolean {
  return n.type === 'element' && METADATA_TAGS.has(n.tag.toLowerCase());
}

/** SVG tags whose camelCase matters when the markup is serialized back. */
const SVG_CAMEL = new Map(
  [
    'clipPath',
    'linearGradient',
    'radialGradient',
    'foreignObject',
    'textPath',
    'feGaussianBlur',
    'feOffset',
    'feBlend',
    'feColorMatrix',
    'feComposite',
    'feFlood',
    'feMerge',
    'feMergeNode',
  ].map((t) => [t.toLowerCase(), t]),
);

const SVG_ATTR_CAMEL = new Map(
  [
    'viewBox',
    'preserveAspectRatio',
    'gradientUnits',
    'gradientTransform',
    'patternUnits',
    'patternContentUnits',
    'patternTransform',
    'markerWidth',
    'markerHeight',
    'markerUnits',
    'refX',
    'refY',
    'stdDeviation',
    'clipPathUnits',
    'maskUnits',
    'maskContentUnits',
    'textLength',
    'lengthAdjust',
    'spreadMethod',
    'fx',
    'fy',
  ].map((t) => [t.toLowerCase(), t]),
);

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

export function escapeText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function escapeAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

export interface ParseResult {
  nodes: MNode[];
  errors: string[];
}

export function parseHtml(input: string): ParseResult {
  const errors: string[] = [];
  const root: MElement = { type: 'element', tag: '#root', attrs: new Map(), children: [] };
  const stack: MElement[] = [root];
  const top = () => stack[stack.length - 1]!;
  let i = 0;
  const n = input.length;
  let inSvg = 0;

  const pushText = (text: string) => {
    if (!text) return;
    const parent = top();
    const last = parent.children[parent.children.length - 1];
    if (last && last.type === 'text') last.text += text;
    else parent.children.push({ type: 'text', text });
  };

  while (i < n) {
    const lt = input.indexOf('<', i);
    if (lt === -1) {
      pushText(decodeEntities(input.slice(i)));
      break;
    }
    if (lt > i) pushText(decodeEntities(input.slice(i, lt)));
    i = lt;
    if (input.startsWith('<!--', i)) {
      const end = input.indexOf('-->', i + 4);
      i = end === -1 ? n : end + 3;
      continue;
    }
    if (input.startsWith('<!', i) || input.startsWith('<?', i)) {
      const end = input.indexOf('>', i);
      i = end === -1 ? n : end + 1;
      continue;
    }
    if (input[i + 1] === '/') {
      const m = /^<\/\s*([a-zA-Z][\w:-]*)\s*>/.exec(input.slice(i, i + 200));
      if (!m) {
        pushText('<');
        i += 1;
        continue;
      }
      i += m[0].length;
      const name = m[1]!.toLowerCase();
      if (name === 'html' || name === 'body' || name === 'head') continue;
      let k = stack.length - 1;
      while (k > 0 && stack[k]!.tag.toLowerCase() !== name) k--;
      if (k === 0) {
        errors.push(`stray closing tag </${name}>`);
        continue;
      }
      if (k !== stack.length - 1) {
        const unclosed = stack.slice(k + 1).map((e) => `<${e.tag}>`);
        errors.push(`</${name}> closes unclosed ${unclosed.join(', ')}`);
      }
      for (let j = stack.length - 1; j >= k; j--) {
        if (stack[j]!.tag.toLowerCase() === 'svg') inSvg = Math.max(0, inSvg - 1);
      }
      stack.length = k;
      continue;
    }
    const open = /^<([a-zA-Z][\w:-]*)/.exec(input.slice(i, i + 200));
    if (!open) {
      pushText('<');
      i += 1;
      continue;
    }
    i += open[0].length;
    const rawName = open[1]!;
    const lower = rawName.toLowerCase();
    const attrs = new Map<string, string>();
    let selfClosing = false;
    // attributes
    for (;;) {
      while (i < n && /\s/.test(input[i]!)) i++;
      if (i >= n) break;
      if (input[i] === '>') {
        i++;
        break;
      }
      if (input[i] === '/' && input[i + 1] === '>') {
        selfClosing = true;
        i += 2;
        break;
      }
      if (input[i] === '/') {
        i++;
        continue;
      }
      const am = /^[^\s"'>/=]+/.exec(input.slice(i, i + 500));
      if (!am) {
        i++;
        continue;
      }
      let aname = am[0];
      i += aname.length;
      while (i < n && /\s/.test(input[i]!)) i++;
      let value = '';
      if (input[i] === '=') {
        i++;
        while (i < n && /\s/.test(input[i]!)) i++;
        const q = input[i];
        if (q === '"' || q === "'") {
          const end = input.indexOf(q, i + 1);
          const stop = end === -1 ? n : end;
          value = decodeEntities(input.slice(i + 1, stop));
          i = stop + 1;
        } else {
          const vm = /^[^\s>]+/.exec(input.slice(i, i + 4000));
          value = vm ? decodeEntities(vm[0]) : '';
          i += vm ? vm[0].length : 0;
          if (value.endsWith('/') && input[i] === '>') {
            // `<br class=x/>`: treat the slash as self-closing.
            value = value.slice(0, -1);
          }
        }
      }
      const al = aname.toLowerCase();
      aname = inSvg || lower === 'svg' ? (SVG_ATTR_CAMEL.get(al) ?? al) : al;
      if (!attrs.has(aname)) attrs.set(aname, value);
    }
    if (lower === 'html' || lower === 'body' || lower === 'head') continue;
    const tag = inSvg || lower === 'svg' ? (SVG_CAMEL.get(lower) ?? lower) : lower;
    const el: MElement = { type: 'element', tag, attrs, children: [] };
    top().children.push(el);
    if (selfClosing || VOID_TAGS.has(lower)) continue;
    if (RAW_TEXT_TAGS.has(lower)) {
      const close = new RegExp(`</${lower}\\s*>`, 'i');
      const rest = input.slice(i);
      const m = close.exec(rest);
      const body = m ? rest.slice(0, m.index) : rest;
      if (body) el.children.push({ type: 'text', text: body });
      i += m ? m.index + m[0].length : rest.length;
      continue;
    }
    if (lower === 'svg') inSvg++;
    stack.push(el);
  }
  if (stack.length > 1) {
    errors.push(
      `unclosed ${stack
        .slice(1)
        .map((e) => `<${e.tag}>`)
        .join(', ')}`,
    );
  }
  return { nodes: root.children, errors };
}

export interface SerializeOptions {
  /** Attributes to drop when serializing. */
  omitAttrs?: ReadonlySet<string>;
}

export function serializeNodes(nodes: readonly MNode[], opts: SerializeOptions = {}): string {
  let out = '';
  for (const node of nodes) out += serializeNode(node, opts);
  return out;
}

export function serializeNode(node: MNode, opts: SerializeOptions = {}): string {
  if (node.type === 'text') return escapeText(node.text);
  let attrs = '';
  for (const [k, v] of node.attrs) {
    if (opts.omitAttrs?.has(k)) continue;
    attrs +=
      v === '' && !k.startsWith('data-') && k !== 'style' ? ` ${k}` : ` ${k}="${escapeAttr(v)}"`;
  }
  const lower = node.tag.toLowerCase();
  if (VOID_TAGS.has(lower)) return `<${node.tag}${attrs}>`;
  if (node.children.length === 0 && isSvgLeaf(node.tag)) return `<${node.tag}${attrs}/>`;
  if (RAW_TEXT_TAGS.has(lower)) {
    const body = node.children.map((c) => (c.type === 'text' ? c.text : '')).join('');
    return `<${node.tag}${attrs}>${body}</${node.tag}>`;
  }
  return `<${node.tag}${attrs}>${serializeNodes(node.children, opts)}</${node.tag}>`;
}

const SVG_LEAVES = new Set([
  'path',
  'circle',
  'ellipse',
  'rect',
  'line',
  'polyline',
  'polygon',
  'stop',
  'use',
  'image',
]);

function isSvgLeaf(tag: string): boolean {
  return SVG_LEAVES.has(tag.toLowerCase());
}

/** Element children only. */
export function elementChildren(el: MElement): MElement[] {
  return el.children.filter((c): c is MElement => c.type === 'element');
}

export function isElement(n: MNode | undefined): n is MElement {
  return !!n && n.type === 'element';
}

/** Concatenated text of a subtree. */
export function textContent(node: MNode): string {
  if (node.type === 'text') return node.text;
  return node.children.map(textContent).join('');
}

/** Depth-first walk over elements; `visit` returns false to skip the subtree. */
export function walkElements(
  nodes: readonly MNode[],
  visit: (el: MElement, parent: MElement | null) => boolean | void,
  parent: MElement | null = null,
): void {
  for (const n of nodes) {
    if (n.type !== 'element') continue;
    if (visit(n, parent) === false) continue;
    walkElements(n.children, visit, n);
  }
}

export function cloneNode<T extends MNode>(node: T): T {
  if (node.type === 'text') return { ...node };
  return {
    type: 'element',
    tag: node.tag,
    attrs: new Map(node.attrs),
    children: node.children.map(cloneNode),
  } as T;
}
