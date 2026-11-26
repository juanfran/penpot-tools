/**
 * Font catalog model. Mirrors the shape of Penpot's in-memory font database
 * (`app.main.fonts/fontsdb`): one entry per font id, each with its variants.
 */

/** Where a font comes from. Decides its id prefix and how its files are served. */
export type FontBackend = 'builtin' | 'google' | 'custom';

export type FontStyle = 'normal' | 'italic';

export interface FontVariant {
  /** Stored as `fontVariantId` in text content (`regular`, `700italic`, `bold`, `normal-400`…). */
  id: string;
  /** Display name (`700 Italic`). */
  name: string;
  /** Numeric weight as a string, the way Penpot stores `fontWeight` (`"700"`). */
  weight: string;
  style: FontStyle;
  /**
   * Font files, as paths relative to the Penpot public URI (no leading slash).
   * `ttf` is the file Penpot's WASM renderer loads; `woff` is what the SVG
   * renderer's `@font-face` points at for builtin/custom fonts.
   */
  files: { ttf?: string; woff?: string; woff2?: string };
}

export interface FontEntry {
  /** Stored as `fontId`: `sourcesanspro`, `gfont-<slug>`, `custom-<uuid>`. */
  id: string;
  /**
   * Stored as `fontFamily` in content, and the CSS family name Penpot registers
   * the `@font-face` rules under (`Inter`, `sourcesanspro`, a custom family…).
   */
  family: string;
  /** Human name (`Source Sans Pro` for the builtin font, else = family). */
  name: string;
  backend: FontBackend;
  /** Google category (`sans-serif`, `serif`, `monospace`, `display`, `handwriting`). */
  category?: string;
  variants: FontVariant[];
  /** True when loading its files needs the Penpot token (custom fonts live under `/assets`). */
  requiresAuth?: boolean;
}

export interface FontCatalog {
  readonly fonts: readonly FontEntry[];
  /** By `fontId`. */
  readonly byId: ReadonlyMap<string, FontEntry>;
  /** Lowercased family / name / id → entries (custom first, then builtin, then google). */
  readonly byKey: ReadonlyMap<string, readonly FontEntry[]>;
}

/** One row of the `get-font-variants` RPC response (JSON API, camelCase). */
export interface TeamFontVariantRow {
  id: string;
  teamId?: string;
  fontId: string;
  fontFamily: string;
  fontWeight: number | string;
  fontStyle: string;
  variantName?: string | null;
  woff1FileId?: string | null;
  woff2FileId?: string | null;
  ttfFileId?: string | null;
  otfFileId?: string | null;
}

export interface FontRequest {
  /** CSS-ish family: `Inter`, `"Open Sans"`, `'Inter', sans-serif`, `gfont-inter`, `sans-serif`. */
  family: string;
  /** 100..900, or `normal` / `bold` / `lighter` / `bolder`. Default 400. */
  weight?: number | string;
  /** `normal` / `italic` / `oblique`. Default `normal`. */
  style?: string;
}

export interface ResolvedFont {
  fontId: string;
  fontFamily: string;
  fontVariantId: string;
  fontWeight: string;
  fontStyle: FontStyle;
  /** True when both family and variant matched what was asked. */
  exact: boolean;
  /** Human-readable explanation when something was substituted. */
  warning?: string;
  /** Closest family name when the requested one is unknown (also used for the output). */
  suggestion?: string;
  font: FontEntry;
  variant: FontVariant;
}
