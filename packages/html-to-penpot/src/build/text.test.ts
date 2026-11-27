import { describe, expect, it } from 'vitest';
import { mnode, style } from '../__fixtures__/style';
import type { TextRunStyle } from '../types';
import { buildText, inferGrowType, lineHeightRatio } from './text';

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
    expect(t.warnings.some((w) => w.includes('Totally Unknown Face'))).toBe(true);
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
  });
});

describe('lineHeightRatio', () => {
  it('converts the computed px value to a multiplier; normal → 1.2', () => {
    expect(lineHeightRatio(style({ lineHeight: '24px', fontSize: '16px' }))).toBe(1.5);
    expect(lineHeightRatio(style({ lineHeight: 'normal' }))).toBe(1.2);
  });
});
