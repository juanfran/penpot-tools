import { describe, expect, it } from 'vitest';
import { planOverride } from '../components/index.ts';
import { planEdit } from './plan.ts';
import { frame, makeFile, obj, rect, roundTrip, seed, text, textContent } from './test-helpers.ts';
import type { Shape, Uuid } from '../types.ts';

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
