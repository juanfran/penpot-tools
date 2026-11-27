/**
 * Conformance against a live Penpot (devenv). Skipped unless
 * PENPOT_CONFORMANCE=1. Uses PENPOT_BASE_URL (default http://localhost:3450),
 * PENPOT_TOKEN (default: ~/.config/penpot-tools/state.json) and
 * PENPOT_TEST_PROJECT_ID (a project where throwaway files may be created).
 *
 * Reference numbers below are what Penpot's WASM renderer itself wrote as
 * position-data / size for the same content (recorded by opening files written
 * by scripts/verify-text-roundtrip.mts in the workspace, Nov 2026).
 */
import { afterAll, describe, expect, it } from 'vitest';
import { BASE_URL, PROJECT_ID, readToken } from '../scripts/lib/penpot-rpc.mts';
import { DEFAULT_CASES, verifyTextRoundTrip } from '../scripts/lib/verify-text.mts';
import { closeTextMeasurer } from './browser.ts';
import { buildTextContent } from './content.ts';
import { penpotFontCatalog } from './fonts/catalog.ts';
import { resolveFont } from './fonts/resolve.ts';
import { fontFileFor } from './fonts/urls.ts';
import { measureNormalLineHeights, measureTexts } from './measure.ts';

const enabled = process.env['PENPOT_CONFORMANCE'] === '1';
const projectId = PROJECT_ID;

/** [text, x - shape.x, y - shape.y, width, height] as Penpot (WASM) stored them. */
const WASM_REFERENCE: Record<
  string,
  { height: number; fragments: [string, number, number, number, number][] }
> = {
  'Inter 700 italic underline, multi-style + 2 paragraphs': {
    height: 115,
    fragments: [
      ['Inter 700 italic underline', 0, 29.92, 286.01, 29.04],
      [' then ', 286.01, 29.92, 63.71, 29.04],
      ['regular Inter ', 0, 61.39, 144.63, 29.04],
      ['and Roboto struck ', 144.63, 61.46, 200.98, 28.12],
      ['through in blue', 0, 92.46, 158.85, 28.12],
      ['Second paragraph, uppercase', 44.09, 114.28, 271.82, 19.36],
    ],
  },
  'single-font paragraph, auto-height (Roboto)': {
    height: 115,
    fragments: [
      ['A longer Roboto paragraph that has ', 0, 20.54, 240.13, 17.58],
      ['to wrap over several lines inside its ', 0, 43.54, 235.28, 17.58],
      ['box.', 0, 66.54, 28.22, 17.58],
      ['After an empty paragraph.', 0, 112.54, 171.02, 17.58],
    ],
  },
};

afterAll(() => closeTextMeasurer());

describe.skipIf(!enabled)('conformance with a live Penpot', () => {
  it('serves the font files the catalog points at', async () => {
    const r = resolveFont({ family: 'Inter', weight: 700, style: 'italic' });
    const file = fontFileFor(r.font, r.variant, BASE_URL)!;
    const res = await fetch(file.url);
    expect(res.status).toBe(200);
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(10_000);
    const ssp = penpotFontCatalog().byId.get('sourcesanspro')!;
    for (const v of ssp.variants) {
      const f = fontFileFor(ssp, v, BASE_URL)!;
      expect((await fetch(f.url, { method: 'HEAD' })).status, f.url).toBe(200);
    }
  });

  it('measures like Penpot’s WASM renderer', async () => {
    const cases = DEFAULT_CASES.filter((c) => WASM_REFERENCE[c.name]);
    const results = await measureTexts(
      cases.map((c) => ({
        content: buildTextContent(c.model).content,
        growType: c.growType,
        width: c.width,
        height: c.height,
        x: c.x,
        y: c.y,
      })),
      { baseUrl: BASE_URL, token: readToken() },
    );
    cases.forEach((c, i) => {
      const ref = WASM_REFERENCE[c.name]!;
      const r = results[i]!;
      expect(r.warnings).toEqual([]);
      expect(r.height).toBe(ref.height);
      expect(r.positionData.map((p) => p.text)).toEqual(ref.fragments.map((f) => f[0]));
      r.positionData.forEach((p, k) => {
        const [, x, y, w, h] = ref.fragments[k]!;
        expect(p.x - c.x).toBeCloseTo(x, 1);
        expect(p.y - c.y).toBeCloseTo(y, 1);
        expect(p.width).toBeCloseTo(w, 1);
        expect(p.height).toBeCloseTo(h, 1);
      });
    });
  });

  it('line-height: normal of Inter is Chromium’s round(ascent) + round(descent), and Penpot keeps it', async () => {
    const sizes = [13, 14, 28, 32];
    const expected = [16, 17, 34, 39];
    const contentOf = (size: number, lineHeight?: number) =>
      buildTextContent({
        style: { fontFamily: 'Inter', fontSize: size, ...(lineHeight ? { lineHeight } : {}) },
        paragraphs: [{ leaves: [{ text: 'Grower 41%' }] }],
      }).content;
    const opts = { baseUrl: BASE_URL, token: readToken() };
    const normal = await measureNormalLineHeights(
      sizes.map((s) => contentOf(s).children[0]!.children[0]!),
      opts,
    );
    expect(normal.map((n) => n.px)).toEqual(expected);
    expect(normal.map((n) => n.lineHeight)).toEqual([1.231, 1.214, 1.214, 1.219]);
    expect(normal.flatMap((n) => n.warnings)).toEqual([]);
    // The WASM line model (lineHeight × size, rounded per line) gives the
    // same line back: an auto-width text is exactly that tall.
    const measured = await measureTexts(
      sizes.map((s, i) => ({
        content: contentOf(s, normal[i]!.lineHeight),
        growType: 'auto-width' as const,
      })),
      opts,
    );
    expect(measured.map((m) => m.height)).toEqual(expected);
  });

  it('round-trips content + position-data through update-file', { timeout: 60_000 }, async () => {
    const result = await verifyTextRoundTrip({ projectId });
    expect(result.deleted).toBe(true);
    for (const c of result.cases) {
      expect(c.diffs, c.name).toEqual([]);
      expect(c.warnings, c.name).toEqual([]);
    }
    const first = result.cases[0]!;
    const leaf = (
      first.stored['content'] as {
        children: { children: { children: Record<string, unknown>[] }[] }[];
      }
    ).children[0]!.children[0]!.children[0]!;
    expect(leaf).toMatchObject({
      fontId: 'gfont-inter',
      fontFamily: 'Inter',
      fontVariantId: '700italic',
      fontWeight: '700',
      fontStyle: 'italic',
      textDecoration: 'underline',
    });
  });
});
