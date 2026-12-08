/**
 * `data-tokens="slot:token, slot:token"` on import: the applied tokens
 * get_html({editable:true}) prints where CSS cannot show them (a typography,
 * a token whose value differs from the style's). Each one is applied as
 * Penpot's apply-token does: linked on the slot, and its value written.
 *
 * - Values that lay something out or style text are forced on the element
 *   while measuring (`dataTokensCss`: `!important` CSS, text properties
 *   inherited by everything inside, as Penpot writes every run), so the boxes
 *   and the text content are the token's.
 * - Colours (`fill`, `strokeColor`) depend on what the element becomes (a
 *   text's fill is its colour, a board's its background): written on the
 *   built shape (`tokens/apply.ts`).
 * - The link itself is a claim like `var()` (`dataTokenClaims`), after the
 *   element's CSS ones, so it wins; the linker checks the token exists, its
 *   type fits the slot and the layer takes it (warned otherwise).
 */
import { attrValuesInHtml } from '../build/typography';
import type { TokenClaim } from './extract';
import { TokenLinker, type CatalogToken, type TokenCatalog } from './link';

export const DATA_TOKENS_ATTR = 'data-tokens';

/**
 * `slot:name` pairs of a `data-tokens` value, in order. An entry without a
 * slot (`"color.accent"`) comes back with slot `''`, so the claims can warn.
 */
export function parseDataTokens(value: string | undefined): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const part of (value ?? '').split(',')) {
    const i = part.indexOf(':');
    if (i < 0) {
      if (part.trim()) out.push(['', part.trim()]);
      continue;
    }
    const slot = part.slice(0, i).trim();
    const name = part.slice(i + 1).trim();
    if (slot && name) out.push([slot, name]);
  }
  return out;
}

/** Slots whose value is one CSS property of the element itself. */
const BOX_CSS: Record<string, string> = {
  r1: 'border-top-left-radius',
  r2: 'border-top-right-radius',
  r3: 'border-bottom-right-radius',
  r4: 'border-bottom-left-radius',
  p1: 'padding-top',
  p2: 'padding-right',
  p3: 'padding-bottom',
  p4: 'padding-left',
  m1: 'margin-top',
  m2: 'margin-right',
  m3: 'margin-bottom',
  m4: 'margin-left',
  rowGap: 'row-gap',
  columnGap: 'column-gap',
  width: 'width',
  height: 'height',
  layoutItemMinW: 'min-width',
  layoutItemMaxW: 'max-width',
  layoutItemMinH: 'min-height',
  layoutItemMaxH: 'max-height',
  opacity: 'opacity',
  strokeWidth: 'border-width',
  strokeWidthTop: 'border-top-width',
  strokeWidthRight: 'border-right-width',
  strokeWidthBottom: 'border-bottom-width',
  strokeWidthLeft: 'border-left-width',
};

/** Text slots (the texts at and below the element take them). */
export const TEXT_SLOTS = new Set([
  'typography',
  'fontSize',
  'fontFamily',
  'fontWeight',
  'lineHeight',
  'letterSpacing',
  'textCase',
  'textDecoration',
]);

/** Colour slots, written on the built shape. */
export const COLOR_SLOTS = new Set(['fill', 'strokeColor']);

/** Slots linked whose value import does not write (warned). */
const LINK_ONLY = new Set(['shadow', 'rotation', 'x', 'y']);

const TEXT_PROPS = [
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'line-height',
  'letter-spacing',
  'text-transform',
  'text-decoration-line',
];

function isKnownSlot(slot: string): boolean {
  return slot in BOX_CSS || TEXT_SLOTS.has(slot) || COLOR_SLOTS.has(slot) || LINK_ONLY.has(slot);
}

/** `700 italic` → weight and style declarations. */
function weightDecls(v: string): Record<string, string> {
  const out: Record<string, string> = {};
  const parts = v.trim().split(/\s+/);
  const weight = parts.find((p) => /^\d+$/.test(p) || /^(normal|bold|lighter|bolder)$/i.test(p));
  if (weight) out['font-weight'] = weight;
  if (parts.some((p) => /^italic$/i.test(p))) out['font-style'] = 'italic';
  return out;
}

/** CSS declarations a text slot's token stands for. */
function textDecls(slot: string, t: CatalogToken): Record<string, string> {
  if (slot === 'typography') return { ...t.css };
  const v = t.value;
  if (v === undefined) return {};
  switch (slot) {
    case 'fontSize':
      return { 'font-size': v };
    case 'fontFamily':
      return { 'font-family': v };
    case 'fontWeight':
      return weightDecls(v);
    case 'lineHeight':
      return { 'line-height': v };
    case 'letterSpacing':
      return { 'letter-spacing': /^-?[\d.]+$/.test(v) ? `${v}px` : v };
    case 'textCase':
      return { 'text-transform': v };
    case 'textDecoration':
      return { 'text-decoration-line': v === 'strike-through' ? 'line-through' : v };
  }
  return {};
}

const cssString = (s: string) =>
  `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\a ')}"`;

export interface DataTokensCss {
  /** Rules forcing the tokens' values on the elements that apply them ('' when none). */
  css: string;
  /** Font families those rules use (loaded like the page's own). */
  families: string[];
}

/**
 * The CSS that lays the page out with the `data-tokens` values: per distinct
 * attribute value, its box values on the element and its text values on the
 * element and everything inside it (`!important`, after the author's CSS).
 */
export function dataTokensCss(html: string, catalog: TokenCatalog | undefined): DataTokensCss {
  if (!catalog) return { css: '', families: [] };
  const linker = new TokenLinker(catalog);
  const rules: string[] = [];
  const families = new Set<string>();
  for (const value of attrValuesInHtml(html, DATA_TOKENS_ATTR)) {
    const box: Record<string, string> = {};
    const text: Record<string, string> = {};
    for (const [slot, name] of parseDataTokens(value)) {
      const t = linker.find(name);
      if (!t) continue;
      if (TEXT_SLOTS.has(slot)) Object.assign(text, textDecls(slot, t));
      else if (BOX_CSS[slot] && t.value !== undefined && !/[;{}]/.test(t.value))
        box[BOX_CSS[slot]] = t.value;
    }
    const fam = text['font-family'];
    if (fam) for (const f of fam.split(',')) families.add(f.trim().replace(/^["']|["']$/g, ''));
    const sel = `[${DATA_TOKENS_ATTR}=${cssString(value)}]`;
    const own = { ...box, ...text };
    const decls = Object.entries(own)
      .filter(([, v]) => !/[;{}]/.test(v))
      .map(([p, v]) => `${p}: ${v} !important`);
    if (decls.length) rules.push(`${sel} { ${decls.join('; ')}; }`);
    const inherit = TEXT_PROPS.filter((p) => p in text);
    if (text['font-weight'] && !text['font-style']) inherit.push('font-style');
    if (inherit.length)
      rules.push(`${sel} * { ${inherit.map((p) => `${p}: inherit !important`).join('; ')}; }`);
  }
  return { css: rules.join('\n'), families: [...families] };
}

export interface DataTokenClaims {
  box: TokenClaim[];
  text: TokenClaim[];
}

/**
 * Claims of an element's `data-tokens` (after its CSS ones: they win). Text
 * slots go to the texts at and below it; `fill` is a text's colour when the
 * element is a text, else its background. Unknown slots are warned.
 */
export function dataTokenClaims(
  value: string | undefined,
  isText: boolean,
  warn: (w: string) => void,
): DataTokenClaims {
  const box: TokenClaim[] = [];
  const text: TokenClaim[] = [];
  for (const [slot, name] of parseDataTokens(value)) {
    if (!slot) {
      warn(
        `data-tokens "${name}" has no slot: write it as slot:token ("fill:${name}", "typography:${name}", "p1:${name}"…); not linked`,
      );
      continue;
    }
    if (!isKnownSlot(slot)) {
      warn(
        `data-tokens "${slot}" is not a token attribute (fill, strokeColor, r1…r4, p1…p4, m1…m4, rowGap, columnGap, width, height, opacity, strokeWidth, typography, fontSize…); "${name}" not linked`,
      );
      continue;
    }
    const claim: TokenClaim = { prop: 'data-tokens', attrs: [slot], ref: { css: name } };
    if (TEXT_SLOTS.has(slot) || (slot === 'fill' && isText)) text.push(claim);
    else box.push(claim);
    if (LINK_ONLY.has(slot))
      warn(
        `data-tokens "${slot}:${name}": linked, but import does not write a ${slot} token's value: the layer keeps its CSS one`,
      );
  }
  return { box, text };
}
