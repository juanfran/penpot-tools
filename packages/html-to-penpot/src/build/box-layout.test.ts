import { describe, expect, it } from 'vitest';
import type { MeasuredNode, MeasuredRect, PickedComputedStyle } from '../types';
import { planBoxLayouts } from './box-layout';
import { splitChipPatterns } from './chip-split';

function style(o: Partial<PickedComputedStyle> = {}): PickedComputedStyle {
  return {
    display: 'block',
    position: 'static',
    transform: 'none',
    opacity: '1',
    mixBlendMode: 'normal',
    filter: 'none',
    backgroundColor: 'rgba(0, 0, 0, 0)',
    backgroundImage: 'none',
    borderTopWidth: '0px',
    borderRightWidth: '0px',
    borderBottomWidth: '0px',
    borderLeftWidth: '0px',
    borderTopColor: 'rgb(0, 0, 0)',
    borderTopStyle: 'solid',
    borderTopLeftRadius: '0px',
    borderTopRightRadius: '0px',
    borderBottomRightRadius: '0px',
    borderBottomLeftRadius: '0px',
    boxShadow: 'none',
    flexDirection: 'row',
    justifyContent: 'normal',
    alignItems: 'normal',
    rowGap: 'normal',
    columnGap: 'normal',
    paddingTop: '0px',
    paddingRight: '0px',
    paddingBottom: '0px',
    paddingLeft: '0px',
    gridTemplateColumns: 'none',
    gridTemplateRows: 'none',
    gridRowStart: 'auto',
    gridColumnStart: 'auto',
    gridAutoFlow: 'row',
    fontFamily: 'Inter',
    fontSize: '14px',
    fontWeight: '700',
    fontStyle: 'normal',
    lineHeight: '17px',
    letterSpacing: 'normal',
    color: 'rgb(255, 255, 255)',
    textAlign: 'start',
    textTransform: 'none',
    flexGrow: '0',
    flexShrink: '1',
    flexBasis: 'auto',
    width: 'auto',
    height: 'auto',
    marginTop: '0px',
    marginRight: '0px',
    marginBottom: '0px',
    marginLeft: '0px',
    ...o,
  };
}

function node(
  index: number,
  parentIndex: number | null,
  rect: MeasuredRect,
  cs: Partial<PickedComputedStyle> = {},
  extra: Partial<MeasuredNode> = {},
): MeasuredNode {
  return {
    index,
    parentIndex,
    childIndices: [],
    semanticTag: 'div',
    rect,
    offsetWidth: rect.width,
    offsetHeight: rect.height,
    computedStyle: style(cs),
    dataAttrs: {},
    authored: {},
    ...extra,
  };
}

const PAD = {
  paddingTop: '10px',
  paddingRight: '16px',
  paddingBottom: '10px',
  paddingLeft: '16px',
  backgroundColor: 'rgb(99, 102, 241)',
};

/** row → button (padded block) → label (auto-width text). */
function button(labelRect: MeasuredRect, buttonCs: Partial<PickedComputedStyle> = {}) {
  const row = node(0, null, { x: 0, y: 0, width: 300, height: 37 }, { display: 'flex' });
  const btn = node(1, 0, { x: 0, y: 0, width: 118, height: 37 }, { ...PAD, ...buttonCs });
  const label = node(
    2,
    1,
    labelRect,
    {},
    { textContent: 'Choose plan', textWidth: 86, textLines: 1 },
  );
  row.childIndices = [1];
  btn.childIndices = [2];
  return [row, btn, label];
}

describe('planBoxLayouts', () => {
  it('turns a padded button in a flex row into a hugging flex column', () => {
    const nodes = button({ x: 16, y: 10, width: 86, height: 17 });
    planBoxLayouts(nodes, ['frame', 'frame', 'text']);
    const btn = nodes[1]!;
    expect(btn.boxLayout).toEqual({ hugH: true, hugV: false }); // stretched by the row
    expect(btn.computedStyle).toMatchObject({
      display: 'flex',
      flexDirection: 'column',
      justifyContent: 'flex-start',
      alignItems: 'flex-start',
      rowGap: '0px',
    });
  });

  it('keeps block layout when the child is not where the flex layout would put it', () => {
    // A collapsed margin: the child sits 8px below the content box.
    const nodes = button({ x: 16, y: 18, width: 86, height: 17 });
    planBoxLayouts(nodes, ['frame', 'frame', 'text']);
    expect(nodes[1]!.boxLayout).toBeUndefined();
    expect(nodes[1]!.computedStyle.display).toBe('block');
  });

  it('stretches a spanning child of a box with an authored width', () => {
    const nodes = button({ x: 16, y: 10, width: 168, height: 17 });
    nodes[1]!.rect = { x: 0, y: 0, width: 200, height: 37 };
    nodes[1]!.authored = { width: '200px' };
    nodes[2]!.textWidth = 80;
    planBoxLayouts(nodes, ['frame', 'frame', 'text']);
    expect(nodes[1]!.boxLayout).toEqual({ hugH: false, hugV: false });
    expect(nodes[1]!.computedStyle.alignItems).toBe('stretch');
  });

  it('leaves plain wrappers (no padding, no visuals) alone', () => {
    const nodes = button({ x: 0, y: 0, width: 86, height: 17 });
    nodes[1]!.computedStyle = style();
    planBoxLayouts(nodes, ['frame', 'frame', 'text']);
    expect(nodes[1]!.boxLayout).toBeUndefined();
  });

  it('hugs an inline-block box outside a layout', () => {
    const box = node(
      0,
      null,
      { x: 0, y: 0, width: 118, height: 37 },
      { ...PAD, display: 'inline-block' },
    );
    const label = node(
      1,
      0,
      { x: 16, y: 10, width: 86, height: 17 },
      {},
      { textContent: 'x', textWidth: 86 },
    );
    box.childIndices = [1];
    const nodes = [box, label];
    planBoxLayouts(nodes, ['frame', 'text']);
    expect(nodes[0]!.boxLayout).toEqual({ hugH: true, hugV: true });
  });

  it('tightens a chip text to its line and anchors it like the alignment', () => {
    const chip = node(
      0,
      null,
      { x: 0, y: 0, width: 200, height: 37 },
      { ...PAD, textAlign: 'center' },
      { textContent: 'Centered', textWidth: 60, textLines: 1, authored: { width: '200px' } },
    );
    const nodes = splitChipPatterns([chip]);
    planBoxLayouts(nodes, ['frame', 'text']);
    const [board, text] = nodes as [MeasuredNode, MeasuredNode];
    expect(board.boxLayout).toEqual({ hugH: false, hugV: true });
    expect(board.computedStyle).toMatchObject({ display: 'flex', alignItems: 'center' });
    expect(text.dataAttrs['data-grow-type']).toBe('auto-width');
    // content box 16..184 (168 wide): a 60px line centred
    expect(text.rect).toEqual({ x: 70, y: 10, width: 60, height: 17 });
    expect(text.textAnchor).toEqual({
      x: 0.5,
      y: 0,
      box: { x: 16, y: 10, width: 168, height: 17 },
    });
  });

  it('keeps a flex chip’s own alignment and centres the text on both axes', () => {
    const chip = node(
      0,
      null,
      { x: 0, y: 0, width: 44, height: 44 },
      {
        backgroundColor: 'rgb(0, 0, 0)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      },
      {
        textContent: 'JF',
        textWidth: 20,
        textLines: 1,
        authored: { width: '44px', height: '44px' },
      },
    );
    const nodes = splitChipPatterns([chip]);
    planBoxLayouts(nodes, ['frame', 'text']);
    const text = nodes[1]!;
    expect(text.rect).toEqual({ x: 12, y: 13.5, width: 20, height: 17 });
    expect(text.textAnchor).toMatchObject({ x: 0.5, y: 0.5 });
    expect(text.computedStyle.display).toBe('block');
  });

  it('keeps a wrapping chip text on the content box', () => {
    const chip = node(
      0,
      null,
      { x: 0, y: 0, width: 120, height: 46 },
      { ...PAD },
      { textContent: 'A long label', textWidth: 88, textLines: 2, authored: { width: '120px' } },
    );
    const nodes = splitChipPatterns([chip]);
    planBoxLayouts(nodes, ['frame', 'text']);
    expect(nodes[0]!.computedStyle.alignItems).toBe('stretch');
    expect(nodes[1]!.rect).toEqual({ x: 16, y: 10, width: 88, height: 26 });
    expect(nodes[1]!.textAnchor).toBeUndefined();
  });
});

describe('splitChipPatterns content box', () => {
  it('places the text inside the border too', () => {
    const chip = node(
      0,
      null,
      { x: 0, y: 0, width: 80, height: 37 },
      {
        ...PAD,
        paddingTop: '9px',
        paddingBottom: '9px',
        paddingLeft: '15px',
        paddingRight: '15px',
        borderTopWidth: '1px',
        borderRightWidth: '1px',
        borderBottomWidth: '1px',
        borderLeftWidth: '1px',
      },
      { textContent: 'Details' },
    );
    const [, text] = splitChipPatterns([chip]);
    expect(text!.rect).toEqual({ x: 16, y: 10, width: 48, height: 17 });
    // Box-level styles stay on the board.
    expect(text!.computedStyle).toMatchObject({
      opacity: '1',
      alignSelf: 'auto',
      marginTop: '0px',
    });
    expect(text!.authored).toEqual({});
  });
});
