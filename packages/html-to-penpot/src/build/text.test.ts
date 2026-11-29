import { describe, expect, it } from 'vitest';
import { mnode, style } from '../__fixtures__/style';
import type { TextRunStyle } from '../types';
import { buildText, inferGrowType, lineHeightRatio, paragraphLineHeights } from './text';

const run = (over: Partial<TextRunStyle> = {}): TextRunStyle => ({
  fontFamily: 'Inter',
  fontSize: '16px',
  fontWeight: '400',
  fontStyle: 'normal',
  color: 'rgb(15, 23, 42)',
  letterSpacing: 'normal',
  textTransform: 'none',
  textDecoration: 'none',
  ...over,
});

type Leaf = Record<string, unknown>;
const paragraphsOf = (c: { children: { children: { children: Leaf[] }[] }[] }) =>
  c.children[0]!.children;

describe('buildText', () => {
  it('turns styled runs into leaves with real font ids, decoration and transform', () => {
    const node = mnode({
      index: 0,
      parentIndex: null,
      textContent: 'Plain bold italic underlined',
      textRuns: [
        { text: 'Plain ', style: run() },
        { text: 'bold italic', style: run({ fontWeight: '700', fontStyle: 'italic' }) },
        {
          text: ' underlined',
          style: run({
            textDecoration: 'underline',
            textTransform: 'uppercase',
            letterSpacing: '1.5px',
          }),
        },
      ],
      textLines: 1,
      textWidth: 100,
    });
    const t = buildText(node);
    const [p] = paragraphsOf(t.content as never);
    expect(p!.children).toHaveLength(3);
    expect(p!.children[0]).toMatchObject({
      text: 'Plain ',
      fontId: 'gfont-inter',
      fontVariantId: 'regular',
      fontWeight: '400',
    });
    expect(p!.children[1]).toMatchObject({
      fontId: 'gfont-inter',
      fontVariantId: '700italic',
      fontWeight: '700',
      fontStyle: 'italic',
    });
    expect(p!.children[2]).toMatchObject({
      text: ' underlined',
      textDecoration: 'underline',
      textTransform: 'uppercase',
      letterSpacing: '1.5',
    });
    expect(p!.children[0]!['fills']).toEqual([{ fillColor: '#0f172a', fillOpacity: 1 }]);
    expect(t.warnings).toEqual([]);
  });

  it('splits paragraphs at line breaks', () => {
    const node = mnode({
      index: 0,
      parentIndex: null,
      textContent: 'One\nTwo',
      textRuns: [
        { text: 'One', style: run() },
        { text: '\n', style: run() },
        { text: 'Two', style: run({ fontWeight: '700' }) },
      ],
    });
    const ps = paragraphsOf(buildText(node).content as never);
    expect(ps.map((p) => p.children.map((l) => l['text']).join(''))).toEqual(['One', 'Two']);
    expect(ps[1]!.children[0]).toMatchObject({ fontWeight: '700' });
  });

  it('warns (not drops silently) for unknown fonts and per-span backgrounds', () => {
    const node = mnode({
      index: 0,
      parentIndex: null,
      textContent: 'x y',
      textRuns: [
        { text: 'x ', style: run({ fontFamily: '"Totally Unknown Face", serif' }) },
        { text: 'y', style: run({ inlineBackground: 'rgb(255, 255, 0)' }) },
      ],
    });
    const t = buildText(node);
    // reported once per import by the tree (`font-substitution.integration.test.ts`)
    expect(t.substitutions).toEqual([
      { requested: 'Totally Unknown Face', used: expect.any(String) },
    ]);
    expect(t.warnings.some((w) => w.includes('Totally Unknown Face'))).toBe(false);
    expect(t.warnings.some((w) => w.includes('inline span'))).toBe(true);
  });

  it("maps unstyled text (preflight stack) to Penpot's default font without a warning", () => {
    const node = mnode(
      { index: 0, parentIndex: null, textContent: 'Hi' },
      {
        fontFamily: 'ui-sans-serif, system-ui, sans-serif',
      },
    );
    const t = buildText(node);
    const [p] = paragraphsOf(t.content as never);
    expect(p!.children[0]).toMatchObject({ fontId: 'sourcesanspro' });
    expect(t.warnings).toEqual([]);
  });

  it('uses the content box (padding removed) and a flex text box for vertical alignment', () => {
    const node = mnode(
      {
        index: 0,
        parentIndex: null,
        textContent: 'OK',
        rect: { x: 10, y: 10, width: 60, height: 44 },
        textLines: 1,
        textWidth: 20,
      },
      {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        paddingLeft: '8px',
        paddingRight: '8px',
      },
    );
    const t = buildText(node);
    expect(t.box).toEqual({ x: 18, y: 10, width: 44, height: 44 });
    expect((t.content as { verticalAlign: string }).verticalAlign).toBe('center');
    expect(paragraphsOf(t.content as never)[0]!).toMatchObject({ textAlign: 'center' });
    expect(t.growType).toBe('fixed');
  });
});

describe('inferGrowType', () => {
  const box = (width: number, height: number) => ({ x: 0, y: 0, width, height });
  it('honours data-grow-type', () => {
    const n = mnode({ index: 0, parentIndex: null, dataAttrs: { 'data-grow-type': 'fixed' } });
    expect(inferGrowType(n, box(100, 19.2), 1, 19.2, 'top')).toBe('fixed');
  });
  it('nowrap → auto-width', () => {
    const n = mnode(
      { index: 0, parentIndex: null, textLines: 1, textWidth: 50 },
      { whiteSpace: 'nowrap' },
    );
    expect(inferGrowType(n, box(200, 19.2), 1, 19.2, 'top')).toBe('auto-width');
  });
  it('nowrap in an authored width it fits (a centred button label) → auto-height', () => {
    const n = mnode(
      { index: 0, parentIndex: null, textLines: 1, textWidth: 97, authored: { width: '144px' } },
      { whiteSpace: 'nowrap', textAlign: 'center' },
    );
    expect(inferGrowType(n, box(144, 18), 1, 18, 'top')).toBe('auto-height');
    // the line is wider than the authored width: it hugs (CSS overflows)
    const wide = mnode(
      { index: 0, parentIndex: null, textLines: 1, textWidth: 97, authored: { width: '40px' } },
      { whiteSpace: 'nowrap' },
    );
    expect(inferGrowType(wide, box(40, 18), 1, 18, 'top')).toBe('auto-width');
  });
  it('wrapped text → auto-height', () => {
    const n = mnode({ index: 0, parentIndex: null, textLines: 3, textWidth: 200 });
    expect(inferGrowType(n, box(200, 57.6), 1, 19.2, 'top')).toBe('auto-height');
  });
  it('box hugging its single line → auto-width', () => {
    const n = mnode({ index: 0, parentIndex: null, textLines: 1, textWidth: 79.5 });
    expect(inferGrowType(n, box(80, 19.2), 1, 19.2, 'top')).toBe('auto-width');
  });
  it('box wider than its single line (authored width / stretched) → auto-height', () => {
    const n = mnode({
      index: 0,
      parentIndex: null,
      textLines: 1,
      textWidth: 50,
      authored: { width: '300px' },
    });
    expect(inferGrowType(n, box(300, 19.2), 1, 19.2, 'top')).toBe('auto-height');
  });
  it('box taller than its lines, or width+height+overflow → fixed', () => {
    const n = mnode({ index: 0, parentIndex: null, textLines: 1, textWidth: 50 });
    expect(inferGrowType(n, box(80, 44), 1, 19.2, 'center')).toBe('fixed');
    const clip = mnode(
      {
        index: 0,
        parentIndex: null,
        textLines: 1,
        textWidth: 50,
        authored: { width: '80px', height: '19px' },
      },
      { overflowX: 'hidden', overflowY: 'hidden' },
    );
    expect(inferGrowType(clip, box(80, 19.2), 1, 19.2, 'top')).toBe('fixed');
    // fit-content(80px) sizes by the content: not a fixed length (as layout-item reads it)
    const fit = mnode(
      {
        index: 0,
        parentIndex: null,
        textLines: 1,
        textWidth: 50,
        authored: { width: 'fit-content(80px)', height: '19px' },
      },
      { overflowX: 'hidden', overflowY: 'hidden' },
    );
    expect(inferGrowType(fit, box(80, 19.2), 1, 19.2, 'top')).toBe('auto-height');
  });
});

describe('lineHeightRatio', () => {
  it('converts the computed px value to a multiplier; normal → 1.2', () => {
    expect(lineHeightRatio(style({ lineHeight: '24px', fontSize: '16px' }))).toBe(1.5);
    expect(lineHeightRatio(style({ lineHeight: 'normal' }))).toBe(1.2);
  });
});

describe('line-height: normal → the line box Chromium used', () => {
  const textNode = (
    textRuns: { text: string; style: TextRunStyle }[],
    textLineHeights: number[] | undefined,
    css: Record<string, string> = {},
    height = 17,
  ) =>
    mnode(
      {
        index: 0,
        parentIndex: null,
        rect: { x: 0, y: 0, width: 200, height },
        textContent: textRuns.map((r) => r.text).join(''),
        textRuns,
        textLines: textRuns.filter((r) => r.text === '\n').length + 1,
        textWidth: 200,
        ...(textLineHeights ? { textLineHeights } : {}),
      },
      { lineHeight: 'normal', fontSize: '14px', ...css },
    );
  const lineHeights = (c: unknown) =>
    paragraphsOf(c as never).map((p) => (p as unknown as Leaf)['lineHeight']);

  it('stores used px / font size, rounded to 3 decimals (Inter: 14→17, 13→16, 28→34, 32→39)', () => {
    for (const [size, used, ratio] of [
      [14, 17, '1.214'],
      [13, 16, '1.231'],
      [28, 34, '1.214'],
      [32, 39, '1.219'],
    ] as const) {
      const n = textNode([{ text: 'Hi', style: run({ fontSize: `${size}px` }) }], [used], {
        fontSize: `${size}px`,
      });
      expect(lineHeights(buildText(n).content)).toEqual([ratio]);
    }
  });

  it('without a measured line box (hand-built nodes) falls back to 1.2', () => {
    const n = textNode([{ text: 'Hi', style: run({ fontSize: '14px' }) }], undefined);
    expect(lineHeights(buildText(n).content)).toEqual(['1.2']);
  });

  it('authored line heights ignore the measured box (px, unitless and % compute to px)', () => {
    for (const lh of ['20px', '21px', '28px']) {
      const n = textNode([{ text: 'Hi', style: run({ fontSize: '14px' }) }], [17], {
        lineHeight: lh,
      });
      expect(lineHeights(buildText(n).content)).toEqual([
        String(Math.round((parseFloat(lh) / 14) * 1000) / 1000),
      ]);
    }
  });

  it('mixed sizes: the line box over the largest run of the paragraph', () => {
    const n = textNode(
      [
        { text: 'Total ', style: run({ fontSize: '14px' }) },
        { text: '41%', style: run({ fontSize: '28px', fontWeight: '700' }) },
      ],
      [34],
      {},
      34,
    );
    // Penpot: lineHeight × 28 = 33.992 → a 34px line, like Chromium.
    expect(lineHeights(buildText(n).content)).toEqual(['1.214']);
  });

  it('runs smaller than the block font keep the strut height', () => {
    const n = textNode([{ text: 'small', style: run({ fontSize: '13px' }) }], [17]);
    expect(lineHeights(buildText(n).content)).toEqual(['1.308']);
  });

  it('one ratio per paragraph when paragraphs differ', () => {
    const n = textNode(
      [
        { text: 'Title', style: run({ fontSize: '28px' }) },
        { text: '\n', style: run({ fontSize: '28px' }) },
        { text: 'Body', style: run({ fontSize: '13px' }) },
      ],
      [34, 16],
      { fontSize: '13px' },
      50,
    );
    const t = buildText(n);
    expect(lineHeights(t.content)).toEqual(['1.214', '1.231']);
    // The box is exactly its lines: not taller → not fixed.
    expect(t.growType).not.toBe('fixed');
  });

  it('paragraphLineHeights uses the largest leaf size of each paragraph', () => {
    expect(
      paragraphLineHeights(
        [
          {
            leaves: [
              { text: 'a', style: { fontSize: 14 } },
              { text: 'b', style: { fontSize: 32 } },
            ],
          },
          { leaves: [{ text: '', style: { fontSize: 14 } }] },
        ],
        [39, 17],
      ),
    ).toEqual([1.219, 1.214]);
  });
});
