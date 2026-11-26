/**
 * Vertical font metrics read straight from an sfnt (TTF/OTF) file: what
 * FreeType (and so Skia, Penpot's WASM text engine) reports as ascent /
 * descent — the `hhea` table, falling back to OS/2 typo, then OS/2 win
 * metrics when `hhea` is empty.
 */

export interface FontMetrics {
  unitsPerEm: number;
  /** Positive, in font units. */
  ascender: number;
  /** Positive (distance below the baseline), in font units. */
  descender: number;
  lineGap: number;
}

/** Parse metrics from sfnt bytes; `null` for anything else (woff/woff2 or broken files). */
export function parseFontMetrics(bytes: Uint8Array): FontMetrics | null {
  if (bytes.byteLength < 12) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = view.getUint32(0);
  // 0x00010000 TrueType, 'OTTO' CFF, 'true' old Apple.
  if (tag !== 0x00010000 && tag !== 0x4f54544f && tag !== 0x74727565) return null;
  const numTables = view.getUint16(4);
  const tables = new Map<string, number>();
  for (let i = 0; i < numTables; i++) {
    const rec = 12 + i * 16;
    if (rec + 16 > bytes.byteLength) return null;
    const name = String.fromCharCode(
      view.getUint8(rec),
      view.getUint8(rec + 1),
      view.getUint8(rec + 2),
      view.getUint8(rec + 3),
    );
    tables.set(name, view.getUint32(rec + 8));
  }
  const head = tables.get('head');
  const hhea = tables.get('hhea');
  if (head === undefined) return null;
  const unitsPerEm = view.getUint16(head + 18);
  if (!unitsPerEm) return null;

  if (hhea !== undefined) {
    const ascender = view.getInt16(hhea + 4);
    const descender = view.getInt16(hhea + 6);
    const lineGap = view.getInt16(hhea + 8);
    if (ascender !== 0 || descender !== 0) {
      return { unitsPerEm, ascender, descender: -descender, lineGap };
    }
  }
  const os2 = tables.get('OS/2');
  if (os2 !== undefined) {
    const typoAsc = view.getInt16(os2 + 68);
    const typoDesc = view.getInt16(os2 + 70);
    const typoGap = view.getInt16(os2 + 72);
    if (typoAsc !== 0 || typoDesc !== 0) {
      return { unitsPerEm, ascender: typoAsc, descender: -typoDesc, lineGap: typoGap };
    }
    return {
      unitsPerEm,
      ascender: view.getUint16(os2 + 74),
      descender: view.getUint16(os2 + 76),
      lineGap: 0,
    };
  }
  return null;
}
