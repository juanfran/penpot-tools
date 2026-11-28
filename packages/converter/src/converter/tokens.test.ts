import { describe, expect, it } from 'vitest';
import { extractAllTokens } from './tokens';
import type { Shape } from '../penpot.types';

const shape = (s: Record<string, unknown>) =>
  ({ id: 's', name: 's', type: 'frame', ...s }) as unknown as Shape;

describe('extractAllTokens (Usages)', () => {
  it('lists gap, padding and margin tokens with the stored values (layoutGap map)', () => {
    const usages = extractAllTokens({
      a: shape({
        layoutGap: { rowGap: 72, columnGap: 24 },
        layoutPadding: { p1: 12, p2: 24, p3: 12, p4: 24 },
        layoutItemMargin: { m1: 0, m2: 8, m3: 0, m4: 8 },
        appliedTokens: {
          rowGap: 'space.l',
          columnGap: 'space.m',
          p1: 'space.s',
          p2: 'space.m',
          m2: 'space.xs',
        },
      }),
    });
    const by = (attribute: string) => usages.find((u) => u.attribute === attribute);
    expect(by('rowGap')).toMatchObject({ name: 'space.l', category: 'spacing', value: '72px' });
    expect(by('columnGap')).toMatchObject({ name: 'space.m', value: '24px' });
    expect(by('p1')).toMatchObject({ name: 'space.s', value: '12px' });
    expect(by('p2')).toMatchObject({ name: 'space.m', value: '24px' });
    expect(by('m2')).toMatchObject({ name: 'space.xs', value: '8px' });
  });

  it('never drops an applied token, even one whose value it cannot preview', () => {
    const usages = extractAllTokens({
      a: shape({
        strokes: [{ strokeWidth: 2 }],
        appliedTokens: { strokeWidthTop: 'border.w', opacity: 'o.half', someNewAttr: 'x.y' },
        opacity: 0.5,
      }),
    });
    expect(usages.map((u) => `${u.attribute}=${u.name}:${u.value}`).sort()).toEqual([
      'opacity=o.half:0.5',
      'someNewAttr=x.y:',
      'strokeWidthTop=border.w:2px',
    ]);
  });
});
