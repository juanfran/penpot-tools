/**
 * Font files as Penpot's dashboard uploads them (spec:
 * frontend/src/app/main/data/fonts.cljs `parse-font-mtype`,
 * `prepare-font-entry`, `resolve-font-metadata`; common/src/app/common/media.cljc
 * `parse-font-family`, `parse-font-weight`, `parse-font-style`): the type from
 * the first four bytes, the family and subfamily from the font's `name`
 * table, and the weight / style read off the subfamily (else the file name).
 *
 * The dashboard cannot read a WOFF2's names (opentype.js) and falls back on
 * the file name; this reader decompresses WOFF2 (Brotli) and WOFF (zlib)
 * tables and reads them.
 */
import { brotliDecompressSync, inflateSync } from 'node:zlib';

export type FontMime = 'font/ttf' | 'font/otf' | 'font/woff' | 'font/woff2';

/** Penpot's accepted signatures: `OTTO`, `00 01 00 00`, `wOFF`, `wOF2`. */
export function sniffFontType(b: Uint8Array): FontMime | undefined {
  if (b.length < 4) return undefined;
  const sig = String.fromCharCode(b[0]!, b[1]!, b[2]!, b[3]!);
  if (sig === 'OTTO') return 'font/otf';
  if (b[0] === 0 && b[1] === 1 && b[2] === 0 && b[3] === 0) return 'font/ttf';
  if (sig === 'wOFF') return 'font/woff';
  if (sig === 'wOF2') return 'font/woff2';
  return undefined;
}

export interface FontNames {
  /** Typographic family (name id 16), else the family (1). */
  family?: string;
  /** Typographic subfamily (17), else the subfamily (2): `Bold Italic`. */
  subfamily?: string;
}

const u16 = (b: Uint8Array, o: number) => (b[o]! << 8) | b[o + 1]!;
const u32 = (b: Uint8Array, o: number) =>
  ((b[o]! << 24) >>> 0) + (b[o + 1]! << 16) + (b[o + 2]! << 8) + b[o + 3]!;
const tag = (b: Uint8Array, o: number) =>
  String.fromCharCode(b[o]!, b[o + 1]!, b[o + 2]!, b[o + 3]!);

/** The family and subfamily a font file names itself; `{}` when it cannot be read. */
export function readFontNames(bytes: Uint8Array): FontNames {
  try {
    const name = nameTable(bytes);
    return name ? parseNameTable(name) : {};
  } catch {
    return {};
  }
}

function nameTable(b: Uint8Array): Uint8Array | undefined {
  const type = sniffFontType(b);
  if (type === 'font/ttf' || type === 'font/otf') {
    const n = u16(b, 4);
    for (let i = 0; i < n; i++) {
      const r = 12 + i * 16;
      if (tag(b, r) === 'name') return b.subarray(u32(b, r + 8), u32(b, r + 8) + u32(b, r + 12));
    }
    return undefined;
  }
  if (type === 'font/woff') {
    const n = u16(b, 12);
    for (let i = 0; i < n; i++) {
      const r = 44 + i * 20;
      if (tag(b, r) !== 'name') continue;
      const data = b.subarray(u32(b, r + 4), u32(b, r + 4) + u32(b, r + 8));
      return u32(b, r + 8) < u32(b, r + 12) ? new Uint8Array(inflateSync(data)) : data;
    }
    return undefined;
  }
  if (type === 'font/woff2') return woff2NameTable(b);
  return undefined;
}

/** WOFF2's known table tags, by their 6-bit index (the spec's table). */
const WOFF2_TAGS = (
  'cmap head hhea hmtx maxp name OS/2 post cvt_ fpgm glyf loca prep CFF_ VORG EBDT EBLC gasp ' +
  'hdmx kern LTSH PCLT VDMX vhea vmtx BASE GDEF GPOS GSUB EBSC JSTF MATH CBDT CBLC COLR CPAL ' +
  'SVG_ sbix acnt avar bdat bloc bsln cvar fdsc feat fmtx fvar gvar hsty just lcar mort morx ' +
  'opbd prop trak Zapf Silf Glat Gloc Feat Sill'
)
  .split(' ')
  .map((t) => t.replace('_', ' '));

function woff2NameTable(b: Uint8Array): Uint8Array | undefined {
  if (tag(b, 4) === 'ttcf') return undefined; // a collection: not one font
  const n = u16(b, 12);
  const compressed = u32(b, 20);
  let o = 48;
  const base128 = () => {
    let v = 0;
    for (let i = 0; i < 5; i++) {
      const x = b[o++]!;
      v = v * 128 + (x & 0x7f);
      if (!(x & 0x80)) return v;
    }
    throw new Error('bad UIntBase128');
  };
  const tables: Array<{ tag: string; length: number }> = [];
  for (let i = 0; i < n; i++) {
    const flags = b[o++]!;
    let t = WOFF2_TAGS[flags & 0x3f];
    if ((flags & 0x3f) === 0x3f) {
      t = tag(b, o);
      o += 4;
    }
    const orig = base128();
    const version = (flags >> 6) & 3;
    // glyf / loca are transformed with version 0, every other table with a non-zero one
    const transformed = t === 'glyf' || t === 'loca' ? version === 0 : version !== 0;
    tables.push({ tag: t ?? '', length: transformed ? base128() : orig });
  }
  const data = new Uint8Array(brotliDecompressSync(b.subarray(o, o + compressed)));
  let at = 0;
  for (const t of tables) {
    if (t.tag === 'name') return data.subarray(at, at + t.length);
    at += t.length;
  }
  return undefined;
}

function parseNameTable(t: Uint8Array): FontNames {
  const count = u16(t, 2);
  const strings = u16(t, 4);
  // nameId → candidates, best first: Windows English, Mac English, any Unicode
  const found = new Map<number, Array<{ rank: number; value: string }>>();
  for (let i = 0; i < count; i++) {
    const r = 6 + i * 12;
    const platform = u16(t, r);
    const lang = u16(t, r + 4);
    const id = u16(t, r + 6);
    if (![1, 2, 16, 17].includes(id)) continue;
    const s = t.subarray(strings + u16(t, r + 10), strings + u16(t, r + 10) + u16(t, r + 8));
    let value: string;
    let rank: number;
    if (platform === 3 || platform === 0) {
      value = new TextDecoder('utf-16be').decode(s);
      rank = platform === 3 && lang === 0x409 ? 0 : 2;
    } else if (platform === 1) {
      value = new TextDecoder('latin1').decode(s);
      rank = lang === 0 ? 1 : 3;
    } else continue;
    const list = found.get(id) ?? [];
    list.push({ rank, value: value.trim() });
    found.set(id, list);
  }
  const best = (id: number) =>
    (found.get(id) ?? []).filter((x) => x.value).sort((a, b) => a.rank - b.rank)[0]?.value;
  const family = best(16) ?? best(1);
  const subfamily = best(17) ?? best(2);
  return { ...(family ? { family } : {}), ...(subfamily ? { subfamily } : {}) };
}

// ---------------------------------------------------------------------------
// Family / weight / style (Penpot's parse-font-* rules)
// ---------------------------------------------------------------------------

export type FontWeight = 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900 | 950;

/** `BoldItalic` → `Bold Italic`; a trailing `-VF` / `_v2` dropped. */
function normalizeFontName(s: string): string {
  return s
    .replace(
      /(black|bold|heavy|solid|medium|light|thin|hairline|regular|normal)(italic|oblique)(?=[-_\s]|$)/gi,
      '$1 $2',
    )
    .replace(/[-_\s]+(?:vf|v[0-9]+)$/i, '');
}

const TOKEN_END = '(?=(?:[-_\\s]|$|italic\\b|oblique\\b))';
const WEIGHTS: Array<[string, FontWeight]> = [
  ['hairline|thin', 100],
  ['extra\\s*light|ultra\\s*light', 200],
  ['light', 300],
  ['normal|regular', 400],
  ['medium', 500],
  ['semi\\s*bold|demi\\s*bold', 600],
  ['extra\\s*bold|ultra\\s*bold', 800],
  ['bold', 700],
  ['extra\\s*black|ultra\\s*black', 950],
  ['black|heavy|solid', 900],
];

/** A subfamily (or file name) → its weight; 400 when it names none. */
export function weightFromVariantName(variant: string | undefined): FontWeight {
  const v = normalizeFontName(variant ?? '');
  for (const [words, w] of WEIGHTS)
    if (new RegExp(`(?:^|[-_\\s])(${words})${TOKEN_END}`, 'i').test(v)) return w;
  return 400;
}

export function styleFromVariantName(variant: string | undefined): 'normal' | 'italic' {
  const v = normalizeFontName(variant ?? '');
  return /(?:^|[-_\s])(italic|oblique)(?:[-_\s]|$)/i.test(v) || /(?:italic|oblique)$/i.test(v)
    ? 'italic'
    : 'normal';
}

const VARIANT_TOKENS =
  'extra\\s*black|ultra\\s*black|extra\\s*bold|ultra\\s*bold|semi\\s*bold|demi\\s*bold|' +
  'extra\\s*light|ultra\\s*light|hairline|thin|light|normal|regular|medium|bold|black|heavy|solid|italic|oblique';

/** A file name without its extension → the family (weight / style words dropped). */
export function familyFromFileName(baseName: string): string {
  const stripped = normalizeFontName(baseName)
    .replace(new RegExp(`(^|[-_\\s])(${VARIANT_TOKENS})(?=[-_\\s]|$)`, 'gi'), '$1')
    .replace(/[-_\s]+/g, ' ')
    .trim();
  return stripped || baseName;
}

export interface FontFileMeta {
  family: string;
  weight: FontWeight;
  style: 'normal' | 'italic';
  /** The subfamily as the font names it (Penpot's `variant-name`). */
  variantName?: string;
}

/** Penpot's `resolve-font-metadata`: the font's names win, the file name fills in. */
export function fontFileMeta(names: FontNames, fileName: string): FontFileMeta {
  const base = fileName.replace(/\.[^.]+$/, '');
  const variant = names.subfamily?.trim() || undefined;
  const source = variant ?? base;
  return {
    family: names.family?.trim() || familyFromFileName(base),
    weight: weightFromVariantName(source),
    style: styleFromVariantName(source),
    ...(variant ? { variantName: variant } : {}),
  };
}
