import { describe, it, expect } from 'vitest';
import {
  absolutePositionStyle,
  topLevelPositionStyle,
  resolvePositionOutput,
  combinedTransformStyle,
} from './position';
import type { GeomMatrix, ShapeCommon, Uuid } from '../../penpot.types';
import type { ConverterContext } from '../types';

const makeShape = (overrides: Partial<ShapeCommon> = {}): ShapeCommon => ({
  id: 'shape-1' as Uuid,
  name: 'test',
  type: 'rect',
  selrect: { x: 0, y: 0, width: 100, height: 100 },
  points: [],
  transform: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
  transformInverse: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
  parentId: 'parent-1' as Uuid,
  frameId: 'frame-1' as Uuid,
  x: 0,
  y: 0,
  width: 100,
  height: 100,
  ...overrides,
});

describe('absolutePositionStyle', () => {
  it('returns absolute position and size styles', () => {
    const result = absolutePositionStyle(makeShape({ x: 10, y: 20, width: 200, height: 150 }));
    expect(result).toContain('position: absolute;');
    expect(result).toContain('left: 10px;');
    expect(result).toContain('top: 20px;');
    expect(result).toContain('width: 200px;');
    expect(result).toContain('height: 150px;');
  });

  it('handles x=0 and y=0', () => {
    const result = absolutePositionStyle(makeShape({ x: 0, y: 0 }));
    expect(result).toContain('left: 0px;');
    expect(result).toContain('top: 0px;');
  });

  it('handles fractional values', () => {
    const result = absolutePositionStyle(makeShape({ x: 10.5, y: 20.75 }));
    expect(result).toContain('left: 10.5px;');
    expect(result).toContain('top: 20.75px;');
  });

  it('falls back to selrect when position and size are missing', () => {
    const result = absolutePositionStyle(
      makeShape({
        x: undefined,
        y: undefined,
        width: undefined,
        height: undefined,
        selrect: { x: 30, y: 40, width: 50, height: 60 },
      }),
    );
    expect(result).toContain('left: 30px;');
    expect(result).toContain('top: 40px;');
    expect(result).toContain('width: 50px;');
    expect(result).toContain('height: 60px;');
  });

  it('emits fixed when fixedScroll is true and isChildOfRoot is true', () => {
    const result = absolutePositionStyle(makeShape({ fixedScroll: true }), true);
    expect(result).toContain('position: fixed;');
    expect(result).not.toContain('position: absolute;');
  });

  it('emits absolute when fixedScroll is true but isChildOfRoot is false', () => {
    const result = absolutePositionStyle(makeShape({ fixedScroll: true }), false);
    expect(result).toContain('position: absolute;');
    expect(result).not.toContain('position: fixed;');
  });
});

describe('topLevelPositionStyle', () => {
  it('returns top: 0px; left: 0px; with translate', () => {
    const result = topLevelPositionStyle(makeShape({ x: 100, y: 200, width: 300, height: 150 }));
    expect(result).toContain('position: absolute;');
    expect(result).toContain('top: 0px;');
    expect(result).toContain('left: 0px;');
    expect(result).toContain('width: 300px;');
    expect(result).toContain('height: 150px;');
    expect(result).toContain('transform: translate(100px, 200px);');
  });

  it('handles negative coordinates', () => {
    const result = topLevelPositionStyle(makeShape({ x: -28277, y: -22518 }));
    expect(result).toContain('transform: translate(-28277px, -22518px);');
  });

  it('handles zero coordinates', () => {
    const result = topLevelPositionStyle(makeShape({ x: 0, y: 0 }));
    expect(result).toContain('top: 0px;');
    expect(result).toContain('left: 0px;');
    expect(result).toContain('transform: translate(0px, 0px);');
  });

  it('emits fixed when fixedScroll is true and isChildOfRoot is true', () => {
    const result = topLevelPositionStyle(makeShape({ fixedScroll: true }), true);
    expect(result).toContain('position: fixed;');
    expect(result).not.toContain('position: absolute;');
  });
});

const makeCtx = (overrides: Partial<ConverterContext> = {}): ConverterContext => ({
  resolveImageUrl: (id) => id,
  ...overrides,
});

describe('resolvePositionOutput', () => {
  it('returns width/height 100% when _parentIsLayout (fills wrapper div)', () => {
    const result = resolvePositionOutput(
      makeShape({ x: 50, y: 50 }),
      makeCtx({ _parentIsLayout: true }),
    );
    expect(result).toContain('width: 100%;');
    expect(result).toContain('height: 100%;');
    expect(result).not.toContain('position:');
  });

  it('returns relative positioning when _forceRelative', () => {
    const result = resolvePositionOutput(
      makeShape({ x: 50, y: 50, width: 100, height: 100 }),
      makeCtx({ _forceRelative: true }),
    );
    expect(result).toContain('position: relative;');
  });

  it('returns translate output when _isCanvasTopLevel', () => {
    const result = resolvePositionOutput(
      makeShape({ x: 10, y: 20, width: 100, height: 80 }),
      makeCtx({ _isCanvasTopLevel: true }),
    );
    expect(result).toContain('position: absolute;');
    expect(result).toContain('top: 0px;');
    expect(result).toContain('left: 0px;');
    expect(result).toContain('transform: translate(10px, 20px);');
  });

  it('returns absolute positioning by default', () => {
    const result = resolvePositionOutput(
      makeShape({ x: 10, y: 20, width: 100, height: 80 }),
      makeCtx({ _offsetX: 5, _offsetY: 5 }),
    );
    expect(result).toContain('position: absolute;');
    expect(result).toContain('left: 5px;');
    expect(result).toContain('top: 15px;');
  });

  it('_forceRelative takes priority over _isCanvasTopLevel', () => {
    const result = resolvePositionOutput(
      makeShape({ x: 10, y: 20 }),
      makeCtx({ _forceRelative: true, _isCanvasTopLevel: true }),
    );
    expect(result).toContain('position: relative;');
    expect(result).not.toContain('transform: translate');
  });

  it('_parentIsLayout takes priority over _isCanvasTopLevel', () => {
    const result = resolvePositionOutput(
      makeShape({ x: 10, y: 20 }),
      makeCtx({ _parentIsLayout: true, _isCanvasTopLevel: true }),
    );
    expect(result).toContain('width: 100%;');
    expect(result).not.toContain('position:');
  });
});

// A Penpot shape rotated `deg` degrees clockwise stores the rotation in its
// centre-relative `transform` matrix: [cos, sin, -sin, cos, 0, 0].
const rotationMatrix = (deg: number): GeomMatrix => {
  const r = (deg * Math.PI) / 180;
  return { a: Math.cos(r), b: Math.sin(r), c: -Math.sin(r), d: Math.cos(r), e: 0, f: 0 };
};

/** Applies a CSS `matrix(a, b, c, d, e, f)` string to a point. */
const applyCssMatrix = (css: string, p: { x: number; y: number }) => {
  const [a, b, c, d, e, f] = css
    .match(/matrix\(([^)]*)\)/)![1]
    .split(',')
    .map(Number);
  return { x: a * p.x + c * p.y + e, y: b * p.x + d * p.y + f };
};

describe('combinedTransformStyle', () => {
  it('returns empty string when no rotation and identity matrix', () => {
    expect(combinedTransformStyle(makeShape())).toBe('');
  });

  it('emits the matrix alone for a Penpot shape rotated 30deg (no cancelling rotate())', () => {
    const r30 = rotationMatrix(30);
    const result = combinedTransformStyle(
      makeShape({ rotation: 30, transform: r30, transformInverse: rotationMatrix(-30) }),
    );
    expect(result).toBe('transform: matrix(0.866, 0.5, -0.5, 0.866, 0, 0);');
    expect(result).not.toContain('rotate');
  });

  it('rotates a 30deg Penpot shape clockwise on screen (y-down)', () => {
    const result = combinedTransformStyle(
      makeShape({ rotation: 30, transform: rotationMatrix(30) }),
    );
    // A point to the right of the centre moves DOWN (positive y) under a
    // clockwise rotation — same as CSS rotate(30deg).
    const p = applyCssMatrix(result, { x: 10, y: 0 });
    expect(p.x).toBeCloseTo(10 * Math.cos(Math.PI / 6), 3);
    expect(p.y).toBeCloseTo(10 * Math.sin(Math.PI / 6), 3);
  });

  it('emits a mirroring matrix for flipX', () => {
    const flipX: GeomMatrix = { a: -1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    const result = combinedTransformStyle(
      makeShape({ flipX: true, transform: flipX, transformInverse: flipX }),
    );
    expect(result).toBe('transform: matrix(-1, 0, 0, 1, 0, 0);');
  });

  it('emits a mirroring matrix for flipY, even when Penpot reports rotation 180', () => {
    const flipY: GeomMatrix = { a: 1, b: 0, c: 0, d: -1, e: 0, f: 0 };
    const result = combinedTransformStyle(
      makeShape({ flipY: true, rotation: 180, transform: flipY, transformInverse: flipY }),
    );
    expect(result).toBe('transform: matrix(1, 0, 0, -1, 0, 0);');
  });

  it('emits nothing for rotation with an identity matrix (Penpot draws it unrotated)', () => {
    expect(combinedTransformStyle(makeShape({ rotation: 45 }))).toBe('');
  });

  it('emits nothing for rotation with no matrix', () => {
    expect(combinedTransformStyle(makeShape({ rotation: 30, transform: undefined }))).toBe('');
  });

  it('ignores a whole-turn rotation with identity matrix', () => {
    expect(combinedTransformStyle(makeShape({ rotation: 360 }))).toBe('');
  });
});
