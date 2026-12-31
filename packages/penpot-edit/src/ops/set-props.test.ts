import { describe, expect, it } from 'vitest';
import { planOverride } from '../components/index.ts';
import { planEdit } from './plan.ts';
import {
  frame,
  group,
  makeFile,
  obj,
  rect,
  roundTrip,
  seed,
  text,
  textContent,
} from './test-helpers.ts';
import type { Shape, Uuid } from '../types.ts';
import { as221 } from '../testing/overrides-221.ts';

type Rec = Record<string, any>;

function scene(attrs: Rec = {}, board: Rec = {}) {
  const f = makeFile();
  const card = frame({ name: 'Card', width: 300, height: 200, ...board });
  const box = { parentId: card.id, frameId: card.id, x: 10, y: 10, width: 100, height: 20 };
  const title = { ...text({ name: 'Title', text: 'Hello', ...box }), ...attrs } as Shape;
  const dot = rect({ name: 'Dot', ...box, y: 60 });
  seed(f, f.pageId, [card, title, dot]);
  const set = (id: Uuid, props: Rec) => {
    const plan = planEdit(f, { pageId: f.pageId, ops: [{ op: 'set', ids: id, props } as never] });
    return { plan, shape: obj(roundTrip(f, plan), f.pageId, id) as Rec };
  };
  return { f, card, title, dot, set };
}

/** A text of two runs (`Hello `, `world`), the second with `attrs`. */
function twoRuns(attrs: Rec) {
  const content = textContent('Hello ') as Rec;
  const runs = content.children[0].children[0].children;
  runs.push({ ...structuredClone(runs[0]), text: 'world', ...attrs });
  return content;
}

const paragraph = (s: Rec) => s['content'].children[0].children[0];
const red = [{ fillColor: '#ff0000', fillOpacity: 1 }];

describe('set: stroke', () => {
  const wide = {
    strokeColor: '#111111',
    strokeOpacity: 0.5,
    strokeWidth: 4,
    strokeAlignment: 'outer',
    strokeStyle: 'dashed',
  };
  const libColor = '00000000-0000-0000-0000-0000000000cc';
  const stop = { color: '#111111', opacity: 1 };
  const withStrokes = (attrs: Rec) => {
    const s = scene();
    Object.assign(obj(s.f, s.f.pageId, s.dot.id) as Rec, attrs);
    return s;
  };

  it('a colour recolours the strokes the layer has and keeps the rest of them', () => {
    const { dot, set } = withStrokes({
      strokes: [
        { ...wide, strokeColorRefId: libColor, strokeColorRefFile: libColor },
        { ...wide, strokeWidth: 1 },
      ],
      appliedTokens: { strokeColor: 'line', strokeWidth: 'thin' },
    });
    const { shape, plan } = set(dot.id, { stroke: '#ff0000' });
    const red = { ...wide, strokeColor: '#ff0000', strokeOpacity: 1 };
    expect(shape['strokes']).toEqual([red, { ...red, strokeWidth: 1 }]);
    // the width was not set: its token stays
    expect(shape['appliedTokens']).toEqual({ strokeWidth: 'thin' });
    expect(plan.warnings.join()).toMatch(/token on strokeColor unapplied because stroke was set/);
  });

  it('a layer without strokes gets one of 1px inside', () => {
    const { dot, set } = scene();
    expect(set(dot.id, { stroke: 'rgba(255, 0, 0, 0.5)' }).shape['strokes']).toEqual([
      {
        strokeColor: '#ff0000',
        strokeOpacity: 0.5,
        strokeWidth: 1,
        strokeAlignment: 'inner',
        strokeStyle: 'solid',
      },
    ]);
  });

  it('a gradient stroke becomes the colour, said in a warning', () => {
    const gradient = { type: 'linear', startX: 0, startY: 0, endX: 1, endY: 1, width: 1 };
    const { dot, set } = withStrokes({
      strokes: [
        {
          strokeWidth: 3,
          strokeColorGradient: {
            ...gradient,
            stops: [
              { ...stop, offset: 0 },
              { ...stop, offset: 1 },
            ],
          },
        },
      ],
    });
    const { shape, plan } = set(dot.id, { stroke: '#ff0000' });
    expect(shape['strokes']).toEqual([
      { strokeWidth: 3, strokeColor: '#ff0000', strokeOpacity: 1 },
    ]);
    expect(plan.warnings.join()).toMatch(/stroke replaced a gradient or image stroke/);
  });

  /** Icon: a group of a stroked path-like rect, a filled one and a nested group with another stroked. */
  const icon = () => {
    const f = makeFile();
    const at = { x: 0, y: 0, width: 24, height: 24 };
    const g = group({ name: 'Icon', ...at });
    const inner = group({ name: 'Inner', ...at, parentId: g.id });
    const line = rect({ name: 'Line', ...at, parentId: g.id, strokes: [wide] });
    const dot = rect({ name: 'Dot', ...at, parentId: g.id });
    const deep = rect({ name: 'Deep', ...at, parentId: inner.id, strokes: [wide] });
    seed(f, f.pageId, [g, line, dot, inner, deep]);
    const set = (props: Rec) => {
      const plan = planEdit(f, {
        pageId: f.pageId,
        ops: [{ op: 'set', ids: g.id, props } as never],
      });
      const post = roundTrip(f, plan);
      const of = (id: Uuid) => ((obj(post, f.pageId, id) as Rec)['strokes'] ?? []) as Rec[];
      return { plan, g: of(g.id), line: of(line.id), dot: of(dot.id), deep: of(deep.id), post };
    };
    return { f, g, line, dot, deep, set };
  };

  it("a group's stroke goes to the layers inside: the strokes they have are recoloured", () => {
    const k = icon();
    const r = k.set({ stroke: '#ff0000', opacity: 0.5 });
    const now = { ...wide, strokeColor: '#ff0000', strokeOpacity: 1 };
    expect([r.g, r.line, r.dot, r.deep]).toEqual([[], [now], [], [now]]);
    expect(obj(r.post, k.f.pageId, k.g.id)).toMatchObject({ opacity: 0.5 });
    expect(r.plan.warnings.join()).toMatch(
      /"Icon".* is a group.*set on 2 layers inside.*Line.*Deep/,
    );
  });

  it("a group's border goes to every layer inside; stroke too when none has one", () => {
    const k = icon();
    const b = k.set({ border: '2px solid #00ff00' });
    expect(b.g).toEqual([]);
    for (const s of [b.line, b.dot, b.deep])
      expect(s).toMatchObject([{ strokeColor: '#00ff00', strokeWidth: 2 }]);
    const none = k.set({ border: 'none' });
    expect([none.line, none.dot, none.deep]).toEqual([[], [], []]);
    for (const x of [k.line, k.deep]) (obj(k.f, k.f.pageId, x.id) as Rec)['strokes'] = [];
    for (const s of Object.values(k.set({ stroke: '#ff0000' })).slice(2, 5))
      expect(s).toMatchObject([{ strokeColor: '#ff0000', strokeWidth: 1 }]);
  });

  it('override takes the same stroke on a layer of a copy, a group too', () => {
    const k = icon();
    const post = (id: Uuid, props: Rec) => {
      const f = structuredClone(k.f);
      // copies, as far as an override looks at them
      for (const s of [k.g, k.line, k.dot, k.deep])
        (obj(f, f.pageId, s.id) as Rec)['shapeRef'] = libColor;
      (obj(f, f.pageId, k.line.id) as Rec)['appliedTokens'] = {
        strokeColor: 'a',
        strokeWidth: 'b',
      };
      const plan = planOverride(f, id, props);
      const now = roundTrip(f, plan);
      return { plan, of: (x: { id: Uuid }) => obj(now, f.pageId, x.id) as Rec };
    };
    const red = { ...wide, strokeColor: '#ff0000', strokeOpacity: 1 };
    const one = post(k.line.id, { stroke: '#ff0000' });
    expect(one.of(k.line)).toMatchObject({ strokes: [red], appliedTokens: { strokeWidth: 'b' } });
    expect(one.of(k.line)['touched']).toContain('stroke-group');
    const all = post(k.g.id, { stroke: '#ff0000', opacity: 0.5 });
    expect(all.of(k.g)).toMatchObject({ opacity: 0.5 });
    for (const x of [k.line, k.deep]) expect(all.of(x)['strokes']).toEqual([red]);
    expect(all.of(k.g)['strokes'] ?? []).toEqual([]);
    expect(all.of(k.dot)['strokes'] ?? []).toEqual([]);
    expect(all.plan.warnings.join()).toMatch(/set on 2 layers inside/);
    expect(post(k.line.id, { stroke: '2px solid #00f' }).of(k.line)['strokes']).toMatchObject([
      { strokeColor: '#0000ff', strokeWidth: 2 },
    ]);
    expect(() => post(k.line.id, { stroke: 'wavy' })).toThrow(/props\.stroke: expected a colour/);
  });

  it('a whole stroke or none is read as border', () => {
    const { dot, set } = withStrokes({ strokes: [wide] });
    expect(set(dot.id, { stroke: '2px solid #ff0000' }).shape['strokes']).toMatchObject([
      { strokeColor: '#ff0000', strokeWidth: 2, strokeAlignment: 'inner' },
    ]);
    expect(set(dot.id, { stroke: 'none' }).shape['strokes']).toEqual([]);
    expect(() => set(dot.id, { stroke: 'wavy' })).toThrow(/props\.stroke: expected a colour/);
    expect(() => set(dot.id, { stroke: '#f00', border: 'none' })).toThrow(/stroke or border/);
  });
});

describe('set: blurs and shadows', () => {
  it('backgroundBlur / backdropFilter: a number or CSS, beside a layer blur', () => {
    const { dot, set } = scene();
    for (const props of [
      { backgroundBlur: 8, blur: 2 },
      { backdropFilter: 'blur(8px)', filter: 'blur(2px)' },
      { 'backdrop-filter': '8px', blur: { type: 'layer-blur', value: 2 } },
    ])
      expect(set(dot.id, props).shape).toMatchObject({
        backgroundBlur: { type: 'background-blur', value: 8, hidden: false },
        blur: { type: 'layer-blur', value: 2, hidden: false },
      });
  });

  it('none / 0 removes a blur', () => {
    const { f, dot, set } = scene();
    const blurred = { id: dot.id, type: 'background-blur', value: 8, hidden: false };
    (obj(f, f.pageId, dot.id) as Rec)['backgroundBlur'] = blurred;
    for (const v of ['none', 0, null])
      expect(set(dot.id, { backdropFilter: v }).shape['backgroundBlur'] ?? null).toBeNull();
  });

  it('shadow / boxShadow read a CSS list', () => {
    const { dot, set } = scene();
    const css = '0 4px 12px rgba(0, 0, 0, 0.1), inset 0 1px 2px 3px #fff';
    for (const key of ['shadow', 'boxShadow', 'box-shadow'])
      expect(set(dot.id, { [key]: css }).shape['shadow']).toMatchObject([
        {
          style: 'drop-shadow',
          offsetX: 0,
          offsetY: 4,
          blur: 12,
          spread: 0,
          color: { color: '#000000', opacity: 0.1 },
        },
        { style: 'inner-shadow', offsetY: 1, blur: 2, spread: 3, color: { color: '#ffffff' } },
      ]);
    expect(set(dot.id, { boxShadow: 'none' }).shape['shadow'] ?? []).toEqual([]);
  });
});

describe('set: shadow objects', () => {
  it('what one leaves out is filled in; one alone is a list of one', () => {
    const { dot, set } = scene();
    const one = { offsetY: 4, blur: 12, color: 'rgba(0,0,0,.1)' };
    for (const shadow of [one, [one]])
      expect(set(dot.id, { shadow }).shape['shadow']).toEqual([
        {
          id: expect.any(String),
          style: 'drop-shadow',
          offsetX: 0,
          offsetY: 4,
          blur: 12,
          spread: 0,
          hidden: false,
          color: { color: '#000000', opacity: 0.1 },
        },
      ]);
    const id = dot.id;
    expect(set(dot.id, { shadows: [{ ...one, id }] }).shape['shadow'][0].id).toBe(id);
  });
});

describe('set: size, colour and one gap', () => {
  it('width / height resize as the resize op, after the other props', () => {
    const { card, title, set } = scene();
    const r = set(card.id, { width: '320px', height: 90, fill: '#ff0000' });
    expect(r.shape).toMatchObject({ width: 320, height: 90, fills: red });
    expect(r.shape['selrect']).toMatchObject({ x: 0, y: 0, width: 320, height: 90 });
    // the new text does not undo the size, nor the size the text
    const t = set(title.id, { width: 220, text: 'A longer one', growType: 'auto-height' });
    expect(t.shape).toMatchObject({ width: 220, height: 20, growType: 'auto-height' });
    expect(paragraph(t.shape).children[0].text).toBe('A longer one');
  });

  it('a set size fixes the axis, unless the op says its sizing', () => {
    const sizing = { layoutItemHSizing: 'auto', layoutItemVSizing: 'auto' };
    const { card, set } = scene({}, { layout: 'flex', ...sizing });
    expect(set(card.id, { width: 320 }).shape).toMatchObject({ layoutItemHSizing: 'fix' });
    const kept = set(card.id, { width: 320, layoutItemHSizing: 'auto' });
    expect(kept.shape).toMatchObject({ layoutItemHSizing: 'auto' });
    expect(kept.plan.warnings.join()).not.toContain('sizing switched');
  });

  it('color is a text’s fill, with its loss warning; elsewhere the refusal says fill', () => {
    const { card, title, set } = scene({ content: twoRuns({ fills: red }) });
    const r = set(title.id, { color: '#00ff00' });
    for (const run of paragraph(r.shape).children)
      expect(run.fills).toEqual([{ fillColor: '#00ff00', fillOpacity: 1 }]);
    expect(r.plan.warnings.join()).toContain('its runs had different fills');
    expect(() => set(card.id, { color: '#00ff00' })).toThrow(/"Card".*its paint is fill/);
    expect(() => set(title.id, { color: '#00ff00', fill: '#fff' })).toThrow(/either color or fill/);
  });

  it('rowGap / columnGap change that side only, and unapply only its token', () => {
    const { card, set } = scene(
      {},
      {
        layout: 'flex',
        layoutGap: { rowGap: 4, columnGap: 8 },
        appliedTokens: { rowGap: 's', columnGap: 'm' },
      },
    );
    const r = set(card.id, { rowGap: '16px' }).shape;
    expect(r['layoutGap']).toEqual({ rowGap: 16, columnGap: 8 });
    expect(r['appliedTokens']).toEqual({ columnGap: 'm' });
    expect(set(card.id, { 'row-gap': 1, columnGap: 2 }).shape['layoutGap']).toEqual({
      rowGap: 1,
      columnGap: 2,
    });
  });
});

describe('set: text keys', () => {
  it('align and direction go to the paragraphs, the vertical align to the root', () => {
    const { title, set } = scene();
    const { plan, shape } = set(title.id, {
      'text-align': 'end',
      direction: 'rtl',
      verticalAlign: 'middle',
    });
    expect(paragraph(shape)).toMatchObject({ textAlign: 'right', textDirection: 'rtl' });
    expect(paragraph(shape).children[0]).not.toHaveProperty('textAlign');
    expect(shape['content'].verticalAlign).toBe('center');
    expect(shape['positionData'] ?? null).toBeNull(); // glyphs move: measured again
    expect(plan.warnings.join('\n')).toMatch(/text-align → textAlign, direction → textDirection/);
  });

  it('bullets go to the paragraphs of a 2.21 text, which is not measured again', () => {
    const s = scene({ positionData: [{ x: 0, y: 0, width: 1, height: 1, text: 'Hello' }] });
    const old = s.set(s.title.id, { 'list-style-type': 'disc' });
    expect(paragraph(old.shape)).not.toHaveProperty('listStyleType');
    expect(old.plan.warnings.join('\n')).toMatch(/listStyleType not written.*2\.21/);
    Object.assign(s.f, as221(s.f));
    const { shape } = s.set(s.title.id, { 'list-style-type': 'disc' });
    expect(paragraph(shape).listStyleType).toBe('disc');
    expect(shape['positionData']).toHaveLength(1);
    expect(() => s.set(s.title.id, { listStyleType: 'decimal' })).toThrow(/no numbered lists/);
    expect(paragraph(s.set(s.title.id, { listStyle: 'disc inside' }).shape).listStyleType).toBe(
      'disc',
    );
  });

  it('a new text keeps the bullets line by line, more lines take the last one’s', () => {
    const line = (text: string, disc = false) => ({
      type: 'paragraph',
      ...(disc ? { listStyleType: 'disc' } : {}),
      children: [{ text, fontSize: '14' }],
    });
    const s = scene({
      content: {
        type: 'root',
        children: [{ type: 'paragraph-set', children: [line('Has'), line('a', true)] }],
      },
    });
    Object.assign(s.f, as221(s.f));
    const { shape } = s.set(s.title.id, { text: 'Has\nb\nc' });
    expect(
      shape['content'].children[0].children.map((p: Rec) => [
        p['children'][0].text,
        p['listStyleType'] ?? 'none',
      ]),
    ).toEqual([
      ['Has', 'none'],
      ['b', 'disc'],
      ['c', 'disc'],
    ]);
  });

  it('bullets on a copy’s text are said to go, unless its letters are its own', () => {
    const copy = { shapeRef: '99999999-9999-4999-8999-999999999999' };
    const warned = (props: Rec, over: Rec = {}) => {
      const s = scene({ ...copy, ...over });
      Object.assign(s.f, as221(s.f));
      return /no override in Penpot/.test(s.set(s.title.id, props).plan.warnings.join('\n'));
    };
    expect(warned({ listStyleType: 'disc' })).toBe(true);
    expect(warned({ listStyleType: 'disc', text: 'Mine' })).toBe(false);
    const touched = ['content-group', 'text-content-text'];
    expect(warned({ listStyleType: 'disc' }, { touched })).toBe(false);
  });

  it('case and decoration go to every run and unapply their tokens as Penpot does', () => {
    const typographyRefId = '99999999-9999-4999-8999-999999999999';
    const content = twoRuns({ typographyRefId });
    const tokens = (t: Rec) => ({ content, appliedTokens: { ...t, fill: 'c' } });
    const upper = scene(tokens({ textCase: 'case.up', textDecoration: 'deco' }));
    const up = upper.set(upper.title.id, { textTransform: 'uppercase' }).shape;
    expect(paragraph(up).children.map((r: Rec) => r['textTransform'])).toEqual([
      'uppercase',
      'uppercase',
    ]);
    expect(up['appliedTokens']).toEqual({ textDecoration: 'deco', fill: 'c' });
    expect(paragraph(up).children[1]).not.toHaveProperty('typographyRefId');

    const under = scene(tokens({ typography: 'body' }));
    const u = under.set(under.title.id, { textDecoration: 'underline' }).shape;
    expect(paragraph(u).children.map((r: Rec) => r['textDecoration'])).toEqual([
      'underline',
      'underline',
    ]);
    expect(u['appliedTokens']).toEqual({ fill: 'c' });
    // no part of a library typography: still linked, and no glyph moves
    expect(paragraph(u).children[1]).toMatchObject({ typographyRefId });
    expect(u['positionData']).toMatchObject([{ textDecoration: 'underline' }]);
  });

  it('growType; one that hugs a filled axis is written and warned', () => {
    const { title, set } = scene();
    const free = set(title.id, { growType: 'auto-height' });
    expect(free.shape['growType']).toBe('auto-height');
    expect(free.plan.warnings.join('\n')).not.toMatch(/fill sizing/);
    const flex = scene({ layoutItemHSizing: 'fill' }, { layout: 'flex', layoutFlexDir: 'column' });
    const hug = flex.set(flex.title.id, { growType: 'auto-width' });
    expect(hug.shape['growType']).toBe('auto-width');
    expect(hug.plan.warnings.join('\n')).toMatch(/fill sizing has no effect .*auto-height/);
  });

  it('a layer that is no text skips them, warned', () => {
    const { dot, set } = scene();
    const { plan } = set(dot.id, { textAlign: 'center', growType: 'fixed' });
    expect(plan.changes).toEqual([]);
    expect(plan.warnings.join('\n')).toMatch(/textAlign, growType not set on "Dot"/);
  });
});

describe('set: board keys', () => {
  it('overflow / clipContent are showContent; hideFillOnExport', () => {
    const { card, dot, set } = scene();
    expect(set(card.id, { overflow: 'visible' }).shape['showContent']).toBe(true);
    expect(set(card.id, { clipContent: true }).shape['showContent']).toBe(false);
    expect(set(card.id, { clipContent: false, hideFillOnExport: true }).shape).toMatchObject({
      showContent: true,
      hideFillOnExport: true,
    });
    const { plan } = set(dot.id, { overflow: 'hidden' });
    expect(plan.changes).toEqual([]);
    expect(plan.warnings.join('\n')).toMatch(/showContent not set on "Dot"/);
  });
});

describe('set: what a flat value drops is said once', () => {
  const lost = (w: readonly string[]) => w.filter((m) => /to keep/.test(m));

  it('a fill over runs of different colours', () => {
    const { title, set } = scene({ content: twoRuns({ fills: red }) });
    const { plan, shape } = set(title.id, { fill: '#0000ff' });
    expect(paragraph(shape).children[1].fills[0].fillColor).toBe('#0000ff');
    expect(lost(plan.warnings)).toEqual([
      expect.stringMatching(
        /"Title": its runs had different fills \(#333333, #ff0000\), .*undo and patch its <span>s/,
      ),
    ]);
  });

  it('a new text over runs of different styles; with a fill too, still one warning', () => {
    const { title, set } = scene({ content: twoRuns({ fills: red, fontWeight: '700' }) });
    const { plan, shape } = set(title.id, { text: 'Bye', fill: '#0000ff' });
    expect(paragraph(shape).children).toHaveLength(1);
    expect(lost(plan.warnings)).toEqual([
      expect.stringMatching(/"Title": its runs differed in fontWeight; the new text has the first/),
    ]);
  });

  it('one colour over several fills; a whole fills list is the caller’s own', () => {
    const two = [...red, { fillColor: '#00ff00', fillOpacity: 0.5 }];
    const { f, dot, set } = scene();
    (obj(f, f.pageId, dot.id) as Rec)['fills'] = two;
    expect(lost(set(dot.id, { fill: '#0000ff' }).plan.warnings)).toEqual([
      expect.stringMatching(/"Dot": fill replaced its 2 fills \(to keep the others, .*whole list/),
    ]);
    expect(lost(set(dot.id, { fills: red }).plan.warnings)).toEqual([]);
  });

  it('nothing to lose, nothing said', () => {
    const { title, dot, set } = scene({ content: twoRuns({}) });
    expect(lost(set(title.id, { text: 'Bye', fill: '#0000ff' }).plan.warnings)).toEqual([]);
    expect(lost(set(dot.id, { fill: '#0000ff' }).plan.warnings)).toEqual([]);
  });
});

it('the text keys also override a component copy', () => {
  const ref = { shapeRef: '88888888-8888-4888-8888-888888888888' };
  const { f, title } = scene(ref, {
    shapeRef: '77777777-7777-4777-8777-777777777777',
    componentId: '66666666-6666-4666-8666-666666666666',
    componentFile: '55555555-5555-4555-8555-555555555555',
    componentRoot: true,
  });
  const plan = planOverride(f, title.id, { textAlign: 'center', textTransform: 'uppercase' });
  const shape = obj(roundTrip(f, plan), f.pageId, title.id) as Rec;
  expect(paragraph(shape)).toMatchObject({ textAlign: 'center', textTransform: 'uppercase' });
});
