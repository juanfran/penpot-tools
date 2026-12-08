import { describe, expect, it } from 'vitest';
import {
  catalogWithTeamFonts,
  fetchTeamFonts,
  googleFontId,
  googleFonts,
  penpotFontCatalog,
  teamFontsFromVariants,
} from './catalog.ts';
import { parseFontWeight, pickVariant, resolveFont, splitFamilyList } from './resolve.ts';
import { fontFileFor } from './urls.ts';
import type { TeamFontVariantRow } from './types.ts';

describe('font ids', () => {
  it('slugs Google families like Penpot', () => {
    expect(googleFontId('Inter')).toBe('gfont-inter');
    expect(googleFontId('Open Sans')).toBe('gfont-open-sans');
    expect(googleFontId('M PLUS 1p')).toBe('gfont-m-plus-1p');
    expect(googleFontId('EB Garamond')).toBe('gfont-eb-garamond');
  });

  it('ships the Google catalog with Penpot variant ids', () => {
    const inter = googleFonts().find((f) => f.family === 'Inter')!;
    expect(inter.id).toBe('gfont-inter');
    expect(inter.variants.map((v) => v.id)).toContain('700italic');
    const v = inter.variants.find((x) => x.id === '700italic')!;
    expect(v).toMatchObject({ weight: '700', style: 'italic', name: '700 Italic' });
    expect(v.files.ttf).toMatch(/^internal\/gfonts\/font\/inter\/v\d+\/[\w-]+\.ttf$/);
    const regular = inter.variants.find((x) => x.id === 'regular')!;
    expect(regular).toMatchObject({ weight: '400', style: 'normal', name: '400' });
    expect(googleFonts().length).toBeGreaterThan(1500);
  });

  it('has the builtin sourcesanspro font with its odd variant ids', () => {
    const ssp = penpotFontCatalog().byId.get('sourcesanspro')!;
    expect(ssp.backend).toBe('builtin');
    expect(ssp.family).toBe('sourcesanspro');
    const bold = ssp.variants.find((v) => v.weight === '700' && v.style === 'normal')!;
    expect(bold.id).toBe('bold');
    expect(bold.files).toEqual({
      ttf: 'fonts/sourcesanspro-bold.ttf',
      woff: 'fonts/sourcesanspro-bold.woff',
    });
    expect(ssp.variants.find((v) => v.weight === '200')!.files.woff).toBe(
      'fonts/sourcesanspro-extralight.woff',
    );
  });
});

describe('team fonts', () => {
  const rows: TeamFontVariantRow[] = [
    {
      id: 'v1',
      fontId: 'aaaaaaaa-0000-4000-8000-000000000001',
      fontFamily: 'Acme Sans',
      fontWeight: 700,
      fontStyle: 'normal',
      ttfFileId: 'f-ttf-700',
      woff1FileId: 'f-woff-700',
    },
    {
      id: 'v2',
      fontId: 'aaaaaaaa-0000-4000-8000-000000000001',
      fontFamily: 'Acme Sans',
      fontWeight: 400,
      fontStyle: 'italic',
      ttfFileId: 'f-ttf-400i',
    },
    {
      id: 'v3',
      fontId: 'aaaaaaaa-0000-4000-8000-000000000001',
      fontFamily: 'Acme Sans',
      fontWeight: 400,
      fontStyle: 'normal',
    },
  ];

  it('maps get-font-variants rows to custom-<uuid> entries', () => {
    const [font] = teamFontsFromVariants(rows);
    expect(font!.id).toBe('custom-aaaaaaaa-0000-4000-8000-000000000001');
    expect(font!.family).toBe('Acme Sans');
    expect(font!.variants.map((v) => v.id)).toEqual(['normal-400', 'italic-400', 'normal-700']);
    expect(font!.variants[2]!.files).toEqual({
      ttf: 'assets/by-id/f-ttf-700',
      woff: 'assets/by-id/f-woff-700',
    });
    const file = fontFileFor(font!, font!.variants[2]!, 'http://penpot.local/');
    expect(file).toEqual({
      url: 'http://penpot.local/assets/by-id/f-ttf-700',
      path: 'assets/by-id/f-ttf-700',
      format: 'truetype',
      auth: true,
    });
  });

  it('team fonts win family lookups', () => {
    const catalog = catalogWithTeamFonts(
      teamFontsFromVariants([{ ...rows[0]!, fontFamily: 'Inter' }]),
    );
    const r = resolveFont({ family: 'Inter', weight: 700 }, catalog);
    expect(r.fontId).toBe('custom-aaaaaaaa-0000-4000-8000-000000000001');
    expect(r.fontVariantId).toBe('normal-700');
  });

  it("fetches them with the caller's x-client", async () => {
    const seen: string[] = [];
    const fetch = (async (_url: string, init?: RequestInit) => {
      seen.push(new Headers(init?.headers).get('x-client') ?? '');
      return new Response('[]', { headers: { 'content-type': 'application/json' } });
    }) as typeof globalThis.fetch;
    const opts = { baseUrl: 'http://penpot.test', token: 't', teamId: 'x', fetch };
    await fetchTeamFonts(opts);
    await fetchTeamFonts({ ...opts, clientName: 'penpot-tools-mcp/9' });
    expect(seen).toEqual(['penpot-tools/penpot-text', 'penpot-tools-mcp/9']);
  });
});

describe('resolveFont', () => {
  it('resolves Inter 700 italic exactly', () => {
    const r = resolveFont({ family: 'Inter', weight: 700, style: 'italic' });
    expect(r).toMatchObject({
      fontId: 'gfont-inter',
      fontFamily: 'Inter',
      fontVariantId: '700italic',
      fontWeight: '700',
      fontStyle: 'italic',
      exact: true,
    });
    expect(r.warning).toBeUndefined();
  });

  it('is case and quote insensitive and takes names and ids', () => {
    expect(resolveFont({ family: '"open sans"' }).fontId).toBe('gfont-open-sans');
    expect(resolveFont({ family: "'INTER'", weight: 'bold' }).fontVariantId).toBe('700');
    expect(resolveFont({ family: 'gfont-inter' }).fontVariantId).toBe('regular');
    expect(resolveFont({ family: 'Source Sans Pro', weight: 700 })).toMatchObject({
      fontId: 'sourcesanspro',
      fontFamily: 'sourcesanspro',
      fontVariantId: 'bold',
    });
  });

  it('walks a family list and maps generic families', () => {
    const r = resolveFont({ family: 'Nope Sans, "Roboto", sans-serif' });
    expect(r.fontId).toBe('gfont-roboto');
    expect(r.warning).toMatch(/Nope Sans/);
    const g = resolveFont({ family: 'sans-serif' });
    expect(g.fontId).toBe('sourcesanspro');
    expect(g.warning).toMatch(/generic/);
    expect(resolveFont({ family: 'monospace' }).fontFamily).toBe('Source Code Pro');
  });

  it('suggests substitutes for missing families', () => {
    const r = resolveFont({ family: 'Helvetica Neue', weight: 500 });
    expect(r.fontFamily).toBe('Arimo');
    expect(r.suggestion).toBe('Arimo');
    expect(r.exact).toBe(false);
    expect(r.warning).toMatch(/not available/);
    const fuzzy = resolveFont({ family: 'OpenSans' });
    expect(fuzzy.fontFamily).toBe('Open Sans');
    const unknown = resolveFont({ family: 'Zzzzqqq' });
    expect(unknown.fontId).toBe('sourcesanspro');
    expect(unknown.warning).toMatch(/default/);
    // a generic fallback after a family with a substitute: the substitute, as alone
    expect(resolveFont({ family: 'Arial, sans-serif' }).fontFamily).toBe('Arimo');
    expect(resolveFont({ family: 'Arial' }).fontFamily).toBe('Arimo');
    expect(resolveFont({ family: 'Zzzzqqq, sans-serif' }).fontId).toBe('sourcesanspro');
  });

  it('picks the nearest variant, style first, ties to the heavier weight', () => {
    // Abel only has a regular variant.
    const abel = resolveFont({ family: 'Abel', weight: 700, style: 'italic' });
    expect(abel.fontVariantId).toBe('regular');
    expect(abel.warning).toMatch(/no 700 italic variant/);
    const ssp = penpotFontCatalog().byId.get('sourcesanspro')!;
    // 500 sits between 400 and 600 → heavier.
    expect(pickVariant(ssp, 500, 'normal').variant.id).toBe('600');
    expect(pickVariant(ssp, 800, 'italic').variant.id).toBe('blackitalic');
    expect(pickVariant(ssp, 650, 'italic').variant.id).toBe('bolditalic');
    expect(pickVariant(ssp, 640, 'italic').variant.id).toBe('600italic');
  });

  it('parses weights and family lists', () => {
    expect(parseFontWeight('bold')).toBe(700);
    expect(parseFontWeight('normal')).toBe(400);
    expect(parseFontWeight(undefined)).toBe(400);
    expect(splitFamilyList(`'Inter', "Open  Sans", sans-serif`)).toEqual([
      'Inter',
      'Open Sans',
      'sans-serif',
    ]);
  });
});
