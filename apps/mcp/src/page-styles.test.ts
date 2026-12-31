import { describe, expect, it } from 'vitest';
import type { Page } from '@penpot-tools/converter/types';
import { pageStyleLines } from './page-styles.ts';

const run = (text: string, style: object = {}) => ({ text, ...style });
const text = (id: string, ...children: object[]) => ({
  id,
  name: `Text ${id}`,
  type: 'text',
  content: {
    type: 'root',
    children: [
      {
        type: 'paragraph-set',
        children: [
          {
            type: 'paragraph',
            fontFamily: '"Inter"',
            fontSize: '14',
            fontWeight: '400',
            fills: [{ fillColor: '#111111' }],
            children,
          },
        ],
      },
    ],
  },
});
const page = (...shapes: object[]) =>
  ({
    objects: Object.fromEntries(shapes.map((s) => [(s as { id: string }).id, s])),
  }) as unknown as Page;

describe('pageStyleLines', () => {
  it('counts layers per text style and colour, most used first, with what they are', () => {
    expect(
      pageStyleLines(
        page(
          text('a', run('Hi'), run('there', { fontWeight: '700', fills: [{ fillColor: '#F00' }] })),
          // the same style twice in one text is one text; a blank run is none
          text('b', run('x'), run('y'), run(' ', { fontSize: '99' })),
          { id: 'c', name: 'Box', type: 'rect', fills: [{ fillColor: '#FFFFFF' }], strokes: [] },
          {
            id: 'd',
            name: 'Card',
            type: 'frame',
            fills: [{ fillColor: '#ffffff' }, { fillColorGradient: {} }, { fillImage: {} }],
            strokes: [{ strokeColor: '#EEE' }],
          },
        ),
      ),
    ).toEqual([
      'Text styles (font size/weight colour ×texts, some layers): Inter 14/400 #111111 ×2 (Text a, Text b), Inter 14/700 #f00 ×1 (Text a)',
      'Fills: #ffffff ×2 (Box, Card), gradient ×1 (Card), image ×1 (Card)',
      'Strokes: #eee ×1 (Card)',
    ]);
  });

  it('nothing for an empty page; a long list says how many it left out', () => {
    expect(pageStyleLines(page())).toEqual([]);
    const many = Array.from({ length: 30 }, (_, i) => ({
      id: `r${i}`,
      name: 'Dot',
      type: 'rect',
      fills: [{ fillColor: `#0000${String(i).padStart(2, '0')}` }],
    }));
    expect(pageStyleLines(page(...many))[0]).toMatch(/#000023 ×1 \(Dot\), \+6 more$/);
  });
});
