/**
 * Component references (code export `components: 'reference'`): each
 * component the code draws twice or more is defined once and every copy
 * becomes a reference with props, instead of its full markup.
 *
 * Runs on the export tree with inline styles (after the design-system
 * passes, before classes / Tailwind), so the definitions and references
 * get classes like any other element. The definition is a template copy
 * (the main when it is in the build, else the copy with the most layers);
 * every other copy is matched to it layer by layer (by layer name and tag)
 * and what differs becomes a prop:
 *
 * - a text's content → a string prop (`data-text`), its default the value
 *   most copies have;
 * - a layer the copy does not draw (hidden) → a boolean (`data-show`);
 * - a layer's own declarations → a style prop (`data-style-prop`);
 * - a layer that does not match (another tag, other attributes, a swapped
 *   nested copy) → a slot (`data-slot`) the copy fills with its own markup;
 * - the root's own declarations (its place in the parent) → the
 *   reference's own class.
 *
 * The declarations every copy shares stay on the definition. A copy whose
 * root does not match stays inline. Each copy is the definition with its
 * own values: the expanded code draws exactly what the inline code draws.
 *
 * HTML (the form this module writes, and keeps):
 *   <template data-define="Card"> <div …> … <p data-text="title">Revenue</p> … </div> </template>
 *   <div data-use="Card" class="card-2" data-p-title="Visits"></div>
 * (a slot's value: `<template data-p="icon">…</template>` inside the reference)
 * `expandComponentRefs` expands it. JSX (`componentsToJsx`): a function
 * component per definition (`function Card({ className = "", title = "Revenue" })`),
 * `<Card className="card-2" title="Visits" />` per copy; a variant set is
 * one component dispatching on its variant properties.
 */
import type { Shape } from '../penpot.types';
import { pascal, RESERVED_COMPONENT_NAMES } from './code-export';
import { escapeHtml } from './utils/html';
import {
  elements,
  formatStyle,
  type HElement,
  type HNode,
  parseFragment,
  parseStyle,
  serializeNode,
} from './utils/html-tree';

type Objects = Record<string, Shape>;
type Decls = [string, string][];

export interface ComponentDef {
  /** The definition's name in the code (`data-define` / the JSX function). */
  name: string;
  /** `Prop=Value, …` of a variant. */
  variant?: string;
  componentId: string;
  /** Copies drawn as references. */
  uses: number;
  /** Ids of those copies (document order). */
  ids: string[];
  /** The definition is the main component (else a copy: the main is not in the code). */
  fromMain: boolean;
  /** Its props, in order. */
  props: string[];
}

export interface ComponentRefsResult {
  defs: ComponentDef[];
  /** A referenced copy's layer id → the definition layer drawn in its place. */
  aliases: Map<string, string>;
}

/**
 * A layer's declarations as the code will write them (`pruneDeclarations`,
 * set for a run): pruned with their whole context, before they are split
 * into shared and own (a split part has lost it: `row-gap` on a one-line
 * row is a no-op only next to its `flex-direction`).
 */
let prune: (decls: Decls, tag: string) => Decls = (d) => d;
const declsOf = (e: HElement): Decls => prune(parseStyle(e.attrs.get('style')), e.name);

/** Attributes that never make two layers different (the layer's identity, not its drawing). */
const IDENTITY = (k: string) =>
  k === 'style' ||
  k === 'data-id' ||
  k === 'data-name' ||
  k === 'data-type' ||
  k.startsWith('data-penpot');
/** What the definition / reference say instead (the component's name). */
const COMPONENT_MARKS = new Set(['data-component', 'data-variant', 'data-main']);

type Rec =
  | { kind: 'style'; site: HElement; decls: Decls }
  | { kind: 'text'; site: HElement; raw: string }
  | { kind: 'hidden'; site: HElement }
  | { kind: 'slot'; site: HElement; el: HElement }
  | { kind: 'alias'; from: string; to: string };

function insideSvg(el: HElement): boolean {
  for (let p = el.parent; p; p = p.parent) if (p.name === 'svg') return true;
  return false;
}

const nodeKey = (n: HNode): string =>
  n.type === 'text'
    ? '#text'
    : n.attrs.has('data-id')
      ? `id:${n.name}:${n.attrs.get('data-name') ?? ''}`
      : `el:${n.name}`;

/** Longest common subsequence of two key lists, as index pairs (null = unmatched). */
function align(a: string[], b: string[]): [number | null, number | null][] {
  if (a.length === b.length && a.every((k, i) => k === b[i])) return a.map((_, i) => [i, i]);
  const n = a.length;
  const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => Array.from({ length: m + 1 }, () => 0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: [number | null, number | null][] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) out.push([i++, j++]);
    else if (j >= m || (i < n && dp[i + 1]![j]! >= dp[i]![j + 1]!)) out.push([i++, null]);
    else out.push([null, j++]);
  }
  return out;
}

function sameAttrs(t: HElement, c: HElement, skip: (k: string) => boolean): boolean {
  for (const [k, v] of t.attrs) if (!skip(k) && c.attrs.get(k) !== v) return false;
  for (const k of c.attrs.keys()) if (!skip(k) && !t.attrs.has(k)) return false;
  return true;
}

/** A node's kind without its layer name (a swapped layer keeps its place, not its name). */
const tagKey = (n: HNode) =>
  n.type === 'text' ? '#text' : n.attrs.has('data-id') ? 'layer' : `el:${n.name}`;

function unifyChildren(t: HElement, c: HElement): Rec[] | null {
  const recs: Rec[] = [];
  // the same kinds in the same order: layer by layer (a swapped icon is
  // another layer name in the same place); else matched by name
  const pairs =
    t.children.length === c.children.length &&
    t.children.every((n, i) => tagKey(n) === tagKey(c.children[i]!))
      ? t.children.map((_, i) => [i, i] as [number, number])
      : align(t.children.map(nodeKey), c.children.map(nodeKey));
  for (const [i, j] of pairs) {
    if (i === null) return null; // the copy draws a layer the template does not
    const tn = t.children[i]!;
    if (j === null) {
      if (tn.type === 'element' && tn.attrs.has('data-id')) {
        recs.push({ kind: 'hidden', site: tn });
        continue;
      }
      return null;
    }
    const cn = c.children[j]!;
    if (tn.type === 'text' || cn.type === 'text') {
      if (tn.type !== 'text' || cn.type !== 'text') return null;
      if (t.children.length === 1 && c.children.length === 1)
        recs.push({ kind: 'text', site: t, raw: cn.raw });
      else if (tn.raw !== cn.raw) return null;
      continue;
    }
    // Penpot keeps a layer a copy hides (`hidden`: drawn `display: none`):
    // the copy does not draw it, whatever else it changed
    if (tn.attrs.has('data-id') && hiddenEl(cn) && !hiddenEl(tn)) {
      recs.push({ kind: 'hidden', site: tn });
      continue;
    }
    const sub = unify(tn, cn);
    if (sub) recs.push(...sub);
    else if (tn.attrs.has('data-id')) recs.push({ kind: 'slot', site: tn, el: cn });
    else return null;
  }
  return recs;
}

/** A reference, without its layer id (two uses of one definition with the same props). */
const refText = (e: HElement) =>
  serializeNode({
    ...e,
    attrs: new Map([...e.attrs].filter(([k]) => k !== 'data-id' && k !== 'data-name')),
  });

function unify(t: HElement, c: HElement): Rec[] | null {
  // a nested reference is one piece: the same use, or a slot
  if (t.attrs.has('data-use') || c.attrs.has('data-use')) {
    if (refText(t) !== refText(c)) return null;
    const tid = t.attrs.get('data-id');
    const cid = c.attrs.get('data-id');
    return tid && cid && tid !== cid ? [{ kind: 'alias', from: cid, to: tid }] : [];
  }
  if (t.name !== c.name || !sameAttrs(t, c, IDENTITY)) return null;
  const kids = unifyChildren(t, c);
  if (!kids) return null;
  const recs: Rec[] = [{ kind: 'style', site: t, decls: declsOf(c) }];
  const tid = t.attrs.get('data-id');
  const cid = c.attrs.get('data-id');
  if (tid && cid && tid !== cid) recs.push({ kind: 'alias', from: cid, to: tid });
  return recs.concat(kids);
}

/** The root: its own attributes may differ (they go on each reference). */
function unifyRoot(t: HElement, c: HElement): Rec[] | null {
  if (t.name !== c.name) return null;
  const kids = unifyChildren(t, c);
  if (!kids) return null;
  const recs: Rec[] = [{ kind: 'style', site: t, decls: declsOf(c) }];
  const tid = t.attrs.get('data-id');
  const cid = c.attrs.get('data-id');
  if (tid && cid && tid !== cid) recs.push({ kind: 'alias', from: cid, to: tid });
  return recs.concat(kids);
}

/** `padding` and `padding-left`, `inset` and `top`…: one cannot be split from the other. */
function overlaps(a: string, b: string): boolean {
  const box = new Set(['top', 'right', 'bottom', 'left']);
  if ((a === 'inset' && box.has(b)) || (b === 'inset' && box.has(a))) return true;
  return a.startsWith(`${b}-`) || b.startsWith(`${a}-`);
}

const decodeText = (raw: string) =>
  raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');

export const camel = (name: string) => {
  const p = pascal(name);
  return p[0]!.toLowerCase() + p.slice(1);
};
export const kebab = (prop: string) => prop.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
/** `eyebrow-style` (an HTML mark) → `eyebrowStyle` (the JSX prop): `kebab` undone. */
export const unkebab = (mark: string) =>
  mark.replace(/-([a-z0-9])/g, (_m, c: string) => c.toUpperCase());

/** Props a definition never takes: React's own and what references pass. */
const RESERVED_PROPS = new Set(['className', 'children', 'key', 'ref', 'style', 'props']);
/** Words a JS binding cannot be (ES reserved, strict mode, `arguments` / `eval`). */
const JS_RESERVED = new Set(
  (
    'break case catch class const continue debugger default delete do else enum export extends ' +
    'false finally for function if import in instanceof new null return super switch this throw ' +
    'true try typeof var void while with yield let static implements interface package private ' +
    'protected public await arguments eval undefined'
  ).split(' '),
);
/** A prop name JS and React accept: a reserved one takes the kind's suffix (`newText`, `defaultValue`). */
export const safeProp = (name: string, suffix: string) =>
  JS_RESERVED.has(name) || RESERVED_PROPS.has(name) ? `${name}${suffix}` : name;
/** A variant property as a prop of its set's component (`State` → `state`, `Default` → `defaultValue`). */
export const variantProp = (property: string) => safeProp(camel(property.trim()), 'Value');
/** `State=Active, Size=Big` → [[`state`, `Active`], [`size`, `Big`]]. */
export const variantProps = (variant: string): [string, string][] =>
  variant
    .split(',')
    .map((p) => p.split('='))
    .map(([k, v]) => [variantProp(k ?? ''), (v ?? '').trim()]);
const hiddenEl = (e: HElement) =>
  parseStyle(e.attrs.get('style')).some(([p, v]) => p === 'display' && v === 'none');

function countElements(el: HElement): number {
  let n = 0;
  for (const _ of elements([el])) n++;
  return n;
}

function el(name: string, attrs: [string, string][], children: HNode[] = []): HElement {
  const e: HElement = {
    type: 'element',
    name,
    attrs: new Map(attrs),
    children,
    selfClosing: false,
    parent: null,
  };
  for (const c of children) if (c.type === 'element') c.parent = e;
  return e;
}

function replace(nodes: HNode[], old: HElement, neu: HElement): void {
  const list = old.parent ? old.parent.children : nodes;
  const i = list.indexOf(old);
  if (i < 0) return;
  list[i] = neu;
  neu.parent = old.parent;
}

/** The nearest layer name at or above `e`. */
function layerName(e: HElement): string {
  return layerPath(e, e)[0] ?? 'part';
}

/** The layer names from `e` up to `root` (included), nearest first. */
function layerPath(e: HElement, root: HElement): string[] {
  const out: string[] = [];
  for (let p: HElement | null = e; p; p = p.parent) {
    const n = p.attrs.get('data-name');
    if (n) out.push(n);
    if (p === root) break;
  }
  return out;
}

/** The component name of a copy / main (its layer's when the library is not loaded). */
const labelOf = (e: HElement, objects: Objects) =>
  e.attrs.get('data-component') ??
  e.attrs.get('data-main') ??
  objects[e.attrs.get('data-id') ?? '']?.name ??
  'Component';

/**
 * Define each component drawn twice or more once and turn its copies into
 * references (see the module comment). `nodes` is changed in place: the
 * definitions are put first, innermost components first.
 */
export function referenceComponents(
  nodes: HNode[],
  objects: Objects,
  opts: {
    taken?: Iterable<string>;
    styling?: 'css' | 'tailwind';
    /** How the code prunes a layer's declarations (shape-code `pruneDeclarations`). */
    prune?: (decls: Decls, tag: string) => Decls;
  } = {},
): ComponentRefsResult {
  prune = opts.prune ?? ((d) => d);
  const result: ComponentRefsResult = { defs: [], aliases: new Map() };
  const styling = opts.styling ?? 'css';
  // CSS: elements with the same declarations share one rule
  const shared = new Map<string, number>();
  for (const e of elements(nodes)) {
    const st = e.attrs.get('style');
    if (st) shared.set(st, (shared.get(st) ?? 0) + 1);
  }
  const styleCost = (st: string, unique = false) =>
    styling === 'css'
      ? 16 + Math.round(st.length / (unique ? 1 : (shared.get(st) ?? 1)))
      : st.length;
  const groups = new Map<string, HElement[]>();
  const instances = new Set<HElement>();
  for (const e of elements(nodes)) {
    const id = e.attrs.get('data-id');
    const shape = id ? objects[id] : undefined;
    if (!shape?.componentId || insideSvg(e)) continue;
    instances.add(e);
    const list = groups.get(shape.componentId);
    if (list) list.push(e);
    else groups.set(shape.componentId, [e]);
  }
  const done = new Set<HElement>();
  const usedNames = new Set<string>([...RESERVED_COMPONENT_NAMES, ...(opts.taken ?? [])]);
  // a variant set's properties are props of its component: no other prop takes their names
  const setProps = new Map<string, Set<string>>();
  for (const e of instances) {
    const variant = e.attrs.get('data-variant');
    if (!variant) continue;
    const label = labelOf(e, objects);
    const set = setProps.get(label) ?? new Set<string>();
    for (const [k] of variantProps(variant)) set.add(k);
    setProps.set(label, set);
  }
  const nameOf = new Map<string, string>(); // component name (+ variant set) → code name
  const defs: HElement[] = [];
  const pending = new Set(groups.keys());
  const unfinished = (e: HElement) => {
    for (const d of elements(e.children)) if (instances.has(d) && !done.has(d)) return true;
    return false;
  };
  while (pending.size) {
    const ready = [...pending].filter((g) => groups.get(g)!.every((e) => !unfinished(e)));
    if (!ready.length) break;
    for (const g of ready) {
      pending.delete(g);
      const def = defineGroup(g, groups.get(g)!);
      if (def) defs.push(def);
      for (const e of groups.get(g)!) done.add(e);
    }
  }
  nodes.unshift(...defs);
  return result;

  function defineGroup(componentId: string, insts: HElement[]): HElement | null {
    if (insts.length < 2) return null;
    const shapeOf = (e: HElement) => objects[e.attrs.get('data-id')!]!;
    const main = insts.find((e) => (shapeOf(e) as { mainInstance?: boolean }).mainInstance);
    // the main, else the most common shape among the copies (the one most
    // copies match with the fewest props), the larger on a tie
    const shapeKey = (e: HElement) => [...elements([e])].map(nodeKey).join(',');
    // (of those, the one hiding the fewest layers: a hidden layer of the
    // definition cannot be shown by a prop)
    const hiddenCount = (e: HElement) => [...elements([e])].filter(hiddenEl).length;
    const freq = new Map<string, { n: number; first: HElement }>();
    for (const e of insts) {
      const k = shapeKey(e);
      const f = freq.get(k);
      if (!f) freq.set(k, { n: 1, first: e });
      else {
        f.n++;
        if (hiddenCount(e) < hiddenCount(f.first)) f.first = e;
      }
    }
    const tpl =
      main ??
      [...freq.values()].sort(
        (a, b) => b.n - a.n || countElements(b.first) - countElements(a.first),
      )[0]!.first;
    const matched = new Map<HElement, Rec[]>();
    for (const e of insts) {
      const r = unifyRoot(tpl, e);
      if (r) matched.set(e, r);
    }
    if (matched.size < 2) return null;
    const S = [...matched.keys()];

    // per site, per copy
    const styles = new Map<HElement, Map<HElement, Decls>>();
    const texts = new Map<HElement, Map<HElement, string>>();
    const hidden = new Map<HElement, Set<HElement>>();
    const slots = new Map<HElement, Map<HElement, HElement>>();
    const order: HElement[] = []; // sites in document order (first seen)
    const at = <V>(m: Map<HElement, Map<HElement, V>>, site: HElement) => {
      let v = m.get(site);
      if (!v) {
        m.set(site, (v = new Map()));
        if (!order.includes(site)) order.push(site);
      }
      return v;
    };
    for (const [inst, recs] of matched)
      for (const r of recs) {
        if (r.kind === 'style') at(styles, r.site).set(inst, r.decls);
        else if (r.kind === 'text') at(texts, r.site).set(inst, r.raw);
        else if (r.kind === 'slot') at(slots, r.site).set(inst, r.el);
        else if (r.kind === 'hidden') {
          if (!hidden.has(r.site)) {
            hidden.set(r.site, new Set());
            if (!order.includes(r.site)) order.push(r.site);
          }
          hidden.get(r.site)!.add(inst);
        }
      }

    // declarations every copy shares stay on the definition
    const common = new Map<HElement, Decls>();
    const extras = new Map<HElement, Map<HElement, Decls>>();
    for (const [site, byInst] of styles) {
      const lists = [...byInst.values()];
      const key = (d: [string, string]) => `${d[0]}:${d[1]}`;
      const shared = new Set(lists[0]!.map(key));
      for (const l of lists.slice(1)) {
        const ks = new Set(l.map(key));
        for (const k of shared) if (!ks.has(k)) shared.delete(k);
      }
      let keep = (lists.find((l) => l.length) ?? []).filter((d) => shared.has(key(d)));
      // an own declaration must not fight a shared one of its family
      for (;;) {
        const own = new Set(
          lists.flatMap((l) => l.filter((d) => !shared.has(key(d))).map((d) => d[0])),
        );
        const clash = keep.find((d) => [...own].some((p) => overlaps(p, d[0])));
        if (!clash) break;
        shared.delete(key(clash));
        keep = keep.filter((d) => d !== clash);
      }
      common.set(site, keep);
      const ex = new Map<HElement, Decls>();
      for (const [inst, l] of byInst)
        ex.set(
          inst,
          l.filter((d) => !shared.has(key(d))),
        );
      extras.set(site, ex);
    }
    // the root's own attributes that differ go on each reference
    const rootAttrs = new Set<string>();
    for (const inst of S)
      for (const k of new Set([...tpl.attrs.keys(), ...inst.attrs.keys()]))
        if (!IDENTITY(k) && !COMPONENT_MARKS.has(k) && tpl.attrs.get(k) !== inst.attrs.get(k))
          rootAttrs.add(k);

    // props, named after their layer; a name taken is qualified by the
    // layers above it (`cardTitle`), then numbered
    const props = new Set<string>(setProps.get(labelOf(tpl, objects)) ?? []);
    const propName = (site: HElement, kind: 'text' | 'show' | 'style' | 'slot') => {
      const path = layerPath(site, tpl);
      if (!path.length) path.push('part');
      const named = (words: string[]) => {
        const w = words.join(' ');
        if (kind === 'show') return `show${pascal(w)}`;
        if (kind === 'style') return `${camel(w)}Style`;
        return safeProp(camel(w), kind === 'text' ? 'Text' : 'Slot');
      };
      let n = named(path.slice(0, 1));
      for (let k = 2; props.has(n) && k <= path.length; k++) n = named(path.slice(0, k).reverse());
      const base = n;
      for (let i = 2; props.has(n); i++) n = `${base}${i}`;
      props.add(n);
      return n;
    };
    interface Site {
      site: HElement;
      kind: 'text' | 'show' | 'style' | 'slot';
      prop: string;
      value: Map<HElement, string | HElement>;
      fallback?: string;
    }
    const sites: Site[] = [];
    for (const site of order) {
      const tv = texts.get(site);
      if (tv) {
        const counts = new Map<string, number>();
        for (const v of tv.values()) counts.set(v, (counts.get(v) ?? 0) + 1);
        if (counts.size > 1) {
          const fallback = [...counts].sort((a, b) => b[1] - a[1])[0]![0];
          const value = new Map<HElement, string>();
          for (const [inst, v] of tv) if (v !== fallback) value.set(inst, decodeText(v));
          sites.push({ site, kind: 'text', prop: propName(site, 'text'), value, fallback });
        }
      }
      const hv = hidden.get(site);
      if (hv) {
        const value = new Map<HElement, string>();
        for (const inst of hv) value.set(inst, 'false');
        sites.push({ site, kind: 'show', prop: propName(site, 'show'), value });
      }
      const ex = extras.get(site);
      if (ex && site !== tpl) {
        // when every copy sets the same properties, the most common values
        // are the definition's own and only the others are passed
        const styles = [...ex.values()].map((d) => formatStyle(d));
        const props = (d: Decls) => d.map(([p]) => p).join(',');
        const first = [...ex.values()][0]!;
        const counts = new Map<string, number>();
        for (const st of styles) counts.set(st, (counts.get(st) ?? 0) + 1);
        const sameProps =
          first.length > 0 && [...ex.values()].every((d) => props(d) === props(first));
        const fallback = sameProps ? [...counts].sort((a, b) => b[1] - a[1])[0]![0] : '';
        if (fallback) {
          common.set(site, [...(common.get(site) ?? []), ...parseStyle(fallback)]);
        }
        const value = new Map<HElement, string>();
        for (const [inst, d] of ex) {
          const st = formatStyle(d);
          if (d.length && st !== fallback) value.set(inst, st);
        }
        if (value.size) sites.push({ site, kind: 'style', prop: propName(site, 'style'), value });
      }
      const sv = slots.get(site);
      if (sv) sites.push({ site, kind: 'slot', prop: propName(site, 'slot'), value: sv });
    }

    const name0 = layerName(tpl);
    // worth it? The copies inline vs the definition + the references, as
    // the code will write them: a `style` becomes a class (CSS) or its
    // utilities (Tailwind, about as long), a style prop stays inline.
    const cost = (n: HNode): number => {
      if (n.type === 'text') return n.raw.length;
      let c = 2 * n.name.length + 5;
      for (const [k, v] of n.attrs)
        if (!k.startsWith('data-') || COMPONENT_MARKS.has(k) || k === 'data-use')
          c += k === 'style' ? styleCost(v) : k.length + v.length + 4;
      for (const ch of n.children) c += cost(ch) + 2;
      return c;
    };
    const inline = S.reduce((n, e) => n + cost(e), 0);
    let refs = 0;
    for (const inst of S) {
      const own = formatStyle(extras.get(tpl)?.get(inst) ?? []);
      refs += 30 + name0.length + (own ? styleCost(own, true) : 0);
      for (const s of sites) {
        const v = s.value.get(inst);
        if (v !== undefined)
          refs +=
            s.prop.length +
            12 +
            (typeof v === 'string' ? v.length : Math.round(cost(v) * 1.25) + 40);
      }
    }
    // the definition (its shared declarations: rules of their own), a parameter and a mark per prop
    let defCost = sites.reduce((n, s) => n + 2 * s.prop.length + 12, 0);
    for (const e of elements([tpl])) {
      const c = common.get(e);
      const st = c ? formatStyle(c) : e.attrs.get('style');
      defCost += 2 * e.name.length + 5 + (st ? styleCost(st, true) : 0);
      for (const ch of e.children) if (ch.type === 'text') defCost += ch.raw.length;
      for (const [k, v] of e.attrs)
        if (!k.startsWith('data-') && k !== 'style') defCost += k.length + v.length + 4;
    }
    if (defCost + refs >= 0.9 * inline) return null;

    // the name: the component's (its layer's when the library is not loaded)
    const variant = tpl.attrs.get('data-variant');
    const label = labelOf(tpl, objects);
    const nameKey = `${label}|${variant ? 'variants' : componentId}`;
    let name = nameOf.get(nameKey);
    if (!name) {
      const base = RESERVED_COMPONENT_NAMES.has(pascal(label))
        ? `${pascal(label)}Component`
        : pascal(label);
      name = base;
      for (let i = 2; usedNames.has(name); i++) name = `${base}${i}`;
      usedNames.add(name);
      nameOf.set(nameKey, name);
    }

    // the references, in place of the copies (the template copy too)
    const ids: string[] = [];
    for (const inst of S) {
      if (inst === tpl && main) continue; // the main is drawn by the definition itself… below
      const attrs: [string, string][] = [];
      const id = inst.attrs.get('data-id');
      if (id) attrs.push(['data-id', id]);
      const layer = inst.attrs.get('data-name');
      if (layer) attrs.push(['data-name', layer]);
      attrs.push(['data-use', name]);
      if (variant) attrs.push(['data-variant', variant]);
      for (const k of rootAttrs) {
        const v = inst.attrs.get(k);
        if (v !== undefined) attrs.push([k, v]);
      }
      const own = extras.get(tpl)?.get(inst) ?? [];
      if (own.length) attrs.push(['style', formatStyle(own)]);
      const kids: HElement[] = [];
      for (const s of sites) {
        const v = s.value.get(inst);
        if (v === undefined) continue;
        if (typeof v === 'string') attrs.push([`data-p-${kebab(s.prop)}`, v]);
        else kids.push(el('template', [['data-p', kebab(s.prop)]], [v]));
      }
      const ref = el(inst.name, attrs, kids);
      replace(nodes, inst, ref);
      if (id) ids.push(id);
      for (const r of matched.get(inst)!) if (r.kind === 'alias') result.aliases.set(r.from, r.to);
    }
    // the main drawn on the page is a reference too
    if (main) {
      const attrs: [string, string][] = [];
      const id = main.attrs.get('data-id');
      if (id) attrs.push(['data-id', id]);
      const layer = main.attrs.get('data-name');
      if (layer) attrs.push(['data-name', layer]);
      attrs.push(['data-use', name]);
      if (variant) attrs.push(['data-variant', variant]);
      const own = extras.get(tpl)?.get(main) ?? [];
      if (own.length) attrs.push(['style', formatStyle(own)]);
      for (const k of rootAttrs) {
        const v = main.attrs.get(k);
        if (v !== undefined) attrs.push([k, v]);
      }
      for (const s of sites) {
        const v = s.value.get(main);
        if (typeof v === 'string') attrs.push([`data-p-${kebab(s.prop)}`, v]);
      }
      replace(nodes, main, el(main.name, attrs));
      if (id) ids.unshift(id);
    }

    // the definition: the template copy with the shared declarations and the prop marks
    for (const [site, decls] of common) {
      if (decls.length) site.attrs.set('style', formatStyle(decls));
      else site.attrs.delete('style');
    }
    // marks name their prop as the use's `data-p-*` attribute does (kebab case)
    for (const s of sites) {
      const mark = kebab(s.prop);
      if (s.kind === 'text') {
        s.site.attrs.set('data-text', mark);
        s.site.children = [{ type: 'text', raw: s.fallback! }];
      } else if (s.kind === 'show') s.site.attrs.set('data-show', mark);
      else if (s.kind === 'style') s.site.attrs.set('data-style-prop', mark);
      else s.site.attrs.set('data-slot', mark);
    }
    for (const k of [...rootAttrs, ...COMPONENT_MARKS]) tpl.attrs.delete(k);
    const defAttrs: [string, string][] = [['data-define', name]];
    if (variant) defAttrs.push(['data-variant', variant]);
    const def = el('template', defAttrs, [tpl]);
    result.defs.push({
      name,
      ...(variant ? { variant } : {}),
      componentId,
      uses: ids.length,
      ids,
      fromMain: !!main,
      props: sites.map((s) => s.prop),
    });
    return def;
  }
}

// ---------------------------------------------------------------------------
// HTML: expand the references (what the definitions mean)
// ---------------------------------------------------------------------------

function clone(n: HNode, parent: HElement | null = null): HNode {
  if (n.type === 'text') return { ...n };
  const e: HElement = { ...n, attrs: new Map(n.attrs), children: [], parent };
  e.children = n.children.map((c) => clone(c, e));
  return e;
}

const MARKS = ['data-text', 'data-show', 'data-style-prop', 'data-slot'];

/**
 * The code with every reference replaced by its definition, filled with the
 * reference's props (and the definitions removed): the inline code, drawn
 * the same. For checks and for tools that want plain HTML.
 */
export function expandComponentRefs(html: string): string {
  const nodes = parseFragment(html);
  if (!nodes) throw new Error('expandComponentRefs: unparseable HTML');
  const defs = new Map<string, HElement>();
  const keyOf = (e: HElement, attr: string) =>
    `${e.attrs.get(attr)}|${e.attrs.get('data-variant') ?? ''}`;
  const body: HNode[] = [];
  for (const n of nodes) {
    if (n.type === 'element' && n.name === 'template' && n.attrs.has('data-define')) {
      const root = n.children.find((c): c is HElement => c.type === 'element');
      if (root) defs.set(keyOf(n, 'data-define'), root);
    } else if (!(n.type === 'text' && !n.raw.trim() && body.length === 0)) body.push(n);
  }
  const expand = (list: HNode[], parent: HElement | null): HNode[] =>
    list.flatMap((n) => {
      if (n.type !== 'element') return [n];
      if (n.attrs.has('data-use')) {
        const def = defs.get(keyOf(n, 'data-use'));
        if (!def) throw new Error(`expandComponentRefs: no definition for ${keyOf(n, 'data-use')}`);
        const root = clone(def, parent) as HElement;
        fill(root, n);
        return expand([root], parent);
      }
      n.children = expand(n.children, n);
      return [n];
    });
  return expand(body, null)
    .map((n) => serializeNode(n))
    .join('');

  function fill(root: HElement, ref: HElement): void {
    const props = new Map<string, string>();
    for (const [k, v] of ref.attrs) if (k.startsWith('data-p-')) props.set(k.slice(7), v);
    const slots = new Map<string, HNode[]>();
    for (const c of ref.children)
      if (c.type === 'element' && c.name === 'template' && c.attrs.has('data-p'))
        slots.set(kebab(c.attrs.get('data-p')!), c.children);
    const walk = (e: HElement): HNode[] => {
      const show = e.attrs.get('data-show');
      if (show && props.get(kebab(show)) === 'false') return [];
      const slot = e.attrs.get('data-slot');
      if (slot && slots.has(kebab(slot)))
        return slots.get(kebab(slot))!.map((c) => clone(c, e.parent));
      const text = e.attrs.get('data-text');
      if (text && props.has(kebab(text)))
        e.children = [{ type: 'text', raw: escapeHtml(props.get(kebab(text))!) }];
      const sp = e.attrs.get('data-style-prop');
      if (sp && props.has(kebab(sp))) {
        const own = e.attrs.get('style');
        e.attrs.set(
          'style',
          own ? `${own.replace(/;?\s*$/, ';')} ${props.get(kebab(sp))}` : props.get(kebab(sp))!,
        );
      }
      for (const m of MARKS) e.attrs.delete(m);
      e.children = e.children.flatMap((c) => (c.type === 'element' ? walk(c) : [c]));
      for (const c of e.children) if (c.type === 'element') c.parent = e;
      return [e];
    };
    walk(root);
    // the reference's own class / style / attributes go on the root
    for (const [k, v] of ref.attrs) {
      if (k === 'data-use' || k.startsWith('data-p-') || k === 'data-variant') continue;
      if (k === 'class' || k === 'className') {
        const own = root.attrs.get(k);
        root.attrs.set(k, own ? `${own} ${v}` : v);
      } else if (k === 'style') {
        const own = root.attrs.get('style');
        root.attrs.set('style', own ? `${own.replace(/;?\s*$/, ';')} ${v}` : v);
      } else root.attrs.set(k, v);
    }
  }
}

// ---------------------------------------------------------------------------
// JSX: function components and their uses
// ---------------------------------------------------------------------------

const jsxString = (v: string) => (/^[^"{}<>&\\\n]*$/.test(v) ? `"${v}"` : `{${JSON.stringify(v)}}`);

/** `a: 1; b-c: 2` as a JSX style object (`{{ a: "1", bC: "2" }}`). */
export function styleObject(decls: string): string {
  const parts = parseStyle(decls).map(([p, v]) => {
    const key = p.startsWith('--')
      ? JSON.stringify(p)
      : p.replace(/^-ms-/, 'ms-').replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());
    return `${key}: ${JSON.stringify(v)}`;
  });
  return `{{ ${parts.join(', ')} }}`;
}

function attrText(attrs: Map<string, string>, skip: (k: string) => boolean = () => false): string {
  let out = '';
  for (const [k, v] of attrs) if (!skip(k)) out += ` ${k}="${escapeHtml(v)}"`;
  return out;
}

/**
 * The classed JSX-shaped markup of the reference mode (`data-define`
 * templates, `data-use` references) as JSX: a function component per
 * definition (variants of a set behind one component), then the code with
 * `<Name … />` per copy. `null` when the markup cannot be read.
 *
 * Every prop has a default (a text its most common value, a layer shown, no
 * extra style, a slot its own drawing), so a use passes only what differs
 * and a type checker infers none as required. A slot is a plain value: a use
 * passing `null` empties it.
 */
export function componentsToJsx(markup: string, classAttr: 'class' | 'className'): string | null {
  const nodes = parseFragment(markup);
  if (!nodes) return null;
  const defs: HElement[] = [];
  const body: HNode[] = [];
  for (const n of nodes)
    if (n.type === 'element' && n.name === 'template' && n.attrs.has('data-define')) defs.push(n);
    else body.push(n);
  const variantOf = (e: HElement) => e.attrs.get('data-variant') ?? '';
  // variant sets: name → variants
  const sets = new Map<string, HElement[]>();
  // each definition's props, by the mark that declares them (how a use writes its value)
  const kinds = new Map<string, Map<string, string>>();
  for (const d of defs) {
    const name = d.attrs.get('data-define')!;
    const list = sets.get(name);
    if (list) list.push(d);
    else sets.set(name, [d]);
    const kind = kinds.get(name) ?? new Map<string, string>();
    for (const e of elements(d.children))
      for (const m of MARKS) {
        const p = e.attrs.get(m);
        if (p) kind.set(unkebab(p), m);
      }
    kinds.set(name, kind);
  }
  // uses per variant: the set's default is the variant used most
  const usesOf = new Map<string, number>();
  for (const e of elements(nodes)) {
    const u = e.attrs.get('data-use');
    if (!u) continue;
    const key = `${u}|${variantOf(e)}`;
    usesOf.set(key, (usesOf.get(key) ?? 0) + 1);
  }
  const variantFn = (name: string, variant: string) =>
    `${name}${pascal(
      variant
        .split(',')
        .map((p) => p.split('=')[1] ?? p)
        .join(' '),
    )}`;

  const out: string[] = [];
  for (const [name, list] of sets) {
    const multi = list.length > 1;
    for (const d of list) out.push(definition(multi ? variantFn(name, variantOf(d)) : name, d));
    if (multi) {
      const uses = (d: HElement) => usesOf.get(`${name}|${variantOf(d)}`) ?? 0;
      // a value no variant has draws the default variant, explicitly
      const fallback = [...list].sort((a, b) => uses(b) - uses(a))[0]!;
      const defaults = new Map(variantProps(variantOf(fallback)));
      const keys = [...new Set(list.flatMap((d) => variantProps(variantOf(d)).map(([k]) => k)))];
      const params = keys.map((k) =>
        defaults.has(k) ? `${k} = ${JSON.stringify(defaults.get(k))}` : k,
      );
      const branches = list
        .filter((d) => d !== fallback)
        .map((d) => {
          const cond = variantProps(variantOf(d))
            .map(([k, val]) => `${k} === ${JSON.stringify(val)}`)
            .join(' && ');
          return `  if (${cond}) return <${variantFn(name, variantOf(d))} {...props} />;\n`;
        });
      out.push(
        `function ${name}({ ${params.join(', ')}, ...props }) {\n` +
          branches.join('') +
          `  return <${variantFn(name, variantOf(fallback))} {...props} />;\n}`,
      );
    }
  }
  const code = body.map((n) => jsx(n)).join('');
  return out.length ? `${out.join('\n\n')}\n\n${code}` : code;

  function definition(fn: string, d: HElement): string {
    const root = d.children.find((c): c is HElement => c.type === 'element')!;
    const props: { name: string; value: string; slotDepth: number }[] = [];
    for (const e of elements([root])) {
      for (const m of MARKS) {
        const p = mark(e, m);
        if (!p || props.some((x) => x.name === p)) continue;
        let value: string;
        let slotDepth = -1;
        if (m === 'data-show') value = 'true';
        // a text's default: the definition's own (the value most copies have)
        else if (m === 'data-text')
          value = JSON.stringify(
            decodeText(e.children.map((c) => (c.type === 'text' ? c.raw : '')).join('')),
          );
        else if (m === 'data-style-prop') value = '{}';
        else {
          // a slot's default: its own drawing (which may use the other props)
          value = jsx(e, false, true);
          slotDepth = 0;
          for (let up = e.parent; up && up !== root; up = up.parent) slotDepth++;
        }
        props.push({ name: p, value, slotDepth });
      }
    }
    // a default may use another prop: slots after the rest, inner ones first
    const ordered = [
      ...props.filter((p) => p.slotDepth < 0),
      ...props.filter((p) => p.slotDepth >= 0).sort((a, b) => b.slotDepth - a.slotDepth),
    ];
    const params = ['className = ""', ...ordered.map((p) => `${p.name} = ${p.value}`)];
    return `function ${fn}({ ${params.join(', ')} }) {\n  return (\n    ${jsx(root, true)}\n  );\n}`;
  }

  function mark(n: HElement, m: string): string | undefined {
    const v = n.attrs.get(m);
    return v ? unkebab(v) : undefined;
  }

  /** `bare`: the element itself, without its slot / show wrapping (a slot's default). */
  function jsx(n: HNode, isRoot = false, bare = false): string {
    if (n.type === 'text') return n.raw;
    const show = bare ? undefined : mark(n, 'data-show');
    const slot = bare ? undefined : mark(n, 'data-slot');
    // a nested use can be a slot / optional layer of its definition
    if (n.attrs.has('data-use')) return marked(use(n), slot, show);
    const text = mark(n, 'data-text');
    const sp = mark(n, 'data-style-prop');
    let attrs = attrText(n.attrs, (k) => MARKS.includes(k) || (isRoot && k === classAttr));
    if (isRoot) {
      const cls = n.attrs.get(classAttr);
      attrs = ` className={${cls ? `\`${cls} \${className}\`` : 'className'}}${attrs}`;
    }
    if (sp) attrs += ` style={${sp}}`;
    const inner = text ? `{${text}}` : n.children.map((c) => jsx(c)).join('');
    const tag =
      n.selfClosing && !inner ? `<${n.name}${attrs} />` : `<${n.name}${attrs}>${inner}</${n.name}>`;
    return marked(tag, slot, show);
  }

  /** A slot is its prop (the drawing is its default); an optional layer is behind its boolean. */
  function marked(tag: string, slot?: string, show?: string): string {
    if (show) return `{${show} && ${slot ?? `(${tag})`}}`;
    return slot ? `{${slot}}` : tag;
  }

  function use(ref: HElement): string {
    const name = ref.attrs.get('data-use')!;
    const variant = ref.attrs.get('data-variant');
    const multi = (sets.get(name)?.length ?? 0) > 1;
    const kind = kinds.get(name);
    let attrs = '';
    if (variant && multi)
      for (const [k, v] of variantProps(variant)) attrs += ` ${k}=${jsxString(v)}`;
    for (const [k, v] of ref.attrs) {
      if (k === 'data-use' || k === 'data-variant' || MARKS.includes(k)) continue;
      if (k === classAttr) attrs += ` className=${jsxString(v)}`;
      else if (k.startsWith('data-p-')) {
        const p = unkebab(k.slice(7));
        const m = kind?.get(p);
        attrs +=
          m === 'data-style-prop'
            ? ` ${p}=${styleObject(v)}`
            : m === 'data-show'
              ? ` ${p}={${v === 'false' ? 'false' : 'true'}}`
              : ` ${p}=${jsxString(v)}`;
      } else attrs += ` ${k}="${escapeHtml(v)}"`;
    }
    for (const c of ref.children) {
      if (c.type !== 'element' || c.name !== 'template') continue;
      const kids = c.children.filter((x) => x.type === 'element' || x.raw.trim());
      const value = kids.map((x) => jsx(x)).join('');
      attrs += ` ${unkebab(c.attrs.get('data-p')!)}={${kids.length === 1 ? value : `<>${value}</>`}}`;
    }
    return `<${name}${attrs} />`;
  }
}
