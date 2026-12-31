import { describe, it, expect } from 'vitest';
import { renderPath } from './path';
import type { PathShape, Uuid, HexColor } from '../../penpot.types';
import type { ConverterContext } from '../types';

const ctx: ConverterContext = {
  resolveImageUrl: (id) => `https://assets.example.com/${id}`,
};

const makePath = (overrides: Partial<PathShape> = {}): PathShape => ({
  id: 'path-1' as Uuid,
  name: 'Path',
  type: 'path',
  content: 'M 0 0 L 100 0 L 100 50 Z',
  x: 10,
  y: 20,
  width: 100,
  height: 50,
  selrect: { x: 10, y: 20, width: 100, height: 50 },
  points: [],
  transform: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
  transformInverse: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
  parentId: 'parent-1' as Uuid,
  frameId: 'frame-1' as Uuid,
  ...overrides,
});

describe('renderPath', () => {
  it('renders an svg element', () => {
    const html = renderPath(makePath(), ctx);
    expect(html).toMatch(/^<svg/);
    expect(html).toMatch(/<\/svg>$/);
  });

  it('carries a background blur', () => {
    const backgroundBlur = { type: 'background-blur', value: 12, hidden: false } as const;
    expect(renderPath(makePath({ backgroundBlur }), ctx)).toContain('backdrop-filter: blur(12px)');
  });

  it('accepts content as a segment array (engine replica form)', () => {
    const html = renderPath(
      makePath({
        content: [
          { command: 'move-to', params: { x: 0, y: 0 } },
          { command: 'line-to', params: { x: 100, y: 0 } },
          { command: 'close-path' },
        ],
      }),
      ctx,
    );
    expect(html).toContain('d="M0,0L100,0Z"');
  });

  it("keeps an imported SVG's fill-rule / clip-rule (evenodd holes stay holes)", () => {
    const html = renderPath(
      makePath({ svgAttrs: { fillRule: 'evenodd', clipRule: 'evenodd' } } as Partial<PathShape>),
      ctx,
    );
    expect(html).toContain('fill-rule="evenodd"');
    expect(html).toContain('clip-rule="evenodd"');
    expect(renderPath(makePath(), ctx)).not.toContain('fill-rule');
  });

  it('includes data-id attribute', () => {
    const html = renderPath(makePath({ id: 'my-path' as Uuid }), ctx);
    expect(html).toContain('data-id="my-path"');
  });

  it('includes data-type attribute', () => {
    expect(renderPath(makePath(), ctx)).toContain('data-type="path"');
  });

  it('sets svg width and height from shape bounding box', () => {
    const html = renderPath(makePath({ width: 100, height: 50 }), ctx);
    expect(html).toContain('width="100"');
    expect(html).toContain('height="50"');
  });

  it('uses viewBox to map page coordinates to svg viewport', () => {
    const html = renderPath(makePath({ x: 10, y: 20, width: 100, height: 50 }), ctx);
    expect(html).toContain('viewBox="10 20 100 50"');
    // path uses original page coordinates — no transform needed
    expect(html).not.toContain('transform=');
  });

  it('positions the svg absolutely using style', () => {
    const html = renderPath(makePath({ x: 10, y: 20 }), ctx);
    expect(html).toContain('position: absolute;');
    expect(html).toContain('left: 10px;');
    expect(html).toContain('top: 20px;');
  });

  it('contains a path element with the content', () => {
    const html = renderPath(makePath({ content: 'M 0 0 L 50 50' }), ctx);
    expect(html).toContain('<path');
    expect(html).toContain('M 0 0 L 50 50');
  });

  it('applies fill color from fills', () => {
    const html = renderPath(makePath({ fills: [{ fillColor: '#ff0000' as HexColor }] }), ctx);
    expect(html).toContain('fill="#ff0000"');
  });

  it('applies stroke color from strokes', () => {
    const html = renderPath(
      makePath({
        strokes: [{ strokeColor: '#0000ff' as HexColor, strokeWidth: 2 }],
      }),
      ctx,
    );
    expect(html).toContain('stroke="#0000ff"');
  });

  it('uses fill=none when no fills are present', () => {
    const html = renderPath(makePath({ fills: [] }), ctx);
    expect(html).toContain('fill="none"');
  });

  it('includes opacity style when opacity is set', () => {
    const html = renderPath(makePath({ opacity: 0.5 }), ctx);
    expect(html).toContain('opacity: 0.5;');
  });

  it('renders image fill as svg pattern anchored to page-absolute bounding box', () => {
    // shape at x=10, y=20, 100x50. Pattern must use page coords so
    // preserveAspectRatio works correctly with the viewBox coordinate system.
    const html = renderPath(
      makePath({
        x: 10,
        y: 20,
        width: 100,
        height: 50,
        fills: [
          {
            fillImage: {
              id: 'abc-123' as Uuid,
              width: 200,
              height: 100,
              mtype: 'image/jpeg',
            },
            fillOpacity: 1,
          },
        ],
      }),
      ctx,
    );
    expect(html).toContain('<defs>');
    expect(html).toContain('<pattern');
    expect(html).toContain('patternUnits="userSpaceOnUse"');
    // pattern anchored to page-absolute bounding box
    expect(html).toContain('x="10"');
    expect(html).toContain('y="20"');
    expect(html).toContain('width="100"');
    expect(html).toContain('height="50"');
    expect(html).toContain('<image');
    expect(html).toContain('href="https://assets.example.com/abc-123"');
    // no keepAspectRatio: Penpot stretches the image over the tile
    expect(html).toContain('preserveAspectRatio="none"');
    expect(html).toContain('fill="url(#img-path-1)"');
  });

  it('crops the image fill to the box when it keeps its aspect ratio', () => {
    const html = renderPath(
      makePath({
        fills: [
          {
            fillImage: {
              id: 'abc-123' as Uuid,
              width: 200,
              height: 100,
              mtype: 'image/jpeg',
              keepAspectRatio: true,
            },
            fillOpacity: 1,
          },
        ],
      }),
      ctx,
    );
    expect(html).toContain('preserveAspectRatio="xMidYMid slice"');
  });

  it('falls back to selrect when x/y/width/height are null', () => {
    const html = renderPath(
      makePath({
        x: null as unknown as number,
        y: null as unknown as number,
        width: null as unknown as number,
        height: null as unknown as number,
        selrect: { x: 1601, y: 530, width: 52, height: 133 },
      }),
      ctx,
    );
    expect(html).toContain('viewBox="1601 530 52 133"');
    expect(html).toContain('width="52"');
    expect(html).toContain('height="133"');
  });

  it('renders line-arrow strokeCapStart as marker-start with defs', () => {
    const html = renderPath(
      makePath({
        strokes: [
          {
            strokeColor: '#eb7ff5' as HexColor,
            strokeOpacity: 1,
            strokeWidth: 2,
            strokeCapStart: 'line-arrow',
          },
        ],
      }),
      ctx,
    );
    expect(html).toContain('<defs>');
    expect(html).toContain('<marker');
    expect(html).toContain('id="marker-path-1-start"');
    expect(html).toContain('orient="auto-start-reverse"');
    // line-arrow path
    expect(html).toContain('M 0.5 0.5 L 3 3 L 0.5 5.5 L 0 5 L 2 3 L 0 1 z');
    expect(html).toContain('marker-start:url(#marker-path-1-start)');
    expect(html).not.toContain('marker-end');
  });

  it('renders line-arrow strokeCapEnd as marker-end with defs', () => {
    const html = renderPath(
      makePath({
        strokes: [
          {
            strokeColor: '#eb7ff5' as HexColor,
            strokeWidth: 2,
            strokeCapEnd: 'line-arrow',
          },
        ],
      }),
      ctx,
    );
    expect(html).toContain('id="marker-path-1-end"');
    expect(html).toContain('marker-end:url(#marker-path-1-end)');
    expect(html).not.toContain('marker-start:');
  });

  it('renders both strokeCapStart and strokeCapEnd markers', () => {
    const html = renderPath(
      makePath({
        strokes: [
          {
            strokeColor: '#ff0000' as HexColor,
            strokeWidth: 2,
            strokeCapStart: 'line-arrow',
            strokeCapEnd: 'triangle-arrow',
          },
        ],
      }),
      ctx,
    );
    expect(html).toContain('id="marker-path-1-start"');
    expect(html).toContain('id="marker-path-1-end"');
    expect(html).toContain('marker-start:url(#marker-path-1-start)');
    expect(html).toContain('marker-end:url(#marker-path-1-end)');
  });

  it('renders triangle-arrow marker with correct path', () => {
    const html = renderPath(
      makePath({
        strokes: [{ strokeColor: '#0000ff' as HexColor, strokeCapStart: 'triangle-arrow' }],
      }),
      ctx,
    );
    expect(html).toContain('M 0 0 L 6 3 L 0 6 z');
  });

  it('renders circle-marker with circle element', () => {
    const html = renderPath(
      makePath({
        strokes: [{ strokeColor: '#0000ff' as HexColor, strokeCapStart: 'circle-marker' }],
      }),
      ctx,
    );
    expect(html).toContain('<circle');
    expect(html).toContain('r="2.5"');
  });

  it('renders square-marker with rect element', () => {
    const html = renderPath(
      makePath({
        strokes: [{ strokeColor: '#0000ff' as HexColor, strokeCapStart: 'square-marker' }],
      }),
      ctx,
    );
    expect(html).toContain('<rect');
  });

  it('renders diamond-marker with diamond path', () => {
    const html = renderPath(
      makePath({
        strokes: [{ strokeColor: '#0000ff' as HexColor, strokeCapStart: 'diamond-marker' }],
      }),
      ctx,
    );
    expect(html).toContain('M 3 0 L 6 3 L 3 6 L 0 3 z');
  });

  it('renders round cap as stroke-linecap, not a marker', () => {
    const html = renderPath(
      makePath({
        strokes: [{ strokeColor: '#0000ff' as HexColor, strokeCapStart: 'round' }],
      }),
      ctx,
    );
    expect(html).toContain('stroke-linecap:round');
    expect(html).not.toContain('<marker');
    expect(html).not.toContain('marker-start');
  });

  it('renders square cap as stroke-linecap, not a marker', () => {
    const html = renderPath(
      makePath({
        strokes: [{ strokeColor: '#0000ff' as HexColor, strokeCapStart: 'square' }],
      }),
      ctx,
    );
    expect(html).toContain('stroke-linecap:square');
    expect(html).not.toContain('<marker');
  });

  it('combines image fill pattern and stroke marker in a single defs block', () => {
    const html = renderPath(
      makePath({
        fills: [
          {
            fillImage: {
              id: 'img-1' as Uuid,
              width: 100,
              height: 50,
              mtype: 'image/png',
            },
          },
        ],
        strokes: [{ strokeColor: '#ff0000' as HexColor, strokeCapStart: 'line-arrow' }],
      }),
      ctx,
    );
    // Only one <defs> block
    const defsMatches = html.match(/<defs>/g) ?? [];
    expect(defsMatches).toHaveLength(1);
    expect(html).toContain('<pattern');
    expect(html).toContain('<marker');
  });

  it('emits overflow:visible inline so the UA svg{overflow:hidden} cannot clip strokes/markers', () => {
    // Repro: a strictly vertical path (start.x === end.x) lands in an svg with
    // width = 0.01 CSS px. Without `overflow: visible` in the inline style the
    // browser UA rule `svg:not(:root){overflow:hidden}` (origin: user-agent)
    // overrides the SVG presentation attribute (origin: author, specificity 0)
    // and clips the stroke + marker-end, making the arrow vanish. The inline
    // declaration is author-origin with the highest priority and wins.
    const html = renderPath(
      makePath({
        x: null as unknown as number,
        y: null as unknown as number,
        width: null as unknown as number,
        height: null as unknown as number,
        selrect: { x: 100, y: 50, width: 0.01, height: 200 },
        content: 'M100,50L100,250',
        strokes: [
          {
            strokeColor: '#1f8a4f' as HexColor,
            strokeWidth: 3,
            strokeCapEnd: 'line-arrow',
          },
        ],
      }),
      ctx,
    );
    const styleMatch = /style="([^"]*)"/.exec(html);
    expect(styleMatch).not.toBeNull();
    expect(styleMatch![1]).toMatch(/overflow:\s*visible/);
  });

  it('canvas-top-level rotated path uses only translate, no CSS rotation', () => {
    // Path content coordinates are already in page-absolute space — rotation is
    // baked into the path data. Only a translate is needed for placement; applying
    // CSS rotate/matrix would double-transform and flip the shape.
    const canvasCtx: ConverterContext = {
      ...ctx,
      _isCanvasTopLevel: true,
    };
    const html = renderPath(
      makePath({
        x: null as unknown as number,
        y: null as unknown as number,
        width: null as unknown as number,
        height: null as unknown as number,
        selrect: { x: 1601, y: 530, width: 52, height: 133 },
        rotation: 331,
        transform: { a: -0.8775, b: 0.4795, c: -0.4795, d: -0.8775, e: 0, f: 0 },
      }),
      canvasCtx,
    );
    const styleMatch = /style="([^"]*)"/.exec(html);
    expect(styleMatch).not.toBeNull();
    const style = styleMatch![1];
    // only translate — no rotation or matrix transform
    expect(style).toContain('translate(1601px, 530px)');
    expect(style).not.toContain('rotate(');
    expect(style).not.toContain('matrix(');
  });

  it('shifts an absolute flex child back by the padding added to a zero-width line', () => {
    // The parent flex board places absolute children with left/top from the
    // raw selrect; the svg of a zero-width line is widened by 16px on each
    // side, so without a matching negative margin the line lands 16px right.
    const html = renderPath(
      makePath({
        layoutItemAbsolute: true,
        x: null as unknown as number,
        y: null as unknown as number,
        width: null as unknown as number,
        height: null as unknown as number,
        selrect: { x: 150, y: 20, width: 0, height: 100 },
        content: 'M 150 20 L 150 120',
      }),
      {
        ...ctx,
        _parentIsLayout: true,
        _parentLayoutItemStyles: 'position: absolute; left: 50px; top: 0px;',
      },
    );
    expect(html).toContain('left: 50px;');
    expect(html).toContain('margin-left: -16px;');
    expect(html).not.toContain('margin-top');
  });

  describe('gradients', () => {
    const stops = [
      { color: '#ff0000' as HexColor, opacity: 1, offset: 0 },
      { color: '#0000ff' as HexColor, opacity: 0.5, offset: 1 },
    ] as [any, any];

    it('a linear gradient fill becomes a page-space <linearGradient>', () => {
      const html = renderPath(
        makePath({
          fills: [
            {
              fillOpacity: 1,
              fillColorGradient: {
                type: 'linear',
                startX: 0,
                startY: 0.5,
                endX: 1,
                endY: 0.5,
                width: 1,
                stops,
              },
            },
          ],
        }),
        ctx,
      );
      // start (0, .5) → page (10, 45); end (1, .5) → (110, 45)
      expect(html).toContain(
        '<linearGradient id="fill-grad-path-1" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="1" y2="0" gradientTransform="matrix(100 0 0 100 10 45)">',
      );
      expect(html).toContain('<stop offset="0" stop-color="#ff0000"');
      expect(html).toContain('fill="url(#fill-grad-path-1)"');
      expect(html).not.toContain('fill="none"');
    });

    it('a radial gradient is an ellipse: width · W/H across the start→end axis', () => {
      const html = renderPath(
        makePath({
          fills: [
            {
              fillOpacity: 1,
              fillColorGradient: {
                type: 'radial',
                startX: 0.5,
                startY: 0.5,
                endX: 0.5,
                endY: 1,
                width: 1,
                stops,
              },
            },
          ],
        }),
        ctx,
      );
      // centre (60, 45); semi-axes 25 (down to the bottom edge) and 1 · 100/50 · 25 = 50
      expect(html).toContain('gradientTransform="matrix(0 25 -50 0 60 45)"');
      expect(html).toContain('<radialGradient id="fill-grad-path-1"');
    });

    it('a gradient stroke paints the path; an arrow tip takes the last stop', () => {
      const html = renderPath(
        makePath({
          strokes: [
            {
              strokeWidth: 2,
              strokeOpacity: 1,
              strokeAlignment: 'center',
              strokeStyle: 'solid',
              strokeCapEnd: 'triangle-arrow',
              strokeColorGradient: {
                type: 'linear',
                startX: 0,
                startY: 0,
                endX: 1,
                endY: 0,
                width: 1,
                stops,
              },
            } as any,
          ],
        }),
        ctx,
      );
      expect(html).toContain('stroke="url(#stroke-grad-path-1)"');
      expect(html).toContain('<linearGradient id="stroke-grad-path-1"');
      expect(html).toMatch(/<marker[^>]*>.*fill="rgba\(0, 0, 255, 0\.5\)"/);
    });
  });
});

describe('renderPath — compact (code export)', () => {
  const compact: ConverterContext = { ...ctx, compact: true };
  const page = makePath({
    content: 'M2575.0,-8164.0L2579.0,-8160.0L2575.0,-8156.0',
    selrect: { x: 2575, y: -8164, width: 4.000000000001, height: 8 },
    x: undefined,
    y: undefined,
    width: undefined,
    height: undefined,
    strokes: [{ strokeColor: '#151a30' as HexColor, strokeWidth: 1, strokeOpacity: 1 }],
  });

  it('draws in its own box: viewBox 0 0 w h, shifted and rounded data', () => {
    const html = renderPath(page, compact);
    expect(html).toContain('viewBox="0 0 4 8"');
    // the inline style fixes the size in px: the attributes would size nothing
    expect(html).not.toContain('width="4"');
    expect(html).toContain('d="M0 0L4 4L0 8"');
  });

  it('drops attributes the inline style or HTML already cover', () => {
    const html = renderPath(page, compact);
    expect(html).not.toContain('xmlns=');
    expect(html).not.toContain(' overflow="visible"');
    expect(html).toContain('overflow: visible;');
    // stroke-width 1 is the SVG default
    expect(html).not.toContain('stroke-width');
  });

  it('keeps width / height attributes on a flex item that may shrink', () => {
    const inFlex: ConverterContext = {
      ...compact,
      _parentIsLayout: true,
      _parentIsLayoutAutoW: true,
      _parentIsLayoutAutoH: true,
    };
    expect(renderPath(page, inFlex)).toContain('width="4" height="8"');
    expect(
      renderPath(page, { ...inFlex, _parentLayoutItemStyles: 'flex-shrink: 0;' }),
    ).not.toContain('width="4"');
  });

  it('drops a fully transparent stroke', () => {
    const html = renderPath(
      makePath({
        strokes: [{ strokeColor: '#000000' as HexColor, strokeOpacity: 0, strokeWidth: 0 }],
      }),
      compact,
    );
    expect(html).not.toContain('stroke=');
  });

  it('keeps the page-coordinate viewBox for data it cannot shift', () => {
    const html = renderPath(makePath({ content: 'M10 20A5 5 0 0 1 20 30' }), compact);
    expect(html).toContain('viewBox="10 20 100 50"');
    expect(html).toContain('d="M10 20A5 5 0 0 1 20 30"');
  });
});
