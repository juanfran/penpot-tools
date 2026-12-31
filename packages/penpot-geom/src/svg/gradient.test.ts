import { describe, expect, it } from 'vitest';
import type { Gradient } from '@penpot-tools/converter/types';
import {
  gradientFromPage,
  gradientToPage,
  remapGradient,
  type GradientFrame,
} from '../gradient.ts';
import { applyToPoint, invert, multiply, rotate, scale, skew, translate } from '../matrix.ts';
import { computeShapeGeometry } from '../shape-geometry.ts';
import type { Matrix, Point } from '../types.ts';
import { svgToShapeSpecs, type ShapeSpec, type SpecFill } from './to-specs.ts';

const flat = (s: ShapeSpec): ShapeSpec[] =>
  s.kind === 'group' ? [s, ...s.children.flatMap(flat)] : [s];

/**
 * Gradient parameter t at page point `p` as Penpot's render-wasm computes
 * it (`render-wasm/src/shapes/fills.rs`), written out independently of
 * gradient.ts: the shape is drawn in its own frame (selrect, `transform`
 * around the centre), start/end are unit-box fractions of the selrect.
 */
function penpotT(g: Gradient, frame: GradientFrame, p: Point): number {
  const r = frame.selrect;
  const c = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  const t = frame.transform ?? { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const inv = invert({ ...t, e: 0, f: 0 })!;
  const q = applyToPoint(inv, { x: p.x - c.x, y: p.y - c.y });
  const L = { x: q.x + c.x - r.x, y: q.y + c.y - r.y };
  const S = { x: g.startX * r.width, y: g.startY * r.height };
  const E = { x: g.endX * r.width, y: g.endY * r.height };
  const v = { x: E.x - S.x, y: E.y - S.y };
  const d = { x: L.x - S.x, y: L.y - S.y };
  if (g.type === 'linear') return (d.x * v.x + d.y * v.y) / (v.x * v.x + v.y * v.y);
  const a = Math.hypot(v.x, v.y);
  const u = { x: v.x / a, y: v.y / a };
  const n = { x: -u.y, y: u.x };
  const b = (a * g.width * r.width) / r.height;
  return Math.hypot((d.x * u.x + d.y * u.y) / a, (d.x * n.x + d.y * n.y) / b);
}

/** SVG gradient parameter at user-space point `u` (gradient space = inverse of `toUser`). */
function svgLinearT(toUser: Matrix, p1: Point, p2: Point, u: Point): number {
  const g = applyToPoint(invert(toUser)!, u);
  const v = { x: p2.x - p1.x, y: p2.y - p1.y };
  return ((g.x - p1.x) * v.x + (g.y - p1.y) * v.y) / (v.x * v.x + v.y * v.y);
}
function svgRadialT(toUser: Matrix, c: Point, r: number, u: Point): number {
  const g = applyToPoint(invert(toUser)!, u);
  return Math.hypot(g.x - c.x, g.y - c.y) / r;
}

/** Sample points inside a box. */
function samples(x: number, y: number, w: number, h: number): Point[] {
  const out: Point[] = [];
  for (const fx of [0, 0.13, 0.5, 0.77, 1])
    for (const fy of [0, 0.31, 0.5, 0.9, 1]) out.push({ x: x + fx * w, y: y + fy * h });
  return out;
}

function gradientOf(f: SpecFill | undefined): Gradient {
  if (!f?.fillColorGradient) throw new Error(`expected a gradient fill, got ${JSON.stringify(f)}`);
  return f.fillColorGradient;
}

const box = { x: 0, y: 0, width: 100, height: 100 };

describe('svg gradients → Penpot gradient fills', () => {
  it('reproduces the bug: a pen tip with fill="url(#g)" is a gradient, not a flat colour', () => {
    const { specs, warnings } = svgToShapeSpecs(
      `<svg viewBox="0 0 24 24"><defs><linearGradient id="tip" x1="0" y1="0" x2="0" y2="1">
         <stop offset="0" stop-color="#ffd166"/><stop offset="1" stop-color="#ef476f"/>
       </linearGradient></defs><path id="pen-tip" d="M4 20 L8 12 L12 20 Z" fill="url(#tip)"/></svg>`,
      { x: 0, y: 0, width: 24, height: 24 },
    );
    expect(specs[0]!.fills).toEqual([
      {
        fillColorGradient: {
          type: 'linear',
          startX: 0,
          startY: 0,
          endX: 0,
          endY: 1,
          width: 1,
          stops: [
            { color: '#ffd166', opacity: 1, offset: 0 },
            { color: '#ef476f', opacity: 1, offset: 1 },
          ],
        },
        fillOpacity: 1,
      },
    ]);
    expect(warnings).toEqual([]);
  });

  it('linear, objectBoundingBox (default units): matches SVG at every point, incl. a non-square box', () => {
    const svg = `<svg viewBox="0 0 200 100"><linearGradient id="g" x1="10%" y1="0.2" x2="0.9" y2="80%">
        <stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient>
        <rect x="20" y="10" width="160" height="40" fill="url(#g)"/></svg>`;
    const { specs, warnings } = svgToShapeSpecs(svg, { x: 0, y: 0, width: 200, height: 100 });
    expect(warnings).toEqual([]);
    const spec = specs[0]!;
    expect(spec.kind).toBe('rect');
    const g = gradientOf(spec.fills[0]);
    // Penpot draws colour lines perpendicular in pixels; SVG objectBoundingBox
    // draws them perpendicular in the bbox space: the mapping must absorb it.
    const toUser = multiply(translate(20, 10), scale(160, 40));
    for (const p of samples(20, 10, 160, 40)) {
      expect(penpotT(g, spec.geometry, p)).toBeCloseTo(
        svgLinearT(toUser, { x: 0.1, y: 0.2 }, { x: 0.9, y: 0.8 }, p),
        6,
      );
    }
  });

  it('linear, userSpaceOnUse with gradientTransform (skew included) under a viewBox scale', () => {
    const svg = `<svg viewBox="0 0 50 50"><linearGradient id="g" gradientUnits="userSpaceOnUse"
        x1="5" y1="5" x2="45" y2="20" gradientTransform="rotate(20 25 25) skewX(15)">
        <stop offset="0" stop-color="#000"/><stop offset="1" stop-color="#fff"/></linearGradient>
        <path d="M5 5 L45 10 L30 45 Z" fill="url(#g)"/></svg>`;
    const { specs, warnings, matrix } = svgToShapeSpecs(svg, box);
    expect(warnings).toEqual([]);
    const spec = specs[0]!;
    const g = gradientOf(spec.fills[0]);
    const gt = multiply(rotate(20, { x: 25, y: 25 }), skew(15, 0));
    const toPage = multiply(matrix, gt);
    for (const p of samples(10, 10, 80, 80)) {
      expect(penpotT(g, spec.geometry, p)).toBeCloseTo(
        svgLinearT(toPage, { x: 5, y: 5 }, { x: 45, y: 20 }, p),
        6,
      );
    }
  });

  it('radial, objectBoundingBox on a non-square ellipse, and a rotated rect', () => {
    const svg = `<svg viewBox="0 0 100 100">
        <radialGradient id="r" cx="0.4" cy="0.6" r="0.5"><stop offset="0.2" stop-color="#fff"/>
          <stop offset="1" stop-color="#123456"/></radialGradient>
        <ellipse cx="50" cy="50" rx="40" ry="10" fill="url(#r)"/>
        <rect x="30" y="30" width="40" height="20" transform="rotate(30 50 40)" fill="url(#r)"/></svg>`;
    const { specs, warnings } = svgToShapeSpecs(svg, box);
    expect(warnings).toEqual([]);
    const [ellipse, rect] = specs;
    expect(ellipse!.kind).toBe('circle');
    const ge = gradientOf(ellipse!.fills[0]);
    expect(ge).toMatchObject({ type: 'radial', startX: 0.4, startY: 0.6, endX: 0.4, endY: 1.1 });
    const toUserE = multiply(translate(10, 40), scale(80, 20));
    for (const p of samples(10, 40, 80, 20))
      expect(penpotT(ge, ellipse!.geometry, p)).toBeCloseTo(
        svgRadialT(toUserE, { x: 0.4, y: 0.6 }, 0.5, p),
        6,
      );

    expect(rect!.kind).toBe('rect');
    expect(rect!.geometry).toMatchObject({ rotation: 30 });
    const gr = gradientOf(rect!.fills[0]);
    const toUserR = multiply(rotate(30, { x: 50, y: 40 }), translate(30, 30), scale(40, 20));
    for (const q of samples(30, 30, 40, 20)) {
      const p = applyToPoint(rotate(30, { x: 50, y: 40 }), q);
      expect(penpotT(gr, rect!.geometry, p)).toBeCloseTo(
        svgRadialT(toUserR, { x: 0.4, y: 0.6 }, 0.5, p),
        6,
      );
    }
  });

  it('radial with a rotating, scaling gradientTransform in userSpaceOnUse', () => {
    const svg = `<svg viewBox="0 0 100 100"><radialGradient id="r" gradientUnits="userSpaceOnUse"
        cx="50" cy="50" r="30" gradientTransform="translate(50 50) rotate(35) scale(1 0.4) translate(-50 -50)">
        <stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></radialGradient>
        <circle cx="50" cy="50" r="45" fill="url(#r)"/></svg>`;
    const { specs, warnings } = svgToShapeSpecs(svg, box);
    expect(warnings).toEqual([]);
    const g = gradientOf(specs[0]!.fills[0]);
    const gt = multiply(translate(50, 50), rotate(35), scale(1, 0.4), translate(-50, -50));
    for (const p of samples(5, 5, 90, 90))
      expect(penpotT(g, specs[0]!.geometry, p)).toBeCloseTo(
        svgRadialT(gt, { x: 50, y: 50 }, 30, p),
        6,
      );
  });

  it('stops: offsets, stop-opacity, colour alpha, style="", <style> rules and currentColor', () => {
    const svg = `<svg viewBox="0 0 10 10" style="color: #00ff00"><style>.mid { stop-color: #abcdef; stop-opacity: .25 }</style>
        <linearGradient id="g">
          <stop offset="10%" style="stop-color: rgba(255, 0, 0, 0.5); stop-opacity: 0.5"/>
          <stop offset="0.05" class="mid"/>
          <stop offset="2" stop-color="currentColor"/>
        </linearGradient><rect width="10" height="10" fill="url(#g)" fill-opacity="0.8"/></svg>`;
    const { specs, warnings } = svgToShapeSpecs(svg, { x: 0, y: 0, width: 10, height: 10 });
    expect(warnings).toEqual([]);
    expect(specs[0]!.fills[0]!.fillOpacity).toBe(0.8);
    expect(gradientOf(specs[0]!.fills[0]).stops).toEqual([
      { color: '#ff0000', opacity: 0.25, offset: 0.1 },
      // An offset below the previous one is raised to it (SVG).
      { color: '#abcdef', opacity: 0.25, offset: 0.1 },
      { color: '#00ff00', opacity: 1, offset: 1 },
    ]);
  });

  it('href inherits stops and attributes; own attributes win', () => {
    const svg = `<svg viewBox="0 0 10 10">
        <linearGradient id="base" x1="0" y1="0" x2="0" y2="1" gradientUnits="objectBoundingBox">
          <stop offset="0" stop-color="#111111"/><stop offset="1" stop-color="#eeeeee"/></linearGradient>
        <linearGradient id="child" xlink:href="#base" x2="1"/>
        <radialGradient id="rad" href="#child" r="0.25"/>
        <rect width="10" height="10" fill="url(#child)"/>
        <rect width="10" height="10" fill="url(#rad)"/></svg>`;
    const { specs, warnings } = svgToShapeSpecs(svg, { x: 0, y: 0, width: 10, height: 10 });
    expect(warnings).toEqual([]);
    const lin = gradientOf(specs[0]!.fills[0]);
    expect(lin).toMatchObject({ type: 'linear', startX: 0, startY: 0, endX: 1, endY: 1 });
    expect(lin.stops.map((s) => s.color)).toEqual(['#111111', '#eeeeee']);
    // A radial gradient does not inherit x1/x2 from a linear one, only stops and units.
    const rad = gradientOf(specs[1]!.fills[0]);
    expect(rad).toMatchObject({ type: 'radial', startX: 0.5, startY: 0.5, endX: 0.5, endY: 0.75 });
    expect(rad.stops).toHaveLength(2);
  });

  it('gradient strokes (strokeColorGradient), opacity from stroke-opacity', () => {
    const svg = `<svg viewBox="0 0 10 10"><linearGradient id="g"><stop offset="0" stop-color="#f00"/>
        <stop offset="1" stop-color="#00f"/></linearGradient>
        <circle cx="5" cy="5" r="4" fill="none" stroke="url(#g)" stroke-width="2" stroke-opacity="0.5"/></svg>`;
    const { specs, warnings } = svgToShapeSpecs(svg, { x: 0, y: 0, width: 20, height: 20 });
    expect(warnings).toEqual([]);
    expect(specs[0]!.fills).toEqual([]);
    const s = specs[0]!.strokes[0]!;
    expect(s).toMatchObject({ strokeOpacity: 0.5, strokeWidth: 4, strokeAlignment: 'center' });
    expect(s.strokeColor).toBeUndefined();
    expect(s.strokeColorGradient).toMatchObject({
      type: 'linear',
      startX: 0,
      startY: 0,
      endX: 1,
      endY: 0,
    });
  });

  it('what Penpot cannot express is approximated and warned, naming the element', () => {
    const svg = `<svg viewBox="0 0 10 10">
        <radialGradient id="f" fx="0.2" fy="0.3" fr="0.1"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000"/></radialGradient>
        <linearGradient id="rep" x2="0.25" spreadMethod="repeat"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000"/></linearGradient>
        <linearGradient id="refl" spreadMethod="reflect"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000"/></linearGradient>
        <linearGradient id="one"><stop offset="0.3" stop-color="#abcdef" stop-opacity="0.5"/></linearGradient>
        <linearGradient id="none"/>
        <rect id="focal" width="10" height="10" fill="url(#f)"/>
        <rect id="repeated" width="10" height="10" fill="url(#rep)"/>
        <rect id="covered" width="10" height="10" fill="url(#refl)"/>
        <rect id="single" width="10" height="10" fill="url(#one)"/>
        <rect id="empty" width="10" height="10" fill="url(#none)"/>
        <line id="flat" x1="0" y1="5" x2="10" y2="5" stroke="url(#refl)"/></svg>`;
    const { specs, warnings } = svgToShapeSpecs(svg, { x: 0, y: 0, width: 10, height: 10 });
    const byName = Object.fromEntries(specs.flatMap(flat).map((s) => [s.name, s]));
    expect(byName.focal!.fills[0]!.fillColorGradient).toMatchObject({ startX: 0.5, startY: 0.5 });
    expect(warnings).toContain(
      'svg: radialGradient "#f" (fill of "focal"): focal point (fx/fy) not supported by Penpot, approximated as centred',
    );
    expect(warnings).toContain(
      'svg: radialGradient "#f" (fill of "focal"): focal radius fr not supported, read as 0',
    );
    expect(warnings).toContain(
      'svg: linearGradient "#rep" (fill of "repeated"): spreadMethod "repeat" not supported by Penpot, approximated as "pad"',
    );
    // The default x1..x2 spans the whole box: reflect changes nothing there.
    expect(warnings.join('\n')).not.toMatch(/"#refl" \(fill/);
    // One stop = its colour (SVG), exact.
    expect(byName.single!.fills).toEqual([{ fillColor: '#abcdef', fillOpacity: 0.5 }]);
    expect(byName.empty!.fills).toEqual([]);
    expect(warnings).toContain(
      'svg: linearGradient "#none" (fill of "empty") has no stops; not painted (as in browsers)',
    );
    // A horizontal line has no height: objectBoundingBox paints nothing in browsers.
    expect(byName.flat!.strokes).toEqual([]);
    expect(warnings.join('\n')).toMatch(/"#refl" \(stroke of "flat"\).*not painted/);
  });

  it('a gradient on a <g> applies to each child with its own bounding box', () => {
    const svg = `<svg viewBox="0 0 20 10"><linearGradient id="g"><stop offset="0" stop-color="#f00"/>
        <stop offset="1" stop-color="#00f"/></linearGradient>
        <g fill="url(#g)"><rect width="10" height="10"/><rect x="10" width="10" height="10"/></g></svg>`;
    const { specs } = svgToShapeSpecs(svg, { x: 0, y: 0, width: 20, height: 10 });
    const rects = specs.flatMap(flat).filter((s) => s.kind === 'rect');
    expect(rects).toHaveLength(2);
    for (const r of rects)
      expect(gradientOf(r.fills[0])).toMatchObject({ startX: 0, endX: 1, startY: 0, endY: 0 });
  });
});

describe('gradientToPage / gradientFromPage', () => {
  const frames: GradientFrame[] = [
    { selrect: { x: 10, y: 20, width: 200, height: 50 } },
    computeShapeGeometry({ x: 5, y: 5, width: 80, height: 30, rotation: 40, flipX: true }),
  ];
  const gradients: Gradient[] = [
    {
      type: 'linear',
      startX: 0.1,
      startY: 0.9,
      endX: 0.8,
      endY: 0.2,
      width: 1,
      stops: [{ color: '#000000' as Gradient['stops'][0]['color'], opacity: 1, offset: 0 }],
    },
    {
      type: 'radial',
      startX: 0.5,
      startY: 0.4,
      endX: 0.7,
      endY: 0.9,
      width: 0.6,
      stops: [{ color: '#000000' as Gradient['stops'][0]['color'], opacity: 1, offset: 0 }],
    },
  ];
  it('round-trips and keeps t at every point', () => {
    for (const frame of frames)
      for (const g of gradients) {
        const back = gradientFromPage(gradientToPage(g, frame), frame)!;
        const r = frame.selrect;
        for (const p of samples(r.x, r.y, r.width, r.height))
          expect(penpotT(back, frame, p)).toBeCloseTo(penpotT(g, frame, p), 6);
      }
  });
  it('remapGradient follows the shape through a transform', () => {
    const from = frames[0]!;
    const m = multiply(rotate(25, { x: 100, y: 40 }), scale(1.5, 0.7));
    // The new frame: an axis-aligned box elsewhere (e.g. a path's new selrect).
    const to: GradientFrame = { selrect: { x: -30, y: 0, width: 300, height: 120 } };
    for (const g of gradients) {
      const out = remapGradient(g, from, m, to)!;
      const r = from.selrect;
      for (const p of samples(r.x, r.y, r.width, r.height))
        expect(penpotT(out, to, applyToPoint(m, p))).toBeCloseTo(penpotT(g, from, p), 6);
    }
  });
});
