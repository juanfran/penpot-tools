/**
 * The size-like attributes Penpot's scale-content resize (the K tool,
 * `apply-scale-content` in `types/modifiers.cljc`) multiplies along with the
 * geometry: text font size and letter spacing, corner radii, stroke widths,
 * shadows, blurs, flex gaps and paddings, fixed grid tracks, layout-item
 * margins and min/max sizes. Pure: returns the patch for one shape.
 *
 * Beyond Penpot (which lays the text out again): a text's `positionData` is
 * scaled with it around `origin`, so it stays exact without a re-measure; a
 * library typography whose size no longer matches is unlinked, and token
 * bindings of the scaled attributes are removed (both reported by the
 * caller), since their values no longer match.
 */
import { closeNum } from '../apply/touched.ts';
import { RADIUS_KEYS, SIZING_KEYS, SPACING_KEYS, STROKE_WIDTH_KEYS } from '../tokens/attributes.ts';

type Rec = Record<string, unknown>;

/** Token attributes whose value a scale changes. */
const SCALED_TOKEN_ATTRS = new Set<string>([
  ...SIZING_KEYS,
  ...RADIUS_KEYS,
  'strokeWidth',
  ...STROKE_WIDTH_KEYS,
  ...SPACING_KEYS,
  'shadow',
  'fontSize',
  'letterSpacing',
  'typography',
]);

const r = (n: number) => Math.round(n * 10000) / 10000;
const mul = (v: unknown, f: number) => (typeof v === 'number' ? r(v * f) : v);

/** "14" → "21", "12px" → "18px" (unit kept), non-numbers untouched. */
function mulText(v: unknown, f: number): unknown {
  if (typeof v === 'number') return r(v * f);
  if (typeof v !== 'string') return v;
  const m = /^(-?[\d.]+)(px)?$/.exec(v.trim());
  return m ? `${r(Number(m[1]) * f)}${m[2] ?? ''}` : v;
}

function scaleKeys(o: unknown, keys: readonly string[], f: number): unknown {
  if (!o || typeof o !== 'object') return o;
  const out: Rec = { ...(o as Rec) };
  for (const k of keys) if (k in out) out[k] = mul(out[k], f);
  return out;
}

export interface ScaledContent {
  patch: Rec;
  /** The text lost its library typography link (its size changed). */
  unlinkedTypography: boolean;
  /** Token bindings removed: `attr (token)`. */
  unbound: string[];
}

/** Text content nodes: leaves get font size + letter spacing, paragraphs font size. */
function scaleTextNode(
  node: Rec,
  f: number,
  state: { unlinked: boolean; keepLinks: boolean },
): Rec {
  const out: Rec = { ...node };
  const leaf = typeof node['text'] === 'string';
  if (leaf || node['type'] === 'paragraph') {
    if ('fontSize' in out) out['fontSize'] = mulText(out['fontSize'], f);
    if (leaf && 'letterSpacing' in out) out['letterSpacing'] = mulText(out['letterSpacing'], f);
    if (
      !state.keepLinks &&
      out['typographyRefId'] !== undefined &&
      out['typographyRefId'] !== null
    ) {
      delete out['typographyRefId'];
      delete out['typographyRefFile'];
      state.unlinked = true;
    }
  }
  if (Array.isArray(node['children']))
    out['children'] = (node['children'] as Rec[]).map((c) => scaleTextNode(c, f, state));
  return out;
}

/** What Penpot 2.21 keeps of the scales applied to a layer (`content-scale`); none at 1. */
export function scaledContentScale(shape: Rec, f: number): number | null {
  const next = Number(shape['contentScale'] ?? 1) * f;
  return closeNum(next, 1) ? null : next;
}

/**
 * The scaled attributes of `shape` for factor `f` (> 0) around the page
 * point `origin` (where the geometry is scaled from). `keepLinks`: leave the
 * token bindings and the typography of texts, as a component sync does.
 */
export function scaleContent(
  shape: Rec,
  f: number,
  origin: { x: number; y: number },
  keepLinks = false,
): ScaledContent {
  const patch: Rec = {};
  const state = { unlinked: false, keepLinks };
  if (shape['type'] === 'text' && shape['content']) {
    patch['content'] = scaleTextNode(shape['content'] as Rec, f, state);
    const pd = shape['positionData'];
    if (Array.isArray(pd)) {
      patch['positionData'] = (pd as Rec[]).map((e) => ({
        ...e,
        ...(typeof e['x'] === 'number'
          ? { x: r(origin.x + ((e['x'] as number) - origin.x) * f) }
          : {}),
        ...(typeof e['y'] === 'number'
          ? { y: r(origin.y + ((e['y'] as number) - origin.y) * f) }
          : {}),
        ...(typeof e['width'] === 'number' ? { width: r((e['width'] as number) * f) } : {}),
        ...(typeof e['height'] === 'number' ? { height: r((e['height'] as number) * f) } : {}),
        ...('fontSize' in e ? { fontSize: mulText(e['fontSize'], f) } : {}),
        ...('letterSpacing' in e ? { letterSpacing: mulText(e['letterSpacing'], f) } : {}),
      }));
    }
  }
  for (const k of RADIUS_KEYS) if (typeof shape[k] === 'number') patch[k] = mul(shape[k], f);
  if (Array.isArray(shape['strokes']) && shape['strokes'].length)
    patch['strokes'] = (shape['strokes'] as Rec[]).map((s) =>
      scaleKeys(s, ['strokeWidth', ...STROKE_WIDTH_KEYS], f),
    );
  if (Array.isArray(shape['shadow']) && shape['shadow'].length)
    patch['shadow'] = (shape['shadow'] as Rec[]).map((s) =>
      scaleKeys(s, ['offsetX', 'offsetY', 'blur', 'spread'], f),
    );
  for (const k of ['blur', 'backgroundBlur'])
    if (shape[k] && typeof shape[k] === 'object') patch[k] = scaleKeys(shape[k], ['value'], f);
  if (shape['layout'] === 'flex' || shape['layout'] === 'grid') {
    if (shape['layoutGap'])
      patch['layoutGap'] = scaleKeys(shape['layoutGap'], ['rowGap', 'columnGap'], f);
    if (shape['layoutPadding'])
      patch['layoutPadding'] = scaleKeys(shape['layoutPadding'], ['p1', 'p2', 'p3', 'p4'], f);
  }
  if (shape['layout'] === 'grid') {
    for (const k of ['layoutGridRows', 'layoutGridColumns']) {
      const tracks = shape[k];
      if (Array.isArray(tracks))
        patch[k] = (tracks as Rec[]).map((t) =>
          t['type'] === 'fixed' ? scaleKeys(t, ['value'], f) : t,
        );
    }
  }
  for (const k of ['layoutItemMinW', 'layoutItemMaxW', 'layoutItemMinH', 'layoutItemMaxH'])
    if (typeof shape[k] === 'number') patch[k] = mul(shape[k], f);
  if (shape['layoutItemMargin'])
    patch['layoutItemMargin'] = scaleKeys(shape['layoutItemMargin'], ['m1', 'm2', 'm3', 'm4'], f);

  const unbound: string[] = [];
  const tokens = shape['appliedTokens'] as Record<string, string> | undefined;
  if (!keepLinks && tokens && Math.abs(f - 1) > 1e-9) {
    const next = { ...tokens };
    for (const [attr, name] of Object.entries(tokens)) {
      if (!SCALED_TOKEN_ATTRS.has(attr)) continue;
      delete next[attr];
      unbound.push(`${attr} (${name})`);
    }
    if (unbound.length) patch['appliedTokens'] = next;
  }
  return { patch, unlinkedTypography: state.unlinked, unbound };
}
