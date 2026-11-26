/**
 * Structural measurement tests. They run Chromium but need no Penpot: font
 * fetches go to a stub that 404s, so text renders with a system fallback and
 * only font-independent properties are asserted. Exact numbers against the
 * real fonts live in conformance.test.ts (PENPOT_CONFORMANCE=1).
 */
import { afterAll, describe, expect, it } from 'vitest';
import { closeTextMeasurer } from './browser.ts';
import { buildTextContent } from './content.ts';
import { measureTexts } from './measure.ts';
import type { TextModel } from './model.ts';

const noFonts: typeof fetch = async () => new Response('nope', { status: 404 });
const opts = { baseUrl: 'http://penpot.test', fetch: noFonts };
const content = (model: TextModel) => buildTextContent(model).content;

afterAll(() => closeTextMeasurer());

describe('measureTexts', () => {
  it('measures a batch: auto-width, wrapping auto-height, fixed + valign', async () => {
    const [auto, wrapped, fixed] = await measureTexts(
      [
        {
          content: content({
            paragraphs: [{ leaves: [{ text: 'one line', style: { fontSize: 20 } }] }],
          }),
          growType: 'auto-width',
          x: 10,
          y: 20,
        },
        {
          content: content({
            style: { fontSize: 16, lineHeight: 1.5 },
            paragraphs: [
              { leaves: [{ text: 'word '.repeat(30).trim() }] },
              { leaves: [{ text: '' }] },
              { leaves: [{ text: 'tail' }] },
            ],
          }),
          growType: 'auto-height',
          width: 120,
          x: 0,
          y: 0,
        },
        {
          content: content({
            verticalAlign: 'bottom',
            paragraphs: [
              { align: 'right', leaves: [{ text: 'bottom right', style: { fontSize: 12 } }] },
            ],
          }),
          growType: 'fixed',
          width: 300,
          height: 100,
          x: 0,
          y: 0,
        },
      ],
      opts,
    );

    // auto-width: one fragment, shape is ceil(content) + 1 (WASM convention), origin applied.
    expect(auto!.positionData).toHaveLength(1);
    expect(auto!.positionData[0]!.text).toBe('one line');
    expect(auto!.width).toBe(Math.ceil(auto!.contentWidth) + 1);
    expect(auto!.positionData[0]!.x).toBeCloseTo(10, 5);
    expect(auto!.positionData[0]!.y).toBeGreaterThan(20);
    expect(auto!.positionData[0]!.fontSize).toBe('20px');
    expect(auto!.warnings.join(' ')).toMatch(/failed to load/);

    // auto-height: wraps into several lines, empty paragraph produces no entry
    // but still takes a line, ys strictly increase.
    const pd = wrapped!.positionData;
    expect(pd.length).toBeGreaterThan(3);
    expect(
      pd
        .map((p) => p.text)
        .join('')
        .replace(/\s/g, ''),
    ).toBe('word'.repeat(30) + 'tail');
    for (let i = 1; i < pd.length; i++) expect(pd[i]!.y).toBeGreaterThan(pd[i - 1]!.y);
    const last = pd[pd.length - 1]!;
    const beforeLast = pd[pd.length - 2]!;
    expect(last.y - beforeLast.y).toBeGreaterThan(1.9 * 16 * 1.5 - 2);
    expect(wrapped!.width).toBe(120);
    expect(wrapped!.height).toBe(Math.ceil(wrapped!.contentHeight));
    expect(pd.every((p) => p.x + p.width <= 120 + 1)).toBe(true);

    // fixed: size untouched, text pushed to the bottom-right corner.
    expect(fixed!.width).toBe(300);
    expect(fixed!.height).toBe(100);
    const f = fixed!.positionData[0]!;
    expect(f.x + f.width).toBeGreaterThan(290);
    expect(f.y).toBeGreaterThan(90);
    expect(f.textAlign).toBe('right');
  });

  it('svg renderer keeps ceil(width) and lets long words overflow', async () => {
    const model = content({
      paragraphs: [{ leaves: [{ text: 'Supercalifragilistic', style: { fontSize: 20 } }] }],
    });
    const [svg, wasm] = await Promise.all([
      measureTexts([{ content: model, growType: 'auto-height', width: 40 }], {
        ...opts,
        renderer: 'svg',
      }),
      measureTexts([{ content: model, growType: 'auto-height', width: 40 }], opts),
    ]);
    expect(svg[0]!.positionData).toHaveLength(1);
    expect(wasm[0]!.positionData.length).toBeGreaterThan(1);
    const [auto] = await measureTexts([{ content: model, growType: 'auto-width' }], {
      ...opts,
      renderer: 'svg',
    });
    expect(auto!.width).toBe(Math.ceil(auto!.contentWidth));
  });

  it('uses leaf attributes in position-data', async () => {
    const [r] = await measureTexts(
      [
        {
          content: content({
            paragraphs: [
              {
                leaves: [
                  {
                    text: 'A',
                    style: {
                      fontFamily: 'Inter',
                      fontWeight: 700,
                      fontStyle: 'italic',
                      textDecoration: 'underline',
                      color: '#ff0000',
                    },
                  },
                  { text: 'B', style: { fontFamily: 'Inter', letterSpacing: 2 } },
                ],
              },
            ],
          }),
          growType: 'auto-width',
        },
      ],
      opts,
    );
    expect(r!.positionData.map((p) => p.text)).toEqual(['A', 'B']);
    expect(r!.positionData[0]).toMatchObject({
      fontId: 'gfont-inter',
      fontFamily: 'Inter',
      fontVariantId: '700italic',
      fontWeight: '700',
      fontStyle: 'italic',
      textDecoration: 'underline',
      fills: [{ fillColor: '#ff0000', fillOpacity: 1 }],
      direction: 'ltr',
    });
    expect(r!.positionData[1]!.letterSpacing).toBe('2px');
  });
});
