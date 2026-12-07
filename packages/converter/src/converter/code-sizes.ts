/**
 * The size of each layer's own code export, read off ONE build of the whole
 * page (MCP `get_html` outline past `maxChars`). A layer's own export is its
 * markup at the top level (re-indented), the CSS rules its subtree uses, the
 * design-block vars and typography classes those use, and the definitions
 * of the repeated icons it draws: each is summed per subtree, counted once.
 *
 * The formatter's output is modelled, not run (formatting is most of the
 * cost of a build): one line per element (two with element children),
 * indented two spaces per level from the layer, and an opening tag past 80
 * columns written one attribute per line. Within a few percent of the
 * layer's own build; callers that promise a size measure the ones that
 * matter (see apps/mcp outline.ts).
 */
import { type HElement, type HNode, parseFragment, splitTopLevel } from './utils/html-tree';
import { cssVarKey } from './tokens';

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
  /** Repeated icons: definition name (symbol id / component) → its characters. */
  iconDefs: Map<string, number>;
}

const VAR_NAME_RE = /var\(--((?:[\w-]|\\.)+)/g;
const MIXED_NOTE =
  " /* the value most layers store; the others keep theirs (get_page_tokens has the token's) */";
const UNKNOWN_NOTE = ': a design token the page holds no value for (get_page_tokens) */';
const WRAP_COLUMNS = 80;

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
  icons: Set<string>;
}

function ruleSize(selector: string, decls: string): { len: number; vars: string[] } {
  const parts = splitTopLevel(decls.replace(/;\s*$/, ''), ';')
    .map((d) => d.trim())
    .filter(Boolean);
  let len = `${selector} {\n}\n`.length;
  for (const d of parts) len += `  ${d};\n`.length;
  return { len, vars: [...decls.matchAll(VAR_NAME_RE)].map((m) => cssVarKey(m[1]!)) };
}

function union<T>(into: Set<T>, from: Set<T>): Set<T> {
  if (from.size > into.size) [into, from] = [from, into];
  for (const x of from) into.add(x);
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
    if (v === undefined) return `  /* --${name}${UNKNOWN_NOTE}\n`.length;
    return `  --${name}: ${v};${input.mixed.has(name) ? MIXED_NOTE : ''}\n`.length;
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
      icons: new Set(),
    };
    for (const [k, v] of el.attrs) {
      if (k.startsWith('data-') && k !== 'data-component' && k !== 'data-variant') continue;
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
        own.icons.add(v.replace(/^#/, ''));
    }
    if (input.iconDefs.has(el.name)) own.icons.add(el.name);
    let agg = own;
    let elementKids = false;
    agg.raw = open + (el.selfClosing ? 0 : `</${el.name}>`.length);
    for (const c of el.children) {
      if (c.type === 'text') {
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
      agg.icons = union(agg.icons, k.icons);
    }
    const lines = elementKids ? 2 : 1;
    agg.lines += lines;
    agg.lineDepths += lines * depth;
    if (attrCount > 1 && 2 * depth + open > WRAP_COLUMNS) {
      agg.wraps += attrCount + 1;
      agg.wrapDepths += (attrCount + 1) * (depth + 1);
    }
    const id = el.attrs.get('data-id');
    if (id) out[id] = total(agg, depth);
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
    for (const i of a.icons) icons += input.iconDefs.get(i)!;
    return code + css + design + icons;
  };

  for (const n of nodes as HNode[]) if (n.type === 'element') walk(n, 0);
  return out;
}
