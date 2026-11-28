import { describe, expect, it } from 'vitest';
import { resolveFillInHug } from './fill-in-hug';

const pad = { p1: 0, p2: 0, p3: 0, p4: 0 };
const row = (o: Record<string, unknown>): Record<string, unknown> => ({
  id: 'row',
  type: 'frame',
  layout: 'flex',
  layoutFlexDir: 'row',
  layoutPadding: pad,
  layoutItemHSizing: 'fix',
  layoutItemVSizing: 'auto',
  width: 600,
  height: 200,
  ...o,
});
/** A column board holding one fixed rect of `content` height. */
type Rec = Record<string, unknown>;
const column = (id: string, content: number, extra: Rec = {}): Rec[] => [
  {
    id,
    type: 'frame',
    layout: 'flex',
    layoutFlexDir: 'column',
    layoutPadding: pad,
    layoutAlignItems: 'stretch',
    layoutJustifyContent: 'start',
    width: 100,
    height: 200, // stretched by the row
    fills: [{ fillColor: '#ddddee', fillOpacity: 1 }],
    layoutItemHSizing: 'fix',
    layoutItemVSizing: 'fill',
    shapes: [`${id}-c`],
    ...extra,
  },
  { id: `${id}-c`, type: 'rect', width: 100, height: content, layoutItemVSizing: 'fix' },
];

describe('resolveFillInHug', () => {
  it('keeps stretched boards with a box fill, at least as tall as their content', () => {
    const shapes = [row({ shapes: ['a', 'b'] }), ...column('a', 200), ...column('b', 60)];
    resolveFillInHug(shapes);
    const [, a, , b] = shapes;
    // Penpot sizes the row from the mins: max(200, 60) = the CSS line.
    expect(a).toMatchObject({ layoutItemVSizing: 'fill', layoutItemMinH: 200 });
    expect(b).toMatchObject({ layoutItemVSizing: 'fill', layoutItemMinH: 60 });
  });

  it('lets a box-less board whose content starts at the start hug instead', () => {
    const shapes = [row({ shapes: ['a'] }), ...column('a', 120, { fills: [] })];
    resolveFillInHug(shapes);
    expect(shapes[1]).toMatchObject({ layoutItemVSizing: 'auto' });
    expect(shapes[1]!['layoutItemMinH']).toBeUndefined();
  });

  it('turns main-axis fill into content sizing in a hugging board', () => {
    const shapes = [
      row({ layoutItemHSizing: 'auto', layoutItemVSizing: 'fix', shapes: ['a', 'r'] }),
      ...column('a', 37, { layoutItemHSizing: 'fill', layoutItemVSizing: 'fix' }),
      { id: 'r', type: 'rect', width: 20, height: 20, layoutItemHSizing: 'fill' } as Rec,
    ];
    resolveFillInHug(shapes);
    expect(shapes[1]!['layoutItemHSizing']).toBe('auto');
    expect(shapes[3]!['layoutItemHSizing']).toBe('fix');
  });

  it('leaves boards that do not hug alone', () => {
    const shapes = [row({ layoutItemVSizing: 'fix', shapes: ['a'] }), ...column('a', 37)];
    resolveFillInHug(shapes);
    expect(shapes[1]).toMatchObject({ layoutItemVSizing: 'fill' });
    expect(shapes[1]!['layoutItemMinH']).toBeUndefined();
  });
});
