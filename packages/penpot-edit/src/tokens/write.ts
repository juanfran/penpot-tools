/**
 * Write a resolved token value into a shape: the attributes Penpot's
 * `on-update-shape` functions change when a token is applied (and when it is
 * propagated after a theme / value change). Spec: the `update-*` functions
 * and `attributes->shape-update` in `workspace/tokens/application.cljs`.
 */
import type { FontCatalog, FontStyle } from '@penpot-tools/penpot-text';
import { penpotFontCatalog } from '@penpot-tools/penpot-text';
import { randomUUID } from 'node:crypto';
import { ROOT_ID, type ShapeRecord } from '../apply/util.ts';
import { translation } from '../ops/geometry.ts';
import type { Uuid } from '../types.ts';
import {
  GAP_KEYS,
  MARGIN_KEYS,
  PADDING_KEYS,
  RADIUS_KEYS,
  SIZING_LAYOUT_ITEM_KEYS,
  STROKE_WIDTH_KEYS,
  type TokenAttr,
} from './attributes.ts';
import { parseTokenColor } from './color.ts';
import type { PlanBuilder } from './plan.ts';
import {
  parseFontWeightToken,
  type ResolvedShadow,
  type ResolvedTypography,
  type ResolvedValue,
} from './resolve.ts';
import {
  pickFamily,
  pickWeight,
  writeTextAttrs,
  writeTextFill,
  type TextWriteResult,
} from './text.ts';

type Rec = Record<string, unknown>;

export interface WriteOptions {
  catalog?: FontCatalog;
}

const has = (attrs: readonly TokenAttr[], keys: readonly string[]) =>
  attrs.filter((a) => keys.includes(a));

/**
 * Write `resolved` (of a token of `type`) into the `attrs` of one shape.
 * Returns the value attributes that changed.
 */
export function writeTokenValue(
  b: PlanBuilder,
  pageId: Uuid,
  id: Uuid,
  type: string,
  attrs: readonly TokenAttr[],
  resolved: ResolvedValue,
  opts: WriteOptions = {},
): string[] {
  const changed: string[] = [];
  const s = () => b.shape(pageId, id)!;
  const name = () => `"${String(s().name)}"`;
  const num = (what: string): number | null => {
    if (typeof resolved === 'number') return resolved;
    b.warn(`${what}: token value is not a number; ${name()} unchanged`);
    return null;
  };
  const mod = (a: Rec) => changed.push(...b.mod(pageId, id, a, { ignoreTouched: true }));

  // --- colour ---------------------------------------------------------------
  if (attrs.includes('fill') || attrs.includes('strokeColor')) {
    const c = typeof resolved === 'string' ? parseTokenColor(resolved) : null;
    if (!c) b.warn(`${name()}: "${String(resolved)}" is not a colour`);
    else {
      if (attrs.includes('fill'))
        changed.push(...writeFill(b, pageId, id, { fillColor: c.hex, fillOpacity: c.opacity }));
      if (attrs.includes('strokeColor')) {
        mod({
          strokes: withStrokeColor(s()['strokes'], {
            strokeColor: c.hex,
            strokeOpacity: c.opacity,
          }),
        });
      }
    }
  }

  // --- radius ---------------------------------------------------------------
  const radius = has(attrs, RADIUS_KEYS);
  if (radius.length) {
    const n = num('border radius');
    if (n !== null) mod(Object.fromEntries(radius.map((r) => [r, Math.max(0, n)])));
  }

  // --- opacity --------------------------------------------------------------
  if (attrs.includes('opacity')) {
    const n = num('opacity');
    if (n !== null && n >= 0 && n <= 1) mod({ opacity: n });
  }

  // --- stroke width (per side) ----------------------------------------------
  const sides = has(attrs, STROKE_WIDTH_KEYS);
  if (sides.length) {
    const n = num('stroke width');
    if (n !== null) mod({ strokes: withStrokeWidths(s()['strokes'], sides, Math.max(0, n)) });
  }

  // --- layout: gaps, padding, margins, min/max --------------------------------
  const gaps = has(attrs, GAP_KEYS);
  if (gaps.length && s()['layout']) {
    const n = num('gap');
    if (n !== null) {
      const cur = (s()['layoutGap'] as Rec | undefined) ?? {};
      mod({ layoutGap: { ...cur, ...Object.fromEntries(gaps.map((g) => [g, Math.max(0, n)])) } });
    }
  }
  const pads = has(attrs, PADDING_KEYS);
  if (pads.length && s()['layout']) {
    const n = num('padding');
    if (n !== null) {
      const cur = (s()['layoutPadding'] as Rec | undefined) ?? {};
      const next: Rec = { p1: 0, p2: 0, p3: 0, p4: 0 };
      for (const [k, v] of Object.entries(cur)) if (v !== null && v !== undefined) next[k] = v;
      for (const p of pads) next[p] = Math.max(0, n);
      mod({ layoutPadding: next });
    }
  }
  const margins = has(attrs, MARGIN_KEYS);
  if (margins.length) {
    const n = num('margin');
    if (n !== null) {
      const cur = (s()['layoutItemMargin'] as Rec | undefined) ?? {};
      mod({ layoutItemMargin: { ...cur, ...Object.fromEntries(margins.map((m) => [m, n])) } });
    }
  }
  const limits = has(attrs, SIZING_LAYOUT_ITEM_KEYS);
  if (limits.length) {
    const n = num('min/max size');
    if (n !== null) mod(Object.fromEntries(limits.map((l) => [l, Math.max(0, n)])));
  }

  // --- shadow ---------------------------------------------------------------
  if (attrs.includes('shadow')) {
    if (!Array.isArray(resolved)) b.warn(`${name()}: shadow token value is not a list`);
    else {
      const prev = (s()['shadow'] as Rec[] | undefined) ?? [];
      const next = toShadows(resolved as ResolvedShadow[], prev);
      mod({ shadow: next });
    }
  }

  // --- text -----------------------------------------------------------------
  const textAttrs = attrs.filter((a) =>
    [
      'fontFamily',
      'fontSize',
      'fontWeight',
      'letterSpacing',
      'lineHeight',
      'textCase',
      'textDecoration',
      'typography',
    ].includes(a),
  );
  if (textAttrs.length && s().type === 'text') {
    changed.push(...writeText(b, pageId, id, textAttrs, resolved, opts));
  }

  // --- geometry -------------------------------------------------------------
  const sizeAttrs = attrs.filter((a) => a === 'width' || a === 'height');
  if (sizeAttrs.length) {
    const n = num('size');
    if (n !== null)
      changed.push(...writeSize(b, pageId, id, sizeAttrs as Array<'width' | 'height'>, n));
  }
  const axis = attrs.filter((a) => a === 'x' || a === 'y');
  if (axis.length) {
    const n = num('position');
    if (n !== null) changed.push(...writePosition(b, pageId, id, axis as Array<'x' | 'y'>, n));
  }
  if (attrs.includes('rotation')) {
    const n = num('rotation');
    if (n !== null) changed.push(...writeRotation(b, pageId, id, n));
  }
  return [...new Set(changed)];
}

// ---------------------------------------------------------------------------
// Fills and strokes
// ---------------------------------------------------------------------------

/** Penpot `update-fill` (fill 0 replaced by the plain colour), texts through their content. */
export function writeFill(b: PlanBuilder, pageId: Uuid, id: Uuid, fill: Rec): string[] {
  const s = b.shape(pageId, id)!;
  if (s.type !== 'text') {
    const fills = Array.isArray(s['fills']) ? [...(s['fills'] as Rec[])] : [];
    fills[0] = fill;
    return b.mod(pageId, id, { fills }, { ignoreTouched: true });
  }
  const r = writeTextFill(s['content'], fill);
  const attrs: Rec = {};
  if (r.changed) attrs['content'] = r.content;
  // Penpot's `update-text-with-function` drops the shape-level fills of texts.
  if (r.changed && s['fills'] !== undefined && s['fills'] !== null) attrs['fills'] = null;
  const pd = s['positionData'];
  if (r.changed && Array.isArray(pd)) {
    attrs['positionData'] = (pd as unknown as Rec[]).map((e) => {
      const fills = Array.isArray(e['fills']) ? [...(e['fills'] as Rec[])] : [];
      fills[0] = fill;
      return { ...e, fills };
    });
  }
  return b.mod(pageId, id, attrs, { ignoreTouched: true });
}

const STROKE_STYLE_ATTRS = [
  'strokeStyle',
  'strokeAlignment',
  'strokeWidth',
  'strokeDash',
  'strokeGap',
  'strokeWidthTop',
  'strokeWidthRight',
  'strokeWidthBottom',
  'strokeWidthLeft',
  'strokeCapStart',
  'strokeCapEnd',
  'hidden',
];

/** Penpot `update-shape-stroke-color` on stroke 0 (`build-stroke-style-attrs` + the colour). */
export function withStrokeColor(strokes: unknown, color: Rec): Rec[] {
  const list = Array.isArray(strokes) ? [...(strokes as Rec[])] : [];
  const prev = list[0];
  const st: Rec = {};
  for (const k of STROKE_STYLE_ATTRS)
    if (prev && prev[k] !== undefined && prev[k] !== null) st[k] = prev[k];
  if (st['strokeWidth'] === undefined) st['strokeWidth'] = 1;
  if (st['strokeStyle'] === undefined) st['strokeStyle'] = 'solid';
  if (st['strokeAlignment'] === undefined) st['strokeAlignment'] = prev ? 'center' : 'inner';
  list[0] = { ...st, ...color };
  return list;
}

const DEFAULT_STROKE: Rec = {
  strokeAlignment: 'inner',
  strokeStyle: 'solid',
  strokeColor: '#000000',
  strokeOpacity: 1,
  strokeWidth: 1,
};

/** Penpot `materialize-stroke-side-widths` on stroke 0: every side explicit, `strokeWidth` = top. */
export function withStrokeWidths(strokes: unknown, sides: readonly string[], value: number): Rec[] {
  const list = Array.isArray(strokes) ? [...(strokes as Rec[])] : [];
  const prev = list[0];
  const base = (prev?.['strokeWidth'] as number | undefined) ?? 0;
  const current = prev ?? DEFAULT_STROKE;
  const next: Rec = { ...current };
  for (const k of STROKE_WIDTH_KEYS) {
    next[k] = sides.includes(k) ? value : ((current[k] as number | undefined) ?? base);
  }
  next['strokeWidth'] = next['strokeWidthTop'];
  list[0] = next;
  return list;
}

/** Penpot `value->shadow`. Existing shadow ids are reused in order so a re-apply is a no-op. */
export function toShadows(shadows: readonly ResolvedShadow[], prev: readonly Rec[] = []): Rec[] {
  return shadows.map((sh, i) => {
    const c = parseTokenColor(sh.color) ?? { hex: '#000000', opacity: 1 };
    return {
      id: (prev[i]?.['id'] as Uuid | undefined) ?? (randomUUID() as Uuid),
      style: sh.inset ? 'inner-shadow' : 'drop-shadow',
      offsetX: sh.offsetX,
      offsetY: sh.offsetY,
      blur: Math.max(0, sh.blur),
      spread: sh.spread,
      hidden: false,
      color: { color: c.hex, opacity: c.opacity },
    };
  });
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

function writeText(
  b: PlanBuilder,
  pageId: Uuid,
  id: Uuid,
  attrs: readonly TokenAttr[],
  resolved: ResolvedValue,
  opts: WriteOptions,
): string[] {
  const catalog = opts.catalog ?? penpotFontCatalog();
  const s = b.shape(pageId, id)!;
  const label = `"${String(s.name)}"`;
  const warn = (m: string) => b.warn(`${label}: ${m}`);
  let content: unknown = s['content'];
  let layout = false;
  let any = false;
  let decoChanged = false;
  const step = (r: TextWriteResult) => {
    content = r.content;
    layout ||= r.layoutChanged;
    any ||= r.changed;
  };

  // Atomic values to write, from a typography map or a single token.
  const t: ResolvedTypography = {};
  if (attrs.includes('typography')) {
    if (!resolved || typeof resolved !== 'object' || Array.isArray(resolved)) {
      warn('typography token value is not a map');
      return [];
    }
    Object.assign(t, resolved);
  } else {
    for (const a of attrs) {
      switch (a) {
        case 'fontFamily':
          if (Array.isArray(resolved)) t.fontFamily = resolved as string[];
          break;
        case 'fontSize':
          if (typeof resolved === 'number') t.fontSize = resolved;
          break;
        case 'fontWeight':
          if (typeof resolved === 'string') t.fontWeight = resolved;
          break;
        case 'letterSpacing':
          if (typeof resolved === 'number') t.letterSpacing = resolved;
          break;
        case 'lineHeight':
          if (typeof resolved === 'number') t.lineHeight = resolved;
          break;
        case 'textCase':
          if (typeof resolved === 'string') t.textCase = resolved;
          break;
        case 'textDecoration':
          if (typeof resolved === 'string') t.textDecoration = resolved;
          break;
      }
    }
  }
  if (t.fontSize !== undefined) step(writeTextAttrs(content, { fontSize: String(t.fontSize) }));
  if (t.fontFamily) {
    const fams = t.fontFamily;
    let warned = false;
    step(
      writeTextAttrs(content, (node) => {
        const pick = pickFamily(fams, node, catalog, (m) => {
          if (!warned) warn(m);
          warned = true;
        });
        return pick ? { ...pick } : {};
      }),
    );
  }
  if (t.fontWeight !== undefined) {
    const w = parseFontWeightToken(t.fontWeight);
    if (!w) warn(`invalid font weight "${t.fontWeight}"`);
    else {
      const warned = new Set<string>();
      step(
        writeTextAttrs(content, (node) =>
          pickWeight(w.weight, (w.style ?? 'normal') as FontStyle, node, catalog, (m) => {
            if (!warned.has(m)) warn(m);
            warned.add(m);
          }),
        ),
      );
    }
  }
  if (t.letterSpacing !== undefined)
    step(writeTextAttrs(content, { letterSpacing: String(t.letterSpacing) }));
  if (t.lineHeight !== undefined)
    step(writeTextAttrs(content, { lineHeight: String(t.lineHeight) }));
  if (t.textCase !== undefined) step(writeTextAttrs(content, { textTransform: t.textCase }));
  if (t.textDecoration !== undefined) {
    const css = t.textDecoration === 'strike-through' ? 'line-through' : t.textDecoration;
    const r = writeTextAttrs(content, { textDecoration: css });
    decoChanged ||= r.changed;
    step(r);
  }
  if (!any) return [];
  const patch: Rec = { content };
  const pd = s['positionData'];
  if (layout) {
    if (pd !== undefined && pd !== null) patch['positionData'] = null;
    b.measureLater(pageId, id);
  } else if (decoChanged && Array.isArray(pd) && t.textDecoration !== undefined) {
    const css = t.textDecoration === 'strike-through' ? 'line-through' : t.textDecoration;
    patch['positionData'] = (pd as unknown as Rec[]).map((e) => ({ ...e, textDecoration: css }));
  }
  return b.mod(pageId, id, patch, { ignoreTouched: true });
}

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

function sizeOf(s: ShapeRecord): { width: number; height: number } {
  const sr = s.selrect as unknown as { width: number; height: number } | undefined;
  return {
    width: sr?.width ?? Number(s['width'] ?? 0),
    height: sr?.height ?? Number(s['height'] ?? 0),
  };
}

/** Penpot `update-dimensions` (proportion lock, text grow type). */
function writeSize(
  b: PlanBuilder,
  pageId: Uuid,
  id: Uuid,
  which: Array<'width' | 'height'>,
  value: number,
): string[] {
  const before = b.shape(pageId, id)!;
  if (before.type === 'bool' || before.type === 'group') {
    b.warn(
      `"${String(before.name)}": ${before.type} shapes are sized from their children; size not written`,
    );
    return [];
  }
  const changed: string[] = [];
  const v = Math.abs(value) < 0.01 ? 0.01 : value;
  for (const attr of which) {
    const s = b.shape(pageId, id)!;
    const { width: w0, height: h0 } = sizeOf(s);
    const locked = s['proportionLock'] === true;
    const proportion = Number(s['proportion'] ?? 1) || 1;
    const width = attr === 'width' ? v : locked ? v * proportion : w0;
    const height = attr === 'height' ? v : locked ? v / proportion : h0;
    if (Math.abs(width - w0) < 1e-9 && Math.abs(height - h0) < 1e-9) continue;
    if (s.type === 'text') {
      const gt = s['growType'] as string | undefined;
      const sx = width / (w0 || 1);
      const sy = height / (h0 || 1);
      let next = gt;
      if (gt === 'fixed') next = 'fixed';
      else if (Math.abs(sy - 1) > 1e-9 && (gt === 'auto-width' || gt === 'auto-height'))
        next = 'fixed';
      else if (Math.abs(sx - 1) > 1e-9 && gt === 'auto-width') next = 'auto-height';
      if (next !== gt)
        changed.push(...b.mod(pageId, id, { growType: next }, { ignoreTouched: true }));
    }
    b.geometry(pageId, (edit) => edit.resize(id, width, height, 'top-left'));
    changed.push(attr);
  }
  return changed;
}

/** Penpot `update-position`: x / y relative to the parent board. */
function writePosition(
  b: PlanBuilder,
  pageId: Uuid,
  id: Uuid,
  which: Array<'x' | 'y'>,
  value: number,
): string[] {
  const s = b.shape(pageId, id)!;
  const pts = (s['points'] as Array<{ x: number; y: number }> | undefined) ?? [];
  if (pts.length === 0) return [];
  const bx = Math.min(...pts.map((p) => p.x));
  const by = Math.min(...pts.map((p) => p.y));
  const frameId = s['frameId'] as Uuid | undefined;
  const frame = frameId && frameId !== ROOT_ID ? b.shape(pageId, frameId) : undefined;
  const fp = (frame?.['points'] as Array<{ x: number; y: number }> | undefined) ?? [];
  const fx = fp.length ? Math.min(...fp.map((p) => p.x)) : 0;
  const fy = fp.length ? Math.min(...fp.map((p) => p.y)) : 0;
  const dx = which.includes('x') ? value - (bx - fx) : 0;
  const dy = which.includes('y') ? value - (by - fy) : 0;
  if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) return [];
  b.geometry(pageId, (edit) => edit.transformTree(id, translation(dx, dy)));
  return which;
}

/** Penpot `update-rotation` (absolute angle, around the shape's centre, children follow). */
function writeRotation(b: PlanBuilder, pageId: Uuid, id: Uuid, value: number): string[] {
  const s = b.shape(pageId, id)!;
  const current = Number(s['rotation'] ?? 0);
  const norm = (d: number) => ((d % 360) + 360) % 360;
  const delta = norm(value) - norm(current);
  if (Math.abs(delta) < 1e-9) return [];
  const pts = (s['points'] as Array<{ x: number; y: number }> | undefined) ?? [];
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const center = pts.length
    ? { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 }
    : { x: 0, y: 0 };
  b.geometry(pageId, (edit) => edit.rotateTree(id, delta, center));
  return ['rotation'];
}
