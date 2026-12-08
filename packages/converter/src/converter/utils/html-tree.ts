/**
 * A minimal tree over the converter's own HTML (what `tag()` writes:
 * double-quoted, escaped attribute values, escaped text), for the code
 * export's structural passes. Not a general HTML parser: `parseFragment`
 * returns `null` on anything it cannot balance (raw SVG with comments,
 * CDATA, `<style>`), and callers then leave the HTML untouched.
 */
import { escapeHtml } from './html';

export interface HElement {
  type: 'element';
  name: string;
  attrs: Map<string, string>;
  children: HNode[];
  /** Written `<name … />` in the source (no children). */
  selfClosing: boolean;
  parent: HElement | null;
}

export interface HText {
  type: 'text';
  /** Raw (still escaped) text. */
  raw: string;
}

export type HNode = HElement | HText;

const TAG_RE = /<(\/)?([a-zA-Z][\w:-]*)((?:\s+[^\s=/>]+(?:="[^"]*")?)*)\s*(\/)?>/g;
const ATTR_RE = /([^\s=/>]+)(?:="([^"]*)")?/g;
const VOID = new Set(['img', 'br', 'hr', 'input', 'meta', 'link', 'source', 'wbr']);

/** The entities `escapeHtml` writes (and `&#39;`), decoded; `&amp;` last. */
export function decodeEntities(v: string): string {
  return v
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

export function parseFragment(html: string): HNode[] | null {
  if (/<!--|<!\[CDATA\[|<style|<script/i.test(html)) return null;
  const root: HElement = {
    type: 'element',
    name: '#root',
    attrs: new Map(),
    children: [],
    selfClosing: false,
    parent: null,
  };
  let cur = root;
  let last = 0;
  TAG_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TAG_RE.exec(html)) !== null) {
    const text = html.slice(last, m.index);
    if (text.includes('<')) return null;
    if (text) cur.children.push({ type: 'text', raw: text });
    last = TAG_RE.lastIndex;
    const [, close, name, attrText, self] = m;
    if (close) {
      if (cur.name !== name || cur === root) return null;
      cur = cur.parent!;
      continue;
    }
    const attrs = new Map<string, string>();
    ATTR_RE.lastIndex = 0;
    let a: RegExpExecArray | null;
    while ((a = ATTR_RE.exec(attrText ?? '')) !== null)
      attrs.set(a[1]!, decodeEntities(a[2] ?? ''));
    const el: HElement = {
      type: 'element',
      name: name!,
      attrs,
      children: [],
      selfClosing: !!self || VOID.has(name!.toLowerCase()),
      parent: cur,
    };
    cur.children.push(el);
    if (!el.selfClosing) cur = el;
  }
  const tail = html.slice(last);
  if (tail.includes('<') || cur !== root) return null;
  if (tail) root.children.push({ type: 'text', raw: tail });
  for (const c of root.children) if (c.type === 'element') c.parent = null;
  return root.children;
}

export function serializeNodes(nodes: readonly HNode[]): string {
  let out = '';
  for (const n of nodes) out += serializeNode(n);
  return out;
}

export function serializeNode(n: HNode): string {
  if (n.type === 'text') return n.raw;
  let attrs = '';
  for (const [k, v] of n.attrs) attrs += ` ${k}="${escapeHtml(v)}"`;
  if (n.selfClosing && n.children.length === 0) return `<${n.name}${attrs} />`;
  return `<${n.name}${attrs}>${serializeNodes(n.children)}</${n.name}>`;
}

export function insideSvg(el: HElement): boolean {
  for (let p = el.parent; p; p = p.parent) if (p.name === 'svg') return true;
  return false;
}

/** A 4-value box (`[top, right, bottom, left]`) at its shortest CSS spelling. */
export function compact4(p: string[]): string {
  let n = 4;
  if (p[1] === p[3]) n = 3;
  if (n === 3 && p[0] === p[2]) n = 2;
  if (n === 2 && p[0] === p[1]) n = 1;
  return p.slice(0, n).join(' ');
}

/** Depth-first, parents before children. */
export function* elements(nodes: readonly HNode[]): Generator<HElement> {
  for (const n of nodes) {
    if (n.type !== 'element') continue;
    yield n;
    yield* elements(n.children);
  }
}

/** Ordered declarations of a `style` value (`a: 1; b: 2`). */
export function parseStyle(style: string | undefined): [string, string][] {
  const out: [string, string][] = [];
  if (!style) return out;
  for (const part of splitTopLevel(style, ';')) {
    const i = part.indexOf(':');
    if (i < 0) continue;
    const prop = part.slice(0, i).trim().toLowerCase();
    const value = part.slice(i + 1).trim();
    if (prop && value) out.push([prop, value]);
  }
  return out;
}

export function formatStyle(decls: readonly [string, string][]): string {
  return decls.map(([p, v]) => `${p}: ${v};`).join(' ');
}

/** Split on `sep` outside parentheses and quotes (`var(--a, 1px) 2px` → 2 parts on ' '). */
export function splitTopLevel(value: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = '';
  let cur = '';
  for (const ch of value) {
    if (quote) {
      if (ch === quote) quote = '';
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && (sep === ' ' ? /\s/.test(ch) : ch === sep)) {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Style of an element as a mutable ordered map view. */
export class StyleMap {
  readonly decls: [string, string][];
  constructor(readonly el: HElement) {
    this.decls = parseStyle(el.attrs.get('style'));
  }
  get(prop: string): string | undefined {
    for (let i = this.decls.length - 1; i >= 0; i--)
      if (this.decls[i]![0] === prop) return this.decls[i]![1];
    return undefined;
  }
  has(prop: string): boolean {
    return this.get(prop) !== undefined;
  }
  set(prop: string, value: string): void {
    const i = this.decls.findIndex(([p]) => p === prop);
    if (i >= 0) {
      this.decls[i] = [prop, value];
      // later duplicates would win over the new value
      for (let j = this.decls.length - 1; j > i; j--)
        if (this.decls[j]![0] === prop) this.decls.splice(j, 1);
    } else this.decls.push([prop, value]);
  }
  delete(prop: string): void {
    for (let i = this.decls.length - 1; i >= 0; i--)
      if (this.decls[i]![0] === prop) this.decls.splice(i, 1);
  }
  /** Write back to the element (`style` removed when empty). */
  commit(): void {
    if (this.decls.length) this.el.attrs.set('style', formatStyle(this.decls));
    else this.el.attrs.delete('style');
  }
}
