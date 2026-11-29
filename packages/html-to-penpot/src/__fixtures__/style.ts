import type { MeasuredNode, PickedComputedStyle } from '../types';

/** A neutral computed style (what Chromium reports for an unstyled block). */
export function style(overrides: Partial<PickedComputedStyle> = {}): PickedComputedStyle {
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
    borderTopStyle: 'none',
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
    fontSize: '16px',
    fontWeight: '400',
    fontStyle: 'normal',
    lineHeight: '19.2px',
    letterSpacing: 'normal',
    color: 'rgb(0, 0, 0)',
    textAlign: 'start',
    textTransform: 'none',
    flexGrow: '0',
    flexShrink: '1',
    flexBasis: 'auto',
    width: '100px',
    height: '50px',
    ...overrides,
  };
}

/** A measured node with sensible defaults. */
export function mnode(
  partial: Partial<MeasuredNode> & Pick<MeasuredNode, 'index' | 'parentIndex'>,
  css: Partial<PickedComputedStyle> = {},
): MeasuredNode {
  return {
    childIndices: [],
    semanticTag: 'div',
    rect: { x: 0, y: 0, width: 100, height: 50 },
    offsetWidth: 100,
    offsetHeight: 50,
    computedStyle: style(css),
    dataAttrs: {},
    authored: {},
    ...partial,
  };
}
