import { describe, expect, it } from 'vitest';
import { planCreateComponent, planInstantiate, planOverride } from '../components/index.ts';
import { withComponentSync } from '../components/sync.ts';
import { applied as applyPlan } from '../testing/apply-plan.ts';
import type { ReplicaFile, Shape, Uuid } from '../types.ts';
import { planEdit } from './plan.ts';
import {
  frame,
  makeFile,
  obj,
  objectsOf,
  rect,
  roundTrip,
  seed,
  text,
  textContent,
  uuid,
} from './test-helpers.ts';
import { applyChanges } from '../apply/index.ts';
import type { EditOp } from './types.ts';

type Rec = Record<string, any>;

const RED = '#ff0000';
const solid = (fillColor: string, fillOpacity = 1) => ({ fillColor, fillOpacity });
const stroke = (strokeColor: string) => ({
  strokeColor,
  strokeOpacity: 0.5,
  strokeWidth: 2,
  strokeAlignment: 'inner',
  strokeStyle: 'solid',
});

/** A second page of `f` with `shapes`. */
function addPage(f: ReplicaFile, name: string, shapes: Shape[]): Uuid {
  const id = uuid();
  applyChanges(f, [{ type: 'add-page', id, name }] as never);
  seed(f, id, shapes);
  return id;
}

/** The edit as Penpot ends up with it: copies synced. */
function edit(f: ReplicaFile, ops: EditOp[], pageId = f.data.pages[0]!) {
  const plan = planEdit(f, { pageId, ops });
  roundTrip(f, plan);
  const post = structuredClone(f);
  applyChanges(post, withComponentSync(f, plan.changes).changes);
  return { plan, post, r: plan.results[0]!, warnings: plan.warnings.join('\n') };
}

const runs = (s: Rec): string[] =>
  s['content'].children[0].children.map((p: Rec) =>
    p['children'].map((r: Rec) => r['text']).join('|'),
  );

/** A text of one paragraph with these runs, each in its colour. */
function runText(list: Array<[string, string]>, opts: Rec = {}): Shape {
  const s = text({ text: '', x: 0, y: 0, width: 200, height: 20, ...opts }) as unknown as Rec;
  s['content'].children[0].children[0].children = list.map(
    ([t, c]) => (textContent(t, c) as Rec)['children'][0].children[0].children[0],
  );
  return s as unknown as Shape;
}

describe('replace-color', () => {
  it('fills, strokes, shadows, gradient stops and text runs; the rest of each paint kept', () => {
    const f = makeFile();
    const box = rect({
      name: 'Box',
      fills: [solid('#FF0000', 0.4), solid('#00ff00')],
      strokes: [stroke(RED)],
      shadow: [
        {
          id: uuid(),
          style: 'drop-shadow',
          offsetX: 0,
          offsetY: 2,
          blur: 4,
          spread: 0,
          hidden: false,
          color: { color: RED, opacity: 0.2 },
        },
      ],
    });
    const gradient = rect({
      name: 'Gradient',
      fills: [
        {
          fillOpacity: 1,
          fillColorGradient: {
            type: 'linear',
            startX: 0,
            startY: 0,
            endX: 1,
            endY: 1,
            width: 1,
            stops: [
              { color: RED, opacity: 0.5, offset: 0 },
              { color: '#ffffff', opacity: 1, offset: 1 },
            ],
          },
        },
      ],
    });
    const label = runText([
      ['Buy ', RED],
      ['now', '#111111'],
    ]);
    (label as unknown as Rec)['positionData'] = [
      { x: 0, y: 17, width: 20, height: 17, text: 'Buy ', fills: [solid(RED)] },
      { x: 20, y: 17, width: 20, height: 17, text: 'now', fills: [solid('#111111')] },
    ];
    const other = rect({ name: 'Other', fills: [solid('#fe0000')] });
    seed(f, f.pageId, [box, gradient, label, other]);

    const { post, r } = edit(f, [{ op: 'replace-color', from: 'red', to: '#00F' }]);
    const at = (s: Shape) => obj(post, f.pageId, s.id);
    expect(at(box)['fills']).toEqual([solid('#0000ff', 0.4), solid('#00ff00')]);
    expect(at(box)['strokes']).toEqual([stroke('#0000ff')]);
    expect(at(box)['shadow'][0].color).toEqual({ color: '#0000ff', opacity: 0.2 });
    expect(at(gradient)['fills'][0].fillColorGradient.stops[0]).toMatchObject({
      color: '#0000ff',
      opacity: 0.5,
    });
    const leaves = at(label)['content'].children[0].children[0].children;
    expect(leaves.map((l: Rec) => l['fills'][0].fillColor)).toEqual(['#0000ff', '#111111']);
    expect(at(label)['positionData'].map((p: Rec) => p['fills'][0].fillColor)).toEqual([
      '#0000ff',
      '#111111',
    ]);
    expect(at(other)['fills']).toEqual([solid('#fe0000')]);
    expect(r.targets.sort()).toEqual([box.id, gradient.id, label.id].sort());
    expect(r.note).toBe(
      '#ff0000 → #0000ff: 1 text colour, 2 fills, 1 stroke, 1 shadow in 3 layers',
    );
  });

  it('an opacity in `to` is written; tolerance takes close colours', () => {
    const f = makeFile();
    const a = rect({ fills: [solid('#fe0101', 0.9)] });
    seed(f, f.pageId, [a]);
    const { post } = edit(f, [
      { op: 'replace-color', from: RED, to: 'rgba(0, 0, 255, 0.25)', tolerance: 4 },
    ]);
    expect(obj(post, f.pageId, a.id)['fills']).toEqual([solid('#0000ff', 0.25)]);
  });

  it('nothing uses it: says so and names the close colours; other pages are pointed at', () => {
    const f = makeFile();
    seed(f, f.pageId, [rect({ fills: [solid('#fe0101')] })]);
    addPage(f, 'Two', [rect({ fills: [solid(RED)] })]);
    const { plan, warnings, r } = edit(f, [{ op: 'replace-color', from: RED, to: '#00f' }]);
    expect(plan.changes).toEqual([]);
    expect(warnings).toMatch(/no layer uses #ff0000 here; close to it: #fe0101/);
    expect(r.note).toMatch(/1 more layer on other pages: allPages: true/);
  });

  it('the opacity of `from` is said not to count; an explicit one in `to`, also 1, is written; same colour: nothing', () => {
    const f = makeFile();
    const box = rect({ name: 'Box', fills: [solid(RED, 0.4)] });
    seed(f, f.data.pages[0]!, [box]);
    const run = (from: string, to: string) => {
      const e = edit(f, [{ op: 'replace-color', from, to }]);
      return { ...e, fills: (objectsOf(e.post, f.data.pages[0]!) as Rec)[box.id]['fills'] };
    };
    const low = run('rgba(255, 0, 0, 0.1)', '#00f');
    expect(low.fills).toEqual([solid('#0000ff', 0.4)]);
    expect(low.warnings).toMatch(/opacity of from \(0\.1\) is not compared/);
    for (const to of ['#0000ffff', '#00ff', 'rgba(0, 0, 255, 1)', 'rgb(0 0 255 / 1)'])
      expect(run(RED, to).fills, to).toEqual([solid('#0000ff', 1)]);
    expect(run(RED, 'rgb(0, 0, 255)').fills).toEqual([solid('#0000ff', 0.4)]);
    const same = planEdit(f, {
      pageId: f.data.pages[0]!,
      ops: [{ op: 'replace-color', from: RED, to: 'red' }],
    });
    expect(same.changes).toEqual([]);
    expect(same.warnings.join()).toMatch(/same colour/);
  });

  it('allPages with a selector: `limit` counts over the file', () => {
    const f = makeFile();
    const box = () => rect({ name: 'Box', fills: [solid(RED)] });
    seed(f, f.data.pages[0]!, [box()]);
    addPage(f, 'Two', [box()]);
    const { r } = edit(f, [
      {
        op: 'replace-color',
        from: RED,
        to: '#00f',
        allPages: true,
        selector: { name: 'Box', limit: 1 },
      },
    ]);
    expect(r.targets).toHaveLength(1);
  });

  it('allPages: the whole file; a selector narrows it on every page', () => {
    const f = makeFile();
    const one = rect({ name: 'Bar', fills: [solid(RED)] });
    const two = rect({ name: 'Bar', fills: [solid(RED)] });
    const three = rect({ name: 'Dot', fills: [solid(RED)] });
    seed(f, f.pageId, [one]);
    const p2 = addPage(f, 'Two', [two, three]);
    const all = edit(f, [{ op: 'replace-color', from: RED, to: '#00f', allPages: true }]);
    expect(all.r).toMatchObject({ targets: [one.id, three.id, two.id], pages: [f.pageId, p2] });
    expect(all.r.note).toMatch(/3 fills in 3 layers on 2 pages \("Page 1" 1, "Two" 2\)/);
    const bars = edit(f, [
      { op: 'replace-color', from: RED, to: '#00f', allPages: true, selector: { name: 'Bar' } },
    ]);
    expect(bars.r.targets).toEqual([one.id, two.id]);
    // found on one page only: no failure
    const dots = edit(f, [
      { op: 'replace-color', from: RED, to: '#00f', allPages: true, selector: { name: 'Dot' } },
    ]);
    expect(dots.r.targets).toEqual([three.id]);
    expect(() =>
      edit(f, [{ op: 'replace-color', from: RED, to: '#00f', allPages: true, ids: one.id }]),
    ).toThrow(/ids .* or allPages/);
    expect(() =>
      edit(f, [
        { op: 'replace-color', from: RED, to: '#00f', allPages: true, selector: { name: 'Nope' } },
      ]),
    ).toThrow(/matched no shape on any page/);
  });

  it('ids: the subtrees of those layers only', () => {
    const f = makeFile();
    const card = frame({ name: 'Card' });
    const inside = rect({ parentId: card.id, frameId: card.id, fills: [solid(RED)] });
    const outside = rect({ fills: [solid(RED)] });
    seed(f, f.pageId, [card, inside, outside]);
    const { r } = edit(f, [{ op: 'replace-color', from: RED, to: '#00f', ids: card.id }]);
    expect(r.targets).toEqual([inside.id]);
    expect(r.note).not.toMatch(/other pages/);
  });

  it('a colour given by a token or a library colour is left and named; linked: true unlinks it', () => {
    const f = makeFile();
    const colorId = uuid();
    (f.data as unknown as Rec)['colors'] = {
      [colorId]: { id: colorId, name: 'Red', path: 'Brand', color: RED, opacity: 1 },
    };
    const byToken = rect({ fills: [solid(RED)], appliedTokens: { fill: 'color.danger', r1: 'r' } });
    const byAsset = rect({
      fills: [{ ...solid(RED), fillColorRefId: colorId, fillColorRefFile: f.id }],
    });
    const gone = rect({
      fills: [{ ...solid(RED), fillColorRefId: uuid(), fillColorRefFile: f.id }],
    });
    seed(f, f.pageId, [byToken, byAsset, gone]);
    const kept = edit(f, [{ op: 'replace-color', from: RED, to: '#00f' }]);
    // a reference to a deleted library colour is no link
    expect(kept.r.targets).toEqual([gone.id]);
    expect(obj(kept.post, f.pageId, gone.id)['fills']).toEqual([solid('#0000ff')]);
    expect(kept.warnings).toMatch(/token \{color\.danger\} \(tokens \{op:"update-token"\}\) in 1/);
    expect(kept.warnings).toMatch(
      /library colour "Brand \/ Red" \(library \{op:"update-color"\}\)/,
    );
    const all = edit(f, [{ op: 'replace-color', from: RED, to: '#00f', linked: true }]);
    expect(obj(all.post, f.pageId, byToken.id)).toMatchObject({
      fills: [solid('#0000ff')],
      appliedTokens: { r1: 'r' },
    });
    expect(obj(all.post, f.pageId, byAsset.id)['fills']).toEqual([solid('#0000ff')]);
  });

  it('only the first fill is the token’s', () => {
    const f = makeFile();
    const s = rect({
      fills: [solid('#111111'), solid(RED)],
      appliedTokens: { fill: 'color.ink' },
    });
    seed(f, f.pageId, [s]);
    const { post } = edit(f, [{ op: 'replace-color', from: RED, to: '#00f', linked: true }]);
    expect(obj(post, f.pageId, s.id)).toMatchObject({
      fills: [solid('#111111'), solid('#0000ff')],
      appliedTokens: { fill: 'color.ink' },
    });
  });

  it('names a canvas of that colour; refuses what is no colour', () => {
    const f = makeFile();
    (f.data.pagesIndex[f.pageId] as unknown as Rec)['background'] = RED;
    seed(f, f.pageId, [rect({ fills: [solid(RED)] })]);
    expect(edit(f, [{ op: 'replace-color', from: RED, to: '#00f' }]).r.note).toMatch(
      /also the canvas of "Page 1": pages \{op:"set-background"\}/,
    );
    expect(() => edit(f, [{ op: 'replace-color', from: RED, to: 'brand' }])).toThrow(
      /op #0 \(replace-color\): to: expected a colour/,
    );
  });
});

describe('replace-text', () => {
  const page = (...shapes: Shape[]) => {
    const f = makeFile();
    seed(f, f.pageId, shapes);
    return f;
  };
  const one = (s: Shape, op: Omit<Extract<EditOp, { op: 'replace-text' }>, 'op'>) => {
    const f = page(s);
    const out = edit(f, [{ op: 'replace-text', ...op }]);
    return { ...out, s: obj(out.post, f.pageId, s.id) };
  };

  it('any case, every time, in every text; the name follows while it was the text', () => {
    const a = text({ text: 'Acme and ACME' });
    const b = text({ text: 'By acme', name: 'Footer' });
    const f = page(a, b, text({ text: 'Other' }));
    const { post, r } = edit(f, [{ op: 'replace-text', find: 'acme', replace: 'Zeta' }]);
    expect(obj(post, f.pageId, a.id)).toMatchObject({ name: 'Zeta and Zeta' });
    expect(runs(obj(post, f.pageId, a.id))).toEqual(['Zeta and Zeta']);
    expect(obj(post, f.pageId, a.id)['positionData']).toBeUndefined();
    expect(obj(post, f.pageId, b.id)).toMatchObject({ name: 'Footer' });
    expect(r.note).toBe(
      '"acme" → "Zeta": 3 times in 2 layers · e.g. "By acme" → "By Zeta"; "Acme and ACME" → "Zeta and Zeta"',
    );
  });

  it('each run keeps its style; a match across runs takes the style it starts in', () => {
    const s = runText([
      ['Buy ', RED],
      ['no', '#00ff00'],
      ['w, buy later', '#0000ff'],
    ]);
    const out = one(s, { find: 'buy now', replace: 'Get it' }).s;
    expect(runs(out)).toEqual(['Get it|, buy later']);
    expect(
      out['content'].children[0].children[0].children.map((r: Rec) => r['fills'][0].fillColor),
    ).toEqual([RED, '#0000ff']);
    // neighbours in the same text
    expect(runs(one(s, { find: 'buy', replace: 'Get' }).s)).toEqual(['Get |no|w, Get later']);
  });

  it('matchCase, wholeWord and /regex/ with groups', () => {
    const s = text({ text: 'Cat, cat, concat, gato' });
    expect(runs(one(s, { find: 'cat', replace: 'dog', matchCase: true }).s)).toEqual([
      'Cat, dog, condog, gato',
    ]);
    expect(runs(one(s, { find: 'cat', replace: 'dog', wholeWord: true }).s)).toEqual([
      'dog, dog, concat, gato',
    ]);
    expect(
      runs(
        one(text({ text: '12,50 € y 3,00 €' }), { find: '/(\\d+),(\\d+) €/', replace: '€$1.$2' }).s,
      ),
    ).toEqual(['€12.50 y €3.00']);
    // a plain find takes `$1` as written
    expect(runs(one(text({ text: 'cost' }), { find: 'cost', replace: '$1' }).s)).toEqual(['$1']);
    // accented letters are letters
    expect(
      runs(
        one(text({ text: 'año an' }), { find: 'a', replace: 'x', wholeWord: true, matchCase: true })
          .s,
      ),
    ).toEqual(['año an']);
  });

  it('regex: escapes unicode mode refuses, and $10 with one group, as JavaScript', () => {
    const f = makeFile();
    const t = text({ text: 'Acme-x', x: 0, y: 0, width: 100, height: 20 });
    seed(f, f.data.pages[0]!, [t]);
    const { post } = edit(f, [
      { op: 'replace-text', find: "/(Acme)\\-[\\-x\\']/", replace: '$10' },
    ]);
    expect(runs((objectsOf(post, f.data.pages[0]!) as Rec)[t.id])).toEqual(['Acme0']);
  });

  it('a line break in the replacement starts a paragraph; one in `find` is refused', () => {
    const s = one(text({ text: 'Hello world' }), { find: ' ', replace: '\n' }).s;
    expect(runs(s)).toEqual(['Hello', 'world']);
    expect(() => one(text({ text: 'a' }), { find: 'a\nb', replace: 'c' })).toThrow(
      /one paragraph|stays in one/,
    );
    expect(() => one(text({ text: 'a' }), { find: '/(/', replace: 'c' })).toThrow(
      /invalid regular/,
    );
    expect(() => one(text({ text: 'a' }), { find: '', replace: 'c' })).toThrow(/find: expected/);
  });

  it('removing the whole text leaves it empty, warned; no match says so', () => {
    const gone = one(text({ text: 'Draft' }), { find: 'draft', replace: '' });
    expect(runs(gone.s)).toEqual(['']);
    expect(gone.s['name']).toBe('Draft');
    expect(gone.warnings).toMatch(/1 text left empty/);
    const none = one(text({ text: 'Draft' }), { find: 'nope', replace: 'x' });
    expect(none.plan.changes).toEqual([]);
    expect(none.warnings).toMatch(/no text here has "nope"/);
  });
});

/** Button main (Bg red, Label "Buy") on page 1; copies a (plain) and b (own Bg red-ish, own text). */
function kit(copyPage?: string) {
  let f: ReplicaFile = makeFile();
  const pageId = f.data.pages[0]!;
  const btn = frame({ name: 'Button', width: 120, height: 40, fills: [] });
  const inBtn = { parentId: btn.id, frameId: btn.id };
  const bg = rect({ name: 'Bg', ...inBtn, width: 120, height: 40, fills: [solid(RED)] });
  const label = text({ text: 'Buy', ...inBtn, x: 10, y: 10, width: 80, height: 20 });
  seed(f, pageId, [btn, bg, label]);
  const c = planCreateComponent(f, { pageId, shapeIds: [btn.id] });
  f = applyPlan(f, c);
  const other = copyPage ? addPage(f, copyPage, []) : pageId;
  const copy = (x: number) => {
    const i = planInstantiate(f, null, c.componentId, { pageId: other, x, y: 0 });
    f = applyPlan(f, i);
    return (objectsOf(f, other)[i.copyId]!['shapes'] as Uuid[]).map((k) => k);
  };
  const a = copy(400);
  const b = copy(600);
  f = applyPlan(f, planOverride(f, b[0]!, { fills: [solid(RED, 0.5)] }));
  f = applyPlan(f, planOverride(f, b[1]!, { text: 'Buy it' }));
  return { f, pageId, other, bg: bg.id, label: label.id, a, b };
}

describe('replace in component copies', () => {
  it('a copy that follows its main is left to the sync and keeps following it', () => {
    const k = kit();
    const { post, r } = edit(k.f, [{ op: 'replace-color', from: RED, to: '#00f' }]);
    expect(r.targets.sort()).toEqual([k.bg, k.b[0]].sort());
    expect(r.note).toMatch(/1 layer of component copies follows its main/);
    const o = objectsOf(post, k.pageId) as Rec;
    expect(o[k.a[0]!]).toMatchObject({ fills: [solid('#0000ff')] });
    expect(o[k.a[0]!]['touched'] ?? []).toEqual([]);
    expect(o[k.b[0]!]['fills']).toEqual([solid('#0000ff', 0.5)]);
  });

  it('text: the same, own texts changed in place', () => {
    const k = kit();
    const { post, warnings } = edit(k.f, [{ op: 'replace-text', find: 'buy', replace: 'Get' }]);
    const o = objectsOf(post, k.pageId) as Rec;
    expect(runs(o[k.a[1]!])).toEqual(['Get']);
    expect(o[k.a[1]!]['touched'] ?? []).toEqual([]);
    expect(runs(o[k.b[1]!])).toEqual(['Get it']);
    expect(warnings).not.toMatch(/overrides/);
  });

  it('several ops in one call: each sees the copies with what the one before did to their main', () => {
    const k = kit();
    const { post, warnings } = edit(k.f, [
      { op: 'set', ids: k.label, props: { text: 'Buy Acme now' } },
      { op: 'replace-text', find: 'acme now', replace: 'Zeta today' },
      { op: 'replace-text', find: 'acme', replace: 'Zeta' },
      { op: 'replace-text', find: 'buy', replace: 'Get' },
      { op: 'replace-color', from: RED, to: '#00f' },
      { op: 'replace-color', from: '#00f', to: '#0f0', ids: k.a[0]! },
    ]);
    const o = objectsOf(post, k.pageId) as Rec;
    expect(runs(o[k.label])).toEqual(['Get Zeta today']);
    expect(runs(o[k.a[1]!])).toEqual(['Get Zeta today']);
    expect(o[k.a[1]!]['touched'] ?? []).toEqual([]);
    expect(runs(o[k.b[1]!])).toEqual(['Get it']);
    // the last op names the copy: its own colour from there on
    expect(o[k.a[0]!]).toMatchObject({ fills: [solid('#00ff00')] });
    expect(o[k.a[0]!]['touched']).toEqual(['fill-group']);
    expect(warnings).toMatch(/1 layer of component copies changed as overrides/);
  });

  it('the main on another page: overrides, said; allPages changes the main instead', () => {
    const k = kit('Screens');
    const here = edit(k.f, [{ op: 'replace-color', from: RED, to: '#00f' }], k.other);
    expect(here.r.targets.sort()).toEqual([k.a[0], k.b[0]].sort());
    expect(here.warnings).toMatch(/1 layer of component copies changed as overrides.*"Button"/);
    const all = edit(
      k.f,
      [{ op: 'replace-color', from: RED, to: '#00f', allPages: true }],
      k.other,
    );
    expect(all.warnings).not.toMatch(/overrides/);
    expect((objectsOf(all.post, k.other) as Rec)[k.a[0]!]).toMatchObject({
      fills: [solid('#0000ff')],
    });
  });

  // before 2.21 such a copy takes nothing from a main whose paragraphs or runs change
  it.each<[string, string, string, string[]]>([
    ['a line break', ' ', '\n', ['Buy', 'now']],
    ['a match across runs', 'buy now', 'Get', ['Get']],
  ])('a copy text with its own colour: %s in its main reaches it', (_, find, replace, want) => {
    const k = kit();
    const o = objectsOf(k.f, k.pageId) as Rec;
    for (const id of [k.label, k.a[1]!]) {
      const p = o[id]['content'].children[0].children[0];
      const leaf = { ...p.children[0] };
      if (id !== k.label) leaf.fills = [solid('#00ff00')];
      p.children = [
        { ...leaf, text: 'Buy ' },
        { ...leaf, text: 'now' },
      ];
    }
    o[k.a[1]!]['touched'] = ['content-group', 'text-content-attribute'];
    const { post } = edit(k.f, [{ op: 'replace-text', find, replace }]);
    const after = objectsOf(post, k.pageId) as Rec;
    expect(runs(after[k.label])).toEqual(want);
    expect(runs(after[k.a[1]!])).toEqual(want);
    expect(JSON.stringify(after[k.a[1]!]['content'])).toContain('#00ff00');
  });

  it('a copy text with its own style and other runs than its main still changes', () => {
    const k = kit();
    let f = k.f;
    const s = objectsOf(f, k.pageId)[k.a[1]!] as unknown as Rec;
    const leaf = s['content'].children[0].children[0].children[0];
    // "B" in another colour: a style override with other runs
    s['content'].children[0].children[0].children = [
      { ...leaf, text: 'B', fills: [solid('#00ff00')] },
      { ...leaf, text: 'uy' },
    ];
    s['touched'] = ['content-group', 'text-content-attribute'];
    f = structuredClone(f);
    const { post } = edit(f, [{ op: 'replace-text', find: 'Buy', replace: 'Get' }]);
    expect(
      runs((objectsOf(post, k.pageId) as Rec)[k.a[1]!])
        .join('')
        .replace('|', ''),
    ).toBe('Get');
  });
});
