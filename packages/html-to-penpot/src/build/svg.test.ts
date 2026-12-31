import { describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/converter/types';
import { validateShape } from '@penpot-tools/penpot-model';
import {
  applyToPoint,
  gradientToPage,
  invert,
  rotate,
  svgToShapeSpecs,
  type GradientFrame,
} from '@penpot-tools/penpot-geom';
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
    for (const s of res.shapes) expect(validateShape(s as never)).toMatchObject({ ok: true });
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

  it('a <g> belongs to the board of its svg, not to the board outside (Penpot refuses the file)', () => {
    const res = buildSvgShapes({
      svg: '<svg viewBox="0 0 24 24"><rect width="4" height="4"/><g fill="red"><circle cx="9" cy="9" r="2"/><g><path d="M1 1L5 5"/></g></g></svg>',
      box: { x: 0, y: 0, width: 24, height: 24 },
      matrix: null,
      id: ID,
      name: 'Icon',
      parentId: ROOT,
      frameId: ROOT,
      currentColor: '#000',
    });
    const [board, ...inside] = res.shapes;
    expect(board).toMatchObject({ type: 'frame', frameId: ROOT });
    expect(inside.map((s) => s['type'])).toEqual(['rect', 'group', 'circle', 'group', 'path']);
    expect(inside.map((s) => s['frameId'])).toEqual(inside.map(() => ID));
  });

  it('says which svg and viewBox crops what, and what a group does not crop', () => {
    const base = {
      svg: '<svg viewBox="12 0 100 50"><rect x="0" y="0" width="120" height="40"/><circle cx="60" cy="25" r="5"/></svg>',
      box: { x: 0, y: 0, width: 200, height: 100 },
      matrix: null,
      id: ID,
      name: 'Wave',
      parentId: ROOT,
      frameId: ROOT,
      clip: true,
    };
    expect(buildSvgShapes(base).warnings).toEqual([
      'svg: its 200×100 viewport (viewBox "12 0 100 50") crops 1 layer drawn outside it (up to 24px left, 16px right), as the browser does',
    ]);
    expect(buildSvgShapes({ ...base, forcedType: 'group' }).warnings).toEqual([
      'svg: 1 layer drawn outside its 200×100 viewport (viewBox "12 0 100 50") (up to 24px left, 16px right) shows in Penpot: the browser crops it, a group does not clip',
    ]);
    // overflow: visible: nothing is cropped anywhere
    expect(buildSvgShapes({ ...base, clip: false }).warnings).toEqual([]);
  });

  it('a slice crop is warned once (the fit line), layers outside the viewBox still are', () => {
    const base = {
      box: { x: 0, y: 0, width: 50, height: 50 },
      matrix: null,
      id: ID,
      name: 'Band',
      parentId: ROOT,
      frameId: ROOT,
      clip: true,
    };
    const inside = buildSvgShapes({
      ...base,
      svg: '<svg viewBox="0 0 100 50" preserveAspectRatio="xMidYMid slice"><rect x="0" y="0" width="100" height="50"/></svg>',
    });
    expect(inside.warnings).toEqual([
      'svg: viewBox "0 0 100 50" in a 50×50 box: xMidYMid slice scales it ×1 to cover the box, 25px cut off left and right (as in the browser); preserveAspectRatio="none" stretches it',
    ]);
    const outside = buildSvgShapes({
      ...base,
      svg: '<svg viewBox="0 0 100 50" preserveAspectRatio="xMidYMid slice"><rect x="0" y="0" width="100" height="50"/><rect x="40" y="40" width="20" height="20"/></svg>',
    });
    expect(outside.warnings).toEqual([
      inside.warnings[0],
      'svg: its 50×50 viewport (viewBox "0 0 100 50") crops 1 layer drawn outside it (up to 10px below), as the browser does',
    ]);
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

  it('keeps SVG gradients as gradient fills and strokes, following a baked rotation', () => {
    const svg =
      '<svg viewBox="0 0 10 10"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
      '<stop offset="0" stop-color="#FFD166"/><stop offset="1" stop-color="#EF476F"/></linearGradient>' +
      '<radialGradient id="r"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000" stop-opacity="0.5"/></radialGradient></defs>' +
      '<path d="M1 1 L9 2 L5 9 Z" fill="url(#g)" stroke="url(#r)"/><rect x="2" y="3" width="6" height="2" fill="url(#r)"/></svg>';
    const box = { x: 0, y: 0, width: 10, height: 10 };
    const matrix = rotate(30, { x: 5, y: 5 });
    const res = buildSvgShapes({
      svg,
      box,
      matrix,
      id: ID,
      name: 'Pen',
      parentId: ROOT,
      frameId: ROOT,
    });
    expect(res.warnings).toEqual([]);
    const { specs } = svgToShapeSpecs(svg, box);
    const path = res.shapes.find((s) => s['type'] === 'path')!;
    const rect = res.shapes.find((s) => s['type'] === 'rect')!;
    type G = Parameters<typeof gradientToPage>[0];
    const fill = (path['fills'] as { fillColorGradient: G }[])[0]!.fillColorGradient;
    const stroke = (path['strokes'] as { strokeColorGradient: G }[])[0]!.strokeColorGradient;
    const rectFill = (rect['fills'] as { fillColorGradient: G }[])[0]!.fillColorGradient;
    expect(fill.stops.map((s) => s.color)).toEqual(['#ffd166', '#ef476f']);
    expect(stroke).toMatchObject({ type: 'radial' });
    expect(rectFill.stops[1]).toEqual({ color: '#000000', opacity: 0.5, offset: 1 });
    // The page-space gradient is the unrotated one turned with the svg.
    const pairs: [G, GradientFrame, G, GradientFrame][] = [
      [fill, path as never, specs[0]!.fills[0]!.fillColorGradient!, specs[0]!.geometry],
      [stroke, path as never, specs[0]!.strokes[0]!.strokeColorGradient!, specs[0]!.geometry],
      [rectFill, rect as never, specs[1]!.fills[0]!.fillColorGradient!, specs[1]!.geometry],
    ];
    // t at a page point: x of the canonical space (linear), distance to its origin (radial).
    const tAt = (g: G, frame: GradientFrame, p: { x: number; y: number }) => {
      const c = applyToPoint(invert(gradientToPage(g, frame).matrix)!, p);
      return g.type === 'linear' ? c.x : Math.hypot(c.x, c.y);
    };
    for (const [got, gotFrame, orig, origFrame] of pairs) {
      for (const p of [
        { x: 1, y: 1 },
        { x: 5, y: 5 },
        { x: 8, y: 3 },
        { x: 2, y: 9 },
      ])
        expect(tAt(got, gotFrame, applyToPoint(matrix, p))).toBeCloseTo(tAt(orig, origFrame, p), 6);
    }
    for (const s of res.shapes) expect(validateShape(s as never)).toMatchObject({ ok: true });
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
