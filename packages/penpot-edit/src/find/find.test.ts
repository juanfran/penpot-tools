import { describe, expect, it } from 'vitest';
import { didYouMean, findShapes, SelectorError } from './find.ts';
import {
  compilePathPattern,
  compilePattern,
  compileTextPattern,
  type Selector,
} from './selector.ts';
import { frame, makeFile, objectsOf, rect, seed, text, uuid } from '../ops/test-helpers.ts';
import type { Uuid } from '../types.ts';

function fixture() {
  const f = makeFile();
  const p = f.pageId;
  const card = frame({ name: 'Card', x: 0, y: 0, width: 300, height: 200 });
  const header = frame({
    name: 'Header',
    parentId: card.id,
    frameId: card.id,
    x: 0,
    y: 0,
    width: 300,
    height: 40,
  });
  const title = text({
    name: 'Title',
    text: 'Team Apple',
    parentId: header.id,
    frameId: header.id,
    x: 10,
    y: 10,
    width: 100,
    height: 20,
  });
  const sub = text({
    name: 'Subtitle',
    text: 'Grow faster',
    color: '#343434',
    parentId: card.id,
    frameId: card.id,
    x: 10,
    y: 60,
    width: 100,
    height: 20,
  });
  const btn = rect({
    name: 'btn-1',
    parentId: card.id,
    frameId: card.id,
    x: 10,
    y: 150,
    width: 80,
    height: 30,
    fills: [{ fillColor: '#FF0000', fillOpacity: 1 }],
    strokes: [
      {
        strokeColor: '#00ff00',
        strokeOpacity: 1,
        strokeWidth: 1,
        strokeAlignment: 'inner',
        strokeStyle: 'solid',
      },
    ],
    appliedTokens: { fill: 'color.primary', r1: 'radius.m' },
    hidden: true,
  });
  const other = frame({ name: 'Other', x: 400, y: 0, width: 100, height: 100 });
  const otherTitle = text({
    name: 'Title',
    text: 'Elsewhere',
    parentId: other.id,
    frameId: other.id,
    x: 410,
    y: 10,
    width: 50,
    height: 20,
    blocked: true,
  });
  seed(f, p, [card, header, title, sub, btn, other, otherTitle]);
  const ids = {
    card: card.id,
    header: header.id,
    title: title.id,
    sub: sub.id,
    btn: btn.id,
    other: other.id,
    otherTitle: otherTitle.id,
  };
  return { f, p, ids };
}

const names = (r: { matches: Array<{ name: string }> }) => r.matches.map((m) => m.name);

describe('patterns', () => {
  it('exact, glob, regex', () => {
    expect(compilePattern('Card')('Card')).toBe(true);
    expect(compilePattern('Card')('card')).toBe(false);
    expect(compilePattern('btn-*')('btn-12')).toBe(true);
    expect(compilePattern('b?n')('btn')).toBe(true);
    expect(compilePattern('Icon/(x)*')('Icon/(x)arrow')).toBe(true); // regex chars escaped in globs
    expect(compilePattern('/^btn-\\d+$/')('btn-1')).toBe(true);
    expect(compilePattern('/^BTN/i')('btn-1')).toBe(true);
  });

  it('paths: suffix match, ** and anchoring', () => {
    const p = compilePathPattern('Card / Header / *');
    expect(p(['Card', 'Header', 'Title'])).toBe(true);
    expect(p(['Page', 'Card', 'Header', 'Title'])).toBe(true);
    expect(p(['Card', 'Header'])).toBe(false);
    expect(compilePathPattern('/Card / *')(['X', 'Card', 'Y'])).toBe(false);
    expect(compilePathPattern('/Card / *')(['Card', 'Y'])).toBe(true);
    expect(compilePathPattern('Card / ** / Title')(['Card', 'Header', 'Title'])).toBe(true);
    expect(compilePathPattern('Card / ** / Title')(['Card', 'Title'])).toBe(true);
    // a bare slash is part of a layer name
    expect(compilePathPattern('Icon/arrow')(['Bar', 'Icon/arrow'])).toBe(true);
  });

  it('paths: a layer name containing " / " is reachable', () => {
    const names = ['Page', 'Cards / Desk card', 'Punta'];
    expect(compilePathPattern('Cards / Desk card')(names.slice(0, 2))).toBe(true);
    expect(compilePathPattern('Cards / Desk card / Punta')(names)).toBe(true);
    expect(compilePathPattern('Desk card / Punta')(names)).toBe(true); // entered at a part
    expect(compilePathPattern('/Page / Cards / Desk card / *')(names)).toBe(true);
    expect(compilePathPattern('/Cards / Desk card / Punta')(names)).toBe(false);
    expect(compilePathPattern('Page / * / Punta')(names)).toBe(true); // * = the whole name
    expect(compilePathPattern('Page / * / * / Punta')(names)).toBe(true); // or one per part
    expect(compilePathPattern('Page / ** / Punta')(names)).toBe(true);
    expect(compilePathPattern('Cards / Desk*')(names.slice(0, 2))).toBe(true);
    // the matched shape is the last layer: a name's leading part is not a match
    expect(compilePathPattern('Page / Cards')(names.slice(0, 2))).toBe(false);
    expect(compilePathPattern('Card / Punta')(['Board', 'Card / Punta'])).toBe(true);
  });
});

describe('findShapes', () => {
  it('by name, in layer-panel order (front first, parents before children)', () => {
    const { f, p } = fixture();
    const r = findShapes(f, { pageId: p, selector: { name: 'Title' } });
    expect(r.matches.map((m) => m.path)).toEqual(['Other / Title', 'Card / Header / Title']);
    expect(r.matches[1]).toMatchObject({
      type: 'text',
      text: 'Team Apple',
      page: 'Page 1',
      pageId: p,
    });
  });

  it('name takes a list: any of them (patterns too), in layer-panel order', () => {
    const { f, p } = fixture();
    const r = findShapes(f, { pageId: p, selector: { name: ['Subtitle', 'btn-*'] } });
    expect(r.matches.map((m) => m.name).sort()).toEqual(['Subtitle', 'btn-1']);
    expect(() => findShapes(f, { selector: { name: [] } })).toThrow(/non-empty list/);
    expect(() => findShapes(f, { selector: { name: ['ok', 3] as never } })).toThrow(
      /expected a string or a list of strings/,
    );
  });

  it('name matches the whole layer name only: never a ` / ` part, even of a copy', () => {
    const f = makeFile();
    const p = f.pageId;
    const card = frame({ name: 'Forecast', x: 0, y: 0, width: 100, height: 50 });
    const tab = frame({ name: 'Nav / Forecast', x: 200, y: 0, width: 100, height: 50 });
    Object.assign(tab as unknown as Record<string, unknown>, {
      componentRoot: true,
      componentId: 'c0000000-0000-4000-8000-000000000001',
      shapeRef: 'c0000000-0000-4000-8000-000000000002',
    });
    const main = frame({ name: 'Cards / Desk card', x: 0, y: 100, width: 100, height: 50 });
    (main as unknown as Record<string, unknown>)['mainInstance'] = true;
    seed(f, p, [card, tab, main]);
    const r = findShapes(f, { pageId: p, selector: { name: 'Forecast' } });
    expect(r.matches.map((m) => m.id)).toEqual([card.id]);
    expect(findShapes(f, { pageId: p, selector: { name: 'Nav / Forecast' } }).matches).toHaveLength(
      1,
    );
    // parts stay reachable explicitly: a glob, or the path syntax
    expect(findShapes(f, { pageId: p, selector: { name: '* / Forecast' } }).total).toBe(1);
    expect(findShapes(f, { pageId: p, selector: { path: 'Forecast' } }).total).toBe(2);
    // nothing has the bare name, two layers have it as a part: did-you-mean points at them
    const other = frame({ name: 'Old / Desk card', x: 0, y: 200, width: 100, height: 50 });
    seed(f, p, [other]);
    const none = findShapes(f, { pageId: p, selector: { name: 'Desk card' } });
    expect(none.total).toBe(0);
    expect(none.suggestions?.map((m) => m.id).sort()).toEqual([main.id, other.id].sort());
    expect(didYouMean(none.suggestions)).toContain('"Cards / Desk card"');
  });

  it('a name no layer has, the last ` / ` part of one layer’s: that layer, and it says so', () => {
    const { f, p, ids } = fixture();
    const names = (selector: Selector) => findShapes(f, { pageId: p, selector });
    objectsOf(f, p)[ids.btn]!.name = 'Card / Small';
    const r = names({ name: 'Small' });
    expect(r.matches.map((m) => m.id)).toEqual([ids.btn]);
    expect(r.notes).toEqual([`"Small" taken as "Card / Small" ${ids.btn}`]);
    objectsOf(f, p)[ids.card]!.name = 'Screens / Main';
    expect(names({ type: 'text', within: { name: 'Main' } }).total).toBe(2);
    // an exact name wins, and two candidates are none
    expect(names({ name: 'Title' }).notes).toBeUndefined();
    objectsOf(f, p)[ids.header]!.name = 'Header / Small';
    expect(names({ name: 'Small' }).total).toBe(0);
    expect(names({ name: 'Small', type: 'rect' }).total).toBe(1);
    objectsOf(f, p)[ids.header]!.name = 'Small';
    expect(names({ name: 'Small' }).matches.map((m) => m.id)).toEqual([ids.header]);
  });

  it('no match: suggests up to 3 layers with a close name', () => {
    const { f, ids } = fixture();
    const r = findShapes(f, { selector: { path: 'Card / title' } });
    expect(r.total).toBe(0);
    expect(r.suggestions?.map((m) => m.id)).toEqual([ids.otherTitle, ids.title, ids.sub]);
    expect(didYouMean(r.suggestions)).toContain(`${ids.title} "Card / Header / Title"`);
    // a typo away (swapped letters) …
    expect(findShapes(f, { selector: { name: 'Hedaer' } }).suggestions?.map((m) => m.id)).toEqual([
      ids.header,
    ]);
    expect(findShapes(f, { selector: { name: 'Titel' } }).suggestions?.map((m) => m.id)).toContain(
      ids.title,
    );
    // … but not a different word
    expect(findShapes(f, { selector: { name: 'Footer' } }).suggestions).toBeUndefined();
    expect(findShapes(f, { selector: { name: 'BTN*' } }).suggestions?.[0]?.id).toBe(ids.btn);
    expect(findShapes(f, { selector: { name: 'Title' } }).suggestions).toBeUndefined();
  });

  it('by path, type alias and text', () => {
    const { f, p, ids } = fixture();
    expect(
      findShapes(f, { selector: { path: 'Card / Header / *' } }).matches.map((m) => m.id),
    ).toEqual([ids.title]);
    expect(names(findShapes(f, { selector: { type: 'board' } }))).toEqual([
      'Other',
      'Card',
      'Header',
    ]);
    expect(names(findShapes(f, { selector: { text: 'apple' } }))).toEqual(['Title']);
    expect(names(findShapes(f, { selector: { text: '/^Grow/' } }))).toEqual(['Subtitle']);
    expect(
      findShapes(f, { pageId: p, selector: { type: ['rect', 'text'], within: ids.card } }).total,
    ).toBe(3);
  });

  it('text: `*` is a wildcard over the whole text, a literal one still matches', () => {
    const { f, p, ids } = fixture();
    const by = (t: string) =>
      findShapes(f, { pageId: p, selector: { text: t } }).matches.map((m) => m.id);
    expect(by('*APPLE*')).toEqual([ids.title]);
    expect(by('team*')).toEqual([ids.title]);
    expect(by('apple*')).toEqual([]);
    expect(by('apple')).toEqual([ids.title]);
    expect(compileTextPattern('5 * 3')('is 5 * 3?')).toBe(true);
    expect(compileTextPattern('*(new)*')('A (NEW) one')).toBe(true);
  });

  it('by applied token and color (text fills, tolerance, strokes)', () => {
    const { f } = fixture();
    expect(names(findShapes(f, { selector: { token: 'color.*' } }))).toEqual(['btn-1']);
    expect(names(findShapes(f, { selector: { token: 'color.primary', tokenAttr: 'r1' } }))).toEqual(
      [],
    );
    expect(names(findShapes(f, { selector: { tokenAttr: 'r1' } }))).toEqual(['btn-1']);
    expect(names(findShapes(f, { selector: { fill: '#ff0000' } }))).toEqual(['btn-1']);
    expect(names(findShapes(f, { selector: { fill: '#333' } }))).toEqual(['Title', 'Title']);
    expect(names(findShapes(f, { selector: { fill: { color: '#333', tolerance: 3 } } }))).toEqual([
      'Title',
      'Subtitle',
      'Title',
    ]);
    expect(names(findShapes(f, { selector: { stroke: '#0F0' } }))).toEqual(['btn-1']);
    expect(names(findShapes(f, { selector: { color: '#0f0' } }))).toEqual(['btn-1']);
  });

  it('within / childOf with selectors, flags, any, limit', () => {
    const { f, ids } = fixture();
    expect(names(findShapes(f, { selector: { type: 'text', within: { name: 'Card' } } }))).toEqual([
      'Subtitle',
      'Title',
    ]);
    expect(names(findShapes(f, { selector: { type: 'text', childOf: { name: 'Card' } } }))).toEqual(
      ['Subtitle'],
    );
    expect(names(findShapes(f, { selector: { hidden: true } }))).toEqual(['btn-1']);
    expect(names(findShapes(f, { selector: { locked: true } }))).toEqual(['Title']);
    expect(
      names(findShapes(f, { selector: { any: [{ name: 'Header' }, { name: 'Other' }] } })),
    ).toEqual(['Other', 'Header']);
    const lim = findShapes(f, { selector: { type: 'text', limit: 1 } });
    // total counts every match; nothing left to page in the selector's first 1
    expect(lim).toMatchObject({ total: 3, truncated: false });
    expect(lim.matches).toHaveLength(1);
    expect(findShapes(f, { selector: { within: ids.other } }).matches.map((m) => m.id)).toEqual([
      ids.otherTitle,
    ]);
  });

  it('id / ids (inside any too) and offset paging', () => {
    const { f, ids } = fixture();
    const idsOf = (sel: Parameters<typeof findShapes>[1]) =>
      findShapes(f, sel).matches.map((m) => m.id);
    expect(idsOf({ selector: { id: ids.other } })).toEqual([ids.other]);
    expect(
      idsOf({ selector: { any: [{ id: ids.otherTitle }, { ids: [ids.other] }] } }).sort(),
    ).toEqual([ids.other, ids.otherTitle].sort());
    expect(idsOf({ selector: { ids: [ids.other, ids.otherTitle], type: 'text' } })).toEqual([
      ids.otherTitle,
    ]);
    expect(() => findShapes(f, { selector: { ids: [] } })).toThrow(/ids: expected a non-empty/);
    const all = findShapes(f, { selector: { type: 'text' } }).matches.map((m) => m.id);
    const p2 = findShapes(f, { selector: { type: 'text' }, limit: 2, offset: 1 });
    expect(p2.matches.map((m) => m.id)).toEqual(all.slice(1, 3));
    expect(p2).toMatchObject({ total: 3, truncated: false });
    expect(findShapes(f, { selector: { type: 'text' }, limit: 1, offset: 1 }).truncated).toBe(true);
    // selector.limit keeps the first N matches; limit / offset page through them
    expect(findShapes(f, { selector: { type: 'text', limit: 1 }, limit: 50 }).matches).toHaveLength(
      1,
    );
    expect(findShapes(f, { selector: { type: 'text', limit: 3 }, limit: 2 }).matches).toHaveLength(
      2,
    );
    const firstTwo = findShapes(f, { selector: { type: 'text', limit: 2 }, offset: 1, limit: 5 });
    expect(firstTwo.matches.map((m) => m.id)).toEqual(all.slice(1, 2));
    expect(firstTwo).toMatchObject({ total: 3, truncated: false });
    expect(findShapes(f, { selector: { type: 'text', limit: 2 }, offset: 2 }).matches).toHaveLength(
      0,
    );
    // offset is the call's, never the selector's
    expect(() => findShapes(f, { selector: { type: 'text', offset: 1 } as never })).toThrow(
      /selector\.offset: not a selector key; pass offset next to the selector/,
    );
  });

  it('components: main / copy / by name', () => {
    const { f, p, ids } = fixture();
    const compId = uuid() as Uuid;
    const objs = f.data.pagesIndex[p]!.objects as unknown as Record<
      string,
      Record<string, unknown>
    >;
    Object.assign(objs[ids.header]!, {
      componentId: compId,
      componentFile: f.id,
      componentRoot: true,
      mainInstance: true,
    });
    Object.assign(objs[ids.other]!, {
      componentId: compId,
      componentFile: f.id,
      componentRoot: true,
      shapeRef: ids.header,
    });
    (f.data as unknown as Record<string, unknown>)['components'] = {
      [compId]: {
        id: compId,
        name: 'Header',
        path: 'Layout',
        mainInstanceId: ids.header,
        mainInstancePage: p,
      },
    };
    expect(names(findShapes(f, { selector: { component: 'main' } }))).toEqual(['Header']);
    expect(names(findShapes(f, { selector: { component: 'copy' } }))).toEqual(['Other']);
    expect(names(findShapes(f, { selector: { component: { name: 'Layout / Header' } } }))).toEqual([
      'Other',
      'Header',
    ]);
    expect(names(findShapes(f, { selector: { component: true, name: 'Other' } }))).toEqual([
      'Other',
    ]);
    expect(findShapes(f, { selector: { component: 'copy' } }).matches[0]!.component).toBe('copy');
    // false: plain layers; inside a main matches, inside a copy does not
    Object.assign(objs[ids.otherTitle]!, { shapeRef: ids.title });
    expect(names(findShapes(f, { selector: { component: false, type: 'frame' } }))).toEqual([
      'Card',
    ]);
    expect(names(findShapes(f, { selector: { component: false, name: 'Title' } }))).toEqual([
      'Title',
    ]);
    expect(findShapes(f, { selector: { component: false, name: 'Title' } }).matches[0]!.id).toBe(
      ids.title,
    );
  });

  it('has: a descendant matching a selector (the copy holding a text)', () => {
    const { f } = fixture();
    expect(names(findShapes(f, { selector: { has: { text: 'team apple' } } }))).toEqual([
      'Card',
      'Header',
    ]);
    expect(
      names(findShapes(f, { selector: { type: 'frame', has: { text: 'Elsewhere' } } })),
    ).toEqual(['Other']);
    // ANDed with the rest; nested `has`
    expect(
      names(findShapes(f, { selector: { name: 'Card', has: { has: { name: 'Title' } } } })),
    ).toEqual(['Card']);
    expect(findShapes(f, { selector: { has: { name: 'Nope' } } }).total).toBe(0);
    // the shape itself is not its own descendant
    expect(names(findShapes(f, { selector: { name: 'Title', has: { name: 'Title' } } }))).toEqual(
      [],
    );
    expect(() => findShapes(f, { selector: { has: 'x' as never } })).toThrow(/has: expected/);
    expect(() => findShapes(f, { selector: { has: { nmae: 1 } as never } })).toThrow(
      /selector\.has: unknown key/,
    );
  });

  it('rejects bad selectors with readable errors', () => {
    const { f } = fixture();
    expect(() => findShapes(f, { selector: { nmae: 'x' } as never })).toThrow(/unknown key "nmae"/);
    expect(() => findShapes(f, { selector: { name: '/(/' } })).toThrow(SelectorError);
    expect(() => findShapes(f, { selector: { fill: 'red' } })).toThrow(/hex color/);
    expect(() => findShapes(f, { selector: { type: 'square' as never } })).toThrow(
      /unknown shape type/,
    );
    expect(() => findShapes(f, { pageId: uuid() as Uuid, selector: {} })).toThrow(/not found/);
  });

  it('limit: top level only, a positive whole number', () => {
    const { f, p } = fixture();
    expect(findShapes(f, { pageId: p, selector: { type: 'text', limit: 2 } }).matches).toHaveLength(
      2,
    );
    for (const bad of [0, 1.5, '2']) {
      expect(() => findShapes(f, { selector: { type: 'text', limit: bad as number } })).toThrow(
        /selector\.limit: expected a positive whole number/,
      );
    }
    // capped like find's own limit
    expect(findShapes(f, { selector: { type: 'text', limit: 500 } }).matches).toHaveLength(3);
    expect(() => findShapes(f, { selector: { type: 'text', limit: 501 } })).toThrow(
      /selector\.limit: at most 500/,
    );
    // in a sub-selector it would cap nothing: refused, saying where it goes
    for (const sel of [
      { any: [{ type: 'text', limit: 1 }] },
      { within: { name: 'Card', limit: 1 } },
      { childOf: { name: 'Card', limit: 1 } },
      { has: { type: 'text', limit: 1 } },
    ]) {
      expect(() => findShapes(f, { selector: sel as never })).toThrow(
        /limit: limit caps the whole selector's matches; put it at the top level/,
      );
    }
  });
});

describe('font and fontSize', () => {
  const sample = () => {
    const f = makeFile();
    const inter = text({ name: 'Inter 16', text: 'a' });
    const mixed = text({ name: 'Mixed', text: 'b' });
    const plain = text({ name: 'Default', text: 'c' });
    const leaf = (s: unknown) =>
      (s as { content: { children: any[] } }).content.children[0].children[0].children;
    Object.assign(leaf(inter)[0], { fontId: 'gfont-inter', fontFamily: 'Inter', fontSize: '16' });
    leaf(mixed).push({ ...leaf(mixed)[0], text: 'B', fontId: 'gfont-inter', fontFamily: 'Inter' });
    Object.assign(leaf(mixed)[0], { fontSize: '24' });
    // no font of its own: Penpot's default
    const bare = leaf(plain)[0];
    for (const k of ['fontId', 'fontFamily', 'fontSize']) delete bare[k];
    const para = (plain as any).content.children[0].children[0];
    for (const k of ['fontId', 'fontFamily', 'fontSize']) delete para[k];
    seed(f, f.pageId, [inter, mixed, plain, rect({ name: 'Box' })]);
    return (selector: Selector) => names(findShapes(f, { selector })).sort();
  };

  it('by family, id or display name, any case, glob or regex', () => {
    const by = sample();
    expect(by({ font: 'inter' })).toEqual(['Inter 16', 'Mixed']);
    expect(by({ font: 'gfont-inter' })).toEqual(['Inter 16', 'Mixed']);
    expect(by({ font: 'Source Sans Pro' })).toEqual(['Default', 'Mixed']);
    expect(by({ font: 'source*' })).toEqual(['Default', 'Mixed']);
    expect(by({ font: '/^Int/' })).toEqual(['Inter 16', 'Mixed']);
    expect(by({ font: 'Roboto' })).toEqual([]);
  });

  it('by size, exact or a range; with a font, on the same run', () => {
    const by = sample();
    expect(by({ fontSize: 16 })).toEqual(['Inter 16']);
    expect(by({ fontSize: '14px' })).toEqual(['Default', 'Mixed']);
    expect(by({ fontSize: { min: 16 } })).toEqual(['Inter 16', 'Mixed']);
    expect(by({ fontSize: { min: 15, max: 20 } })).toEqual(['Inter 16']);
    expect(by({ font: 'Inter', fontSize: 24 })).toEqual([]);
    expect(by({ font: 'Inter', fontSize: 14 })).toEqual(['Mixed']);
  });

  it('refuses what is no size or font', () => {
    const by = sample();
    for (const bad of ['big', {}, { min: '3' }, { from: 3 }, ''])
      expect(() => by({ fontSize: bad as never })).toThrow(/fontSize: expected px/);
    expect(() => by({ font: 3 as never })).toThrow(/font: expected a string/);
  });
});
