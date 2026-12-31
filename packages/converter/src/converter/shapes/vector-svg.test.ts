import { describe, expect, it } from 'vitest';
import type { Shape, Uuid } from '../../penpot.types';
import type { ConverterContext } from '../types';
import { renderShape } from './dispatch';
import { vectorContainerSvg } from './vector-svg';

const ctx: ConverterContext = {
  resolveImageUrl: (id) => `https://assets.example.com/${id}`,
  compact: true,
};

const I = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

function shape(o: Partial<Shape> & { id: string; type: Shape['type'] }): Shape {
  return {
    name: o.id,
    points: [],
    transform: I,
    transformInverse: I,
    parentId: 'root' as Uuid,
    frameId: 'root' as Uuid,
    fills: [],
    strokes: [],
    ...o,
  } as unknown as Shape;
}

function path(id: string, content: string, sel: [number, number, number, number], o = {}) {
  const [x, y, width, height] = sel;
  return shape({ id, type: 'path', content, selrect: { x, y, width, height }, ...o } as never);
}

/** A 16px board at (32, 50): transparent hit-area rect + round-capped chevron. */
function chevron(boardOverrides = {}, pathOverrides = {}) {
  const objects: Record<string, Shape> = {
    icon: shape({
      id: 'icon',
      type: 'frame',
      x: 32,
      y: 50,
      width: 16,
      height: 16,
      selrect: { x: 32, y: 50, width: 16, height: 16 },
      shapes: ['hit', 'p'],
      ...boardOverrides,
    } as never),
    hit: shape({ id: 'hit', type: 'rect', x: 32, y: 50, width: 16, height: 16 } as never),
    p: path(
      'p',
      'M36.000244140625,55.99993896484375L40.0,60.000030517578125L44.000244140625,56',
      [36, 56, 8, 4],
      {
        strokes: [
          {
            strokeColor: '#151a30',
            strokeWidth: 1.5,
            strokeCapStart: 'round',
            strokeCapEnd: 'round',
          },
        ],
        ...pathOverrides,
      },
    ),
  };
  return objects;
}

const render = (objects: Record<string, Shape>, id: string, c: ConverterContext = ctx) =>
  renderShape(objects[id]!, objects, c);

describe('vectorContainerSvg (compact)', () => {
  it('draws a vector-only board as one box-relative svg', () => {
    const html = render(chevron(), 'icon');
    expect(html).toBe(
      '<svg data-name="icon" data-id="icon" data-type="frame" viewBox="0 0 16 16" fill="none" style="position: absolute; left: 32px; top: 50px; width: 16px; height: 16px;">' +
        '<path d="M4 6L8 10L12 6" stroke="#151a30" stroke-width="1.5" stroke-linecap="round" /></svg>',
    );
  });

  it('is off without ctx.compact (read-mode / editable output unchanged)', () => {
    const objects = chevron();
    expect(
      vectorContainerSvg(objects['icon']!, [], objects, { resolveImageUrl: () => '' }),
    ).toBeNull();
    const html = render(objects, 'icon', { resolveImageUrl: () => '' });
    expect(html).toMatch(/^<div/);
    expect(html).toContain('viewBox="36 56 8 4"');
  });

  it('lets a non-clipping board / group overflow like Penpot', () => {
    expect(render(chevron({ clipContent: false }), 'icon')).toContain('overflow: visible;');
    expect(render(chevron(), 'icon')).not.toContain('overflow');
  });

  it.each([
    ['a filled board (a box, not an icon)', { fills: [{ fillColor: '#ffffff' }] }, {}],
    ['a flex board', { layoutType: 'flex' }, {}],
    ['a rotated board', { transform: { a: 0, b: 1, c: -1, d: 0, e: 0, f: 0 } }, {}],
    [
      'a shadowed vector',
      {},
      { shadow: [{ hidden: false, style: 'drop-shadow', color: { color: '#000' } }] },
    ],
    [
      'a background-blurred vector',
      {},
      { backgroundBlur: { type: 'background-blur', value: 8, hidden: false } },
    ],
    ['a blended vector', {}, { blendMode: 'multiply' }],
    [
      'an arrow-capped stroke',
      {},
      { strokes: [{ strokeColor: '#000', strokeWidth: 1, strokeCapEnd: 'triangle-arrow' }] },
    ],
    [
      'a dashed stroke',
      {},
      { strokes: [{ strokeColor: '#000', strokeWidth: 1, strokeStyle: 'dashed' }] },
    ],
    ['an image fill', {}, { fills: [{ fillImage: { id: 'img', width: 1, height: 1 } }] }],
    ['two fills', {}, { fills: [{ fillColor: '#000' }, { fillColor: '#fff' }] }],
  ])('keeps the layers apart for %s', (_label, board, p) => {
    const html = render(chevron(board, p), 'icon');
    expect(html).toMatch(/^<div/);
  });

  it('keeps a semantic override (the user said it is a button)', () => {
    const objects = chevron();
    const html = render(objects, 'icon', {
      ...ctx,
      tagOverride: (s) => (s.id === 'icon' ? 'button' : undefined),
    });
    expect(html).toMatch(/^<button/);
  });

  it('flattens paint-less nested groups and draws circles / rects in box coordinates', () => {
    const objects: Record<string, Shape> = {
      g: shape({
        id: 'g',
        type: 'group',
        x: 100,
        y: 200,
        width: 20,
        height: 20,
        shapes: ['inner'],
      } as never),
      inner: shape({
        id: 'inner',
        type: 'group',
        x: 100,
        y: 200,
        width: 20,
        height: 20,
        shapes: ['c', 'r'],
      } as never),
      c: shape({
        id: 'c',
        type: 'circle',
        x: 102,
        y: 202,
        width: 6,
        height: 6,
        fills: [{ fillColor: '#ff0000', fillOpacity: 0.5 }],
        strokes: [{ strokeColor: '#000', strokeWidth: 2, strokeAlignment: 'inner' }],
      } as never),
      r: shape({
        id: 'r',
        type: 'rect',
        x: 110,
        y: 210,
        width: 10,
        height: 10,
        r1: 2,
        r2: 2,
        r3: 2,
        r4: 2,
        opacity: 0.4,
        fills: [{ fillColor: '#00ff00' }],
      } as never),
    };
    const html = render(objects, 'g');
    expect(html).toContain('viewBox="0 0 20 20"');
    // inner stroke: the radius shrinks by half the width
    expect(html).toContain(
      '<circle cx="5" cy="5" r="2" fill="rgba(255, 0, 0, 0.5)" stroke="#000" stroke-width="2" />',
    );
    expect(html).toContain(
      '<rect x="10" y="10" width="10" height="10" rx="2" fill="#00ff00" opacity="0.4" />',
    );
    expect(html).toContain('overflow: visible;');
  });

  it('refuses a clipping nested board its content overflows, accepts one it fits', () => {
    const make = (nestedX: number) => ({
      g: shape({
        id: 'g',
        type: 'group',
        x: 0,
        y: 0,
        width: 20,
        height: 20,
        shapes: ['nb'],
      } as never),
      nb: shape({
        id: 'nb',
        type: 'frame',
        x: nestedX,
        y: 0,
        width: 20,
        height: 20,
        shapes: ['p'],
      } as never),
      p: path('p', 'M2 2L18 18', [2, 2, 16, 16], {
        strokes: [{ strokeColor: '#000', strokeWidth: 1 }],
      }),
    });
    expect(render(make(0), 'g')).toContain('<path d="M2 2L18 18" stroke="#000" />');
    expect(render(make(5), 'g')).not.toMatch(/^<svg data-name="g"/);
  });

  it('moves a gradient fill with the shape', () => {
    const objects = chevron(
      {},
      {
        strokes: [],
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
                { color: '#000000', offset: 0, opacity: 1 },
                { color: '#ffffff', offset: 1, opacity: 1 },
              ],
            },
          },
        ],
      },
    );
    const html = render(objects, 'icon');
    // selrect (36, 56) becomes (4, 6) in the board's box
    expect(html).toContain('gradientTransform="matrix(8 0 0 8 4 6)"');
    expect(html).toContain('fill="url(#fill-grad-p)"');
  });

  it('merges a rotated group, and one with its own fill (Penpot draws neither)', () => {
    // Penpot bakes the rotation into the children's page-coordinate paths
    const make = (over: object) => ({
      g: shape({
        id: 'g',
        type: 'group',
        x: 1446.2076012191242,
        y: 495.0000000000018,
        width: 24.000000000000032,
        height: 24,
        shapes: ['p'],
        ...over,
      } as never),
      p: path(
        'p',
        'M1450.2076012191242,499.0000000000018L1466.2076012191242,515.0000000000018',
        [1450.2, 499, 16, 16],
        {
          strokes: [{ strokeColor: '#000', strokeWidth: 2 }],
        },
      ),
    });
    for (const over of [
      { transform: { a: 0.9998, b: 0.0175, c: -0.0175, d: 0.9998, e: 0, f: 0 } },
      { fills: [{ fillColor: '#ff0000' }] },
    ]) {
      const html = render(make(over), 'g');
      expect(html).toMatch(/^<svg data-name="g"/);
      expect(html).toContain('viewBox="0 0 24 24"');
      expect(html).toContain('<path d="M4 4L20 20" stroke="#000" stroke-width="2" />');
      expect(html).not.toContain('xmlns');
    }
  });

  it('draws a circle (not an ellipse) when the radii only differ past 2 decimals', () => {
    const objects: Record<string, Shape> = {
      g: shape({
        id: 'g',
        type: 'group',
        x: 0,
        y: 0,
        width: 10,
        height: 10,
        shapes: ['c'],
      } as never),
      c: shape({
        id: 'c',
        type: 'circle',
        x: 0,
        y: 0,
        width: 10.000000001,
        height: 10,
        fills: [{ fillColor: '#000' }],
      } as never),
    };
    expect(render(objects, 'g')).toContain('<circle cx="5" cy="5" r="5" fill="#000" />');
  });

  it('skips hidden layers and needs at least one drawn vector', () => {
    const objects = chevron({}, { hidden: true });
    expect(render(objects, 'icon')).toMatch(/^<div/);
  });
});
