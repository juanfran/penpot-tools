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
  it('the tallest boxed board hugs and holds the line; the others stretch to it, no derived min', () => {
    const shapes = [row({ shapes: ['a', 'b'] }), ...column('a', 200), ...column('b', 60)];
    resolveFillInHug(shapes);
    const [, a, , b] = shapes;
    // Penpot sizes the row from its non-fill items: a's content (200) = the CSS line.
    expect(a).toMatchObject({ layoutItemVSizing: 'auto' });
    expect(b).toMatchObject({ layoutItemVSizing: 'fill' });
    expect(a!['layoutItemMinH']).toBeUndefined();
    expect(b!['layoutItemMinH']).toBeUndefined();
  });

  it('a fixed sibling that holds the line leaves every boxed board fill', () => {
    const shapes = [
      row({ shapes: ['a', 'r'] }),
      ...column('a', 120),
      { id: 'r', type: 'rect', width: 20, height: 200, layoutItemVSizing: 'fix' } as Rec,
    ];
    resolveFillInHug(shapes);
    expect(shapes[1]).toMatchObject({ layoutItemVSizing: 'fill' });
    expect(shapes[1]!['layoutItemMinH']).toBeUndefined();
  });

  it('keeps an authored min (it is the design), never adds one', () => {
    const shapes = [
      row({ shapes: ['a', 'b'] }),
      ...column('a', 200),
      ...column('b', 60, { layoutItemMinH: 80 }),
    ];
    resolveFillInHug(shapes);
    expect(shapes[3]).toMatchObject({ layoutItemVSizing: 'fill', layoutItemMinH: 80 });
  });

  it('per wrapped line: the line without a holder gets its tallest board hugging', () => {
    const shapes = [
      row({ layoutWrapType: 'wrap', shapes: ['r', 'a', 'b'] }),
      {
        id: 'r',
        type: 'rect',
        x: 0,
        y: 0,
        width: 20,
        height: 200,
        layoutItemVSizing: 'fix',
      } as Rec,
      ...column('a', 120, { x: 30, y: 0 }),
      ...column('b', 60, { x: 0, y: 210, height: 60 }),
    ];
    resolveFillInHug(shapes);
    expect(shapes[2]).toMatchObject({ layoutItemVSizing: 'fill' });
    expect(shapes[4]).toMatchObject({ layoutItemVSizing: 'auto' });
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
