import { familyKey, penpotFontCatalog } from './catalog.ts';
import type {
  FontCatalog,
  FontEntry,
  FontRequest,
  FontStyle,
  FontVariant,
  ResolvedFont,
} from './types.ts';

/** Penpot's default text font (`default-text-attrs`): Source Sans Pro, id `sourcesanspro`. */
export const DEFAULT_FONT_ID = 'sourcesanspro';

/**
 * CSS generic families → the catalog family we write instead. Penpot has no
 * notion of generic families: a text always names one concrete font.
 */
export const GENERIC_FAMILY_MAP: Readonly<Record<string, string>> = {
  'sans-serif': DEFAULT_FONT_ID,
  'system-ui': DEFAULT_FONT_ID,
  'ui-sans-serif': DEFAULT_FONT_ID,
  'ui-rounded': DEFAULT_FONT_ID,
  '-apple-system': DEFAULT_FONT_ID,
  blinkmacsystemfont: DEFAULT_FONT_ID,
  serif: 'Source Serif 4',
  'ui-serif': 'Source Serif 4',
  monospace: 'Source Code Pro',
  'ui-monospace': 'Source Code Pro',
  cursive: 'Dancing Script',
  fantasy: DEFAULT_FONT_ID,
  math: DEFAULT_FONT_ID,
  emoji: 'Noto Color Emoji',
};

/**
 * Common system / commercial fonts that Penpot cannot serve → an open font
 * from the catalog with the same metrics (Arimo/Tinos/Cousine are metric
 * compatible with Arial/Times/Courier; Carlito/Caladea with Calibri/Cambria)
 * or the closest look. Used only as the suggestion when the family is missing.
 */
export const FAMILY_SUBSTITUTES: Readonly<Record<string, string>> = {
  arial: 'Arimo',
  helvetica: 'Arimo',
  'helvetica neue': 'Arimo',
  'liberation sans': 'Arimo',
  'times new roman': 'Tinos',
  times: 'Tinos',
  'liberation serif': 'Tinos',
  'courier new': 'Cousine',
  courier: 'Cousine',
  'liberation mono': 'Cousine',
  calibri: 'Carlito',
  cambria: 'Caladea',
  georgia: 'Gelasio',
  'segoe ui': 'Open Sans',
  'sf pro': 'Inter',
  'sf pro text': 'Inter',
  'sf pro display': 'Inter',
  'san francisco': 'Inter',
  verdana: 'Noto Sans',
  tahoma: 'Noto Sans',
  menlo: 'Source Code Pro',
  monaco: 'Source Code Pro',
  consolas: 'Source Code Pro',
  'sf mono': 'Source Code Pro',
};

/** Parse a CSS `font-weight` into 1..1000 (default 400). */
export function parseFontWeight(weight: number | string | undefined): number {
  if (weight === undefined || weight === null || weight === '') return 400;
  if (typeof weight === 'number') return Number.isFinite(weight) ? weight : 400;
  const w = weight.trim().toLowerCase();
  if (w === 'normal') return 400;
  if (w === 'bold') return 700;
  if (w === 'lighter') return 300;
  if (w === 'bolder') return 700;
  const n = Number(w);
  return Number.isFinite(n) && n > 0 ? n : 400;
}

/** `italic` and `oblique…` → italic; anything else → normal. */
export function parseFontStyle(style: string | undefined): FontStyle {
  if (!style) return 'normal';
  const s = style.trim().toLowerCase();
  return s === 'italic' || s.startsWith('oblique') ? 'italic' : 'normal';
}

/** Split a CSS font-family list (`'Inter', "Open Sans", sans-serif`) into clean names. */
export function splitFamilyList(family: string): string[] {
  const out: string[] = [];
  const re = /\s*(?:"([^"]*)"|'([^']*)'|([^,]+))\s*(?:,|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(family)) && m[0] !== '') {
    const name = (m[1] ?? m[2] ?? m[3] ?? '').trim().replace(/\s+/g, ' ');
    if (name) out.push(name);
  }
  return out;
}

/**
 * Pick the variant of `font` for `weight`/`style`.
 *
 * Exact weight+style wins. Otherwise, like CSS font matching, style comes
 * first: among variants with the requested style take the closest weight
 * (ties → the heavier one, as Penpot's `closest-variant` does); only when the
 * family has no variant in that style fall back to the closest weight of any
 * style.
 */
export function pickVariant(
  font: FontEntry,
  weight: number,
  style: FontStyle,
): { variant: FontVariant; exact: boolean } {
  const variants = font.variants;
  const exact = variants.find((v) => Number(v.weight) === weight && v.style === style);
  if (exact) return { variant: exact, exact: true };
  const sameStyle = variants.filter((v) => v.style === style);
  const pool = sameStyle.length > 0 ? sameStyle : variants;
  let best: FontVariant | undefined;
  let bestDist = Infinity;
  for (const v of pool) {
    const w = Number(v.weight);
    const d = Math.abs(w - weight);
    if (d < bestDist || (d === bestDist && best && w > Number(best.weight))) {
      best = v;
      bestDist = d;
    }
  }
  if (!best) throw new Error(`Font ${font.id} has no variants`);
  return { variant: best, exact: false };
}

function lookup(catalog: FontCatalog, name: string): FontEntry | undefined {
  const key = familyKey(name);
  return catalog.byKey.get(key)?.[0] ?? catalog.byId.get(name);
}

/** Loose key: no spaces, dashes or underscores (`OpenSans`, `open_sans` → `opensans`). */
const looseKey = (s: string) => familyKey(s).replace(/[\s_-]+/g, '');

function fuzzyLookup(catalog: FontCatalog, name: string): FontEntry | undefined {
  const target = looseKey(name);
  if (!target) return undefined;
  let prefix: FontEntry | undefined;
  for (const [key, list] of catalog.byKey) {
    const k = key.replace(/[\s_-]+/g, '');
    if (k === target) return list[0];
    // `Inter Display` → `Inter`, `Roboto Condensed Light` → `Roboto Condensed`.
    if (!prefix && target.startsWith(k) && k.length >= 4) prefix = list[0];
  }
  return prefix;
}

function resolved(
  font: FontEntry,
  variant: FontVariant,
  exact: boolean,
  warning?: string,
  suggestion?: string,
): ResolvedFont {
  return {
    fontId: font.id,
    fontFamily: font.family,
    fontVariantId: variant.id,
    fontWeight: variant.weight,
    fontStyle: variant.style,
    exact,
    ...(warning ? { warning } : {}),
    ...(suggestion ? { suggestion } : {}),
    font,
    variant,
  };
}

function describe(weight: number, style: FontStyle): string {
  return style === 'italic' ? `${weight} italic` : String(weight);
}

/**
 * Resolve a CSS-style font request to the Penpot attributes a text leaf stores.
 *
 * - Family matching is case- and quote-insensitive, and accepts the family,
 *   the display name (`Source Sans Pro`) or the font id (`gfont-inter`).
 *   Team (custom) fonts win over builtin, builtin over Google.
 * - A family list is tried in order; the first known family wins.
 * - CSS generic families map through {@link GENERIC_FAMILY_MAP}, unless an
 *   unknown family before them has a substitute (`Arial, sans-serif` →
 *   Arimo, as `Arial`).
 * - Missing family → a metric-compatible substitute ({@link FAMILY_SUBSTITUTES}),
 *   else a fuzzy name match, else Penpot's default (`sourcesanspro`); always with
 *   a `warning`.
 * - Missing variant → {@link pickVariant}, with a `warning`.
 */
export function resolveFont(
  request: FontRequest,
  catalog: FontCatalog = penpotFontCatalog(),
): ResolvedFont {
  const weight = parseFontWeight(request.weight);
  const style = parseFontStyle(request.style);
  const names = splitFamilyList(request.family ?? '');

  const withVariant = (font: FontEntry, familyWarning?: string, suggestion?: string) => {
    const { variant, exact } = pickVariant(font, weight, style);
    const parts: string[] = [];
    if (familyWarning) parts.push(familyWarning);
    if (!exact) {
      parts.push(
        `${font.name} has no ${describe(weight, style)} variant; using ${describe(Number(variant.weight), variant.style)} (${variant.id})`,
      );
    }
    return resolved(
      font,
      variant,
      exact && !familyWarning,
      parts.length ? parts.join('. ') : undefined,
      suggestion,
    );
  };

  const skipped: string[] = [];
  for (const name of names) {
    const direct = lookup(catalog, name);
    if (direct) {
      const note = skipped.length
        ? `font families ${skipped.map((s) => `"${s}"`).join(', ')} are not available in Penpot; used "${direct.name}" from the list`
        : undefined;
      return withVariant(direct, note);
    }
    const generic = GENERIC_FAMILY_MAP[name.toLowerCase()];
    // `Arial, sans-serif` takes Arial's substitute (Arimo), as `Arial` alone
    // does: the same family never maps two ways in one design
    const sub = generic && skipped.length ? FAMILY_SUBSTITUTES[familyKey(skipped[0]!)] : undefined;
    const subFont = sub ? lookup(catalog, sub) : undefined;
    if (subFont)
      return withVariant(
        subFont,
        `font family ${skipped.map((n) => `"${n}"`).join(', ')} is not available in Penpot; using the closest substitute "${subFont.name}"`,
        subFont.family,
      );
    if (generic) {
      const font = lookup(catalog, generic) ?? catalog.byId.get(DEFAULT_FONT_ID);
      if (font) {
        return withVariant(
          font,
          `generic family "${name}" has no Penpot equivalent; mapped to "${font.name}"`,
        );
      }
    }
    skipped.push(name);
  }

  const first = names[0] ?? '';
  const substitute = first ? FAMILY_SUBSTITUTES[familyKey(first)] : undefined;
  const sub = substitute ? lookup(catalog, substitute) : undefined;
  const fuzzy = !sub && first ? fuzzyLookup(catalog, first) : undefined;
  const fallback = sub ?? fuzzy ?? catalog.byId.get(DEFAULT_FONT_ID) ?? catalog.fonts[0];
  if (!fallback) throw new Error('Empty font catalog');
  const what = names.length
    ? `font family ${names.map((n) => `"${n}"`).join(', ')} is not available in Penpot`
    : 'no font family given';
  const how = sub
    ? `using the closest substitute "${fallback.name}"`
    : fuzzy
      ? `using the closest match "${fallback.name}"`
      : `using Penpot's default "${fallback.name}"`;
  return withVariant(fallback, `${what}; ${how}`, sub || fuzzy ? fallback.family : undefined);
}
