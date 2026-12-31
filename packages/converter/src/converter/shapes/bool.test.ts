import { describe, it, expect } from 'vitest';
import { renderBool } from './bool';
import type { BoolShape, Gradient, Uuid, HexColor } from '../../penpot.types';
import type { ConverterContext } from '../types';

const ctx: ConverterContext = {
  resolveImageUrl: (id) => `https://assets.example.com/${id}`,
};

const makeBool = (overrides: Partial<BoolShape> = {}): BoolShape => ({
  id: 'bool-1' as Uuid,
  name: 'BoolShape',
  type: 'bool',
  boolType: 'union',
  shapes: [],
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

describe('renderBool', () => {
  it('renders an svg element', () => {
    const html = renderBool(makeBool(), ctx);
    expect(html).toMatch(/^<svg/);
    expect(html).toMatch(/<\/svg>$/);
  });

  it('includes data-id attribute', () => {
    expect(renderBool(makeBool({ id: 'my-bool' as Uuid }), ctx)).toContain('data-id="my-bool"');
  });

  it('includes data-type attribute', () => {
    expect(renderBool(makeBool(), ctx)).toContain('data-type="bool"');
  });

  it('sets svg width and height from bounding box', () => {
    const html = renderBool(makeBool({ width: 100, height: 50 }), ctx);
    expect(html).toContain('width="100"');
    expect(html).toContain('height="50"');
  });

  it('positions absolutely using style', () => {
    const html = renderBool(makeBool({ x: 10, y: 20 }), ctx);
    expect(html).toContain('position: absolute;');
    expect(html).toContain('left: 10px;');
    expect(html).toContain('top: 20px;');
  });

  it('contains a path element with the content', () => {
    const html = renderBool(makeBool({ content: 'M 0 0 L 50 50' }), ctx);
    expect(html).toContain('<path');
    expect(html).toContain('M 0 0 L 50 50');
  });

  it('translates path by -x, -y', () => {
    expect(renderBool(makeBool({ x: 10, y: 20 }), ctx)).toContain('translate(-10, -20)');
  });

  it('falls back to selrect when x/y/width/height are null', () => {
    const html = renderBool(
      makeBool({
        x: null as unknown as number,
        y: null as unknown as number,
        width: null as unknown as number,
        height: null as unknown as number,
        selrect: { x: 10, y: 20, width: 100, height: 50 },
      }),
      ctx,
    );
    expect(html).toContain('translate(-10, -20)');
    expect(html).toContain('width="100"');
    expect(html).toContain('height="50"');
  });

  it('does not rotate content that is already in page coordinates, and lets it overflow', () => {
    // Bool content is stored already rotated; a CSS rotate on top would turn
    // it twice, and the svg's default overflow:hidden would cut the corners
    // that stick out of the unrotated selrect.
    const html = renderBool(
      makeBool({
        rotation: 45,
        transform: { a: 0.7071, b: 0.7071, c: -0.7071, d: 0.7071, e: 0, f: 0 },
      }),
      ctx,
    );
    expect(html).not.toContain('rotate(');
    expect(html).not.toContain('matrix(');
    expect(html).toContain('overflow: visible;');
  });

  it('applies fill color from fills', () => {
    const html = renderBool(makeBool({ fills: [{ fillColor: '#ff0000' as HexColor }] }), ctx);
    expect(html).toContain('fill="#ff0000"');
  });

  it('applies stroke color from strokes', () => {
    const html = renderBool(
      makeBool({ strokes: [{ strokeColor: '#0000ff' as HexColor, strokeWidth: 2 }] }),
      ctx,
    );
    expect(html).toContain('stroke="#0000ff"');
  });

  it('uses fill=none when no fills', () => {
    expect(renderBool(makeBool({ fills: [] }), ctx)).toContain('fill="none"');
  });

  it('includes opacity style when opacity is set', () => {
    expect(renderBool(makeBool({ opacity: 0.5 }), ctx)).toContain('opacity: 0.5;');
  });

  it('includes display: none when hidden', () => {
    expect(renderBool(makeBool({ hidden: true }), ctx)).toContain('display: none;');
  });

  it('draws gradient fills and strokes, placed on the path', () => {
    const gradient: Gradient = {
      type: 'linear',
      startX: 0,
      startY: 0.5,
      endX: 1,
      endY: 0.5,
      width: 1,
      stops: [
        { color: '#ff0000' as HexColor, opacity: 1, offset: 0 },
        { color: '#0000ff' as HexColor, opacity: 1, offset: 1 },
      ],
    };
    const html = renderBool(
      makeBool({
        fills: [{ fillColorGradient: gradient, fillOpacity: 0.5 }],
        strokes: [{ strokeColorGradient: gradient, strokeWidth: 2 }],
      }),
      ctx,
    );
    expect(html).toContain('fill="url(#fill-grad-bool-1)" fill-opacity="0.5"');
    expect(html).toContain('stroke="url(#stroke-grad-bool-1)"');
    // page coordinates, as the path data its translate moves
    expect(html).toContain('gradientTransform="matrix(100 0 0 100 10 45)"');
  });
});

describe('renderBool — compact (code export)', () => {
  it('shifts the data into the box instead of a translate', () => {
    const html = renderBool(makeBool(), { ...ctx, compact: true });
    expect(html).toContain('d="M-10 -20L90 -20L90 30Z"');
    expect(html).toContain('viewBox="0 0 100 50"');
    expect(html).not.toContain('transform=');
    expect(html).not.toContain('xmlns=');
  });
});
