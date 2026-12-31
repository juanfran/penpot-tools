import { describe, it, expect } from 'vitest';
import { renderRect } from './rect';
import type { RectShape, Uuid, HexColor } from '../../penpot.types';
import type { ConverterContext } from '../types';

const ctx: ConverterContext = {
  resolveImageUrl: (id) => `https://assets.example.com/${id}`,
};

const makeRect = (overrides: Partial<RectShape> = {}): RectShape => ({
  id: 'rect-1' as Uuid,
  name: 'Rectangle',
  type: 'rect',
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

describe('renderRect', () => {
  it('renders a div element', () => {
    const html = renderRect(makeRect(), ctx);
    expect(html).toMatch(/^<div/);
    expect(html).toMatch(/<\/div>$/);
  });

  it('includes the penpot shape ID as data-id attribute', () => {
    const html = renderRect(makeRect({ id: 'abc-123' as Uuid }), ctx);
    expect(html).toContain('data-id="abc-123"');
  });

  it('includes data-type attribute', () => {
    expect(renderRect(makeRect(), ctx)).toContain('data-type="rect"');
  });

  it('includes absolute positioning in style', () => {
    const html = renderRect(makeRect({ x: 10, y: 20, width: 100, height: 50 }), ctx);
    expect(html).toContain('position: absolute;');
    expect(html).toContain('left: 10px;');
    expect(html).toContain('top: 20px;');
    expect(html).toContain('width: 100px;');
    expect(html).toContain('height: 50px;');
  });

  it('includes solid fill as background-color', () => {
    const html = renderRect(makeRect({ fills: [{ fillColor: '#ff0000' as HexColor }] }), ctx);
    expect(html).toContain('background-color: #ff0000;');
  });

  it('includes gradient fill as background', () => {
    const html = renderRect(
      makeRect({
        fills: [
          {
            fillColorGradient: {
              type: 'linear',
              startX: 0,
              startY: 0,
              endX: 1,
              endY: 0,
              width: 1,
              stops: [
                { color: '#ff0000' as HexColor, opacity: 1, offset: 0 },
                { color: '#0000ff' as HexColor, opacity: 1, offset: 1 },
              ],
            },
          },
        ],
      }),
      ctx,
    );
    expect(html).toContain('linear-gradient');
  });

  it('includes opacity style when opacity is set', () => {
    const html = renderRect(makeRect({ opacity: 0.5 }), ctx);
    expect(html).toContain('opacity: 0.5;');
  });

  it('is self-contained with no children inside', () => {
    const html = renderRect(makeRect(), ctx);
    expect(html).toMatch(/<div[^>]*><\/div>/);
  });
});
