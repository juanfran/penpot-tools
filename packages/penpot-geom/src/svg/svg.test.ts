import { describe, expect, it } from 'vitest';
import { applyToPoint, matrixEquals } from '../matrix.ts';
import { parseCssColor } from './color.ts';
import { svgToShapeSpecs, type PathSpec, type ShapeSpec } from './to-specs.ts';
import { parseTransformAttr } from './transform-attr.ts';
import { parseXml } from './xml.ts';

const flat = (s: ShapeSpec): ShapeSpec[] =>
  s.kind === 'group' ? [s, ...s.children.flatMap(flat)] : [s];

describe('parseXml', () => {
  it('parses attributes in all quoting styles, entities, comments, CDATA, doctype', () => {
    const doc = parseXml(
      `<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x "y">]><!-- hi --><svg a="1" b='2' c=3 d><g/><style><![CDATA[.a{fill:red}]]></style><title>A &amp; B &#65;</title></svg>`,
    );
    const svg = doc.children[0]!;
    expect(svg).toMatchObject({ name: 'svg', attrs: { a: '1', b: '2', c: '3', d: '' } });
    if (svg.type !== 'element') throw new Error();
    expect(svg.children.map((c) => (c.type === 'element' ? c.name : 'text'))).toEqual([
      'g',
      'style',
      'title',
    ]);
    const title = svg.children[2]!;
    expect(title.type === 'element' && title.children[0]).toEqual({
      type: 'text',
      text: 'A & B A',
    });
  });

  it('repairs unclosed and stray tags with warnings', () => {
    const w: string[] = [];
    const doc = parseXml('<svg><g><path d="M0 0"></svg></g>', w);
    expect(doc.children[0]).toMatchObject({ name: 'svg' });
    expect(w.length).toBeGreaterThan(0);
  });
});

describe('parseCssColor', () => {
  it.each([
    ['#abc', '#aabbcc', 1],
    ['#AABBCC80', '#aabbcc', 128 / 255],
    ['rgb(255, 0, 0)', '#ff0000', 1],
    ['rgba(0,0,255,.5)', '#0000ff', 0.5],
    ['rgb(0 128 0 / 25%)', '#008000', 0.25],
    ['hsl(120, 100%, 50%)', '#00ff00', 1],
    ['RebeccaPurple', '#663399', 1],
    ['transparent', '#000000', 0],
  ])('%s', (input, hex, alpha) => {
    const c = parseCssColor(input)!;
    expect(c.hex).toBe(hex);
    expect(c.alpha).toBeCloseTo(alpha, 6);
  });

  it('rejects non colours', () => {
    expect(parseCssColor('nope')).toBeNull();
  });
});

describe('parseTransformAttr', () => {
  it('composes in reading order (rightmost applies first)', () => {
    const m = parseTransformAttr('translate(10 20) scale(2)');
    expect(applyToPoint(m, { x: 1, y: 1 })).toEqual({ x: 12, y: 22 });
  });

  it('rotate with centre, skew, matrix', () => {
    const p = applyToPoint(parseTransformAttr('rotate(90, 10, 10)'), { x: 20, y: 10 });
    expect(p.x).toBeCloseTo(10, 12);
    expect(p.y).toBeCloseTo(20, 12);
    expect(
      matrixEquals(parseTransformAttr('matrix(1,2,3,4,5,6)'), {
        a: 1,
        b: 2,
        c: 3,
        d: 4,
        e: 5,
        f: 6,
      }),
    ).toBe(true);
    expect(parseTransformAttr('skewX(45)').c).toBeCloseTo(1, 12);
  });
});

describe('svgToShapeSpecs', () => {
  const icon =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>';

  it('maps the viewBox onto the target box and scales strokes', () => {
    const { specs, warnings, matrix } = svgToShapeSpecs(
      icon,
      { x: 100, y: 200, width: 48, height: 48 },
      { currentColor: '#ff0000' },
    );
    expect(warnings).toEqual([]);
    expect(matrix).toMatchObject({ a: 2, d: 2, e: 100, f: 200 });
    const [circle, line] = specs;
    expect(circle).toMatchObject({
      kind: 'circle',
      fills: [],
      geometry: { x: 104, y: 204, width: 40, height: 40 },
    });
    expect(circle!.strokes[0]).toMatchObject({
      strokeColor: '#ff0000',
      strokeWidth: 4,
      strokeAlignment: 'center',
    });
    expect(circle!.svgAttrs).toEqual({ strokeLinejoin: 'round' });
    expect(line).toMatchObject({ kind: 'path' });
    // Caps are kept on open paths only.
    expect(line!.strokes[0]).toMatchObject({ strokeCapStart: 'round', strokeCapEnd: 'round' });
    expect((line as PathSpec).content[0]).toEqual({
      command: 'move-to',
      params: { x: 124, y: 212 },
    });
  });

  it('defaults: black fill, no stroke; fill-opacity and opacity', () => {
    const { specs } = svgToShapeSpecs(
      '<svg viewBox="0 0 10 10"><rect width="10" height="10" fill-opacity="0.5" opacity=".3"/></svg>',
      { x: 0, y: 0, width: 10, height: 10 },
    );
    expect(specs[0]).toMatchObject({
      kind: 'rect',
      fills: [{ fillColor: '#000000', fillOpacity: 0.5 }],
      strokes: [],
      opacity: 0.3,
    });
  });

  it('honours preserveAspectRatio (meet centres, none stretches)', () => {
    const svg = '<svg viewBox="0 0 10 20"><rect width="10" height="20"/></svg>';
    const meet = svgToShapeSpecs(svg, { x: 0, y: 0, width: 100, height: 100 });
    expect(meet.specs[0]!.geometry.selrect).toMatchObject({ x: 25, y: 0, width: 50, height: 100 });
    const none = svgToShapeSpecs(
      svg,
      { x: 0, y: 0, width: 100, height: 100 },
      { preserveAspectRatio: 'none' },
    );
    expect(none.specs[0]!.geometry.selrect).toMatchObject({ x: 0, y: 0, width: 100, height: 100 });
    const minSlice = svgToShapeSpecs(
      svg.replace('<svg', '<svg preserveAspectRatio="xMinYMin slice"'),
      { x: 0, y: 0, width: 100, height: 100 },
    );
    expect(minSlice.specs[0]!.geometry.selrect).toMatchObject({
      x: 0,
      y: 0,
      width: 100,
      height: 200,
    });
    expect(minSlice.warnings.join()).toMatch(/slice/);
  });

  it('maps an offset viewBox origin and describes how it fits a box of another aspect', () => {
    // A wave cropped with viewBox="0 132 560 164" in a 358×164 box.
    const svg = '<svg viewBox="0 132 560 164"><rect y="132" width="560" height="164"/></svg>';
    const box = { x: 0, y: 0, width: 358, height: 164 };
    const r = svgToShapeSpecs(svg, box);
    const s = 358 / 560;
    const sr = r.specs[0]!.geometry.selrect;
    // The viewBox's top-left lands on the box (then centred: meet).
    expect(sr.x).toBeCloseTo(0, 6);
    expect(sr.y).toBeCloseTo((164 - 164 * s) / 2, 6);
    expect(sr.width).toBeCloseTo(358, 6);
    expect(sr.height).toBeCloseTo(164 * s, 6);
    expect(r.viewBox).toEqual({ x: 0, y: 132, width: 560, height: 164 });
    expect(r.fit).toBe(
      'viewBox "0 132 560 164" in a 358×164 box: xMidYMid meet scales it ×0.639 and centres it, 29.6px empty above and below (as in the browser); preserveAspectRatio="none" stretches it, or size the box 358×104.8',
    );
    // Same aspect: nothing to say. none: stretched.
    expect(svgToShapeSpecs(svg, { x: 0, y: 0, width: 280, height: 82 }).fit).toBeUndefined();
    const none = svgToShapeSpecs(svg.replace('<svg', '<svg preserveAspectRatio="none"'), box);
    expect(none.fit).toBeUndefined();
    expect(none.specs[0]!.geometry.selrect).toMatchObject({ x: 0, y: 0, width: 358, height: 164 });
    const minMax = svgToShapeSpecs(svg.replace('<svg', '<svg preserveAspectRatio="xMinYMax"'), box);
    expect(minMax.specs[0]!.geometry.selrect.y).toBeCloseTo(164 - 164 * s, 6);
    expect(minMax.fit).toMatch(/xMinYMax meet scales it ×0\.639, 59\.2px empty above/);
    const slice = svgToShapeSpecs(
      svg.replace('<svg', '<svg preserveAspectRatio="xMidYMin slice"'),
      { x: 0, y: 0, width: 164, height: 164 },
      { clips: true },
    );
    expect(slice.warnings).toEqual([]);
    expect(slice.fit).toMatch(
      /xMidYMin slice scales it ×1 to cover the box, 198px cut off left and right/,
    );
  });

  it('uses width/height when there is no viewBox, and target size defaults to it', () => {
    const r = svgToShapeSpecs(
      '<svg width="20" height="10"><rect x="5" width="10" height="10"/></svg>',
      { x: 0, y: 0 },
    );
    expect(r.viewport.selrect).toMatchObject({ width: 20, height: 10 });
    expect(r.specs[0]!.geometry.selrect).toMatchObject({ x: 5, width: 10 });
  });

  it('rotated rect keeps a box with rotation; skew turns it into a path', () => {
    const { specs } = svgToShapeSpecs(
      '<svg viewBox="0 0 100 100"><rect x="10" y="10" width="20" height="10" rx="2" transform="rotate(30 20 15)"/><rect width="10" height="10" transform="skewX(20)"/></svg>',
      { x: 0, y: 0, width: 100, height: 100 },
    );
    expect(specs[0]).toMatchObject({ kind: 'rect', radius: 2 });
    expect(specs[0]!.geometry.selrect.width).toBeCloseTo(20, 9);
    expect(specs[0]!.geometry.selrect.height).toBeCloseTo(10, 9);
    expect((specs[0]!.geometry as { rotation: number }).rotation).toBeCloseTo(30, 9);
    expect(specs[0]!.geometry.selrect.x).toBeCloseTo(10, 9);
    expect(specs[1]!.kind).toBe('path');
  });

  it('elliptical corners become a path; ellipse under non-uniform scale stays an ellipse box', () => {
    const { specs } = svgToShapeSpecs(
      '<svg viewBox="0 0 100 100"><rect width="20" height="10" rx="5" ry="2"/><ellipse cx="50" cy="50" rx="10" ry="5" transform="scale(2 1)"/></svg>',
      { x: 0, y: 0, width: 100, height: 100 },
    );
    expect(specs.map((s) => s.kind)).toEqual(['path', 'circle']);
    expect(specs[1]!.geometry.selrect).toMatchObject({ x: 80, y: 45, width: 40, height: 10 });
  });

  it('inherits paint through groups, style attribute beats presentation attributes, <style> classes apply', () => {
    const { specs } = svgToShapeSpecs(
      '<svg viewBox="0 0 10 10"><style>.a { fill: #00f } #b { fill: lime }</style>' +
        '<g fill="red" opacity="0.5"><path d="M0 0H5V5Z"/><path class="a" d="M0 0H5V5Z"/><path id="b" class="a" d="M0 0H5V5Z"/>' +
        '<path fill="green" style="fill: yellow" d="M0 0H5V5Z"/></g></svg>',
      { x: 0, y: 0, width: 10, height: 10 },
    );
    const g = specs[0]!;
    expect(g).toMatchObject({ kind: 'group', opacity: 0.5 });
    if (g.kind !== 'group') throw new Error();
    expect(g.children.map((c) => c.fills[0]?.fillColor)).toEqual([
      '#ff0000',
      '#0000ff',
      '#00ff00',
      '#ffff00',
    ]);
    expect(g.geometry.selrect).toMatchObject({ x: 0, y: 0, width: 5, height: 5 });
  });

  it('currentColor follows the color property', () => {
    const { specs } = svgToShapeSpecs(
      '<svg viewBox="0 0 10 10" fill="currentColor"><path d="M0 0H5V5Z"/><g color="#123456"><path d="M0 0H5V5Z"/></g></svg>',
      { x: 0, y: 0, width: 10, height: 10 },
      { currentColor: '#abcdef' },
    );
    const all = specs.flatMap(flat).filter((s) => s.kind === 'path');
    expect(all.map((s) => s.fills[0]!.fillColor)).toEqual(['#abcdef', '#123456']);
  });

  describe('var() paints', () => {
    const box = { x: 0, y: 0, width: 10, height: 10 };
    const resolveVar = (n: string) => ({ 'color-accent': '#075e78', 'color-bg': '#ffffff' })[n];

    it('resolves attributes, style and inheritance, and reports the tokens', () => {
      const { specs, warnings } = svgToShapeSpecs(
        '<svg viewBox="0 0 10 10" fill="none" stroke="var(--color-accent, #166658)">' +
          '<path d="M0 0H5"/><path style="fill: var(--color-bg)" d="M0 0H5V5Z"/>' +
          '<path stroke="#ff0000" d="M0 0H5"/></svg>',
        box,
        { resolveVar },
      );
      const paths = specs.flatMap(flat).filter((s) => s.kind === 'path');
      expect(paths[0]!.strokes[0]!.strokeColor).toBe('#075e78');
      expect(paths[0]!.tokens).toEqual({ stroke: 'color-accent' });
      expect(paths[1]!.fills[0]!.fillColor).toBe('#ffffff');
      expect(paths[1]!.tokens).toEqual({ fill: 'color-bg', stroke: 'color-accent' });
      // a literal on a child replaces the inherited token
      expect(paths[2]!.strokes[0]!.strokeColor).toBe('#ff0000');
      expect(paths[2]!.tokens).toBeUndefined();
      expect(warnings).toEqual([]);
    });

    it('currentColor carries the token of color', () => {
      const { specs } = svgToShapeSpecs(
        '<svg viewBox="0 0 10 10" color="var(--color-accent)" fill="currentColor"><path d="M0 0H5V5Z"/></svg>',
        box,
        { resolveVar },
      );
      const p = specs.flatMap(flat).find((s) => s.kind === 'path')!;
      expect(p.fills[0]!.fillColor).toBe('#075e78');
      expect(p.tokens).toEqual({ fill: 'color-accent' });
    });

    it('a translucent paint keeps its opacity and is not linked (a token would make it opaque)', () => {
      const { specs, warnings } = svgToShapeSpecs(
        '<svg viewBox="0 0 10 10"><path d="M0 0H10V10Z" fill="var(--color-accent,#f00)" fill-opacity="0.4"/>' +
          '<path d="M0 0H5V5Z" style="fill:none;stroke:var(--color-accent);stroke-opacity:.5"/>' +
          '<path d="M0 0H5V5Z" color="var(--color-accent)" fill="currentColor" opacity="0.5"/></svg>',
        box,
        { resolveVar },
      );
      const paths = specs.flatMap(flat).filter((s) => s.kind === 'path');
      expect(paths[0]!.fills).toEqual([{ fillColor: '#075e78', fillOpacity: 0.4 }]);
      expect(paths[0]!.tokens).toBeUndefined();
      expect(paths[1]!.strokes[0]!.strokeOpacity).toBe(0.5);
      expect(paths[1]!.tokens).toBeUndefined();
      // layer opacity is not the paint's: still linked
      expect(paths[2]!.tokens).toEqual({ fill: 'color-accent' });
      expect(warnings).toEqual([
        "svg: fill var(--color-accent) @ 40%: translucent, not linked (a colour token would set the paint's opacity to 100%; a token with that alpha links)",
        "svg: stroke var(--color-accent) @ 50%: translucent, not linked (a colour token would set the paint's opacity to 100%; a token with that alpha links)",
      ]);
    });

    it('a token with the paint alpha links', () => {
      const { specs, warnings } = svgToShapeSpecs(
        '<svg viewBox="0 0 10 10"><path d="M0 0H10V10Z" fill="var(--glass)"/></svg>',
        box,
        { resolveVar: (n) => (n === 'glass' ? 'rgba(255, 255, 255, 0.5)' : undefined) },
      );
      const p = specs.flatMap(flat).find((s) => s.kind === 'path')!;
      expect(p.fills).toEqual([{ fillColor: '#ffffff', fillOpacity: 0.5 }]);
      expect(p.tokens).toEqual({ fill: 'glass' });
      expect(warnings).toEqual([]);
    });

    it('unknown token: fallback, warned, not linked; no fallback: ignored', () => {
      const { specs, warnings } = svgToShapeSpecs(
        '<svg viewBox="0 0 10 10" fill="none"><path stroke="var(--nope, #166658)" d="M0 0H5"/>' +
          '<path stroke="var(--nope2)" d="M0 0H5"/></svg>',
        box,
        { resolveVar },
      );
      const paths = specs.flatMap(flat).filter((s) => s.kind === 'path');
      expect(paths[0]!.strokes[0]!.strokeColor).toBe('#166658');
      expect(paths[0]!.tokens).toBeUndefined();
      expect(paths[1]!.strokes).toEqual([]);
      expect(warnings).toEqual([
        'svg: --nope is not an active token in this file; stroke used its fallback #166658',
        'svg: --nope2 is not an active token in this file and has no fallback; stroke ignored',
      ]);
    });

    it('gradient stops take the value and warn that they cannot hold tokens', () => {
      const { specs, warnings } = svgToShapeSpecs(
        '<svg viewBox="0 0 10 10"><defs><linearGradient id="g"><stop offset="0" stop-color="var(--color-accent, #000)"/>' +
          '<stop offset="1" style="stop-color: var(--color-bg)"/></linearGradient></defs>' +
          '<path fill="url(#g)" d="M0 0H10V10H0Z"/></svg>',
        box,
        { resolveVar },
      );
      const p = specs.flatMap(flat).find((s) => s.kind === 'path')!;
      expect(p.fills[0]!.fillColorGradient!.stops.map((s) => s.color)).toEqual([
        '#075e78',
        '#ffffff',
      ]);
      expect(p.tokens).toBeUndefined();
      expect(warnings).toEqual([
        'svg: Penpot gradient stops cannot hold tokens; stop-color var() used the token value, not linked',
      ]);
    });
  });

  it('fill-rule evenodd goes to svgAttrs', () => {
    const { specs } = svgToShapeSpecs(
      '<svg viewBox="0 0 10 10"><path fill-rule="evenodd" d="M0 0H10V10H0Z M2 2H8V8H2Z"/></svg>',
      {
        x: 0,
        y: 0,
        width: 10,
        height: 10,
      },
    );
    expect(specs[0]!.svgAttrs).toEqual({ fillRule: 'evenodd' });
  });

  it('reports unsupported features instead of dropping them silently', () => {
    const { specs, warnings } = svgToShapeSpecs(
      '<svg viewBox="0 0 10 10"><defs><pattern id="g" width="2" height="2"><rect width="1" height="1"/></pattern><clipPath id="c"><rect width="5" height="5"/></clipPath></defs>' +
        '<rect width="10" height="10" fill="url(#g)" clip-path="url(#c)" filter="url(#f)"/><text x="1" y="5">Hello</text><use href="#x"/><image href="a.png"/><path d="M0 0L5 5" marker-end="url(#m)" stroke="#000" stroke-dasharray="2 2"/></svg>',
      { x: 0, y: 0, width: 10, height: 10 },
    );
    expect(specs[0]).toMatchObject({ kind: 'rect', fills: [] });
    const all = warnings.join('\n');
    for (const re of [
      /pattern paint "#g" \(fill of "rect"\) not supported, dropped/,
      /clip-path/,
      /filter/,
      /<text>.*Hello/,
      /<use>/,
      /<image>/,
      /marker-end/,
      /dasharray/,
    ]) {
      expect(all).toMatch(re);
    }
    expect(specs[1]!.strokes[0]!.strokeStyle).toBe('dashed');
  });

  it('names layers by data-name, then id, then the tag (like the HTML layers)', () => {
    const { root } = svgToShapeSpecs(
      '<svg viewBox="0 0 10 10"><g data-name="Leaves" id="g1"><path data-name="Curve" id="p1" d="M0 0L5 5"/><path id="stem" d="M1 1L2 2"/><rect width="1" height="1"/></g></svg>',
      { x: 0, y: 0, width: 10, height: 10 },
    );
    const group = root.children[0]!;
    expect(group.name).toBe('Leaves');
    expect((group as { children: { name: string }[] }).children.map((c) => c.name)).toEqual([
      'Curve',
      'stem',
      'rect',
    ]);
  });

  it('display:none keeps the shape as hidden', () => {
    const { specs } = svgToShapeSpecs(
      '<svg viewBox="0 0 10 10"><rect width="1" height="1" style="display:none"/></svg>',
      { x: 0, y: 0, width: 10, height: 10 },
    );
    expect(specs[0]).toMatchObject({ hidden: true });
  });

  it('polygon, line and path transforms are baked into content', () => {
    const { specs } = svgToShapeSpecs(
      '<svg viewBox="0 0 10 10"><polygon points="0,0 10,0 10,10" transform="translate(1 1)"/><line x1="0" y1="0" x2="10" y2="0" stroke="red"/></svg>',
      { x: 0, y: 0, width: 10, height: 10 },
    );
    expect((specs[0] as PathSpec).content.at(-1)).toEqual({ command: 'close-path' });
    expect((specs[0] as PathSpec).content[0]).toEqual({
      command: 'move-to',
      params: { x: 1, y: 1 },
    });
    expect(specs[0]!.geometry.selrect).toMatchObject({ x: 1, y: 1, width: 10, height: 10 });
    // Lines never fill.
    expect(specs[1]!.fills).toEqual([]);
    expect(specs[1]!.geometry.selrect.height).toBe(0.01);
  });

  it('root group wraps everything and takes the requested name', () => {
    const r = svgToShapeSpecs(icon, { x: 0, y: 0, width: 24, height: 24 }, { name: 'clock' });
    expect(r.root).toMatchObject({ kind: 'group', name: 'clock' });
    expect(r.root.children).toBe(r.specs);
  });

  it('no svg element', () => {
    const r = svgToShapeSpecs('<div/>', { x: 0, y: 0, width: 1, height: 1 });
    expect(r.specs).toEqual([]);
    expect(r.warnings).toContain('svg: no <svg> element found');
  });
});

describe('stroke caps from SVG (designer report 4.4)', () => {
  const box = { x: 0, y: 0, width: 100, height: 20 };
  const caps = (defs: string, path: string) => {
    const { specs, warnings } = svgToShapeSpecs(
      `<svg viewBox="0 0 100 20"><defs>${defs}</defs>${path}</svg>`,
      box,
    );
    const s = specs[0]!.strokes[0]!;
    return { start: s.strokeCapStart, end: s.strokeCapEnd, warnings };
  };
  const line = (attrs: string) =>
    `<path d="M5 10 L95 10" stroke="#000" stroke-width="2" fill="none" ${attrs}/>`;

  it('stroke-linecap round / square → both caps', () => {
    expect(caps('', line('stroke-linecap="round"'))).toMatchObject({
      start: 'round',
      end: 'round',
    });
    expect(caps('', line('stroke-linecap="square"'))).toMatchObject({
      start: 'square',
      end: 'square',
    });
  });

  it('markers → arrow / marker caps; the converter markers read back exactly', () => {
    const m = (id: string, inner: string) =>
      `<marker id="${id}" viewBox="0 0 6 6" refX="3" refY="3" orient="auto-start-reverse">${inner}</marker>`;
    const defs =
      m('tri', '<path d="M 0 0 L 6 3 L 0 6 z" fill="#000"/>') +
      m('chev', '<path d="M 0 0 L 6 3 L 0 6" fill="none" stroke="#000"/>') +
      m('lin', '<path d="M 0.5 0.5 L 3 3 L 0.5 5.5 L 0 5 L 2 3 L 0 1 z" fill="#000"/>') +
      m('dot', '<circle cx="3" cy="3" r="2.5"/>') +
      m('sq', '<rect x="0.5" y="0.5" width="5" height="5"/>') +
      m('dia', '<path d="M 3 0 L 6 3 L 3 6 L 0 3 z"/>') +
      m('poly', '<polygon points="0,0 6,3 0,6"/>');
    const both = (a: string, b: string) =>
      caps(defs, line(`marker-start="url(#${a})" marker-end="url(#${b})"`));
    expect(both('tri', 'chev')).toEqual({
      start: 'triangle-arrow',
      end: 'line-arrow',
      warnings: [],
    });
    expect(both('lin', 'dot')).toMatchObject({ start: 'line-arrow', end: 'circle-marker' });
    expect(both('sq', 'dia')).toMatchObject({ start: 'square-marker', end: 'diamond-marker' });
    expect(both('poly', 'poly')).toMatchObject({ start: 'triangle-arrow', end: 'triangle-arrow' });
    // style property and round linecap together: the marker wins on its end
    expect(caps(defs, line('stroke-linecap="round" style="marker-end:url(#tri)"'))).toMatchObject({
      start: 'round',
      end: 'triangle-arrow',
    });
  });

  it('what it cannot read is dropped with a warning naming the caps Penpot has', () => {
    const r = caps('', line('marker-end="url(#missing)"'));
    expect(r.end).toBeUndefined();
    expect(r.warnings.join('\n')).toMatch(
      /marker-end url\(#missing\) dropped \(not a marker it can read\); Penpot's stroke caps: line-arrow, triangle-arrow/,
    );
    expect(caps('', line('marker-mid="url(#x)"')).warnings.join('\n')).toMatch(
      /marker-mid not supported/,
    );
  });
});
