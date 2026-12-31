/**
 * Font files as Penpot's dashboard reads them: the type from the bytes, the
 * names from the `name` table of TTF / OTF / WOFF / WOFF2 (built here, no
 * fixture files), weight and style from the subfamily, else the file name.
 */
import { brotliCompressSync, deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  fontFileMeta,
  familyFromFileName,
  styleFromVariantName,
  weightFromVariantName,
  readFontNames,
  sniffFontType,
} from './font-file.ts';
import { ascii, be16, be32, nameTable, sfnt } from '../testing/index.ts';

function woff(name: Uint8Array): Uint8Array {
  const z = deflateSync(name);
  const header = [
    ...ascii('wOFF'),
    0,
    1,
    0,
    0,
    ...be32(0),
    ...be16(1),
    ...Array.from({ length: 30 }, () => 0),
  ];
  const dir = [
    ...ascii('name'),
    ...be32(44 + 20),
    ...be32(z.length),
    ...be32(name.length),
    ...be32(0),
  ];
  return Uint8Array.from([...header, ...dir, ...z]);
}

function woff2(name: Uint8Array): Uint8Array {
  // two tables: an (untransformed) head of 4 bytes, then name (index 5)
  const headTable = [1, 2, 3, 4];
  const z = brotliCompressSync(Uint8Array.from([...headTable, ...name]));
  const dir = [
    1,
    4,
    5,
    ...(name.length < 128 ? [name.length] : [0x80 | (name.length >> 7), name.length & 0x7f]),
  ];
  const header = [
    ...ascii('wOF2'),
    0,
    1,
    0,
    0,
    ...be32(0),
    ...be16(2),
    0,
    0,
    ...be32(0),
    ...be32(z.length),
    ...Array.from({ length: 24 }, () => 0),
  ];
  return Uint8Array.from([...header, ...dir, ...z]);
}

const NAMES = nameTable({ 1: 'Brand Sans Bold', 2: 'Italic', 16: 'Brand Sans', 17: 'Bold Italic' });

describe('font files', () => {
  it("sniffs Penpot's four signatures and nothing else", () => {
    expect(sniffFontType(sfnt([0, 1, 0, 0], NAMES))).toBe('font/ttf');
    expect(sniffFontType(sfnt(ascii('OTTO'), NAMES))).toBe('font/otf');
    expect(sniffFontType(woff(NAMES))).toBe('font/woff');
    expect(sniffFontType(woff2(NAMES))).toBe('font/woff2');
    expect(sniffFontType(Uint8Array.from(ascii('true')))).toBeUndefined();
    expect(sniffFontType(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]))).toBeUndefined();
  });

  it('reads the typographic family and subfamily from every format', () => {
    for (const font of [
      sfnt([0, 1, 0, 0], NAMES),
      sfnt(ascii('OTTO'), NAMES),
      woff(NAMES),
      woff2(NAMES),
    ])
      expect(readFontNames(font)).toEqual({ family: 'Brand Sans', subfamily: 'Bold Italic' });
    // without ids 16 / 17: the family and subfamily
    expect(readFontNames(sfnt([0, 1, 0, 0], nameTable({ 1: 'Plain', 2: 'Regular' })))).toEqual({
      family: 'Plain',
      subfamily: 'Regular',
    });
    expect(readFontNames(Uint8Array.from([0, 1, 0, 0, 0, 9]))).toEqual({});
  });

  it('weight, style and family as Penpot parses them', () => {
    expect(fontFileMeta({ family: 'Brand Sans', subfamily: 'Bold Italic' }, 'x.ttf')).toEqual({
      family: 'Brand Sans',
      weight: 700,
      style: 'italic',
      variantName: 'Bold Italic',
    });
    // no names (Penpot's woff2 path): the file name
    expect(fontFileMeta({}, 'Inter-SemiBoldItalic.woff2')).toEqual({
      family: 'Inter',
      weight: 600,
      style: 'italic',
    });
    expect(weightFromVariantName('ExtraLight')).toBe(200);
    expect(weightFromVariantName('Black')).toBe(900);
    expect(weightFromVariantName('ExtraBlack')).toBe(950);
    expect(weightFromVariantName('Condensed')).toBe(400);
    expect(styleFromVariantName('Oblique')).toBe('italic');
    expect(familyFromFileName('Roboto-BoldItalic-VF')).toBe('Roboto');
    expect(familyFromFileName('OpenSans')).toBe('OpenSans');
  });
});
