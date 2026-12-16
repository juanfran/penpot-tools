import { describe, expect, it } from 'vitest';
import {
  applyChanges,
  planTokens,
  planCreateComponent,
  planCreateVariantSetFromShapes,
  planInstantiate,
  planOverride,
  simulate,
  withLayout,
  type ReplicaFile,
  type Uuid,
  type WritePlan,
} from '@penpot-tools/penpot-edit';
import { makeFile, seed } from '@penpot-tools/penpot-edit/testing';
import { planMarkupImport } from '../import.ts';
import { planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects, type Objects } from '../shapes.ts';
import { frame, rect, sameSizeText, text, uuid } from './helpers.ts';

type Rec = Record<string, unknown>;
const fill = (c: string) => [{ fillColor: c, fillOpacity: 1 }];

function applyPlan(file: ReplicaFile, plan: WritePlan): ReplicaFile {
  const sim = simulate(file, plan.changes, plan.intents ? { intents: plan.intents } : {});
  return sim.post;
}

/**
 * Components: `Day cell` (flex column: Day, Count texts + a Dot rect),
 * `Chip` (variant set State=Default|Active, a Label text each), `Badge` and
 * `Star` (plain boards) and `Card` (Title text + a nested Badge copy).
 * `Host`: an empty flex row.
 */
function kit() {
  let file: ReplicaFile = makeFile();
  const pageId = (file as ReplicaFile & { pageId: Uuid }).pageId;
  const id = () => uuid();
  const ids: Record<string, Uuid> = {};
  const day = frame({
    id: (ids['day'] = id()),
    name: 'Day cell',
    x: 0,
    y: 0,
    width: 80,
    height: 60,
    layout: 'flex',
    layoutFlexDir: 'column',
    layoutGap: { rowGap: 4, columnGap: 4 },
    layoutPadding: { p1: 8, p2: 8, p3: 8, p4: 8 },
    layoutAlignItems: 'start',
    layoutJustifyContent: 'start',
  });
  const t = (name: string, txt: string, parent: Uuid, x: number, y: number) =>
    text({
      id: (ids[name] = id()),
      name,
      text: txt,
      x,
      y,
      width: 40,
      height: 20,
      parentId: parent,
      frameId: parent,
    });
  const dot = rect({
    id: (ids['dot'] = id()),
    name: 'Dot',
    x: 8,
    y: 48,
    width: 6,
    height: 6,
    parentId: ids['day'],
    frameId: ids['day'],
    fills: fill('#00aa00'),
  });
  const chipA = frame({
    id: (ids['chipA'] = id()),
    name: 'Chip A',
    x: 200,
    y: 0,
    width: 60,
    height: 24,
  });
  const chipB = frame({
    id: (ids['chipB'] = id()),
    name: 'Chip B',
    x: 300,
    y: 0,
    width: 60,
    height: 24,
    fills: fill('#333333'),
  });
  const badge = frame({
    id: (ids['badge'] = id()),
    name: 'Badge',
    x: 400,
    y: 0,
    width: 20,
    height: 20,
    fills: fill('#ff0000'),
  });
  const star = frame({
    id: (ids['star'] = id()),
    name: 'Star',
    x: 440,
    y: 0,
    width: 20,
    height: 20,
    fills: fill('#ffcc00'),
  });
  const card = frame({
    id: (ids['card'] = id()),
    name: 'Card',
    x: 500,
    y: 0,
    width: 200,
    height: 100,
  });
  const host = frame({
    id: (ids['host'] = id()),
    name: 'Host',
    x: 0,
    y: 1000,
    width: 600,
    height: 100,
    layout: 'flex',
    layoutFlexDir: 'row',
    layoutGap: { rowGap: 10, columnGap: 10 },
    layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
    layoutAlignItems: 'start',
    layoutJustifyContent: 'start',
  });
  // flex children are stored back to front
  seed(file, pageId, [
    day,
    dot,
    t('count', '0', ids['day']!, 8, 28),
    t('dayText', 'Day', ids['day']!, 8, 8),
    chipA,
    t('labelA', 'Label', ids['chipA']!, 210, 2),
    chipB,
    t('labelB', 'Label', ids['chipB']!, 310, 2),
    badge,
    star,
    card,
    t('title', 'Title', ids['card']!, 510, 10),
    host,
  ]);
  const objects = pageObjects(file, pageId) as Objects;
  objects[ids['count']!]!['name'] = 'Count';
  objects[ids['dayText']!]!['name'] = 'Day';
  for (const k of ['labelA', 'labelB']) objects[ids[k]!]!['name'] = 'Label';
  objects[ids['title']!]!['name'] = 'Title';
  const create = (shape: Uuid) => {
    const p = planCreateComponent(file, { pageId, shapeIds: [shape] });
    file = applyPlan(file, p);
    return p.componentId;
  };
  ids['dayComp'] = create(ids['day']!);
  ids['badgeComp'] = create(ids['badge']!);
  ids['starComp'] = create(ids['star']!);
  const nested = planInstantiate(file, null, ids['badgeComp']!, {
    pageId,
    parentId: ids['card'],
    x: 600,
    y: 60,
  });
  file = applyPlan(file, nested);
  ids['cardComp'] = create(ids['card']!);
  const set = planCreateVariantSetFromShapes(file, {
    pageId,
    name: 'Chip',
    properties: ['State'],
    variants: [
      { shapeIds: [ids['chipA']!], values: ['Default'] },
      { shapeIds: [ids['chipB']!], values: ['Active'] },
    ],
  });
  file = applyPlan(file, set);
  const comps = Object.values(file.data.components ?? {}) as unknown as Rec[];
  const chip = (v: string) =>
    comps.find(
      (c) => (c['variantProperties'] as Array<{ value: string }> | undefined)?.[0]?.value === v,
    )!['id'] as Uuid;
  ids['chipDefault'] = chip('Default');
  ids['chipActive'] = chip('Active');
  return { file, pageId, ids };
}

const objectsAfter = (file: ReplicaFile, pageId: Uuid, plan: WritePlan) =>
  pageObjects(applyPlan(file, plan), pageId) as Objects;

function textOf(shape: Rec | undefined): string {
  const out: string[] = [];
  const walk = (n: unknown) => {
    const r = n as Rec;
    if (typeof r?.['text'] === 'string') out.push(r['text'] as string);
    for (const c of (r?.['children'] as unknown[] | undefined) ?? []) walk(c);
  };
  walk(shape?.['content']);
  return out.join('');
}

/** The copy's layer named `name` (direct or nested). */
function layer(objects: Objects, rootId: Uuid, name: string): Rec | undefined {
  const stack = [rootId];
  while (stack.length) {
    const id = stack.pop()!;
    const s = objects[id];
    if (!s) continue;
    if (id !== rootId && s['name'] === name) return s;
    stack.push(...((s['shapes'] as Uuid[] | undefined) ?? []));
  }
  return undefined;
}

const importInto = (k: ReturnType<typeof kit>, markup: string) =>
  planMarkupImport({
    file: k.file,
    pageId: k.pageId,
    parentId: k.ids['host'],
    markup,
    build: { autoLoadFonts: false },
  });

describe('data-component on import', () => {
  it('a row of three copies with text overrides, in one plan', async () => {
    const k = kit();
    const plan = await planMarkupImport({
      file: k.file,
      pageId: k.pageId,
      position: { x: 0, y: 2000 },
      markup: `<div data-name="Week" style="display:flex;gap:8px;padding:8px">
        <div data-component="Day cell"><span data-name="Day">Mon</span><span data-name="Count">3</span></div>
        <div data-component="Day cell"><span data-name="Day">Tue</span></div>
        <div data-component="Day cell"></div>
      </div>`,
      build: { autoLoadFonts: false },
    });
    const o = objectsAfter(k.file, k.pageId, plan);
    const week = o[plan.rootIds[0]!]!;
    expect(week['name']).toBe('Week');
    // flex row children are stored back to front
    const copies = [...(week['shapes'] as Uuid[])].reverse().map((id) => o[id]!);
    expect(copies).toHaveLength(3);
    for (const c of copies) {
      expect(c).toMatchObject({
        componentId: k.ids['dayComp'],
        componentRoot: true,
        shapeRef: k.ids['day'],
        width: 80,
        height: 60,
      });
    }
    expect(textOf(layer(o, copies[0]!['id'] as Uuid, 'Day'))).toBe('Mon');
    expect(textOf(layer(o, copies[0]!['id'] as Uuid, 'Count'))).toBe('3');
    expect(textOf(layer(o, copies[1]!['id'] as Uuid, 'Day'))).toBe('Tue');
    expect(textOf(layer(o, copies[2]!['id'] as Uuid, 'Day'))).toBe('Day');
    // overrides are touched like the components tool's
    expect(layer(o, copies[0]!['id'] as Uuid, 'Day')!['touched']).toContain('content-group');
    // the main's typography is kept
    const leaf = (s: Rec | undefined) =>
      JSON.stringify(s?.['content']).match(/"fontSize":"?(\d+)/)?.[1];
    expect(leaf(layer(o, copies[0]!['id'] as Uuid, 'Day'))).toBe(leaf(o[k.ids['dayText']!]));
    expect(plan.instances?.lines).toEqual(['"Day cell" ×3 (Day cell)']);
    expect(plan.instances?.overrides).toBe(3);
    // no placeholder survives
    expect(plan.changes.filter((c) => c.type === 'add-obj').length).toBe(1 + 3 * 4);
  });

  it('an imported screen of copies reads back and round-trips with no change', async () => {
    const k = kit();
    const plan = await planMarkupImport({
      file: k.file,
      pageId: k.pageId,
      position: { x: 0, y: 2000 },
      markup: `<div data-name="Screen" style="display:flex;flex-direction:column;gap:8px;width:300px">
        <div data-component="Chip" data-variant="State=Active"><span data-name="Label">On</span></div>
        <div data-component="Day cell" style="align-self:stretch"><span data-name="Day">Mon</span></div>
      </div>`,
      build: { autoLoadFonts: false },
    });
    const post = applyPlan(k.file, plan);
    const markup = await toEditableMarkup(post, plan.rootIds, { pageId: k.pageId, legend: false });
    expect(markup).toContain('data-component="Chip" data-variant="State=Active"');
    expect(markup).toContain('data-component="Day cell"');
    const again = await planMarkupPatch({
      file: post,
      pageId: k.pageId,
      target: plan.rootIds[0]!,
      markup,
      measureText: sameSizeText,
    });
    expect(again.changes).toEqual([]);
  });

  it('a lone instance imported onto the page is the copy itself', async () => {
    const k = kit();
    const plan = await planMarkupImport({
      file: k.file,
      pageId: k.pageId,
      position: { x: 0, y: 3000 },
      markup: `<div data-component="Day cell" data-name="Solo"><span data-name="Day">Sat</span></div>`,
      build: { autoLoadFonts: false },
    });
    const o = objectsAfter(k.file, k.pageId, plan);
    const root = o[plan.rootIds[0]!]!;
    expect(root).toMatchObject({ componentId: k.ids['dayComp'], name: 'Solo', x: 0, y: 3000 });
    expect(plan.landed[0]).toMatch(/"Solo" .* on top in the page/);
  });

  it('data-variant picks the variant; no variant takes the default (warned)', async () => {
    const k = kit();
    const plan = await importInto(
      k,
      `<div data-component="Chip" data-variant="State=Active" data-name="On"></div><div data-component="Chip"></div>`,
    );
    const o = objectsAfter(k.file, k.pageId, plan);
    const kids = [...(o[k.ids['host']!]!['shapes'] as Uuid[])].reverse().map((id) => o[id]!);
    expect(kids.map((s) => s['componentId'])).toEqual([k.ids['chipActive'], k.ids['chipDefault']]);
    expect(kids[0]!['name']).toBe('On');
    expect(plan.warnings.some((w) => /default variant/.test(w))).toBe(true);
    expect(plan.instances?.lines).toEqual([
      '"On" (Chip / State=Active)',
      '"Chip" (Chip / State=Default)',
    ]);
  });

  it('a nested data-component swaps the nested copy; texts and hidden override', async () => {
    const k = kit();
    const plan = await importInto(
      k,
      `<div data-component="Card"><div data-name="Badge" data-component="Star"></div><p data-name="Title" style="color:#ff0000">Hi</p></div>
       <div data-component="Day cell"><div data-name="Dot" data-hidden style="background:#0000ff"></div></div>`,
    );
    const o = objectsAfter(k.file, k.pageId, plan);
    const [card, day] = [...(o[k.ids['host']!]!['shapes'] as Uuid[])].reverse();
    const nested = layer(o, card!, 'Star') ?? layer(o, card!, 'Badge');
    expect(nested!['componentId']).toBe(k.ids['starComp']);
    const title = layer(o, card!, 'Title')!;
    expect(textOf(title)).toBe('Hi');
    expect(JSON.stringify(title['content'])).toContain('#ff0000');
    const dot = layer(o, day!, 'Dot')!;
    expect(dot['hidden']).toBe(true);
    expect(dot['fills']).toEqual([{ fillColor: '#0000ff', fillOpacity: 1 }]);
    expect(dot['touched']).toEqual(expect.arrayContaining(['visibility-group', 'fill-group']));
  });

  it('var(--token) in an override applies the token (fill and text colour)', async () => {
    const k = kit();
    applyChanges(
      k.file,
      planTokens(k.file, [
        {
          op: 'create-set',
          name: 'core',
          tokens: [{ name: 'color.accent', type: 'color', value: '#6366f1' }],
        },
        { op: 'create-theme', group: 'Mode', name: 'Light', sets: ['core'] },
        { op: 'activate-theme', theme: 'Mode/Light' },
      ]).changes,
    );
    const plan = await importInto(
      k,
      `<div data-component="Day cell"><div data-name="Dot" style="background:var(--color-accent)"></div><span data-name="Day" style="color:var(--color-accent)">Sun</span></div>`,
    );
    const o = objectsAfter(k.file, k.pageId, plan);
    const copy = (o[k.ids['host']!]!['shapes'] as Uuid[])[0]!;
    const dot = layer(o, copy, 'Dot')!;
    expect(dot['appliedTokens']).toEqual({ fill: 'color.accent' });
    expect(dot['fills']).toEqual([{ fillColor: '#6366f1', fillOpacity: 1 }]);
    const day = layer(o, copy, 'Day')!;
    expect(day['appliedTokens']).toEqual({ fill: 'color.accent' });
    expect(JSON.stringify(day['content'])).toContain('#6366f1');
  });

  it('layout-item sizing from the CSS: flex:1 fills, an authored width is fixed and resizes', async () => {
    const k = kit();
    const plan = await importInto(
      k,
      `<div data-component="Day cell" style="flex:1"></div><div data-component="Day cell" style="width:120px"></div><div data-component="Day cell"></div>`,
    );
    const o = objectsAfter(k.file, k.pageId, plan);
    const [a, b, c] = [...(o[k.ids['host']!]!['shapes'] as Uuid[])].reverse().map((id) => o[id]!);
    expect(a!['layoutItemHSizing']).toBe('fill');
    expect(b!['layoutItemHSizing'] ?? 'fix').toBe('fix');
    expect(b!['width']).toBe(120);
    expect(c!['width']).toBe(80);
    expect(c!['layoutItemHSizing'] ?? 'fix').toBe('fix');
  });

  it('copies in a new grid take the cells their elements had', async () => {
    const k = kit();
    const plan = await planMarkupImport({
      file: k.file,
      pageId: k.pageId,
      position: { x: 0, y: 2000 },
      markup: `<div data-name="Grid" style="display:grid;grid-template-columns:100px 100px;gap:4px">
        <div data-component="Day cell"></div><div data-component="Chip" data-variant="State=Active"></div>
      </div>`,
      build: { autoLoadFonts: false },
    });
    const o = objectsAfter(k.file, k.pageId, plan);
    const grid = o[plan.rootIds[0]!]!;
    const cells = Object.values(grid['layoutGridCells'] as Record<string, Rec>);
    const at = (comp: Uuid) => {
      const id = (grid['shapes'] as Uuid[]).find((s) => o[s]!['componentId'] === comp)!;
      const c = cells.find((cell) => (cell['shapes'] as Uuid[]).includes(id))!;
      return [c['row'], c['column']];
    };
    expect(at(k.ids['dayComp']!)).toEqual([1, 1]);
    expect(at(k.ids['chipActive']!)).toEqual([1, 2]);
    expect(plan.warnings.some((w) => /not assigned to a grid cell/.test(w))).toBe(false);
  });

  it('unknown components and layers are warned, never fatal', async () => {
    const k = kit();
    const plan = await importInto(
      k,
      `<div data-component="Nope" style="width:40px;height:40px;background:#eee"></div>
       <div data-component="Day cell"><span data-name="Weekday">Mon</span></div>`,
    );
    expect(plan.warnings.some((w) => /component "Nope" not found.*plain layers/.test(w))).toBe(
      true,
    );
    expect(plan.warnings.some((w) => /no layer "Weekday"/.test(w))).toBe(true);
    const o = objectsAfter(k.file, k.pageId, plan);
    const kids = [...(o[k.ids['host']!]!['shapes'] as Uuid[])].reverse().map((id) => o[id]!);
    expect(kids[0]!['componentId']).toBeUndefined();
    expect(kids[1]!['componentId']).toBe(k.ids['dayComp']);
  });
});

describe('data-component on patch', () => {
  const read = (file: ReplicaFile, pageId: Uuid, id: Uuid) =>
    toEditableMarkup(file, [id], { pageId, legend: false });

  it('a new element with data-component becomes a copy', async () => {
    const k = kit();
    const markup = await read(k.file, k.pageId, k.ids['host']!);
    const edited = markup.replace(
      /<\/div>\s*$/,
      `<div data-component="Day cell" data-name="Fri"><span data-name="Day">Fri</span></div></div>`,
    );
    const plan = await planMarkupPatch({
      file: k.file,
      pageId: k.pageId,
      target: k.ids['host']!,
      markup: edited,
      measureText: sameSizeText,
    });
    const o = objectsAfter(k.file, k.pageId, plan);
    const kids = o[k.ids['host']!]!['shapes'] as Uuid[];
    expect(kids).toHaveLength(1);
    const copy = o[kids[0]!]!;
    expect(copy).toMatchObject({ componentId: k.ids['dayComp'], name: 'Fri', width: 80 });
    expect(textOf(layer(o, copy['id'] as Uuid, 'Day'))).toBe('Fri');
    expect(plan.instances?.lines).toEqual(['"Fri" (Day cell)']);
  });

  function withChip() {
    const k = kit();
    const p = planInstantiate(k.file, null, k.ids['chipDefault']!, {
      pageId: k.pageId,
      parentId: k.ids['host'],
      x: 0,
      y: 1000,
    });
    let file = applyPlan(k.file, p);
    const label = layer(pageObjects(file, k.pageId) as Objects, p.copyId, 'Label')!;
    file = applyPlan(file, planOverride(file, label['id'] as Uuid, { text: 'Go' }));
    return { ...k, file, copy: p.copyId, label: label['id'] as Uuid };
  }

  it('a copy read back unchanged writes nothing', async () => {
    const k = withChip();
    const markup = await read(k.file, k.pageId, k.ids['host']!);
    expect(markup).toContain('data-component="Chip"');
    expect(markup).toContain('data-variant="State=Default"');
    const plan = await planMarkupPatch({
      file: k.file,
      pageId: k.pageId,
      target: k.ids['host']!,
      markup,
      measureText: sameSizeText,
    });
    expect(plan.changes).toEqual([]);
  });

  it('nested copies print data-component, round-trip, and swap when it changes', async () => {
    const k = kit();
    const p = planInstantiate(k.file, null, k.ids['cardComp']!, {
      pageId: k.pageId,
      parentId: k.ids['host'],
      x: 0,
      y: 1000,
    });
    const file = applyPlan(k.file, p);
    const nested = layer(pageObjects(file, k.pageId) as Objects, p.copyId, 'Badge')!;
    expect(nested['componentRoot']).toBeUndefined();
    const markup = await read(file, k.pageId, k.ids['host']!);
    expect(markup).toMatch(new RegExp(`data-id="${nested['id']}"[^>]*data-component="Badge"`));
    const patch = (m: string) =>
      planMarkupPatch({
        file,
        pageId: k.pageId,
        target: k.ids['host']!,
        markup: m,
        measureText: sameSizeText,
      });
    expect((await patch(markup)).changes).toEqual([]);
    const swap = await patch(markup.replace('data-component="Badge"', 'data-component="Star"'));
    const o = objectsAfter(file, k.pageId, swap);
    expect(o[nested['id'] as Uuid]!['componentId']).toBe(k.ids['starComp']);
    expect(swap.instances?.lines[0]).toMatch(/swapped to Star/);
    expect(swap.diffNotes?.map((n) => n.note)).toContain('renamed "Badge" → "Star" (as Penpot)');
  });

  it('a copy with several layers swaps when only data-component changes (indented read)', async () => {
    const k = kit();
    const p = planInstantiate(k.file, null, k.ids['dayComp']!, {
      pageId: k.pageId,
      parentId: k.ids['host'],
      x: 0,
      y: 1000,
    });
    const file = applyPlan(k.file, p);
    const markup = await read(file, k.pageId, k.ids['host']!);
    expect(markup).toMatch(/data-component="Day cell"[^\n]*\n\s+<div/);
    const swap = await planMarkupPatch({
      file,
      pageId: k.pageId,
      target: k.ids['host']!,
      markup: markup.replace('data-component="Day cell"', 'data-component="Star"'),
      measureText: sameSizeText,
    });
    expect(objectsAfter(file, k.pageId, swap)[p.copyId]!['componentId']).toBe(k.ids['starComp']);
  });

  it('changing data-variant switches the variant, keeping the copy id', async () => {
    const k = withChip();
    const markup = await read(k.file, k.pageId, k.ids['host']!);
    const plan = await planMarkupPatch({
      file: k.file,
      pageId: k.pageId,
      target: k.ids['host']!,
      markup: markup.replace('State=Default', 'State=Active'),
      measureText: sameSizeText,
    });
    const o = objectsAfter(k.file, k.pageId, plan);
    expect(o[k.copy]!['componentId']).toBe(k.ids['chipActive']);
    expect(plan.instances?.lines[0]).toMatch(/switched to Chip \/ State=Active/);
  });

  it('a variant change with edits inside the copy is refused', async () => {
    const k = withChip();
    const markup = await read(k.file, k.pageId, k.ids['host']!);
    await expect(
      planMarkupPatch({
        file: k.file,
        pageId: k.pageId,
        target: k.ids['host']!,
        markup: markup.replace('State=Default', 'State=Active').replace('>Go<', '>Stop<'),
        measureText: sameSizeText,
      }),
    ).rejects.toThrow(/change data-variant alone/);
  });

  it('a text edited inside a copy is an override (touched)', async () => {
    const k = withChip();
    const markup = await read(k.file, k.pageId, k.ids['host']!);
    const plan = await planMarkupPatch({
      file: k.file,
      pageId: k.pageId,
      target: k.ids['host']!,
      markup: markup.replace('>Go<', '>Stop<'),
      measureText: sameSizeText,
    });
    const o = objectsAfter(k.file, k.pageId, plan);
    expect(textOf(o[k.label])).toBe('Stop');
    expect(o[k.label]!['touched']).toContain('content-group');
  });
});

describe('data-variant on patch: several properties at once', () => {
  /**
   * Btn: Kind=Primary|Ghost × Size=S|L, each a board with a Dot. Ghost,S
   * draws its Dot red (the others black) and Ghost,L has another
   * background. A Primary,S copy in Host with its Dot overridden blue.
   */
  async function btnKit() {
    let file: ReplicaFile = makeFile();
    const pageId = (file as ReplicaFile & { pageId: Uuid }).pageId;
    const host = frame({ id: uuid(), name: 'Host', x: 0, y: 1000, width: 600, height: 100 });
    const variant = (n: string, x: number, bg: string, dot: string) => {
      const f = frame({ id: uuid(), name: n, x, y: 0, width: 60, height: 24, fills: fill(bg) });
      const d = rect({
        id: uuid(),
        name: 'Dot',
        x: x + 5,
        y: 2,
        width: 6,
        height: 6,
        parentId: f.id,
        frameId: f.id,
        fills: fill(dot),
      });
      return [f, d];
    };
    const ps = variant('PS', 0, '#eeeeee', '#000000');
    const pl = variant('PL', 100, '#eeeeee', '#000000');
    const gs = variant('GS', 200, '#eeeeee', '#ff0000');
    const gl = variant('GL', 300, '#dddddd', '#000000');
    seed(file, pageId, [host, ...ps, ...pl, ...gs, ...gl]);
    const set = planCreateVariantSetFromShapes(file, {
      pageId,
      name: 'Btn',
      properties: ['Kind', 'Size'],
      variants: [
        { shapeIds: [ps[0]!.id], values: ['Primary', 'S'] },
        { shapeIds: [pl[0]!.id], values: ['Primary', 'L'] },
        { shapeIds: [gs[0]!.id], values: ['Ghost', 'S'] },
        { shapeIds: [gl[0]!.id], values: ['Ghost', 'L'] },
      ],
    });
    file = applyPlan(file, set);
    const comps = Object.values(file.data.components ?? {}) as unknown as Rec[];
    const byValues = (v: string) =>
      comps.find(
        (c) =>
          (c['variantProperties'] as Array<{ value: string }>).map((p) => p.value).join(',') === v,
      )!['id'] as Uuid;
    const c = planInstantiate(file, null, byValues('Primary,S'), {
      pageId,
      parentId: host.id,
      x: 0,
      y: 1000,
    });
    file = applyPlan(file, c);
    const dot = (pageObjects(file, pageId) as Objects)[c.copyId]!['shapes'] as Uuid[];
    file = applyPlan(file, planOverride(file, dot[0]!, { fills: fill('#0000ff') }));
    const markup = await toEditableMarkup(file, [host.id], { pageId, legend: false });
    const patch = (m: string) =>
      planMarkupPatch({ file, pageId, target: host.id, markup: m, measureText: sameSizeText });
    return { file, pageId, copyId: c.copyId, markup, patch, ghostL: byValues('Ghost,L') };
  }

  it('one switch to the final variant: no hop through Ghost,S losing the Dot override', async () => {
    const k = await btnKit();
    const plan = await k.patch(k.markup.replace('Kind=Primary, Size=S', 'Kind=Ghost, Size=L'));
    const o = objectsAfter(k.file, k.pageId, plan);
    const copy = o[k.copyId]!;
    expect(copy['componentId']).toBe(k.ghostL);
    expect(o[(copy['shapes'] as Uuid[])[0]!]!['fills']).toEqual(fill('#0000ff'));
    expect(plan.warnings.filter((w) => /not kept|Ghost, Size=S/.test(w))).toEqual([]);
    expect(plan.diffNotes?.filter((n) => /kept overrides/.test(n.note)).map((n) => n.note)).toEqual(
      ['kept overrides: "Dot" (fills)'],
    );
  });

  it('a copy-root edit the switch cannot keep is said to be dropped', async () => {
    const k = await btnKit();
    const plan = await k.patch(
      k.markup.replace('Kind=Primary, Size=S', 'Kind=Ghost, Size=L').replace('#eeeeee', '#00ff00'),
    );
    const o = objectsAfter(k.file, k.pageId, plan);
    expect(o[k.copyId]!['fills']).toEqual(fill('#dddddd'));
    expect(plan.warnings.filter((w) => /"Btn"/.test(w))).toEqual([
      '"Btn": your edit to fills was dropped: "Btn [Kind=Ghost, Size=L]" differs there and a switch keeps an override only where both variants agree; change data-variant alone, then re-read and edit',
    ]);
  });
});

describe('authored size on a copy of a hugging component', () => {
  async function importChip(wrap: string) {
    const file: ReplicaFile = makeFile();
    const pageId = (file as ReplicaFile & { pageId: Uuid }).pageId;
    const markup = `<div data-name="Root" style="display:flex;flex-direction:column;gap:20px;width:600px">
      <div data-main="Chip" style="display:inline-flex;align-self:flex-start;padding:4px 8px;background:#eeeeee"><span data-name="Label">Hi</span></div>
      ${wrap}
    </div>`;
    const plan = await planMarkupImport({
      file,
      pageId,
      position: { x: 0, y: 0 },
      markup,
      build: { autoLoadFonts: false },
    });
    const lay = await withLayout(file, plan.changes, {});
    const o = pageObjects(simulate(file, lay.changes).post, pageId) as Objects;
    return Object.values(o).find((s) => s['name'] === 'Wide')!;
  }

  it('keeps its width in a parent without layout (fixed on that axis)', async () => {
    const wide = await importChip(
      `<div data-name="Wrap" style="position:relative;width:400px;height:100px"><div data-component="Chip" data-name="Wide" style="position:absolute;left:0;top:0;width:200px"></div></div>`,
    );
    expect(wide['width']).toBeCloseTo(200);
    expect(wide['layoutItemHSizing']).toBe('fix');
  });

  it('a copy growing in an unknown component’s column fills its height, not its width', async () => {
    const tall = await importChip(
      `<div data-component="Nope" style="display:flex;flex-direction:column;width:300px;height:200px"><div data-component="Chip" data-name="Wide" style="flex:1"></div></div>`,
    );
    expect(tall['layoutItemVSizing']).toBe('fill');
    expect(tall['layoutItemHSizing']).not.toBe('fill');
  });

  it('and in a flex parent', async () => {
    const wide = await importChip(
      `<div data-name="Wrap" style="display:flex;width:400px"><div data-component="Chip" data-name="Wide" style="width:200px"></div></div>`,
    );
    expect(wide['width']).toBeCloseTo(200);
  });

  // Designer report: a hugging copy read back (`data-sizing="auto auto"`) and
  // sent with a px width kept hugging its label (fixed at its old width).
  it.each([
    ['a flex parent', `<div data-name="Wrap" style="display:flex;width:400px">`],
    [
      'a parent without layout',
      `<div data-name="Wrap" style="position:relative;width:400px;height:100px">`,
    ],
  ])('a hugging copy patched with a px width is fixed at that width, in %s', async (_, open) => {
    const file: ReplicaFile = makeFile();
    const pageId = (file as ReplicaFile & { pageId: Uuid }).pageId;
    const imp = await planMarkupImport({
      file,
      pageId,
      position: { x: 0, y: 0 },
      markup: `<div data-name="Root" style="display:flex;flex-direction:column;gap:20px;width:600px">
      <div data-main="Chip" style="display:inline-flex;align-self:flex-start;padding:4px 8px;background:#eeeeee"><span data-name="Label">Hi</span></div>
      ${open}<div data-component="Chip" data-name="Wide"></div></div>
    </div>`,
      build: { autoLoadFonts: false },
    });
    const lay = await withLayout(file, imp.changes, {});
    const made = simulate(file, lay.changes).post;
    const o0 = pageObjects(made, pageId) as Objects;
    const wide = Object.values(o0).find((s) => s['name'] === 'Wide')!;
    const wrap = Object.values(o0).find((s) => s['name'] === 'Wrap')!;
    expect(wide['layoutItemHSizing']).toBe('auto');
    const before = Number(wide['width']);
    const markup = await toEditableMarkup(made, [wrap['id'] as Uuid], { pageId, legend: false });
    const tag = new RegExp(`<div data-id="${String(wide['id'])}"[^>]*>`).exec(markup)![0];
    expect(tag).toContain('data-sizing="auto auto"');
    const sized = tag.replace(/style="/, 'style="width:260px;').replace(/;width:[^;"]*/, '');
    const plan = await planMarkupPatch({
      file: made,
      pageId,
      target: wrap['id'] as Uuid,
      markup: markup.replace(tag, sized),
      measureText: sameSizeText,
    });
    const lay2 = await withLayout(made, plan.changes, { measureText: sameSizeText as never });
    const after = pageObjects(simulate(made, lay2.changes).post, pageId) as Objects;
    expect(before).toBeLessThan(100);
    expect(after[wide['id'] as Uuid]).toMatchObject({ width: 260, layoutItemHSizing: 'fix' });
    expect(after[wide['id'] as Uuid]!['layoutItemVSizing']).toBe('auto');
  });
});
