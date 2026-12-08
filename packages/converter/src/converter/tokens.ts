import type { HexColor, Shape, TextLeaf, TextShape } from '../penpot.types';
import { hexOpacityToCss } from './utils/color';
import { trimFloatNoise } from './utils/css';

function getFirstTextLeafFill(shape: TextShape): string | undefined {
  if (!shape.content) return undefined;
  for (const set of shape.content.children) {
    for (const para of set.children) {
      for (const leaf of para.children) {
        if (leaf.fills?.[0]?.fillColor) return leaf.fills[0].fillColor;
      }
    }
  }
  return undefined;
}

function findFirstLeaf<K extends keyof TextLeaf>(
  shape: TextShape,
  key: K,
): TextLeaf[K] | undefined {
  if (!shape.content) return undefined;
  for (const set of shape.content.children) {
    for (const para of set.children) {
      const paraVal = (para as unknown as Partial<TextLeaf>)[key];
      for (const leaf of para.children) {
        const v = leaf[key] ?? paraVal;
        if (v !== undefined && v !== null && v !== '') return v;
      }
    }
  }
  return undefined;
}

/**
 * Scans all page objects for `appliedTokens` and resolves each token name to its CSS color value.
 * Returns a map of `tokenName → cssColorValue`.
 *
 * - `appliedTokens.fill` on a regular shape → resolved from `shape.fills[0].fillColor`
 * - `appliedTokens.fill` on a text shape → resolved from the first text leaf fill color
 * - `appliedTokens.strokeColor` → resolved from `shape.strokes[0].strokeColor`
 */
export function extractTokens(objects: Record<string, Shape>): Map<string, string> {
  const tokens = new Map<string, string>();

  for (const shape of Object.values(objects)) {
    const applied = shape.appliedTokens;
    if (!applied) continue;

    if (applied.fill) {
      if (!tokens.has(applied.fill)) {
        const color =
          shape.type === 'text'
            ? getFirstTextLeafFill(shape as TextShape)
            : shape.fills?.[0]?.fillColor;
        if (color) tokens.set(applied.fill, color);
      }
    }

    if (applied.strokeColor) {
      if (!tokens.has(applied.strokeColor)) {
        const color = shape.strokes?.[0]?.strokeColor;
        if (color) tokens.set(applied.strokeColor, color);
      }
    }
  }

  return tokens;
}

/**
 * Converts a Penpot token name to a valid CSS custom property name.
 * Dots in token names (e.g. "background.surface.base") are replaced with dashes (e.g. "background-surface-base") because CSS custom properties cannot contain dots.
 * because dots are not valid in CSS custom property names.
 */
export function tokenToCssVarName(tokenName: string): string {
  return tokenName.replace(/\./g, '-');
}

/**
 * Returns a CSS `var(--token-name, fallback)` reference for a token. The fallback is the
 * resolved color value from the tokens map, which makes the output readable and provides
 * a safety net if the custom property is missing.
 */
export function tokenToCssVar(tokenName: string, tokens?: Map<string, string>): string {
  const varName = cssVarIdent(tokenName);
  const fallback = tokens?.get(tokenName);
  return fallback ? `var(--${varName}, ${fallback})` : `var(--${varName})`;
}

/**
 * {@link tokenToCssVarName} as a valid CSS identifier: a character a custom
 * property name cannot hold (Penpot allows `$` in token names) is escaped
 * (`--a\$b`, which the browser reads as `--a$b`; html-to-penpot's linker
 * drops the escape).
 */
export function cssVarIdent(tokenName: string): string {
  return tokenToCssVarName(tokenName).replace(/[^\w-]/g, (c) => `\\${c}`);
}

/**
 * A var name as written in some output (`space\_md` in a Tailwind class,
 * `a\$b` in CSS) back to its {@link cssVarIdent} spelling, the key of the
 * design block's values.
 */
export function cssVarKey(written: string): string {
  return written.replace(/\\(.)/g, '$1').replace(/[^\w-]/g, (c) => `\\${c}`);
}

/**
 * The colour of a stroke / text run with a colour token applied: the token's
 * var while the stored paint is still the token's value (the page's token
 * map, at full opacity), else `undefined` (draw the stored colour): Penpot
 * keeps the applied token after the user overrides the colour or opacity,
 * as fills do (`fillsToOutput`). A token the map has no value for keeps the
 * stored colour as its fallback.
 */
export function colorTokenVar(
  tokenName: string,
  tokens: Map<string, string> | undefined,
  color: string | undefined,
  opacity: number | undefined,
): string | undefined {
  const known = tokens?.get(tokenName);
  if (!color) return tokenToCssVar(tokenName, tokens);
  if (known === undefined)
    return `var(--${cssVarIdent(tokenName)}, ${hexOpacityToCss(color as HexColor, opacity)})`;
  return color.toLowerCase() === known.toLowerCase() && (opacity ?? 1) === 1
    ? tokenToCssVar(tokenName, tokens)
    : undefined;
}

/**
 * Converts a token map to a CSS `:root { ... }` block with custom properties.
 * Returns `''` when the map is empty.
 */
export function tokensToCss(tokens: Map<string, string>): string {
  if (tokens.size === 0) return '';
  const props = Array.from(tokens.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) => `    --${cssVarIdent(name)}: ${value};`)
    .join('\n');
  return `:root {\n${props}\n  }`;
}

// ============================================================
// Rich token extraction — used by the tokens viewer UI
// ============================================================

export type TokenCategory =
  | 'color'
  | 'dimension'
  | 'spacing'
  | 'radius'
  | 'rotation'
  | 'typography'
  | 'stroke';

export interface TokenInfo {
  /** Raw token name (dots preserved — e.g. "colors.brand.500") */
  name: string;
  /** Top-level grouping for UI */
  category: TokenCategory;
  /** Attribute sub-group (e.g. "fill", "fontSize", "padding") */
  attribute: string;
  /** CSS-ready value preview (e.g. "#ff0000", "16px", "Inter", "1.5") */
  value: string;
  /** Whether value is numeric (px) for sorting within category */
  numericValue?: number;
  /** Shapes referencing this token (count only, to keep payload small) */
  usageCount: number;
}

type Acc = {
  category: TokenCategory;
  attribute: string;
  value: string;
  numericValue?: number;
  count: number;
};

function pxOrUndefined(n: number | undefined): string | undefined {
  return typeof n === 'number' ? `${n}px` : undefined;
}

function resolveTokenValue(
  attribute: string,
  shape: Shape,
): { category: TokenCategory; value: string; numericValue?: number } | undefined {
  switch (attribute) {
    case 'fill': {
      const color =
        shape.type === 'text'
          ? getFirstTextLeafFill(shape as TextShape)
          : shape.fills?.[0]?.fillColor;
      return color ? { category: 'color', value: color } : undefined;
    }
    case 'strokeColor': {
      const v = shape.strokes?.[0]?.strokeColor;
      return v ? { category: 'color', value: v } : undefined;
    }
    case 'strokeWidth':
    case 'strokeWidthTop':
    case 'strokeWidthRight':
    case 'strokeWidthBottom':
    case 'strokeWidthLeft': {
      const n = shape.strokes?.[0]?.strokeWidth;
      const v = pxOrUndefined(n);
      return v ? { category: 'stroke', value: v, numericValue: n } : undefined;
    }
    case 'x':
    case 'y': {
      const n = (shape as { x?: number; y?: number })[attribute];
      const v = pxOrUndefined(n);
      return v ? { category: 'dimension', value: v, numericValue: n } : undefined;
    }
    case 'opacity': {
      const n = shape.opacity ?? 1;
      return { category: 'dimension', value: String(n), numericValue: n };
    }
    case 'shadow': {
      const sh = (shape as { shadow?: Array<{ color?: { color?: string } }> }).shadow?.[0];
      return { category: 'color', value: sh?.color?.color ?? '' };
    }
    case 'r1':
    case 'r2':
    case 'r3':
    case 'r4': {
      const n = (shape as { r1?: number; r2?: number; r3?: number; r4?: number })[attribute];
      const v = pxOrUndefined(n);
      return v ? { category: 'radius', value: v, numericValue: n } : undefined;
    }
    case 'width':
    case 'height': {
      const n = (shape as { width?: number; height?: number })[attribute];
      const v = pxOrUndefined(n);
      return v ? { category: 'dimension', value: v, numericValue: n } : undefined;
    }
    case 'layoutItemMinW':
    case 'layoutItemMaxW':
    case 'layoutItemMinH':
    case 'layoutItemMaxH': {
      const n = (
        shape as {
          layoutItemMinW?: number;
          layoutItemMaxW?: number;
          layoutItemMinH?: number;
          layoutItemMaxH?: number;
        }
      )[attribute];
      const v = pxOrUndefined(n);
      return v ? { category: 'dimension', value: v, numericValue: n } : undefined;
    }
    case 'rowGap':
    case 'columnGap': {
      // Penpot stores gaps as `layoutGap: {rowGap, columnGap}`.
      const sh = shape as {
        layoutGap?: { rowGap?: number; columnGap?: number };
        layoutRowGap?: number;
        layoutColumnGap?: number;
      };
      const n =
        attribute === 'rowGap'
          ? (sh.layoutGap?.rowGap ?? sh.layoutRowGap)
          : (sh.layoutGap?.columnGap ?? sh.layoutColumnGap);
      const v = pxOrUndefined(n);
      return v ? { category: 'spacing', value: v, numericValue: n } : undefined;
    }
    case 'p1':
    case 'p2':
    case 'p3':
    case 'p4': {
      const pad = (shape as { layoutPadding?: Record<string, number> }).layoutPadding;
      const n = pad?.[attribute];
      const v = pxOrUndefined(n);
      return v ? { category: 'spacing', value: v, numericValue: n } : undefined;
    }
    case 'm1':
    case 'm2':
    case 'm3':
    case 'm4': {
      const mar = (shape as { layoutItemMargin?: Record<string, number> }).layoutItemMargin;
      const n = mar?.[attribute];
      const v = pxOrUndefined(n);
      return v ? { category: 'spacing', value: v, numericValue: n } : undefined;
    }
    case 'rotation': {
      const n = shape.rotation;
      return typeof n === 'number'
        ? { category: 'rotation', value: `${n}deg`, numericValue: n }
        : undefined;
    }
    case 'typography': {
      if (shape.type !== 'text') return undefined;
      const text = shape as TextShape;
      const family = findFirstLeaf(text, 'fontFamily' as keyof TextLeaf);
      const size = findFirstLeaf(text, 'fontSize' as keyof TextLeaf);
      const value = [family, size !== undefined ? `${String(size)}px` : undefined]
        .filter((x) => x !== undefined && x !== null && x !== '')
        .join(' ');
      return { category: 'typography', value };
    }
    case 'fontSize':
    case 'fontWeight':
    case 'lineHeight':
    case 'letterSpacing':
    case 'fontFamily':
    case 'textCase':
    case 'textDecoration': {
      if (shape.type !== 'text') return undefined;
      const text = shape as TextShape;
      const textLeafKey = attribute === 'textCase' ? 'textTransform' : attribute;
      const raw = findFirstLeaf(text, textLeafKey as keyof TextLeaf);
      if (raw === undefined || raw === null || raw === '') return undefined;
      const str = String(raw);
      const asNum = Number(str);
      if (attribute === 'fontSize' || attribute === 'letterSpacing') {
        const v = Number.isFinite(asNum) ? `${asNum}px` : str;
        return {
          category: 'typography',
          value: v,
          numericValue: Number.isFinite(asNum) ? asNum : undefined,
        };
      }
      return { category: 'typography', value: str };
    }
    default:
      return undefined;
  }
}

/**
 * Extract every token applied on the page — not just colors.
 *
 * One pass over `objects`. For each token reference we track the first resolved
 * value (so the UI has a preview) and the number of shapes that apply it.
 *
 * The return array is deliberately flat and compact (name / category / value /
 * numericValue? / usageCount) so it can be shipped to the client without the
 * full page payload.
 */
export function extractAllTokens(objects: Record<string, Shape>): TokenInfo[] {
  const acc = new Map<string, Acc>();

  for (const shape of Object.values(objects)) {
    const applied = shape.appliedTokens;
    if (!applied) continue;

    for (const attribute of Object.keys(applied) as (keyof typeof applied)[]) {
      const tokenName = applied[attribute];
      if (!tokenName) continue;

      const key = `${attribute}::${tokenName}`;
      const existing = acc.get(key);
      if (existing) {
        existing.count++;
        continue;
      }

      // Every applied attribute is listed, even when its value cannot be
      // previewed (unknown attribute, value missing on the shape).
      const resolved = resolveTokenValue(attribute, shape) ?? {
        category: 'dimension' as const,
        value: '',
      };

      acc.set(key, {
        category: resolved.category,
        attribute,
        value: resolved.value,
        numericValue: resolved.numericValue,
        count: 1,
      });
    }
  }

  const result: TokenInfo[] = [];
  for (const [key, v] of acc) {
    const idx = key.indexOf('::');
    const name = key.slice(idx + 2);
    result.push({
      name,
      category: v.category,
      attribute: v.attribute,
      value: trimFloatNoise(v.value),
      numericValue: v.numericValue,
      usageCount: v.count,
    });
  }
  return result;
}
