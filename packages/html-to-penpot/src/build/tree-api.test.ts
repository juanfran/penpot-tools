import { describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/converter/types';
import { validateChanges } from '@penpot-tools/penpot-model';
import { mnode } from '../__fixtures__/style';
import { regObjectsChange, shapesToAddChanges } from '../changes/builder';
import type { MeasuredNode } from '../types';
import { buildTree, ROOT_ID } from './tree';

const PAGE = '00000000-0000-0000-0000-000000000001' as Uuid;
const ID = (n: number) => `0a0a0a0a-0000-4000-8000-${String(n).padStart(12, '0')}`;

type S = Record<string, unknown>;
const byName = (shapes: unknown[], name: string) =>
  (shapes as S[]).find((s) => s['name'] === name)!;

function validBundle(result: ReturnType<typeof buildTree>) {
  const changes = [
    ...shapesToAddChanges(result.shapes, PAGE, { rootIds: result.rootIds }),
    regObjectsChange(PAGE, [...result.rootIds, ...result.groupIds]),
  ];
  return validateChanges(changes);
}

/** Card (flex row) › [A, B, C] — the usual shape of patch-mode markup. */
function flexCard(): MeasuredNode[] {
  return [
    mnode(
      {
        index: 0,
        parentIndex: null,
        childIndices: [1, 2, 3],
        rect: { x: 0, y: 0, width: 300, height: 60 },
        dataAttrs: { 'data-id': ID(1), 'data-name': 'Card' },
      },
      { display: 'flex', flexDirection: 'row', backgroundColor: 'rgb(255, 255, 255)' },
    ),
    mnode(
      {
        index: 1,
        parentIndex: 0,
        rect: { x: 0, y: 0, width: 100, height: 60 },
        dataAttrs: { 'data-id': ID(2), 'data-name': 'A', 'data-sizing': 'fill fix' },
      },
      { backgroundColor: 'rgb(255, 0, 0)' },
    ),
    mnode({
      index: 2,
      parentIndex: 0,
      rect: { x: 100, y: 0, width: 100, height: 60 },
      dataAttrs: {
        'data-id': ID(3),
        'data-name': 'B',
        'data-hidden': 'true',
        'data-locked': 'true',
      },
    }),
    mnode({
      index: 3,
      parentIndex: 0,
      rect: { x: 200, y: 0, width: 100, height: 60 },
      dataAttrs: { 'data-id': ID(4), 'data-name': 'C', 'data-type': 'circle' },
    }),
  ];
}

describe('buildTree — patch-mode API', () => {
  it('keeps data-id with preserveIds and maps node index ↔ shape id', () => {
    const r = buildTree({
      nodes: flexCard(),
      pageId: PAGE,
      rootOffset: { x: 10, y: 20 },
      preserveIds: true,
    });
    expect(r.rootIds).toEqual([ID(1)]);
    expect(r.rootShapeId).toBe(ID(1));
    expect([...r.nodeToShape.entries()]).toEqual([
      [0, ID(1)],
      [1, ID(2)],
      [2, ID(3)],
      [3, ID(4)],
    ]);
    expect(r.shapeToNode.get(ID(3) as Uuid)).toBe(2);
    expect(validBundle(r)).toEqual({ ok: true });
  });

  it('honours data-type, data-sizing, data-hidden and data-locked', () => {
    const r = buildTree({
      nodes: flexCard(),
      pageId: PAGE,
      rootOffset: { x: 0, y: 0 },
      preserveIds: true,
    });
    expect(byName(r.shapes, 'A')).toMatchObject({
      type: 'rect',
      layoutItemHSizing: 'fill',
      layoutItemVSizing: 'fix',
    });
    expect(byName(r.shapes, 'B')).toMatchObject({ hidden: true, blocked: true });
    expect(byName(r.shapes, 'C')).toMatchObject({ type: 'circle' });
    expect(byName(r.shapes, 'C')['r1']).toBeUndefined();
  });

  it('stores flex children in reverse DOM order (Penpot lays the last of `shapes` first)', () => {
    const r = buildTree({
      nodes: flexCard(),
      pageId: PAGE,
      rootOffset: { x: 0, y: 0 },
      preserveIds: true,
    });
    expect(byName(r.shapes, 'Card')['shapes']).toEqual([ID(4), ID(3), ID(2)]);
    expect(byName(r.shapes, 'Card')).toMatchObject({ layout: 'flex', layoutFlexDir: 'row' });
  });

  it('orders non-layout children by z-index, then DOM order', () => {
    const nodes = [
      mnode(
        {
          index: 0,
          parentIndex: null,
          childIndices: [1, 2, 3],
          rect: { x: 0, y: 0, width: 300, height: 300 },
          dataAttrs: { 'data-name': 'Stage' },
        },
        { position: 'relative' },
      ),
      mnode(
        { index: 1, parentIndex: 0, dataAttrs: { 'data-name': 'Top' } },
        { position: 'absolute', zIndex: '5' },
      ),
      mnode(
        { index: 2, parentIndex: 0, dataAttrs: { 'data-name': 'Mid' } },
        { position: 'absolute', zIndex: 'auto' },
      ),
      mnode({ index: 3, parentIndex: 0, dataAttrs: { 'data-name': 'Mid2' } }),
    ];
    const r = buildTree({ nodes, pageId: PAGE, rootOffset: { x: 0, y: 0 } });
    const names = (byName(r.shapes, 'Stage')['shapes'] as Uuid[]).map(
      (id) => (r.shapes as unknown as S[]).find((s) => s['id'] === id)!['name'],
    );
    expect(names).toEqual(['Mid', 'Mid2', 'Top']);
  });

  it('forces a group: no visuals, union bounds, children framed by the nearest board', () => {
    const nodes = [
      mnode({
        index: 0,
        parentIndex: null,
        childIndices: [1],
        rect: { x: 0, y: 0, width: 300, height: 300 },
        dataAttrs: { 'data-name': 'Board' },
      }),
      mnode(
        {
          index: 1,
          parentIndex: 0,
          childIndices: [2, 3],
          rect: { x: 0, y: 0, width: 300, height: 300 },
          dataAttrs: { 'data-name': 'G', 'data-type': 'group' },
        },
        { backgroundColor: 'rgb(0, 0, 0)' },
      ),
      mnode({
        index: 2,
        parentIndex: 1,
        rect: { x: 10, y: 10, width: 20, height: 20 },
        dataAttrs: { 'data-name': 'g1' },
      }),
      mnode({
        index: 3,
        parentIndex: 1,
        rect: { x: 50, y: 40, width: 30, height: 10 },
        dataAttrs: { 'data-name': 'g2' },
      }),
    ];
    const r = buildTree({ nodes, pageId: PAGE, rootOffset: { x: 0, y: 0 } });
    const board = byName(r.shapes, 'Board');
    const g = byName(r.shapes, 'G');
    expect(g).toMatchObject({ type: 'group', fills: [], x: 10, y: 10, width: 70, height: 40 });
    expect(byName(r.shapes, 'g1')['frameId']).toBe(board['id']);
    expect(byName(r.shapes, 'g1')['parentId']).toBe(g['id']);
    expect(r.groupIds).toEqual([g['id']]);
    expect(r.warnings.some((w) => w.includes('"G"') && w.includes('group has no fills'))).toBe(
      true,
    );
    expect(validBundle(r)).toEqual({ ok: true });
  });

  it('wrap: "never" makes every top-level element a root (no synthetic board)', () => {
    const nodes = [
      mnode({ index: 0, parentIndex: null, dataAttrs: { 'data-name': 'One' } }),
      mnode({
        index: 1,
        parentIndex: null,
        rect: { x: 120, y: 0, width: 100, height: 50 },
        dataAttrs: { 'data-name': 'Two' },
      }),
    ];
    const parent = '0b0b0b0b-0000-4000-8000-000000000001' as Uuid;
    const r = buildTree({
      nodes,
      pageId: PAGE,
      rootOffset: { x: 0, y: 0 },
      wrap: 'never',
      parentBoardId: parent,
    });
    expect(r.shapes).toHaveLength(2);
    expect(r.rootIds).toEqual(r.shapes.map((s) => s.id));
    expect(r.shapes.every((s) => s.parentId === parent && s.frameId === parent)).toBe(true);
    // Default: a synthetic board groups them.
    const auto = buildTree({ nodes, pageId: PAGE, rootOffset: { x: 0, y: 0 } });
    expect(auto.shapes).toHaveLength(3);
    expect(auto.rootIds).toHaveLength(1);
    expect(auto.shapes[0]!.parentId).toBe(ROOT_ID);
  });

  it('rotates and flips with CSS transforms (scaleX(-1) → flipX)', () => {
    const nodes = [
      mnode({
        index: 0,
        parentIndex: null,
        childIndices: [1],
        rect: { x: 0, y: 0, width: 200, height: 200 },
        dataAttrs: { 'data-name': 'Board' },
      }),
      mnode({
        index: 1,
        parentIndex: 0,
        rect: { x: 50, y: 50, width: 100, height: 40 },
        transform: { a: -1, b: 0, c: 0, d: 1, e: 0, f: 0 },
        transformOrigin: { x: 50, y: 20 },
        dataAttrs: { 'data-name': 'Mirror' },
      }),
    ];
    const r = buildTree({ nodes, pageId: PAGE, rootOffset: { x: 0, y: 0 } });
    expect(byName(r.shapes, 'Mirror')).toMatchObject({
      x: 50,
      y: 50,
      width: 100,
      height: 40,
      flipX: true,
      rotation: 0,
      transform: { a: -1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    });
    expect(validBundle(r)).toEqual({ ok: true });
  });
});
