import { describe, expect, it } from 'vitest';
import { style } from '../__fixtures__/style';
import { effectsFromComputed, splitFilterFunctions, textShadows } from './effects';
import { fillsFromComputed } from './fills';

describe('effectsFromComputed', () => {
  it('maps filter blur, backdrop blur, opacity, blend mode and visibility', () => {
    const warnings: string[] = [];
    const fx = effectsFromComputed(
      style({
        filter: 'blur(4px)',
        backdropFilter: 'blur(12px)',
        opacity: '0.5',
        mixBlendMode: 'multiply',
        visibility: 'hidden',
      }),
      warnings,
    );
    expect(fx.blur).toMatchObject({ type: 'layer-blur', value: 4, hidden: false });
    expect(fx.backgroundBlur).toMatchObject({ type: 'background-blur', value: 12, hidden: false });
    expect(fx.opacity).toBe(0.5);
    expect(fx.blendMode).toBe('multiply');
    expect(fx.hidden).toBe(true);
    expect(warnings).toEqual([]);
  });

  it('turns drop-shadow() into a shadow and warns for every other filter', () => {
    const warnings: string[] = [];
    const fx = effectsFromComputed(
      style({
        filter: 'drop-shadow(rgba(0, 0, 0, 0.5) 0px 2px 4px) grayscale(1)',
        mixBlendMode: 'plus-lighter',
      }),
      warnings,
    );
    expect(fx.filterShadows).toHaveLength(1);
    expect(fx.filterShadows![0]).toMatchObject({ style: 'drop-shadow', offsetY: 2, blur: 4 });
    expect(warnings).toEqual([
      'mix-blend-mode "plus-lighter" has no Penpot equivalent',
      'filter grayscale() has no Penpot equivalent',
    ]);
  });

  it('splits nested filter functions', () => {
    expect(splitFilterFunctions('drop-shadow(rgb(0, 0, 0) 1px 1px 0px) blur(2px)')).toEqual([
      { name: 'drop-shadow', args: 'rgb(0, 0, 0) 1px 1px 0px' },
      { name: 'blur', args: '2px' },
    ]);
  });

  it('maps text-shadow to shadows', () => {
    const shadows = textShadows('rgb(255, 0, 0) 1px 1px 2px, rgb(0, 0, 0) 0px 0px 4px', []);
    expect(shadows).toHaveLength(2);
  });
});

describe('fillsFromComputed', () => {
  it('stacks every background layer, first CSS layer first (Penpot paints fills[0] on top), colour last', () => {
    const warnings: string[] = [];
    const fills = fillsFromComputed(
      style({
        backgroundColor: 'rgb(255, 255, 255)',
        backgroundImage:
          'linear-gradient(rgba(0, 0, 0, 0.5), rgba(0, 0, 0, 0)), radial-gradient(circle, rgb(255, 0, 0), rgb(0, 0, 255))',
      }),
      { width: 200, height: 100 },
      warnings,
    );
    expect(fills).toHaveLength(3);
    expect(fills[0]!.fillColorGradient?.type).toBe('linear');
    expect(fills[1]!.fillColorGradient?.type).toBe('radial');
    expect(fills[2]).toEqual({ fillColor: '#FFFFFF', fillOpacity: 1 });
    expect(warnings).toEqual([]);
  });

  it('warns for url() layers instead of dropping them silently', () => {
    const warnings: string[] = [];
    expect(
      fillsFromComputed(style({ backgroundImage: 'url("a.png")' }), undefined, warnings),
    ).toEqual([]);
    expect(warnings[0]).toContain('upload_media');
  });

  it('makes angled gradients reach the corners of a non-square box like CSS', () => {
    const [fill] = fillsFromComputed(
      style({ backgroundImage: 'linear-gradient(45deg, rgb(0, 0, 0), rgb(255, 255, 255))' }),
      { width: 200, height: 100 },
    );
    const g = fill!.fillColorGradient!;
    // Gradient length = 200·sin45 + 100·cos45; the ends project onto the corners.
    const len = (200 + 100) * Math.SQRT1_2;
    expect(g.endX - 0.5).toBeCloseTo((Math.SQRT1_2 * len) / 2 / 200, 6);
    expect(0.5 - g.endY).toBeCloseTo((Math.SQRT1_2 * len) / 2 / 100, 6);
  });
});
