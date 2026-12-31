/** Drawn layers replaced by copies of a component (replace.ts). */
import { describe, expect, it } from 'vitest';
import { applyChanges } from '../apply/index.ts';
import { frame, makeFile, objectsOf, rect, seed, text } from '../ops/test-helpers.ts';
import { group } from '../testing/index.ts';
import { appliedChecked as apply } from '../testing/apply-plan.ts';
import type { ReplicaFile, Shape, Uuid } from '../types.ts';
import { planCreateComponent, planInstantiate, planReplaceWithCopy } from './index.ts';
import { pairTexts } from './replace.ts';
import { withComponentSync } from './sync.ts';

type Rec = Record<string, any>;
const solid = (fillColor: string) => [{ fillColor, fillOpacity: 1 }];
const words = (s: Rec): string[] =>
  s['content'].children[0].children.map((p: Rec) =>
    p['children'].map((r: Rec) => r['text']).join(''),
  );

/** Component "Button" (120×40, blue, Label "Save") at 1000,0. */
function kit() {
  const f = makeFile();
  const pageId = f.data.pages[0]!;
  const btn = frame({
    name: 'Button',
    x: 1000,
    y: 0,
    width: 120,
    height: 40,
    fills: solid('#0000ff'),
  });
  const label = text({
    name: 'Label',
    text: 'Save',
    parentId: btn.id,
    frameId: btn.id,
    x: 1010,
    y: 10,
    width: 80,
    height: 20,
  });
  seed(f, pageId, [btn, label]);
  const c = planCreateComponent(f, { pageId, shapeIds: [btn.id] });
  return { f: apply(f, c), pageId, componentId: c.componentId, main: btn.id, label: label.id };
}

/** A drawn button: a group of a rectangle and a text. */
function drawing(x: number, y: number, label: string, opts: Rec = {}): Shape[] {
  const { parentId, frameId, fill = '#0000ff', width = 120, ...rest } = opts;
  const at = parentId ? { parentId, frameId: frameId ?? parentId } : {};
  const g = group({
    name: `btn ${label}`,
    x,
    y,
    width,
    height: 40,
    ...at,
    ...rest,
  } as never) as Shape;
  const inG = { parentId: g.id, ...(frameId || parentId ? { frameId: frameId ?? parentId } : {}) };
  return [
    g,
    rect({ name: 'bg', x, y, width, height: 40, fills: solid(fill), ...inG }),
    text({ name: label, text: label, x: x + 10, y: y + 10, width: 60, height: 20, ...inG }),
  ];
}

const kids = (f: ReplicaFile, page: Uuid, id: Uuid): Rec[] => {
  const o = objectsOf(f, page) as Rec;
  return (o[id]['shapes'] as Uuid[]).map((k) => o[k]);
};

describe('planReplaceWithCopy', () => {
  it('a copy in the place of each drawing, with its id and its words', () => {
    const k = kit();
    const board = frame({ name: 'Screen', x: 0, y: 0, width: 400, height: 400 });
    const a = drawing(20, 30, 'Buy', {
      parentId: board.id,
      constraintsH: 'right',
      constraintsV: 'bottom',
    });
    const under = rect({
      name: 'under',
      x: 0,
      y: 0,
      width: 9,
      height: 9,
      parentId: board.id,
      frameId: board.id,
    });
    const over = rect({
      name: 'over',
      x: 0,
      y: 0,
      width: 9,
      height: 9,
      parentId: board.id,
      frameId: board.id,
    });
    const b = drawing(20, 100, 'Save', { parentId: board.id });
    seed(k.f, k.pageId, [board, under, ...a, over, ...b]);
    const p = planReplaceWithCopy(k.f, [], {
      pageId: k.pageId,
      ids: [a[0]!.id, b[0]!.id],
      componentId: k.componentId,
    });
    const f = apply(k.f, p);
    const o = objectsOf(f, k.pageId) as Rec;
    expect(p.copyIds).toEqual([a[0]!.id, b[0]!.id]);
    expect(kids(f, k.pageId, board.id).map((s) => s['name'])).toEqual([
      'under',
      'Button',
      'over',
      'Button',
    ]);
    const copy = o[a[0]!.id];
    expect(copy).toMatchObject({
      type: 'frame',
      componentId: k.componentId,
      componentRoot: true,
      shapeRef: k.main,
      x: 20,
      y: 30,
      width: 120,
      height: 40,
      constraintsH: 'right',
      constraintsV: 'bottom',
      frameId: board.id,
    });
    const [label] = kids(f, k.pageId, a[0]!.id);
    expect(words(label!)).toEqual(['Buy']);
    expect(label!['touched']).toContain('text-content-text');
    // the same words as the component: it keeps following
    expect(kids(f, k.pageId, b[0]!.id)[0]!['touched'] ?? []).toEqual([]);
    expect(o[a[1]!.id]).toBeUndefined();
    expect(p.summary).toBe('2 layers replaced by copies · 1 text carried over');
    expect(p.warnings.join('\n')).not.toMatch(/the drawn one|drawn in|not carried|left out/);
  });

  it('says the size, the colour and the words that are lost; keepSize keeps the size', () => {
    const k = kit();
    const a = drawing(20, 30, 'Delete', { fill: '#ff0000', width: 300 });
    const extra = text({
      name: 'Hint',
      text: 'for ever',
      parentId: a[0]!.id,
      x: 30,
      y: 55,
      width: 60,
      height: 10,
    });
    (a[0] as Rec)['shapes'] = undefined;
    seed(k.f, k.pageId, [...a, extra]);
    const run = (keepSize: boolean) => {
      const p = planReplaceWithCopy(k.f, [], {
        pageId: k.pageId,
        ids: [a[0]!.id],
        componentId: k.componentId,
        keepSize,
      });
      return {
        p,
        copy: (objectsOf(apply(k.f, p), k.pageId) as Rec)[a[0]!.id],
        w: p.warnings.join('\n'),
      };
    };
    const own = run(false);
    expect(own.copy).toMatchObject({ width: 120, height: 40 });
    expect(own.w).toMatch(
      /component's size \(120×40\), not the drawn one: 300×40 \("btn Delete"\)/,
    );
    expect(own.w).toMatch(/drawn in #ff0000, the component in #0000ff/);
    expect(own.w).toMatch(/no text of the component for "for ever": left out/);
    const kept = run(true);
    expect(kept.copy).toMatchObject({ x: 20, y: 30, width: 300, height: 40 });
    expect(kept.w).not.toMatch(/the drawn one/);
  });

  it('a layout item keeps its place, fill sizing and margin, not the fixed size of the drawing', () => {
    const k = kit();
    const row = frame({
      name: 'Row',
      x: 0,
      y: 0,
      width: 400,
      height: 60,
      layout: 'flex',
      layoutFlexDir: 'row',
    } as never);
    const item = { parentId: row.id, layoutItemMargin: { m1: 1, m2: 2, m3: 3, m4: 4 } };
    const fill = drawing(0, 0, 'A', {
      ...item,
      layoutItemHSizing: 'fill',
      layoutItemVSizing: 'fix',
      layoutItemMaxW: 200,
      layoutItemMaxH: 50,
    });
    seed(k.f, k.pageId, [row, ...fill]);
    const f = apply(
      k.f,
      planReplaceWithCopy(k.f, [], {
        pageId: k.pageId,
        ids: [fill[0]!.id],
        componentId: k.componentId,
      }),
    );
    const c = (objectsOf(f, k.pageId) as Rec)[fill[0]!.id];
    expect(c).toMatchObject({
      layoutItemHSizing: 'fill',
      layoutItemMaxW: 200,
      layoutItemMargin: item.layoutItemMargin,
    });
    expect(c['layoutItemVSizing']).toBeUndefined();
    expect(c['layoutItemMaxH']).toBeUndefined();
  });

  it('inside the main of another component: its copies get the copy too', () => {
    const k = kit();
    const card = frame({ name: 'Card', x: 0, y: 300, width: 200, height: 100 });
    const a = drawing(20, 330, 'Buy', { parentId: card.id });
    seed(k.f, k.pageId, [card, ...a]);
    const c = planCreateComponent(k.f, { pageId: k.pageId, shapeIds: [card.id] });
    let f = apply(k.f, c);
    const i = planInstantiate(f, null, c.componentId, { pageId: k.pageId, x: 500, y: 300 });
    f = apply(f, i);
    const p = planReplaceWithCopy(f, [], {
      pageId: k.pageId,
      ids: [a[0]!.id],
      componentId: k.componentId,
    });
    const post = structuredClone(f);
    applyChanges(post, withComponentSync(f, p.changes).changes);
    for (const at of [card.id, i.copyId]) {
      const [inner, ...others] = kids(post, k.pageId, at);
      expect(others).toEqual([]);
      expect(inner).toMatchObject({ type: 'frame', name: 'Button', componentId: k.componentId });
      expect(words(kids(post, k.pageId, inner!['id'])[0]!)).toEqual(['Buy']);
    }
  });

  it('refuses mains, copies and what is inside one; a selector passes over them', () => {
    const k = kit();
    const a = drawing(20, 30, 'Buy');
    seed(k.f, k.pageId, a);
    const i = planInstantiate(k.f, null, k.componentId, { pageId: k.pageId, x: 500, y: 0 });
    const f = apply(k.f, i);
    const run = (ids: Uuid[], skip = false) =>
      planReplaceWithCopy(f, [], { pageId: k.pageId, ids, componentId: k.componentId, skip });
    expect(() => run([k.main])).toThrow(/is the main of a component/);
    expect(() => run([i.copyId])).toThrow(/already: use swap/);
    expect(() => run([kids(f, k.pageId, i.copyId)[0]!['id']])).toThrow(/inside a component copy/);
    expect(() => run([k.label])).toThrow(/inside this same component/);
    expect(() => run([k.main, i.copyId], true)).toThrow(/main of a component/);
    const p = run([k.main, i.copyId, a[0]!.id, a[2]!.id], true);
    expect(p.copyIds).toEqual([a[0]!.id]);
    expect(p.warnings.join('\n')).toMatch(/not replaced: "Button" .* is the main/);
    expect(p.warnings.join('\n')).toMatch(/inside another layer being replaced/);
  });

  it('a text alone becomes the copy, its words in it', () => {
    const k = kit();
    const t = text({ name: 'Link', text: 'More', x: 5, y: 6, width: 30, height: 16 });
    seed(k.f, k.pageId, [t]);
    const f = apply(
      k.f,
      planReplaceWithCopy(k.f, [], { pageId: k.pageId, ids: [t.id], componentId: k.componentId }),
    );
    expect(words(kids(f, k.pageId, t.id)[0]!)).toEqual(['More']);
  });
});

describe('pairTexts', () => {
  const t = (name: string, fontSize: number, y: number, x = 0.5) => ({
    name,
    text: name,
    fontSize,
    x,
    y,
  });
  it('by layer name, else in order', () => {
    const r = pairTexts(
      [t('Price', 12, 0.1), t('a', 12, 0.5)],
      [t('Title', 12, 0.1), t('price', 12, 0.9)],
    );
    expect(r.pairs.map(([a, b]) => `${a.name}>${b.name}`).sort()).toEqual([
      'Price>price',
      'a>Title',
    ]);
  });
  it('more on one side: the closest in size and place, order kept', () => {
    const r = pairTexts(
      [t('x', 24, 0.2), t('y', 12, 0.8)],
      [t('Eyebrow', 10, 0.05), t('Title', 24, 0.25), t('Meta', 12, 0.9)],
    );
    expect(r.pairs.map(([a, b]) => `${a.name}>${b.name}`).sort()).toEqual(['x>Title', 'y>Meta']);
    expect(r.left.map((s) => s.name)).toEqual(['Eyebrow']);
    const lost = pairTexts([t('x', 24, 0.2), t('y', 12, 0.8)], [t('Title', 24, 0.25)]);
    expect(lost.lost.map((s) => s.name)).toEqual(['y']);
  });
});
