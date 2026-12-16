import { describe, expect, it } from 'vitest';
import { gradientFillFromBackgroundImage } from './gradients';

describe('gradientFillFromBackgroundImage', () => {
  it('returns null for none / empty', () => {
    expect(gradientFillFromBackgroundImage('')).toBeNull();
    expect(gradientFillFromBackgroundImage('none')).toBeNull();
  });

  it('parses a 0deg linear gradient (start at bottom, end at top)', () => {
    const fill = gradientFillFromBackgroundImage(
      'linear-gradient(0deg, rgb(255, 0, 0) 0%, rgb(0, 0, 255) 100%)',
    );
    const g = fill!.fillColorGradient!;
    expect(g.type).toBe('linear');
    // 0deg points up: start = (0.5, 1) bottom, end = (0.5, 0) top
    expect(g.startX).toBeCloseTo(0.5);
    expect(g.startY).toBeCloseTo(1);
    expect(g.endX).toBeCloseTo(0.5);
    expect(g.endY).toBeCloseTo(0);
    expect(g.stops).toHaveLength(2);
    expect(g.stops[0].color).toBe('#FF0000');
    expect(g.stops[1].color).toBe('#0000FF');
    expect(g.stops[0].offset).toBe(0);
    expect(g.stops[1].offset).toBe(1);
  });

  it('parses a 90deg linear gradient (left → right)', () => {
    const fill = gradientFillFromBackgroundImage(
      'linear-gradient(90deg, rgb(0,0,0), rgb(255,255,255))',
    );
    const g = fill!.fillColorGradient!;
    expect(g.startX).toBeCloseTo(0);
    expect(g.startY).toBeCloseTo(0.5);
    expect(g.endX).toBeCloseTo(1);
    expect(g.endY).toBeCloseTo(0.5);
    // No explicit stops -> auto-distribute 0..1
    expect(g.stops[0].offset).toBe(0);
    expect(g.stops[1].offset).toBe(1);
  });

  it('preserves per-stop alpha through rgba()', () => {
    const fill = gradientFillFromBackgroundImage(
      'linear-gradient(180deg, rgba(0, 0, 0, 0) 0%, rgba(0, 0, 0, 0.35) 100%)',
    );
    const g = fill!.fillColorGradient!;
    expect(g.stops).toHaveLength(2);
    expect(g.stops[0].opacity).toBe(0);
    expect(g.stops[1].opacity).toBeCloseTo(0.35, 3);
  });

  it('parses a `to right` keyword as 90deg', () => {
    const fill = gradientFillFromBackgroundImage(
      'linear-gradient(to right, rgb(0,0,0), rgb(255,255,255))',
    );
    const g = fill!.fillColorGradient!;
    expect(g.startX).toBeCloseTo(0);
    expect(g.endX).toBeCloseTo(1);
  });

  it('parses turn units', () => {
    const fill = gradientFillFromBackgroundImage(
      'linear-gradient(0.25turn, rgb(0,0,0), rgb(255,255,255))',
    );
    const g = fill!.fillColorGradient!;
    // 0.25turn = 90deg → left-to-right
    expect(g.startX).toBeCloseTo(0);
    expect(g.endX).toBeCloseTo(1);
  });

  it('parses a radial gradient with explicit centre', () => {
    const fill = gradientFillFromBackgroundImage(
      'radial-gradient(circle at 25% 75%, rgb(255,0,0), rgb(0,0,0))',
    );
    const g = fill!.fillColorGradient!;
    expect(g.type).toBe('radial');
    expect(g.startX).toBeCloseTo(0.25);
    expect(g.startY).toBeCloseTo(0.75);
  });

  it('parses a radial gradient with implicit centre', () => {
    const fill = gradientFillFromBackgroundImage('radial-gradient(rgb(255,0,0), rgb(0,0,0))');
    const g = fill!.fillColorGradient!;
    expect(g.type).toBe('radial');
    expect(g.startX).toBeCloseTo(0.5);
    expect(g.startY).toBeCloseTo(0.5);
  });

  it('returns null for url() background-images', () => {
    expect(gradientFillFromBackgroundImage('url(http://x/y.png)')).toBeNull();
  });

  it('parses 3-stop gradients with explicit offsets', () => {
    const fill = gradientFillFromBackgroundImage(
      'linear-gradient(0deg, rgb(0,0,0) 0%, rgb(128,128,128) 50%, rgb(255,255,255) 100%)',
    );
    const g = fill!.fillColorGradient!;
    expect(g.stops).toHaveLength(3);
    expect(g.stops[1]!.offset).toBeCloseTo(0.5);
    expect(g.stops[1]!.color).toBe('#808080');
  });

  describe('transparent stops (designer report 4.2)', () => {
    const stops = (css: string) => gradientFillFromBackgroundImage(css)!.fillColorGradient!.stops;

    it('a gradient fill is stored with fillOpacity 1, as the editor does', () => {
      expect(
        gradientFillFromBackgroundImage('linear-gradient(rgb(255, 0, 0), rgb(0, 0, 255))'),
      ).toMatchObject({ fillOpacity: 1 });
      expect(
        gradientFillFromBackgroundImage('radial-gradient(rgb(255, 0, 0), rgb(0, 0, 255))'),
      ).toMatchObject({ fillOpacity: 1 });
    });

    it('rgba(r, g, b, 0) keeps its colour', () => {
      expect(
        stops('linear-gradient(180deg, rgb(105, 17, 212) 0%, rgba(105, 17, 212, 0) 100%)'),
      ).toEqual([
        { color: '#6911D4', opacity: 1, offset: 0 },
        { color: '#6911D4', opacity: 0, offset: 1 },
      ]);
    });

    it('`transparent` (computed rgba(0, 0, 0, 0)) takes its neighbour colour', () => {
      expect(stops('linear-gradient(90deg, rgb(225, 29, 72), rgba(0, 0, 0, 0))')).toEqual([
        { color: '#E11D48', opacity: 1, offset: 0 },
        { color: '#E11D48', opacity: 0, offset: 1 },
      ]);
      expect(stops('linear-gradient(rgba(0, 0, 0, 0), rgb(0, 0, 255))')[0]).toEqual({
        color: '#0000FF',
        opacity: 0,
        offset: 0,
      });
    });

    it('between two colours it becomes one stop of each at its offset', () => {
      expect(
        stops(
          'linear-gradient(90deg, rgb(255, 0, 0) 0%, rgba(0, 0, 0, 0) 50%, rgb(0, 0, 255) 100%)',
        ),
      ).toEqual([
        { color: '#FF0000', opacity: 1, offset: 0 },
        { color: '#FF0000', opacity: 0, offset: 0.5 },
        { color: '#0000FF', opacity: 0, offset: 0.5 },
        { color: '#0000FF', opacity: 1, offset: 1 },
      ]);
    });

    it('all transparent: kept as is', () => {
      expect(stops('linear-gradient(rgba(0, 0, 0, 0), rgba(0, 0, 0, 0))')).toEqual([
        { color: '#000000', opacity: 0, offset: 0 },
        { color: '#000000', opacity: 0, offset: 1 },
      ]);
    });
  });
});

describe('gradientFillFromBackgroundImage for the SVG renderer', () => {
  // Penpot's SVG renderer draws a linear gradient in the unit box
  // (objectBoundingBox): colour lines perpendicular there, not in pixels.
  const box = { width: 352, height: 80 };

  it('stores an angled gradient so the unit-box drawing has the CSS angle', () => {
    const g = gradientFillFromBackgroundImage(
      'linear-gradient(45deg, rgb(255, 0, 0) 0%, rgb(0, 0, 255) 100%)',
      {
        ...box,
        renderer: 'svg',
      },
    )!.fillColorGradient!;
    // the colour lines of the stored gradient, mapped to pixels, are perpendicular to 45deg
    const dx = (g.endX - g.startX) * box.width;
    const dy = (g.endY - g.startY) * box.height;
    // in the unit box the gradient vector is the normal of the colour lines;
    // in pixels that normal is (dx / w², dy / h²) · w·h
    const nx = dx / box.width ** 2;
    const ny = dy / box.height ** 2;
    expect((Math.atan2(nx, -ny) * 180) / Math.PI).toBeCloseTo(45, 3);
    // and it differs from the pixel-space (wasm) storage
    const wasm = gradientFillFromBackgroundImage(
      'linear-gradient(45deg, rgb(255, 0, 0) 0%, rgb(0, 0, 255) 100%)',
      box,
    )!.fillColorGradient!;
    expect(Math.abs(wasm.endX - g.endX)).toBeGreaterThan(0.05);
  });

  it('leaves axis-aligned gradients and square boxes as they are', () => {
    for (const [css, b] of [
      ['linear-gradient(90deg, rgb(255, 0, 0) 0%, rgb(0, 0, 255) 100%)', box],
      [
        'linear-gradient(45deg, rgb(255, 0, 0) 0%, rgb(0, 0, 255) 100%)',
        { width: 100, height: 100 },
      ],
    ] as const) {
      const svg = gradientFillFromBackgroundImage(css, {
        ...b,
        renderer: 'svg',
      })!.fillColorGradient!;
      const wasm = gradientFillFromBackgroundImage(css, b)!.fillColorGradient!;
      expect(svg.startX).toBeCloseTo(wasm.startX, 6);
      expect(svg.endX).toBeCloseTo(wasm.endX, 6);
      expect(svg.endY).toBeCloseTo(wasm.endY, 6);
    }
  });
});
