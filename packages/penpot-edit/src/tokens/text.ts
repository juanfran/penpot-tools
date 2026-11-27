/**
 * Writing token values into text content, as Penpot's
 * `generate-text-shape-update` does: the attributes are merged into every
 * paragraph and text leaf (`txt-merge`) and the library typography reference
 * is dropped from the nodes that change (`remove-typography-from-node`).
 * Fonts go through penpot-text's catalog so `fontId` / `fontVariantId` are
 * the ones Penpot serves.
 */
import {
  pickVariant,
  penpotFontCatalog,
  resolveFont,
  type FontCatalog,
  type FontStyle,
} from '@penpot-tools/penpot-text';
import { deepEqual } from '../apply/util.ts';

type Rec = Record<string, unknown>;

export interface TextWriteResult {
  content: Rec;
  /** Something that moves glyphs changed (font, size, spacing, case…). */
  layoutChanged: boolean;
  changed: boolean;
}

/** Apply `f` to every paragraph and text leaf of a text `content` (copy). */
export function mapTextNodes(
  content: unknown,
  f: (node: Rec, kind: 'paragraph' | 'leaf') => Rec,
): Rec {
  const walk = (node: unknown): unknown => {
    if (!node || typeof node !== 'object') return node;
    const n = node as Rec;
    const kids = Array.isArray(n['children']) ? (n['children'] as unknown[]).map(walk) : undefined;
    let out: Rec = kids ? { ...n, children: kids } : { ...n };
    if (n['type'] === 'paragraph') out = f(out, 'paragraph');
    else if (n['type'] === undefined && typeof n['text'] === 'string') out = f(out, 'leaf');
    return out;
  };
  return walk(content) as Rec;
}

/** Merge attrs; `null` removes (Penpot `txt-merge`). */
function txtMerge(node: Rec, attrs: Rec): Rec {
  const out = { ...node };
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined) delete out[k];
    else out[k] = v;
  }
  return out;
}

const LAYOUT_ATTRS = new Set([
  'fontId',
  'fontFamily',
  'fontVariantId',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'letterSpacing',
  'lineHeight',
  'textTransform',
]);

/**
 * Merge `attrs` into paragraphs and leaves. `perNode` may compute attrs from
 * the node (font variants depend on the node's current font). Nodes that
 * change lose their typography reference.
 */
export function writeTextAttrs(
  content: unknown,
  attrs: Rec | ((node: Rec) => Rec),
  opts: { keepTypographyRef?: boolean } = {},
): TextWriteResult {
  let layoutChanged = false;
  let changed = false;
  const next = mapTextNodes(content, (node) => {
    const a = typeof attrs === 'function' ? attrs(node) : attrs;
    let merged = txtMerge(node, a);
    if (deepEqual(merged, node)) return node;
    if (!opts.keepTypographyRef) {
      merged = { ...merged };
      delete merged['typographyRefId'];
      delete merged['typographyRefFile'];
    }
    changed = true;
    for (const k of Object.keys(a))
      if (LAYOUT_ATTRS.has(k) && !deepEqual(node[k], merged[k])) layoutChanged = true;
    return merged;
  });
  return { content: next, layoutChanged, changed };
}

/** Penpot `assoc-shape-fill` at position 0 on every paragraph and leaf. */
export function writeTextFill(content: unknown, fill: Rec): TextWriteResult {
  let changed = false;
  const next = mapTextNodes(content, (node) => {
    const fills = Array.isArray(node['fills']) ? [...(node['fills'] as unknown[])] : [];
    fills[0] = fill;
    if (deepEqual(fills, node['fills'])) return node;
    changed = true;
    return { ...node, fills };
  });
  return { content: next, layoutChanged: false, changed };
}

export interface FontPick {
  fontId: string;
  fontFamily: string;
  fontVariantId: string;
  fontWeight: string;
  fontStyle: string;
}

/**
 * The font a font-family token puts on `node`: the first family of the list
 * the catalog knows, with the variant closest to the node's weight / style.
 * Null (and a warning) when no family of the list exists in Penpot.
 */
export function pickFamily(
  families: readonly string[],
  node: Rec,
  catalog: FontCatalog = penpotFontCatalog(),
  warn: (m: string) => void = () => {},
): FontPick | null {
  const r = resolveFont(
    {
      family: families.map((f) => (/[,'"]/.test(f) ? f : `"${f}"`)).join(', '),
      weight: (node['fontWeight'] as string | undefined) ?? '400',
      style: (node['fontStyle'] as string | undefined) ?? 'normal',
    },
    catalog,
  );
  const wanted = new Set(families.map((f) => f.toLowerCase()));
  const matched =
    wanted.has(r.font.family.toLowerCase()) ||
    wanted.has(r.font.name.toLowerCase()) ||
    wanted.has(r.font.id.toLowerCase());
  if (!matched) {
    warn(
      `font family ${families.map((f) => `"${f}"`).join(', ')} is not available in Penpot; the text keeps its font${r.suggestion ? ` (closest: "${r.suggestion}")` : ''}`,
    );
    return null;
  }
  if (r.warning) warn(r.warning);
  return {
    fontId: r.fontId,
    fontFamily: r.fontFamily,
    fontVariantId: r.fontVariantId,
    fontWeight: r.fontWeight,
    fontStyle: r.fontStyle,
  };
}

/** The variant of the node's own font closest to `weight` / `style` (font-weight tokens). */
export function pickWeight(
  weight: string,
  style: FontStyle,
  node: Rec,
  catalog: FontCatalog = penpotFontCatalog(),
  warn: (m: string) => void = () => {},
): Rec {
  const font = catalog.byId.get(String(node['fontId'] ?? ''));
  if (!font) {
    warn(
      `font "${String(node['fontFamily'] ?? node['fontId'])}" is not in the font catalog; only fontWeight was written (no matching variant id)`,
    );
    return { fontWeight: weight, fontStyle: style };
  }
  const { variant, exact } = pickVariant(font, Number(weight), style);
  if (!exact) {
    warn(
      `${font.name} has no ${weight}${style === 'italic' ? ' italic' : ''} variant; using ${variant.id}`,
    );
  }
  return { fontVariantId: variant.id, fontWeight: variant.weight, fontStyle: variant.style };
}
