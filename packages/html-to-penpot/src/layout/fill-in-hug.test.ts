import { describe, expect, it } from 'vitest';
import { resolveFillInHug, resolveStretchedHug } from './fill-in-hug';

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
  it('a grid auto row of stretched cards: the tallest holds the row, the others stretch', () => {
    const cards = [column('a', 40), column('b', 90), column('c', 60)].flat();
    const grid: Rec = {
      id: 'grid',
      type: 'frame',
      layout: 'grid',
      layoutPadding: pad,
      layoutItemVSizing: 'auto',
      layoutGridRows: [{ type: 'auto' }],
      layoutGridColumns: [
        { type: 'flex', value: 1 },
        { type: 'flex', value: 1 },
        { type: 'flex', value: 1 },
      ],
      layoutGridCells: Object.fromEntries(
        ['a', 'b', 'c'].map((id, i) => [
          id + '-cell',
          { id: id + '-cell', row: 1, rowSpan: 1, column: i + 1, columnSpan: 1, shapes: [id] },
        ]),
      ),
      shapes: ['a', 'b', 'c'],
    };
    const shapes = [grid, ...cards];
    resolveFillInHug(shapes);
    const v = (id: string) => shapes.find((s) => s['id'] === id)!['layoutItemVSizing'];
    expect([v('a'), v('b'), v('c')]).toEqual(['fill', 'auto', 'fill']);
    // a fixed track, or a row a non-fill item holds, is left alone
    const fixed = [
      { ...grid, layoutGridRows: [{ type: 'fixed', value: 90 }] },
      ...[column('a', 40), column('b', 90), column('c', 60)].flat(),
    ];
    resolveFillInHug(fixed);
    expect(fixed.filter((s) => s['layoutItemVSizing'] === 'fill')).toHaveLength(3);
  });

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

describe('resolveStretchedHug', () => {
  const text = (id: string, w: number): Rec => ({
    id,
    type: 'text',
    width: w,
    height: 18,
    growType: 'auto-width',
    layoutItemHSizing: 'auto',
    layoutItemVSizing: 'auto',
  });
  /** A space-between row the browser spread to 392px, in `parent`. */
  const spread = (parent: Rec): Rec[] => [
    parent,
    {
      id: 'row',
      parentId: parent['id'],
      type: 'frame',
      layout: 'flex',
      layoutFlexDir: 'row',
      layoutJustifyContent: 'space-between',
      layoutPadding: pad,
      layoutItemHSizing: 'auto',
      layoutItemVSizing: 'auto',
      width: 392,
      height: 18,
      shapes: ['t2', 't1'],
    },
    text('t1', 40),
    text('t2', 50),
  ];
  const panel = (o: Rec = {}): Rec => ({
    id: 'panel',
    type: 'frame',
    layout: 'flex',
    layoutFlexDir: 'column',
    layoutAlignItems: 'start',
    layoutPadding: { p1: 24, p2: 24, p3: 24, p4: 24 },
    layoutItemHSizing: 'fix',
    layoutItemVSizing: 'auto',
    width: 440,
    height: 200,
    shapes: ['row'],
    ...o,
  });

  it('a hugging row wider than its content fills the fixed panel it spans', () => {
    const shapes = spread(panel());
    resolveStretchedHug(shapes);
    expect(shapes[1]).toMatchObject({ layoutItemHSizing: 'fill', layoutItemVSizing: 'auto' });
  });

  it('fix at the measured size when it does not span the parent, or the parent hugs', () => {
    const narrow = spread(panel({ width: 600 }));
    resolveStretchedHug(narrow);
    expect(narrow[1]).toMatchObject({ layoutItemHSizing: 'fix' });
    const hugging = spread(panel({ layoutItemHSizing: 'auto', width: 1000 }));
    hugging[0]!['parentId'] = 'outside';
    hugging[0]!['type'] = 'frame';
    // the panel itself is wider than its content: fixed first (parents first), then the row fills it
    resolveStretchedHug(hugging);
    expect(hugging[0]).toMatchObject({ layoutItemHSizing: 'fix' });
    const held = spread(panel({ layoutItemHSizing: 'auto' }));
    held.push(text('wide', 392));
    held[0]!['shapes'] = ['row', 'wide'];
    // a sibling holds the hugging panel at 392 + padding: the row spans it but may not fill a hug
    resolveStretchedHug(held);
    expect(held[0]).toMatchObject({ layoutItemHSizing: 'auto' });
    expect(held[1]).toMatchObject({ layoutItemHSizing: 'fix' });
  });

  it('a border does not count as stretch (padding is stored as written, the stroke takes no room)', () => {
    const shapes = spread(panel({ width: 600 }));
    // a bordered button hugging its labels: Chromium's box is 2px wider than padding + content
    Object.assign(shapes[1]!, {
      width: 92,
      strokes: [{ strokeAlignment: 'inner', strokeWidth: 1, strokeColor: '#000000' }],
    });
    resolveStretchedHug(shapes);
    expect(shapes[1]).toMatchObject({ layoutItemHSizing: 'auto' });
  });

  it('keeps hugging where CSS cannot stretch the board (Chromium measured it larger)', () => {
    // a card hugging its height in a column: copies / texts Chromium drew taller
    const shapes = spread(panel({ width: 600 }));
    resolveStretchedHug(shapes, (s, axis) => !(s['id'] === 'row' && axis === 'h'));
    expect(shapes[1]).toMatchObject({ layoutItemHSizing: 'auto' });
  });

  it('a row that is its content size keeps hugging; wrapping boards are left alone', () => {
    const tight = spread(panel());
    tight[1]!['width'] = 90;
    resolveStretchedHug(tight);
    expect(tight[1]).toMatchObject({ layoutItemHSizing: 'auto' });
    const wraps = spread(panel());
    wraps[1]!['layoutWrapType'] = 'wrap';
    resolveStretchedHug(wraps);
    expect(wraps[1]).toMatchObject({ layoutItemHSizing: 'auto' });
  });
});
