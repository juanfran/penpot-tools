import { describe, expect, it } from 'vitest';
import { buildTextContent, contentToText, normalizeParagraphs, parseCssColor } from './content.ts';

let n = 0;
const key = () => `k${n++}`;

/** Drop editor keys so trees compare by content. */
function stripKeys<T>(v: T): T {
  return JSON.parse(JSON.stringify(v, (k, val) => (k === 'key' ? undefined : val)));
}

const LEAF_KEYS = [
  'fills',
  'fontFamily',
  'fontId',
  'fontSize',
  'fontStyle',
  'fontVariantId',
  'fontWeight',
  'key',
  'letterSpacing',
  'text',
  'textDecoration',
  'textTransform',
];

describe('buildTextContent', () => {
  it('writes the editor attribute set for a multi-style paragraph', () => {
    const { content, warnings } = buildTextContent(
      {
        paragraphs: [
          {
            leaves: [
              { text: 'Hello ', style: { fontSize: 48 } },
              { text: 'World', style: { fontSize: 48, fontWeight: 600, fontStyle: 'italic' } },
            ],
          },
        ],
      },
      { key },
    );
    expect(warnings).toEqual([]);
    expect(content.type).toBe('root');
    expect(content.verticalAlign).toBe('top');
    const set = content.children[0];
    expect(set.type).toBe('paragraph-set');
    const p = set.children[0];
    expect(Object.keys(p).sort()).toEqual(
      [
        ...LEAF_KEYS.filter((k) => k !== 'text'),
        'children',
        'lineHeight',
        'textAlign',
        'textDirection',
        'type',
      ].sort(),
    );
    expect(p).toMatchObject({
      type: 'paragraph',
      textAlign: 'left',
      textDirection: 'ltr',
      lineHeight: '1.2',
    });
    const [hello, world] = p.children;
    expect(Object.keys(hello).sort()).toEqual(LEAF_KEYS);
    expect(stripKeys(hello)).toEqual({
      text: 'Hello ',
      fontId: 'sourcesanspro',
      fontFamily: 'sourcesanspro',
      fontVariantId: 'regular',
      fontSize: '48',
      fontWeight: '400',
      fontStyle: 'normal',
      letterSpacing: '0',
      textDecoration: 'none',
      textTransform: 'none',
      fills: [{ fillColor: '#000000', fillOpacity: 1 }],
    });
    expect(world).toMatchObject({
      fontVariantId: '600italic',
      fontWeight: '600',
      fontStyle: 'italic',
    });
  });

  it('resolves Google fonts, decoration, transform and fills', () => {
    const { content, warnings } = buildTextContent({
      style: { fontFamily: 'Inter', fontSize: 20, lineHeight: 1.5 },
      paragraphs: [
        {
          align: 'center',
          leaves: [
            {
              text: 'Bold italic underlined',
              style: {
                fontWeight: 700,
                fontStyle: 'italic',
                textDecoration: 'underline',
                textTransform: 'uppercase',
                letterSpacing: -0.5,
                color: '#FF000080',
              },
            },
          ],
        },
      ],
    });
    expect(warnings).toEqual([]);
    const p = content.children[0].children[0];
    expect(p).toMatchObject({ textAlign: 'center', lineHeight: '1.5' });
    expect(p.children[0]).toMatchObject({
      fontId: 'gfont-inter',
      fontFamily: 'Inter',
      fontVariantId: '700italic',
      fontWeight: '700',
      fontStyle: 'italic',
      fontSize: '20',
      letterSpacing: '-0.5',
      textDecoration: 'underline',
      textTransform: 'uppercase',
      fills: [{ fillColor: '#ff0000', fillOpacity: 0.502 }],
    });
  });

  it('splits newlines into paragraphs like Penpot <br>', () => {
    const { content } = buildTextContent({
      style: { fontFamily: 'Inter' },
      paragraphs: [{ align: 'right', leaves: [{ text: 'one\n\nthree' }] }],
    });
    const ps = content.children[0].children;
    expect(ps.map((p) => p.children.map((l) => l.text))).toEqual([['one'], [''], ['three']]);
    expect(ps.every((p) => p.textAlign === 'right')).toBe(true);
    expect(contentToText(content)).toBe('one\n\nthree');
  });

  it('keeps styles across a break inside a multi-leaf paragraph', () => {
    const paras = normalizeParagraphs([
      { leaves: [{ text: 'a', style: { fontWeight: 700 } }, { text: 'b\nc' }, { text: 'd' }] },
    ]);
    expect(paras.map((p) => p.leaves.map((l) => l.text))).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
  });

  it('warns instead of silently dropping', () => {
    const { warnings } = buildTextContent({
      paragraphs: [
        {
          style: { lineHeight: 1.2 },
          leaves: [
            { text: 'x', style: { fontFamily: 'Comic Sans MS', fontSize: 2000, lineHeight: 2 } },
          ],
        },
      ],
    });
    expect(warnings.some((w) => /Comic Sans MS/.test(w))).toBe(true);
    expect(warnings.some((w) => /font-size 2000/.test(w))).toBe(true);
    expect(warnings.some((w) => /paragraph attribute/.test(w))).toBe(true);
  });

  it('writes the alignment and direction of the model', () => {
    const { content } = buildTextContent({
      verticalAlign: 'center',
      paragraphs: [{ align: 'justify', direction: 'rtl', leaves: [{ text: 'x' }] }],
    });
    expect(content.verticalAlign).toBe('center');
    expect(content.children[0].children[0]).toMatchObject({
      textAlign: 'justify',
      textDirection: 'rtl',
    });
  });

  it('writes gradients as fillColorGradient', () => {
    const gradient = {
      type: 'linear' as const,
      startX: 0,
      startY: 0.5,
      endX: 1,
      endY: 0.5,
      width: 1,
      stops: [
        { color: '#ff0000', opacity: 1, offset: 0 },
        { color: '#0000ff', opacity: 1, offset: 1 },
      ] as [never, never],
    };
    const { content } = buildTextContent({
      paragraphs: [{ leaves: [{ text: 'g', style: { fills: [{ gradient }] } }] }],
    });
    expect(content.children[0].children[0].children[0].fills).toEqual([
      { fillColorGradient: gradient, fillOpacity: 1 },
    ]);
  });
});

describe('parseCssColor', () => {
  it('parses hex and rgb()', () => {
    expect(parseCssColor('#ABC')).toEqual({ hex: '#aabbcc', alpha: 1 });
    expect(parseCssColor('rgba(255, 0, 0, 0.5)')).toEqual({ hex: '#ff0000', alpha: 0.5 });
    expect(parseCssColor('rgb(0 128 255 / 25%)')).toEqual({ hex: '#0080ff', alpha: 0.25 });
    expect(parseCssColor('red')).toBeNull();
  });
});
