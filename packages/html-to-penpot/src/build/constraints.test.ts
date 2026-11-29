import { describe, expect, it } from 'vitest';
import type { MeasuredNode } from '../types';
import { constraintsFromInsets } from './constraints';

const node = (authored: Record<string, string>, transform?: MeasuredNode['transform']) =>
  ({
    rect: { x: 0, y: 0, width: 40, height: 20 },
    authored,
    ...(transform ? { transform } : {}),
  }) as unknown as MeasuredNode;

describe('constraintsFromInsets', () => {
  it.each([
    [{ right: '0px' }, { constraintsH: 'right' }],
    [{ left: '0px', bottom: '8px' }, { constraintsV: 'bottom' }],
    [
      { left: '0px', right: '0px', top: '0', bottom: '0' },
      { constraintsH: 'leftright', constraintsV: 'topbottom' },
    ],
    [
      { left: '0px', right: '0px', width: '40px', 'margin-left': 'auto', 'margin-right': 'auto' },
      { constraintsH: 'center' },
    ],
    [{ left: '50%', 'margin-left': '-20px' }, { constraintsH: 'center' }],
    [{ left: '10px', top: '10px' }, {}],
    [{ left: 'auto', right: 'auto' }, {}],
  ])('%j → %j', (authored, expected) => {
    expect(constraintsFromInsets(node(authored))).toEqual(expected);
  });

  it('left/top 50% pulled back by translate(-50%, -50%) is centred; a rotation is not', () => {
    const t = { a: 1, b: 0, c: 0, d: 1, e: -20, f: -10 };
    expect(constraintsFromInsets(node({ left: '50%', top: '50%' }, t))).toEqual({
      constraintsH: 'center',
      constraintsV: 'center',
    });
    const r = { a: 0, b: 1, c: -1, d: 0, e: -20, f: -10 };
    expect(constraintsFromInsets(node({ left: '50%', top: '50%' }, r))).toEqual({});
  });
});
