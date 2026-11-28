import { describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/converter/types';
import { validateShape } from '@penpot-tools/penpot-model';
import { rotate } from '@penpot-tools/penpot-geom';
import { buildSvgShapes } from './svg';

const ROOT = '00000000-0000-0000-0000-000000000000' as Uuid;
const ID = '11111111-1111-4111-8111-111111111111' as Uuid;
const ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>';

describe('buildSvgShapes', () => {
  it('builds a board with the svg box holding real shapes with computed path geometry', () => {
    const res = buildSvgShapes({
      svg: ICON,
      box: { x: 100, y: 50, width: 48, height: 48 },
      matrix: null,
      id: ID,
      name: 'Clock',
      parentId: ROOT,
      frameId: ROOT,
      currentColor: 'rgb(79, 70, 229)',
    });
    expect(res.rootId).toBe(ID);
    const [board, circle, path] = res.shapes;
    // The board keeps the CSS box (the viewBox's empty space included).
    expect(board).toMatchObject({
      id: ID,
      type: 'frame',
      name: 'Clock',
      x: 100,
      y: 50,
      width: 48,
      height: 48,
      fills: [],
      showContent: true,
    });
    expect(board!['shapes']).toEqual([circle!['id'], path!['id']]);
    expect(circle).toMatchObject({ parentId: ID, frameId: ID });
    expect(circle).toMatchObject({ type: 'circle', x: 104, y: 54, width: 40, height: 40 });
    expect(path).toMatchObject({ type: 'path', x: null });
    expect((path!['strokes'] as { strokeColor: string }[])[0]!.strokeColor).toBe('#4f46e5');
    expect(path!['selrect']).toMatchObject({ x: 124, y: 62, width: 8, height: 16 });
    for (const s of res.shapes) expect(validateShape(s as never).ok ?? true).toBeTruthy();
  });

  it('clips like the svg and keeps the legacy group for data-type="group"', () => {
    const base = {
      svg: ICON,
      box: { x: 0, y: 0, width: 24, height: 24 },
      matrix: null,
      id: ID,
      name: 'Clock',
      parentId: ROOT,
      frameId: ROOT,
    };
    expect(buildSvgShapes({ ...base, clip: true }).shapes[0]).toMatchObject({
      type: 'frame',
      showContent: false,
    });
    expect(buildSvgShapes({ ...base, forcedType: 'group' }).shapes[0]).toMatchObject({
      type: 'group',
    });
  });

  it('collapses a single-path svg into that path for data-type="path"', () => {
    const res = buildSvgShapes({
      svg: '<svg viewBox="0 0 10 10"><path d="M0 0L10 10"/></svg>',
      box: { x: 0, y: 0, width: 10, height: 10 },
      matrix: null,
      id: ID,
      name: 'Line',
      parentId: ROOT,
      frameId: ROOT,
      forcedType: 'path',
    });
    expect(res.shapes).toHaveLength(1);
    expect(res.shapes[0]).toMatchObject({ id: ID, type: 'path', name: 'Line' });
  });

  it('bakes a rotation into the children', () => {
    const res = buildSvgShapes({
      svg: '<svg viewBox="0 0 10 10"><rect width="10" height="10" fill="red"/></svg>',
      box: { x: 0, y: 0, width: 10, height: 10 },
      matrix: rotate(90, { x: 5, y: 5 }),
      id: ID,
      name: 'Square',
      parentId: ROOT,
      frameId: ROOT,
    });
    const rect = res.shapes.find((s) => s['type'] === 'rect')!;
    expect(rect['rotation']).toBeCloseTo(90, 6);
  });

  it('forwards penpot-geom warnings for unsupported SVG features', () => {
    const res = buildSvgShapes({
      svg: '<svg viewBox="0 0 10 10"><text x="0" y="5">hi</text><rect width="5" height="5"/></svg>',
      box: { x: 0, y: 0, width: 10, height: 10 },
      matrix: null,
      id: ID,
      name: 'Mixed',
      parentId: ROOT,
      frameId: ROOT,
    });
    expect(res.warnings.some((w) => /text/i.test(w))).toBe(true);
  });
});
