/**
 * The size of each layer's own code export, read off ONE build of the whole
 * page (MCP `get_html` outline past `maxChars`). A layer's own export is its
 * markup at the top level (re-indented), the CSS rules its subtree uses, the
 * design-block vars and typography classes those use, and the repeated
 * icons it draws: each is summed per subtree, counted once (an icon drawn
 * twice or more is defined once; drawn once, its own export has it in place).
 *
 * The formatter's output is modelled, not run (formatting is most of the
 * cost of a build): one line per element (two with element children; a
 * text leaf past the print width three), indented two spaces per level from
 * the layer, an opening tag past oxfmt's 100 columns written one attribute
 * per line, a CSS comma list past them one item per line. Real / estimate
 * is 0.83–1.11 on five real pages in every mode; callers that promise a
 * size measure the ones that matter (see apps/mcp outline.ts).
 */
import { type HElement, type HNode, parseFragment, splitTopLevel } from './utils/html-tree';
import { cssVarKey } from './tokens';
import type { IconSize } from './code-export';

export interface PartSizeInput {
  /** The classed markup with `data-id`s, before they are stripped. */
  html: string;
  format: 'html' | 'jsx';
  /** The unformatted class rules (`.c { a: b; c: d; }`, one per line); '' for Tailwind. */
  css: string;
  /** The CSS reset the CSS output starts with ('' for Tailwind). */
  preamble: string;
  /** Typography classes → their declarations. */
  typographyClasses: Map<string, string>;
  /** Design-block vars → value; `mixed` ones carry a comment. */
  vars: Map<string, string>;
  mixed: Set<string>;
  /** Repeated icons: definition name (symbol id / component) → its sizes. */
  iconDefs: Map<string, IconSize>;
}

const VAR_NAME_RE = /var\(--((?:[\w-]|\\.)+)/g;
/** One `:root` line of the code's design block (`rootVarsCss`). */
export function rootVarLine(name: string, value: string | undefined, mixed: boolean): string {
  if (value === undefined)
    return `  /* --${name}: a design token the page holds no value for (get_page_tokens) */`;
  return mixed
    ? `  --${name}: ${value}; /* the value most layers store; the others keep theirs (get_page_tokens has the token's) */`
    : `  --${name}: ${value};`;
}
/** oxfmt's print width (its default; the export passes no options). */
const WRAP_COLUMNS = 100;
/** The data-* attributes the export keeps (`stripDataAttrs`). */
const KEPT_DATA_ATTRS = new Set([
  'data-component',
  'data-variant',
  'data-main',
  // component references
  'data-define',
  'data-use',
  'data-text',
  'data-show',
  'data-slot',
  'data-style-prop',
  'data-p',
]);
/** What the code keeps for the developer: which component a copy is, and the component references. */
export const isKeptDataAttr = (k: string) => KEPT_DATA_ATTRS.has(k) || k.startsWith('data-p-');

interface Agg {
  /** Characters of the markup, data-* attributes left out, no layout. */
  raw: number;
  /** Lines and the sum of their depths (absolute): the indentation. */
  lines: number;
  lineDepths: number;
  /** Attribute lines of wrapped opening tags and the sum of their depths. */
  wraps: number;
  wrapDepths: number;
  classes: Set<string>;
  typos: Set<string>;
  vars: Set<string>;
  /** Icon definition → how many times the subtree draws it. */
  icons: Map<string, number>;
  /** Component definitions (`data-define`) the subtree uses: each is in its answer once. */
  defs: Set<string>;
}

function ruleSize(selector: string, decls: string): { len: number; vars: string[] } {
  const parts = splitTopLevel(decls.replace(/;\s*$/, ''), ';')
    .map((d) => d.trim())
    .filter(Boolean);
  let len = `${selector} {\n}\n`.length;
  for (const d of parts) {
    len += `  ${d};\n`.length;
    // too long: a comma list (gradient stops, shadows) is one item per line
    const commas = d.split(',').length - 1;
    if (commas && `  ${d};`.length > WRAP_COLUMNS) len += (commas + 1) * 5 + 3 - commas;
  }
  return { len, vars: [...decls.matchAll(VAR_NAME_RE)].map((m) => cssVarKey(m[1]!)) };
}

function union<T>(into: Set<T>, from: Set<T>): Set<T> {
  if (from.size > into.size) [into, from] = [from, into];
  for (const x of from) into.add(x);
  return into;
}

function addCounts(into: Map<string, number>, from: Map<string, number>): Map<string, number> {
  if (from.size > into.size) [into, from] = [from, into];
  for (const [k, n] of from) into.set(k, (into.get(k) ?? 0) + n);
  return into;
}

/** Layer id → characters of its own code export (code, css, design block, icons). */
export function partSizes(input: PartSizeInput): Record<string, number> {
  const out: Record<string, number> = {};
  const nodes = parseFragment(input.html);
  if (!nodes) return out;
  const classAttr = input.format === 'jsx' ? 'className' : 'class';

  const rules = new Map<string, { len: number; vars: string[] }>();
  for (const line of input.css.split('\n')) {
    const m = /^\.(\S+) \{ (.*) \}$/.exec(line.trim());
    if (m) rules.set(m[1]!, ruleSize(`.${m[1]}`, m[2]!));
  }
  const typos = new Map<string, { len: number; vars: string[] }>();
  for (const [cls, decls] of input.typographyClasses) typos.set(cls, ruleSize(`.${cls}`, decls));
  const varLine = (name: string) => {
    const v = input.vars.get(name);
    return rootVarLine(name, v, input.mixed.has(name)).length + 1;
  };

  const walk = (el: HElement, depth: number): Agg => {
    let open = `<${el.name}`.length + (el.selfClosing ? 3 : 1);
    let attrCount = 0;
    const own: Agg = {
      raw: 0,
      lines: 0,
      lineDepths: 0,
      wraps: 0,
      wrapDepths: 0,
      classes: new Set(),
      typos: new Set(),
      vars: new Set(),
      icons: new Map(),
      defs: new Set(),
    };
    const use = el.attrs.get('data-use');
    if (use) {
      const key = `${use}|${el.attrs.get('data-variant') ?? ''}`;
      const d = defs.get(key);
      if (d) {
        own.defs.add(key);
        for (const x of d.defs) own.defs.add(x);
        for (const x of d.classes) own.classes.add(x);
        for (const x of d.typos) own.typos.add(x);
        for (const x of d.vars) own.vars.add(x);
        // a definition's icons are in the answer once
        for (const [i] of d.icons) own.icons.set(i, 2);
      }
    }
    for (const [k, v] of el.attrs) {
      if (k.startsWith('data-') && !isKeptDataAttr(k)) continue;
      attrCount++;
      open += ` ${k}`.length + (v === '' ? 0 : `="${v}"`.length);
      for (const m of v.matchAll(VAR_NAME_RE)) own.vars.add(cssVarKey(m[1]!));
      if (k === classAttr)
        for (const c of v.split(/\s+/)) {
          if (!c) continue;
          const t = typos.get(c);
          if (t) {
            own.typos.add(c);
            for (const x of t.vars) own.vars.add(x);
          } else if (rules.has(c)) {
            own.classes.add(c);
            for (const x of rules.get(c)!.vars) own.vars.add(x);
          }
        }
      if (k === 'href' && el.name === 'use' && input.iconDefs.has(v.replace(/^#/, '')))
        own.icons.set(v.replace(/^#/, ''), 1);
    }
    if (input.iconDefs.has(el.name)) own.icons.set(el.name, 1);
    let agg = own;
    let elementKids = false;
    let text = 0;
    const close = el.selfClosing ? 0 : `</${el.name}>`.length;
    agg.raw = open + close;
    for (const c of el.children) {
      if (c.type === 'text') {
        text += c.raw.trim().length;
        agg.raw += c.raw.trim().length;
        continue;
      }
      elementKids = true;
      const k = walk(c, depth + 1);
      agg.raw += k.raw;
      agg.lines += k.lines;
      agg.lineDepths += k.lineDepths;
      agg.wraps += k.wraps;
      agg.wrapDepths += k.wrapDepths;
      agg.classes = union(agg.classes, k.classes);
      agg.typos = union(agg.typos, k.typos);
      agg.vars = union(agg.vars, k.vars);
      agg.icons = addCounts(agg.icons, k.icons);
      agg.defs = union(agg.defs, k.defs);
    }
    // a text leaf too long for one line: open tag, text (one level in), close tag
    const textApart = !elementKids && text > 0 && 2 * depth + open + text + close > WRAP_COLUMNS;
    const lines = elementKids ? 2 : textApart ? 3 : 1;
    agg.lines += lines;
    agg.lineDepths += lines * depth + (textApart ? 1 : 0);
    if (attrCount > 0 && 2 * depth + open > WRAP_COLUMNS) {
      agg.wraps += attrCount + 1;
      agg.wrapDepths += (attrCount + 1) * (depth + 1);
    }
    const id = el.attrs.get('data-id');
    // a definition's layers are not layers of the page's code
    if (id && !inDef) out[id] = total(agg, depth);
    return agg;
  };

  const total = (a: Agg, depth: number): number => {
    // one newline per line, indentation relative to the layer
    const code =
      a.raw +
      a.lines +
      2 * (a.lineDepths - depth * a.lines) +
      a.wraps +
      2 * (a.wrapDepths - depth * a.wraps);
    let css = 0;
    if (input.preamble && a.classes.size) {
      css = input.preamble.length + 1;
      for (const c of a.classes) css += rules.get(c)!.len;
    }
    let design = 0;
    if (a.vars.size) {
      design += ':root {\n}\n'.length;
      for (const v of a.vars) design += varLine(v);
    }
    for (const t of a.typos) design += typos.get(t)!.len;
    let icons = 0;
    // drawn twice or more: defined once; drawn once: in place (its own
    // export does not repeat it)
    for (const [i, n] of a.icons) {
      const s = input.iconDefs.get(i)!;
      icons += n > 1 ? s.def : s.inline;
    }
    let components = 0;
    for (const d of a.defs) components += defs.get(d)!.code;
    return code + css + design + icons + components;
  };

  // the component definitions first (innermost first: a definition may use an earlier one)
  const defs = new Map<string, Agg & { code: number }>();
  let inDef = false;
  for (const n of nodes as HNode[]) {
    if (n.type !== 'element' || n.name !== 'template' || !n.attrs.has('data-define')) continue;
    inDef = true;
    const a = walk(n, 0);
    inDef = false;
    const code = a.raw + a.lines + 2 * a.lineDepths + a.wraps + 2 * a.wrapDepths;
    defs.set(`${n.attrs.get('data-define')}|${n.attrs.get('data-variant') ?? ''}`, { ...a, code });
  }
  for (const n of nodes as HNode[])
    if (n.type === 'element' && !(n.name === 'template' && n.attrs.has('data-define'))) walk(n, 0);
  return out;
}
