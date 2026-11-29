/**
 * In-place edits of a path layer, written as `<svg data-type="path">` (one
 * `<path>`, its gradients in `<defs>`): a new `d`, fill or stroke is read
 * back with penpot-geom's SVG reader and only what differs from the markup
 * the file renders to is written, on the same layer. Applied tokens of the
 * attributes left alone are kept; those of a changed one are unbound (with a
 * warning). A `var(--token, fallback)` fill / stroke is drawn with the
 * token's value and binds it (`bind`).
 */
import { svgToShapeSpecs, type PathSpec, type ShapeSpec } from '@penpot-tools/penpot-geom';
import { serializeNodes, walkElements, type MElement } from './html.ts';
import type { Box } from './measure.ts';
import type { Rec, ShapeRec } from './shapes.ts';

/** Elements a path layer's `<svg>` may hold: one shape, its paint servers. */
const RESOURCE_TAGS =
  /^(defs|lineargradient|radialgradient|stop|marker|pattern|image|title|desc)$/i;

/** Problems with the inside of a path layer's `<svg>` (empty = editable in place). */
export function checkPathSvg(el: MElement): string[] {
  const drawn: string[] = [];
  walkElements(el.children, (c) => {
    const tag = c.tag.toLowerCase();
    if (tag === 'defs' || tag === 'marker' || tag === 'pattern') return false;
    if (RESOURCE_TAGS.test(tag)) return;
    if (tag === 'g') return;
    drawn.push(tag);
  });
  if (drawn.length === 1 && drawn[0] === 'path') return [];
  return [
    `a path layer's <svg> holds exactly one <path> (found ${drawn.length ? drawn.map((t) => `<${t}>`).join(', ') : 'none'}); add other drawings as new <svg> elements without data-id`,
  ];
}

export function viewBoxOf(el: MElement): Box | null {
  const n = (el.attrs.get('viewBox') ?? '')
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (n.length !== 4 || !n.every(Number.isFinite)) return null;
  return { x: n[0]!, y: n[1]!, width: n[2]!, height: n[3]! };
}

export interface PathEditResult {
  /** Attributes to set on the layer. */
  attrs: Rec;
  /** Applied-token slots to remove (their attribute changed). */
  unbind: string[];
  /** Token slots (`fill`, `strokeColor`) a `var()` paint asks for: CSS custom property names. */
  bind: Record<string, string>;
  /** The content (and so the geometry) changed. */
  geometry: boolean;
  warnings: string[];
  /** The edit cannot be read: nothing of it is written. */
  error?: string;
}

/**
 * What a path layer's edited `<svg>` changes. `target` is where the svg's
 * viewBox lands in page space after the edit (its box, moved / resized like
 * the layer's CSS box). `base` is the markup the file renders to now.
 */
export function planPathEdit(args: {
  shape: ShapeRec;
  el: MElement;
  base: MElement;
  target: Box;
  label: string;
  /** Value of a token by CSS name (no `--`), for `var()` paints. */
  resolveVar?: (name: string) => string | undefined;
}): PathEditResult {
  const { shape, label } = args;
  const out: PathEditResult = { attrs: {}, unbind: [], bind: {}, geometry: false, warnings: [] };
  const baseBox = viewBoxOf(args.base);
  const nextRes = read(args.el, args.target, args.resolveVar);
  const baseRes = baseBox ? read(args.base, baseBox, args.resolveVar) : null;
  const next = onlyPath(nextRes.specs);
  const base = baseRes && onlyPath(baseRes.specs);
  if (!next || !base || !baseRes) {
    out.error = `${label}: its <path> could not be read as one drawing${nextRes.warnings.length ? ` (${nextRes.warnings.join('; ')})` : ''}; nothing written`;
    return out;
  }
  const known = new Set(baseRes.warnings);
  for (const w of nextRes.warnings) if (!known.has(w)) out.warnings.push(`${label}: ${w}`);
  if (nextRes.fit && nextRes.fit !== baseRes.fit)
    out.warnings.push(`${label}: svg: ${nextRes.fit}`);

  // content: the new path in page space, with the geometry it implies
  if (!sameValue(next.content, base.content)) {
    out.geometry = true;
    out.attrs['content'] = next.content;
    const g = next.geometry as unknown as Rec;
    for (const k of [
      'selrect',
      'points',
      'transform',
      'transformInverse',
      'rotation',
      'flipX',
      'flipY',
    ])
      out.attrs[k] = g[k];
    if (typeof shape['x'] === 'number') {
      const sr = next.geometry.selrect;
      Object.assign(out.attrs, { x: sr.x, y: sr.y, width: sr.width, height: sr.height });
    }
    if (Math.abs(Number(shape['rotation'] ?? 0)) > 1e-6)
      out.warnings.push(
        `${label}: new path data is stored unrotated (rotation ${shape['rotation']}° → 0); the drawing is as written`,
      );
    const tok = (shape['appliedTokens'] as Record<string, string> | undefined) ?? {};
    const oldSr = shape['selrect'] as Box | undefined;
    for (const [slot, dim] of [
      ['width', 'width'],
      ['height', 'height'],
    ] as const) {
      if (tok[slot] && oldSr && Math.abs(next.geometry.selrect[dim] - oldSr[dim]) > 0.01)
        out.unbind.push(slot);
    }
  }

  // fill / stroke: the first one is what the markup shows; the others are kept
  const fills = mergeFirst(
    (shape['fills'] as Rec[] | undefined) ?? [],
    base.fills[0] as unknown as Rec | undefined,
    next.fills[0] as unknown as Rec | undefined,
    ['fillColor', 'fillColorGradient'],
    ['fillColorRefId', 'fillColorRefFile'],
  );
  if (fills.changed.size) {
    out.attrs['fills'] = fills.list;
    out.unbind.push('fill');
  }
  const strokes = mergeFirst(
    (shape['strokes'] as Rec[] | undefined) ?? [],
    base.strokes[0] as unknown as Rec | undefined,
    next.strokes[0] as unknown as Rec | undefined,
    ['strokeColor', 'strokeColorGradient'],
    ['strokeColorRefId', 'strokeColorRefFile'],
  );
  if (strokes.changed.size) {
    out.attrs['strokes'] = strokes.list;
    const c = strokes.changed;
    if (
      c.has('*') ||
      c.has('strokeColor') ||
      c.has('strokeColorGradient') ||
      c.has('strokeOpacity')
    )
      out.unbind.push('strokeColor');
    if (c.has('*') || c.has('strokeWidth')) out.unbind.push('strokeWidth');
  }
  for (const [k, slot] of [
    ['fill', 'fill'],
    ['stroke', 'strokeColor'],
  ] as const) {
    const t = next.tokens?.[k];
    if (t && t !== base.tokens?.[k]) {
      out.bind[slot] = t;
      out.unbind = out.unbind.filter((u) => u !== slot);
    }
  }
  if (!sameValue(base.svgAttrs ?? {}, next.svgAttrs ?? {})) {
    const svgAttrs: Rec = { ...(shape['svgAttrs'] as Rec | undefined) };
    for (const k of ['fillRule', 'strokeLinejoin'] as const) {
      const v = next.svgAttrs?.[k];
      if (v === undefined) delete svgAttrs[k];
      else svgAttrs[k] = v;
    }
    out.attrs['svgAttrs'] = svgAttrs;
  }
  return out;
}

/**
 * The svg's drawing read into specs, its viewBox mapped onto `box` as the
 * browser draws the markup: its `preserveAspectRatio`, else `xMidYMid meet`
 * (a viewBox of another aspect is scaled uniformly and centred, not
 * stretched; `fit` says how).
 */
function read(el: MElement, box: Box, resolveVar?: (name: string) => string | undefined) {
  const vb = el.attrs.get('viewBox');
  const par = el.attrs.get('preserveAspectRatio');
  const attr = (k: string, v: string | undefined) =>
    v ? ` ${k}="${v.replace(/"/g, '&quot;')}"` : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg"${attr('viewBox', vb)}${attr('preserveAspectRatio', par)}>${serializeNodes(el.children)}</svg>`;
  return svgToShapeSpecs(svg, box, resolveVar ? { resolveVar } : {});
}

function onlyPath(specs: readonly ShapeSpec[]): PathSpec | null {
  const leaves: ShapeSpec[] = [];
  const walk = (s: ShapeSpec) => (s.kind === 'group' ? s.children.forEach(walk) : leaves.push(s));
  specs.forEach(walk);
  return leaves.length === 1 && leaves[0]!.kind === 'path' ? leaves[0] : null;
}

/**
 * The stored list with its first entry edited field by field: only the
 * fields whose value differs between the base and the new markup are taken
 * from the new one (so what the markup cannot show, like a stroke's
 * alignment or a library colour reference, stays). A new paint kind drops
 * the other kind and the colour reference.
 */
function mergeFirst(
  stored: readonly Rec[],
  base: Rec | undefined,
  next: Rec | undefined,
  kinds: readonly string[],
  refs: readonly string[],
): { list: Rec[]; changed: Set<string> } {
  const changed = new Set<string>();
  if (!base && !next) return { list: [...stored], changed };
  if (!next) {
    changed.add('*');
    return { list: stored.slice(1), changed };
  }
  if (!base || !stored[0]) {
    changed.add('*');
    return { list: [next, ...stored.slice(1)], changed };
  }
  const first: Rec = { ...stored[0] };
  for (const k of new Set([...Object.keys(base), ...Object.keys(next)])) {
    if (sameValue(base[k], next[k])) continue;
    changed.add(k);
    if (next[k] === undefined) delete first[k];
    else first[k] = next[k];
  }
  if (kinds.some((k) => changed.has(k))) {
    for (const k of kinds) if (next[k] === undefined) delete first[k];
    for (const r of refs) delete first[r];
  }
  return { list: changed.size ? [first, ...stored.slice(1)] : [...stored], changed };
}

const EPS = 1e-3;

function sameValue(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < EPS;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a as Rec).filter((k) => (a as Rec)[k] !== undefined);
    const kb = Object.keys(b as Rec).filter((k) => (b as Rec)[k] !== undefined);
    if (ka.length !== kb.length) return false;
    return ka.every((k) => sameValue((a as Rec)[k], (b as Rec)[k]));
  }
  return a === b;
}
