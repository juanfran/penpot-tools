import { describe, it, expect } from 'vitest';
import { findRoot, getChildren } from './tree';
import type { FrameShape, GroupShape, RectShape } from '../penpot.types';
import type { Uuid } from '../penpot.types';

// ── Helpers ──────────────────────────────────────────────────────────────────

function makeFrame(id: string, parentId: string, shapes: string[]): FrameShape {
  const uid = id as Uuid;
  return {
    id: uid,
    name: id,
    type: 'frame',
    x: 0,
    y: 0,
    width: 800,
    height: 600,
    shapes: shapes as Uuid[],
    parentId: parentId as Uuid,
    frameId: uid,
    selrect: { x: 0, y: 0, width: 800, height: 600 },
    points: [],
    transform: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    transformInverse: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
  };
}

function makeGroup(id: string, parentId: string, shapes: string[]): GroupShape {
  return {
    id: id as Uuid,
    name: id,
    type: 'group',
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    shapes: shapes as Uuid[],
    parentId: parentId as Uuid,
    frameId: parentId as Uuid,
    selrect: { x: 0, y: 0, width: 100, height: 100 },
    points: [],
    transform: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    transformInverse: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
  };
}

function makeRect(id: string, parentId: string): RectShape {
  return {
    id: id as Uuid,
    name: id,
    type: 'rect',
    x: 10,
    y: 10,
    width: 50,
    height: 50,
    parentId: parentId as Uuid,
    frameId: parentId as Uuid,
    selrect: { x: 10, y: 10, width: 50, height: 50 },
    points: [],
    transform: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    transformInverse: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
  };
}

// ── getChildren ───────────────────────────────────────────────────────────────

describe('getChildren', () => {
  it('returns children of a frame in shapes-array order', () => {
    const rect1 = makeRect('r1', 'frame-root');
    const rect2 = makeRect('r2', 'frame-root');
    const root = makeFrame('frame-root', 'frame-root', ['r2', 'r1']);
    const objects = { 'frame-root': root, r1: rect1, r2: rect2 };

    const children = getChildren(root, objects);

    expect(children).toHaveLength(2);
    expect(children[0].id).toBe('r2');
    expect(children[1].id).toBe('r1');
  });

  it('returns empty array for a leaf shape (no shapes field)', () => {
    const rect = makeRect('r1', 'frame-root');
    const objects = { r1: rect };

    expect(getChildren(rect, objects)).toEqual([]);
  });

  it('skips IDs not present in objects', () => {
    const root = makeFrame('frame-root', 'frame-root', ['r1', 'missing']);
    const rect = makeRect('r1', 'frame-root');
    const objects = { 'frame-root': root, r1: rect };

    const children = getChildren(root, objects);

    expect(children).toHaveLength(1);
    expect(children[0].id).toBe('r1');
  });

  it('returns children of a group', () => {
    const rect = makeRect('r1', 'group-1');
    const group = makeGroup('group-1', 'frame-root', ['r1']);
    const objects = { 'group-1': group, r1: rect };

    const children = getChildren(group, objects);

    expect(children).toHaveLength(1);
    expect(children[0].id).toBe('r1');
  });
});

// ── findRoot ─────────────────────────────────────────────────────────────────

describe('findRoot', () => {
  it('throws when no root shape is found', () => {
    const rect = makeRect('r1', 'other');
    expect(() => findRoot({ r1: rect })).toThrow('No root shape found');
  });

  it('returns the shape that is its own parent', () => {
    const root = makeFrame('root', 'root', ['r1']);
    expect(findRoot({ r1: makeRect('r1', 'root'), root })).toBe(root);
  });
});
