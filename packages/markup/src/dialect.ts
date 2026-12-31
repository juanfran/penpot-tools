/**
 * The markup dialect: the `data-*` attributes that carry what CSS cannot
 * express, and how CSS properties are classified by the patch planner.
 */

export const ATTR = {
  id: 'data-id',
  type: 'data-type',
  name: 'data-name',
  /** `"<h> <v>"`, each `fix | fill | auto` (layoutItemHSizing / VSizing). Absent = `fix fix`. */
  sizing: 'data-sizing',
  /** Text grow type: `auto-width | auto-height | fixed`. Absent = `fixed`. */
  grow: 'data-grow',
  /** Library typography applied to the whole text (path / name). */
  typography: 'data-typography',
  /**
   * Component (`path / name`, or `id:<uuid>`) of a copy root. On a new
   * element: a copy of that component (`instances.ts`); changed on a copy:
   * a swap.
   */
  component: 'data-component',
  /**
   * A component main: `data-main="Icon / Wave"` (its name); empty on the
   * variants of a `data-variants` set (they take the set's name). On a new
   * element (import): makes it a new component (`declare.ts`).
   */
  main: 'data-main',
  /** A variant set board (`data-variants="Button"`): its children are its variants. */
  variants: 'data-variants',
  /**
   * Variant properties `"Prop=Value, Prop2=Value2"`: on a copy, picks /
   * switches its variant; on a variant main, its values.
   */
  variant: 'data-variant',
  hidden: 'data-hidden',
  locked: 'data-locked',
  /** A boolean's operation: `union | difference | intersection | exclude` (changeable). */
  bool: 'data-bool',
  /** A masked group (its first, bottom child is the mask); added / removed = mask / unmask. */
  mask: 'data-mask',
  /** Applied tokens the style cannot show: `"slot:token-name, slot:token-name"`. */
  tokens: 'data-tokens',
  /** The strokes after the first (CSS shows the first): `"outer 6px solid #00f, …"` (strokes.ts). */
  strokes: 'data-strokes',
} as const;

/**
 * Never written as-is by the patch planner: a copy's component / variant go
 * through instances.ts; mains and sets are declared on import (declare.ts).
 */
export const READ_ONLY_ATTRS = new Set<string>([
  ATTR.component,
  ATTR.main,
  ATTR.variant,
  ATTR.variants,
]);

/** Value used for elided path data (`d="…"`): unchanged on patch. */
export const ELIDED = '…';

export const LEGEND =
  '<!-- penpot markup: data-id = existing layer (keep it to edit; omit it on new elements). ' +
  'data-type: shape kind (read-only; absent on an existing layer = board). data-sizing="h v" fix|fill|auto (flex/grid children, hug; implied auto auto for auto-width texts). ' +
  'data-grow: text auto-width|auto-height. data-hidden, data-locked: flags. ' +
  'data-strokes="outer 6px solid #00f, …": the strokes after the first (border / ring / svg stroke), in Penpot order. ' +
  "data-bool: a boolean's operation union|difference|intersection|exclude (its children are drawn as its <path>). data-mask: masked group, its first child is the mask. " +
  'Omitted CSS = its CSS default (flex row, align-items stretch, justify-content flex-start, text-align left, font-weight 400). ' +
  'data-typography: library typography. data-component (+data-variant) = component copy: a new element with it is a new copy (children with data-name override its layers); changing data-variant switches it. data-main="Name" = component main; data-variants="Set" = variant set (children: data-main + data-variant="Prop=Value"); new ones only on import. ' +
  'data-tokens="slot:token": applied tokens; var(--token, value) applies a token. ' +
  'd="…": path data elided (leave it as is). Children of display:flex are listed in visual order. -->';

/** Properties that only paint: changing them never moves anything. */
export const PAINT_PROPS = new Set([
  'background',
  'background-color',
  'background-image',
  'background-size',
  'background-position',
  'background-repeat',
  'border',
  'border-color',
  'border-style',
  'border-width',
  'border-top',
  'border-right',
  'border-bottom',
  'border-left',
  ...['top', 'right', 'bottom', 'left'].flatMap((side) =>
    ['width', 'style', 'color'].map((part) => `border-${side}-${part}`),
  ),
  'box-shadow',
  'outline',
  'outline-width',
  'outline-style',
  'outline-color',
  'outline-offset',
  'border-radius',
  'border-top-left-radius',
  'border-top-right-radius',
  'border-bottom-right-radius',
  'border-bottom-left-radius',
  'opacity',
  'mix-blend-mode',
  'filter',
  'backdrop-filter',
  'overflow',
  'color',
  'cursor',
]);

/** Text properties (read on `<p>` / `<span>` inside a text element). */
export const TEXT_PROPS = new Set([
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'line-height',
  'letter-spacing',
  'text-align',
  'direction',
  'text-decoration',
  'text-decoration-line',
  'text-transform',
  'color',
]);

/** Inheritable text properties (cascade from ancestors for new text). */
export const INHERITED_TEXT_PROPS = new Set([
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'line-height',
  'letter-spacing',
  'text-align',
  'direction',
  'text-transform',
  'color',
]);

/** Paragraph-level text properties in Penpot. */
export const PARAGRAPH_PROPS = new Set(['text-align', 'direction', 'line-height']);

/** Geometry: resolved by measuring, never mapped directly. */
export const GEOMETRY_PROPS = new Set([
  'left',
  'top',
  'right',
  'bottom',
  'inset',
  'width',
  'height',
  'position',
  'transform',
  'flex-shrink',
  'flex-basis',
  'white-space',
  'box-sizing',
]);

export const LAYOUT_CONTAINER_PROPS = new Set([
  'display',
  'flex-direction',
  'flex-wrap',
  'align-items',
  'align-content',
  'justify-content',
  'justify-items',
  'gap',
  'row-gap',
  'column-gap',
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'grid-template-columns',
  'grid-template-rows',
  'grid-auto-flow',
]);

export const LAYOUT_ITEM_PROPS = new Set([
  'flex',
  'flex-grow',
  'align-self',
  'justify-self',
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'min-width',
  'max-width',
  'min-height',
  'max-height',
  'z-index',
  'grid-row-start',
  'grid-row-end',
  'grid-column-start',
  'grid-column-end',
  'grid-row',
  'grid-column',
  'grid-area',
]);

export type Sizing = 'fix' | 'fill' | 'auto';

export function parseSizing(v: string | undefined): [Sizing, Sizing] | null {
  if (v === undefined) return null;
  const parts = v.trim().split(/\s+/);
  const ok = (s: string | undefined): s is Sizing => s === 'fix' || s === 'fill' || s === 'auto';
  if (parts.length === 1 && ok(parts[0])) return [parts[0], parts[0]];
  if (parts.length === 2 && ok(parts[0]) && ok(parts[1])) return [parts[0], parts[1]];
  return null;
}

/** `"slot:name, slot:name"` ⇄ record. `warn` hears of an entry without a slot. */
export function parseTokenList(
  v: string | undefined,
  warn?: (w: string) => void,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!v) return out;
  for (const part of v.split(',')) {
    const idx = part.indexOf(':');
    if (idx === -1) {
      const name = part.trim();
      if (name)
        warn?.(
          `data-tokens "${name}" has no slot: write it as slot:token ("fill:${name}", "typography:${name}", "p1:${name}"…); not linked`,
        );
      continue;
    }
    const k = part.slice(0, idx).trim();
    const name = part.slice(idx + 1).trim();
    if (k && name) out[k] = name;
  }
  return out;
}

export function formatTokenList(rec: Record<string, string>): string {
  return Object.keys(rec)
    .sort()
    .map((k) => `${k}:${rec[k]}`)
    .join(', ');
}
