import type { FontEntry, FontVariant } from './types.ts';

/**
 * How the Penpot frontend loads fonts (spec: frontend/src/app/main/fonts.cljs,
 * frontend/src/app/render_wasm/api/fonts.cljs):
 *
 * | backend | WASM renderer (TTF)                                  | SVG renderer (@font-face)                         |
 * | ------- | ---------------------------------------------------- | ------------------------------------------------- |
 * | builtin | `<base>/fonts/<ttf-url>`                             | `<base>/fonts/<family>-<suffix or id>.woff`       |
 * | google  | gstatic TTF via `<base>/internal/gfonts/font/<path>` | CSS from `<base>/internal/gfonts/css?family=F:v,…` |
 * | custom  | `<base>/assets/by-id/<ttf-file-id>` (auth)           | `<base>/assets/by-id/<woff1-file-id>` (auth)      |
 *
 * We measure with the TTF (same bytes as the WASM renderer, no unicode-range
 * subsetting). The other formats are exposed for callers that want them.
 */

export interface FontFileRef {
  /** Absolute URL on the Penpot instance. */
  url: string;
  /** Path relative to the public URI. */
  path: string;
  format: 'truetype' | 'woff' | 'woff2' | 'opentype';
  /** Needs `Authorization: Token …` (custom fonts under `/assets`). */
  auth: boolean;
}

const trimBase = (base: string) => base.replace(/\/+$/, '');

/**
 * Best file to load `variant` from: TTF first (what the WASM renderer uses),
 * then woff2, then woff. `null` when the catalog has no file for it.
 */
export function fontFileFor(
  font: FontEntry,
  variant: FontVariant,
  baseUrl: string,
): FontFileRef | null {
  const { ttf, woff2, woff } = variant.files;
  const pick: [string, FontFileRef['format']] | null = ttf
    ? [ttf, ttf.endsWith('.otf') ? 'opentype' : 'truetype']
    : woff2
      ? [woff2, 'woff2']
      : woff
        ? [woff, 'woff']
        : null;
  if (!pick) return null;
  const [path, format] = pick;
  return {
    url: `${trimBase(baseUrl)}/${path}`,
    path,
    format,
    auth: font.backend === 'custom' || path.startsWith('assets/'),
  };
}

/**
 * The Google Fonts CSS the SVG renderer requests through Penpot's proxy
 * (`internal/gfonts/css?family=<Family>:<v1>,<v2>&display=block`). Its
 * `fonts.gstatic.com/s` URLs must be rewritten to `<base>/internal/gfonts/font`.
 */
export function googleFontsCssUrl(
  family: string,
  variantIds: readonly string[],
  baseUrl: string,
): string {
  return `${trimBase(baseUrl)}/internal/gfonts/css?family=${family}:${variantIds.join(',')}&display=block`;
}

/** Rewrite gstatic URLs in Google CSS to Penpot's font proxy, like `gstatic->proxy-url`. */
export function gstaticToProxy(css: string, baseUrl: string): string {
  return css.replaceAll('https://fonts.gstatic.com/s', `${trimBase(baseUrl)}/internal/gfonts/font`);
}

const cssString = (s: string) => `"${s.replace(/["\\]/g, '\\$&')}"`;

/** One `@font-face` rule for a variant, under the family name Penpot uses. */
export function fontFaceRule(
  font: FontEntry,
  variant: FontVariant,
  src: string,
  format: string,
): string {
  return (
    `@font-face{font-family:${cssString(font.family)};font-style:${variant.style};` +
    `font-weight:${variant.weight};font-display:block;src:url(${cssString(src)}) format(${cssString(format)});}`
  );
}
