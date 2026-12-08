import { describe, expect, it } from 'vitest';
import { style } from '../__fixtures__/style';
import { flexLayoutFromComputed } from './flex';
import { cssCanStretch, layoutItemFromComputed, textGrowForSizing } from './layout-item';

describe('textGrowForSizing', () => {
  const run = (grow: 'auto-width' | 'auto-height' | 'fixed', h: string, v: string, facts = {}) => {
    const item = { layoutItemHSizing: h, layoutItemVSizing: v };
    return { grow: textGrowForSizing(grow, item, facts), ...item };
  };
  it('fill width never stays auto-width', () => {
    expect(run('auto-width', 'fill', 'auto')).toEqual({
      grow: 'auto-height',
      layoutItemHSizing: 'fill',
      layoutItemVSizing: 'auto',
    });
    expect(run('auto-width', 'fill', 'auto', { fixedHeight: true })).toMatchObject({
      grow: 'fixed',
      layoutItemVSizing: 'fix',
    });
    expect(run('auto-width', 'fill', 'fill')).toMatchObject({ grow: 'fixed' });
    // A nowrap line wider than its box: hug, as CSS draws it.
    expect(run('auto-width', 'fill', 'auto', { overflowsWidth: true })).toEqual({
      grow: 'auto-width',
      layoutItemHSizing: 'auto',
      layoutItemVSizing: 'auto',
    });
  });
  it('fill height never stays auto-height; on auto-width it is dropped unless asked for', () => {
    expect(run('auto-height', 'fix', 'fill')).toMatchObject({ grow: 'fixed' });
    expect(run('auto-width', 'auto', 'fill')).toEqual({
      grow: 'auto-width',
      layoutItemHSizing: 'auto',
      layoutItemVSizing: 'auto',
    });
    expect(run('auto-width', 'auto', 'fill', { explicitV: true })).toEqual({
      grow: 'fixed',
      layoutItemHSizing: 'fix',
      layoutItemVSizing: 'fill',
    });
  });
  it('leaves consistent combinations alone', () => {
    expect(run('auto-width', 'auto', 'auto').grow).toBe('auto-width');
    expect(run('auto-height', 'fill', 'auto').grow).toBe('auto-height');
    expect(run('fixed', 'fill', 'fill').grow).toBe('fixed');
  });
});

const row = style({ display: 'flex', flexDirection: 'row', alignItems: 'normal' });

describe('flexLayoutFromComputed', () => {
  it('space-around / space-evenly with a main-axis gap is warned: Penpot takes the gap as a minimum (verifier R6a)', () => {
    const box = { rect: { x: 0, y: 0, width: 26, height: 20 } };
    const items = [box, box, box];
    const run = (o: Record<string, string>, n = items) => {
      const warnings: string[] = [];
      flexLayoutFromComputed(style({ display: 'flex', ...o }), warnings, n);
      return warnings.filter((w) => /gap/.test(w));
    };
    for (const j of ['space-evenly', 'space-around'])
      expect(run({ justifyContent: j, columnGap: '4px' }), j).toEqual([
        `justify-content: ${j} with a 4px gap: Penpot spaces the items evenly and takes the gap as a minimum only, so they sit up to 4px off the browser's places (a 0 gap matches)`,
      ]);
    // the gap of the other axis, no gap, one item, other keywords: nothing to say
    expect(run({ justifyContent: 'space-evenly', rowGap: '4px' })).toEqual([]);
    expect(run({ justifyContent: 'space-evenly' })).toEqual([]);
    expect(run({ justifyContent: 'space-evenly', columnGap: '4px' }, [box])).toEqual([]);
    expect(run({ justifyContent: 'space-between', columnGap: '4px' })).toEqual([]);
    expect(
      run({ flexDirection: 'column', justifyContent: 'space-around', rowGap: '6px' }),
    ).toHaveLength(1);
  });

  it('writes Penpot attribute names, wrap, align-content, gaps and padding + border', () => {
    const f = flexLayoutFromComputed(
      style({
        display: 'flex',
        flexDirection: 'column',
        flexWrap: 'wrap',
        alignContent: 'space-between',
        justifyContent: 'center',
        alignItems: 'flex-end',
        rowGap: '8px',
        columnGap: '12px',
        paddingTop: '10px',
        paddingRight: '10px',
        paddingBottom: '10px',
        paddingLeft: '10px',
        borderTopWidth: '2px',
        borderTopStyle: 'solid',
        borderRightStyle: 'solid',
        borderRightWidth: '2px',
        borderBottomStyle: 'solid',
        borderBottomWidth: '2px',
        borderLeftStyle: 'solid',
        borderLeftWidth: '2px',
      }),
    );
    expect(f).toEqual({
      layout: 'flex',
      layoutFlexDir: 'column',
      layoutWrapType: 'wrap',
      layoutGap: { rowGap: 8, columnGap: 12 },
      layoutGapType: 'multiple',
      layoutPadding: { p1: 12, p2: 12, p3: 12, p4: 12 },
      layoutPaddingType: 'simple',
      layoutJustifyContent: 'center',
      layoutAlignItems: 'end',
      layoutAlignContent: 'space-between',
    });
  });
});

describe('layoutItemFromComputed', () => {
  it('a min size that holds a hugging board fixes it (Penpot hugs ignoring the min)', () => {
    const column = style({ display: 'flex', flexDirection: 'column', alignItems: 'normal' });
    const at = (height: string) =>
      layoutItemFromComputed(column, style({ minHeight: '900px', height }), {
        authored: { 'min-height': '100vh' },
      });
    expect(at('900px')).toMatchObject({ layoutItemVSizing: 'fix', layoutItemMinH: 900 });
    // content taller than the min: it hugs
    expect(at('1200px')).toMatchObject({ layoutItemVSizing: 'auto', layoutItemMinH: 900 });
  });

  it('main axis: grow → fill, authored length → fix, else hug; cross: stretch → fill', () => {
    expect(layoutItemFromComputed(row, style({ flexGrow: '1' }), { authored: {} })).toMatchObject({
      layoutItemHSizing: 'fill',
      layoutItemVSizing: 'fill',
    });
    expect(
      layoutItemFromComputed(row, style(), { authored: { width: '120px', height: '40px' } }),
    ).toMatchObject({
      layoutItemHSizing: 'fix',
      layoutItemVSizing: 'fix',
    });
    expect(layoutItemFromComputed(row, style(), { authored: {} })).toMatchObject({
      layoutItemHSizing: 'auto',
      layoutItemVSizing: 'fill',
    });
    // Leaves (rects, images) have nothing to hug.
    expect(
      layoutItemFromComputed(row, style(), { authored: {} }, { childKind: 'leaf' }),
    ).toMatchObject({
      layoutItemHSizing: 'fix',
    });
  });

  it('keeps min/max, margins, align-self, absolute and z-index', () => {
    const f = layoutItemFromComputed(
      row,
      style({
        minWidth: '80px',
        maxWidth: '300px',
        marginTop: '4px',
        marginLeft: '8px',
        alignSelf: 'center',
        position: 'absolute',
        zIndex: '3',
      }),
      { authored: { 'min-width': '80px', 'max-width': '300px' } },
    );
    expect(f).toMatchObject({
      layoutItemMinW: 80,
      layoutItemMaxW: 300,
      layoutItemMargin: { m1: 4, m2: 0, m3: 0, m4: 8 },
      layoutItemMarginType: 'multiple',
      layoutItemAlignSelf: 'center',
      layoutItemAbsolute: true,
      layoutItemZIndex: 3,
      layoutItemHSizing: 'fix',
      layoutItemVSizing: 'fix',
    });
  });

  it('auto-width text hugs on both axes; padding becomes margin', () => {
    const f = layoutItemFromComputed(
      row,
      style(),
      { authored: {} },
      {
        childKind: 'text-auto-width',
        extraMargin: { top: 2, right: 6, bottom: 2, left: 6 },
      },
    );
    expect(f).toMatchObject({
      layoutItemHSizing: 'auto',
      layoutItemVSizing: 'fill',
      layoutItemMargin: { m1: 2, m2: 6, m3: 2, m4: 6 },
    });
  });

  it('grid children fill their cell unless sized', () => {
    const grid = style({ display: 'grid', justifyItems: 'normal', alignItems: 'normal' });
    expect(layoutItemFromComputed(grid, style(), { authored: {} }, { grid: true })).toMatchObject({
      layoutItemHSizing: 'fill',
      layoutItemVSizing: 'fill',
    });
    expect(
      layoutItemFromComputed(
        grid,
        style({ justifySelf: 'center' }),
        { authored: { height: '30px' } },
        { grid: true },
      ),
    ).toMatchObject({ layoutItemHSizing: 'auto', layoutItemVSizing: 'fix' });
  });
});

describe('layoutItemFromComputed: relative lengths', () => {
  const column = style({ display: 'flex', flexDirection: 'column', alignItems: 'flex-start' });
  const row = style({ display: 'flex', flexDirection: 'row', alignItems: 'flex-start' });
  const item = (authored: Record<string, string>, parent = column) =>
    layoutItemFromComputed(parent, style(), { authored });
  it('100% / stretch fill on either axis (the browser sized it to the parent), never hug', () => {
    expect(item({ width: '100%' })).toMatchObject({ layoutItemHSizing: 'fill' });
    expect(item({ width: 'stretch' })).toMatchObject({ layoutItemHSizing: 'fill' });
    expect(item({ width: '100%' }, row)).toMatchObject({ layoutItemHSizing: 'fill' });
    expect(item({ height: '100%' }, row)).toMatchObject({ layoutItemVSizing: 'fill' });
  });
  it('another percentage keeps the measured size (fix)', () => {
    expect(item({ width: '50%' })).toMatchObject({ layoutItemHSizing: 'fix' });
    expect(item({ width: 'calc(100% - 8px)' }, row)).toMatchObject({ layoutItemHSizing: 'fix' });
  });
  it('grid: 100% fills the cell even when justify-items is start', () => {
    const grid = style({ display: 'grid', justifyItems: 'start', alignItems: 'start' });
    expect(
      layoutItemFromComputed(grid, style(), { authored: { width: '100%' } }, { grid: true }),
    ).toMatchObject({ layoutItemHSizing: 'fill', layoutItemVSizing: 'auto' });
  });
});

describe('content-sized lengths and cssCanStretch', () => {
  const stretchCol = style({ display: 'flex', flexDirection: 'column', alignItems: 'normal' });
  it('width:fit-content is not stretched across a column (CSS stretches only auto)', () => {
    expect(
      layoutItemFromComputed(stretchCol, style(), { authored: { width: 'fit-content' } }),
    ).toMatchObject({ layoutItemHSizing: 'auto' });
    expect(layoutItemFromComputed(stretchCol, style(), { authored: {} })).toMatchObject({
      layoutItemHSizing: 'fill',
    });
  });

  it('only a CSS reason makes a box larger than its content', () => {
    const node = (cs = {}, authored: Record<string, string> = {}) => ({
      computedStyle: style(cs),
      authored,
    });
    const col = { computedStyle: stretchCol };
    const centred = {
      computedStyle: style({ display: 'flex', flexDirection: 'column', alignItems: 'center' }),
    };
    // a column's child: stretched across (width), never down (height) unless it grows
    expect(cssCanStretch(node(), col, 'h')).toBe(true);
    expect(cssCanStretch(node(), col, 'v')).toBe(false);
    expect(cssCanStretch(node({ flexGrow: '1' }), col, 'v')).toBe(true);
    expect(cssCanStretch(node(), centred, 'h')).toBe(false);
    expect(cssCanStretch(node({}, { width: 'fit-content' }), col, 'h')).toBe(false);
    expect(cssCanStretch(node({}, { height: '100%' }), centred, 'v')).toBe(true);
    // block flow: a block's width, not its height
    expect(cssCanStretch(node(), { computedStyle: style() }, 'h')).toBe(true);
    expect(cssCanStretch(node(), { computedStyle: style() }, 'v')).toBe(false);
    expect(cssCanStretch(node({ display: 'inline-flex' }), { computedStyle: style() }, 'h')).toBe(
      false,
    );
    // top level: a block takes the viewport; one measured hugging (`tops`) does not
    expect(cssCanStretch(node({ display: 'flex' }), undefined, 'h')).toBe(true);
    expect(cssCanStretch(node({ display: 'flex' }), undefined, 'h', true)).toBe(false);
  });
});
