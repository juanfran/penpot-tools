/**
 * The `components` tool resolves `component` references exactly: an id or
 * "$N" is that very component (a variant too); only a set name falls back
 * to the default variant, and the response says so. One test per op that
 * takes `component`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ReplicaFile, Uuid } from '@penpot-tools/penpot-edit';
import {
  frame,
  makeFile,
  objectsOf,
  rect,
  seed,
  withTokens,
} from '@penpot-tools/penpot-edit/testing';
import { createTestServer, type TestServer } from '../../testing/test-server.ts';

type Rec = Record<string, any>;
let h: TestServer | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

function scene() {
  const file = makeFile();
  const a = frame({ name: 'A', x: 0, y: 0, width: 100, height: 40 });
  const b = frame({ name: 'B', x: 150, y: 0, width: 120, height: 40 });
  const c = frame({ name: 'Card', x: 0, y: 200, width: 200, height: 100 });
  const row = frame({
    name: 'Row',
    x: 0,
    y: 400,
    width: 500,
    height: 80,
    layout: 'flex',
    layoutFlexDir: 'row',
  });
  const r1 = rect({
    name: 'R1',
    parentId: row.id,
    frameId: row.id,
    x: 0,
    y: 400,
    width: 20,
    height: 20,
  });
  seed(file, file.pageId, [a, b, c, row, r1]);
  return { file, ids: { a: a.id, b: b.id, card: c.id, row: row.id, r1: r1.id } };
}

/** Primary (0), Secondary (1) combined as "Button" (2), Secondary duplicated (3). */
const SET_OPS = (s: ReturnType<typeof scene>) => [
  { op: 'create', ids: s.ids.a, name: 'Primary' },
  { op: 'create', ids: s.ids.b, name: 'Secondary' },
  { op: 'combine-as-variants', ids: ['$0', '$1'], name: 'Button' },
  { op: 'add-variant', component: '$1' },
];

async function run(file: ReplicaFile, ops: unknown[]) {
  h = await createTestServer({ files: [file] });
  const res = await h.callTool('components', { ops });
  const server = h.penpotClient.server(file.id);
  return {
    res,
    server,
    comps: (server.data.components ?? {}) as Record<string, Rec>,
    objs: objectsOf(server, file.data.pages[0]!),
  };
}

const shapeOfOp = (text: string, n: number) =>
  new RegExp(`op #${n} [^\\n]*shapes ([0-9a-f-]{36})`).exec(text)![1]!;
const compOfOp = (text: string, n: number) =>
  new RegExp(`op #${n} [^:]+: component ([0-9a-f-]{36})`).exec(text)?.[1];

describe('components tool: component references', () => {
  it('add-variant and set-variant-property act on the referenced variants ($N and ids)', async () => {
    const s = scene();
    const { res, comps, objs } = await run(s.file, [
      ...SET_OPS(s),
      { op: 'add-variant', component: '$0' },
      { op: 'set-variant-property', component: '$3', property: 'Property 1', value: 'L' },
      { op: 'set-variant-property', component: '$4', property: 'Property 1', value: 'XL' },
    ]);
    expect(res.isError, res.text).toBe(false);
    const sec = compOfOp(res.text, 1)!;
    const pri = compOfOp(res.text, 0)!;
    const dupSec = compOfOp(res.text, 3)!;
    const dupPri = compOfOp(res.text, 4)!;
    // add-variant on Secondary copied Secondary (120 wide), on Primary copied Primary (100)
    expect(objs[comps[dupSec]!['mainInstanceId']]!['width']).toBe(120);
    expect(objs[comps[dupPri]!['mainInstanceId']]!['width']).toBe(100);
    expect(comps[dupSec]!['variantProperties'][0].value).toBe('L');
    expect(comps[dupPri]!['variantProperties'][0].value).toBe('XL');
    expect(comps[pri]!['variantProperties'][0].value).toBe('Primary');
    expect(comps[sec]!['variantProperties'][0].value).toBe('Secondary');
    expect(res.text).not.toMatch(/default variant/);
  });

  it('combine-as-variants uses the given set name', async () => {
    const s = scene();
    const { res, objs } = await run(s.file, SET_OPS(s).slice(0, 3));
    expect(res.isError, res.text).toBe(false);
    expect(objs[s.ids.a]!['name']).toBe('Button');
    expect(objs[objs[s.ids.a]!['parentId'] as string]!['name']).toBe('Button');
    expect([objs[s.ids.a]!['variantName'], objs[s.ids.b]!['variantName']]).toEqual([
      'Primary',
      'Secondary',
    ]);
  });

  it('combine-as-variants: properties name the path columns; the line lists the set', async () => {
    const s = scene();
    const { res, comps } = await run(s.file, [
      { op: 'create', ids: s.ids.a, name: 'Nav item / Active / Row' },
      { op: 'create', ids: s.ids.b, name: 'Nav item / Inactive / Stacked' },
      { op: 'combine-as-variants', ids: ['$0', '$1'], properties: ['State', 'Layout, mode'] },
      // the caller's spelling still finds the property Penpot stored without the comma
      { op: 'rename-variant-property', component: '$0', property: 'Layout, mode', name: 'Layout' },
    ]);
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(
      /op #2 combine-as-variants: variant set [0-9a-f-]{36} .*· Nav item: State=Active\|Inactive, Layout mode=Row\|Stacked/,
    );
    expect(res.text).toContain(
      'property name "Layout, mode" stored as "Layout mode" ("," and "=" are not allowed)',
    );
    const pri = compOfOp(res.text, 0)!;
    expect(comps[pri]!['variantProperties']).toEqual([
      { name: 'State', value: 'Active' },
      { name: 'Layout', value: 'Row' },
    ]);
  });

  it('instantiate / swap by id use that variant; a set name defaults and says so', async () => {
    const s = scene();
    const { res, objs } = await run(s.file, [
      ...SET_OPS(s),
      { op: 'instantiate', component: '$1', x: 0, y: 600 },
      { op: 'instantiate', component: 'Button', x: 200, y: 600 },
      { op: 'swap', id: '$5', component: '$3' },
    ]);
    expect(res.isError, res.text).toBe(false);
    const sec = compOfOp(res.text, 1)!;
    const copies = Object.values(objs).filter((x) => x['componentRoot'] && !x['mainInstance']);
    expect(copies.map((x) => x['componentId']).sort()).toEqual(
      [sec, compOfOp(res.text, 3)!].sort(),
    );
    expect(res.text).toMatch(
      /names the variant set "Button": no variant given, so its default variant/,
    );
  });

  it('delete takes the whole name or an id: sent again, it does not delete another component', async () => {
    const s = scene();
    const made = await run(s.file, [
      { op: 'create', ids: s.ids.card, name: 'Old / Icon' },
      { op: 'create', ids: s.ids.a, name: 'Icon' },
    ]);
    expect(made.res.isError, made.res.text).toBe(false);
    const [old, icon] = [compOfOp(made.res.text, 0)!, compOfOp(made.res.text, 1)!];
    const del = (component: string) =>
      h!.callTool('components', { fileId: s.file.id, ops: [{ op: 'delete', component }] });
    const deleted = (id: string) =>
      (h!.penpotClient.server(s.file.id).data as unknown as { components: Record<string, Rec> })
        .components[id]!['deleted'];
    expect((await del('Icon')).isError).toBe(false);
    expect(deleted(icon)).toBe(true);
    const again = await del('Icon');
    expect(again.isError, again.text).toBe(true);
    expect(again.text).toContain(`"Old / Icon" ${old}`);
    expect(deleted(old)).toBeUndefined();
    expect((await del('Old/Icon')).isError).toBe(false);
    expect(deleted(old)).toBe(true);
  });

  it('delete by a set, or by values several variants have, is refused with the variants and their ids', async () => {
    const s = scene();
    const made = await run(s.file, [
      ...SET_OPS(s),
      { op: 'add-variant-property', component: '$1', name: 'Size', value: 'M' },
    ]);
    expect(made.res.isError, made.res.text).toBe(false);
    const variants = () =>
      Object.values(
        (h!.penpotClient.server(s.file.id).data as unknown as { components: Record<string, Rec> })
          .components,
      ).filter((c) => !c['deleted']);
    const all = variants();
    expect(all).toHaveLength(3);
    const setId = all[0]!['variantId'] as string;
    const del = (props: Rec) =>
      h!.callTool('components', { fileId: s.file.id, ops: [{ op: 'delete', ...props }] });
    for (const props of [
      { component: 'Button' },
      { component: setId },
      { component: 'Button', variant: 'Size=M' },
    ]) {
      const res = await del(props);
      expect(res.isError, res.text).toBe(true);
      for (const c of all) expect(res.text).toContain(c['id']);
      expect(variants()).toHaveLength(3);
    }
    // one variant: by its values (sent again, it is not found) or by its id
    const primary = { component: 'Button', variant: 'Property 1=Primary' };
    expect((await del(primary)).isError).toBe(false);
    expect((await del(primary)).isError).toBe(true);
    expect(variants()).toHaveLength(2);
    expect((await del({ component: variants()[0]!['id'] })).isError).toBe(false);
    // the last one of a set is not the set's name either
    expect((await del({ component: 'Button' })).isError).toBe(true);
    expect(variants()).toHaveLength(1);
    // what the refusal says for the whole set
    const whole = await h!.callTool('edit', {
      fileId: s.file.id,
      ops: [{ op: 'delete', ids: setId, force: true }],
    });
    expect(whole.isError, whole.text).toBe(false);
    expect(variants()).toHaveLength(0);
  });

  it('rename, delete, variant-property ops and rename-variant-set take the component given', async () => {
    const s = scene();
    const { res, comps } = await run(s.file, [
      ...SET_OPS(s),
      { op: 'rename-variant-property', component: '$3', property: 'Property 1', name: 'Kind' },
      { op: 'add-variant-property', component: '$3', name: 'Size', value: 'M' },
      { op: 'remove-variant-property', component: '$1', property: 'Size' },
      { op: 'rename-variant-set', component: '$3', name: 'Controls / Button' },
      { op: 'delete', component: '$3' },
      { op: 'create', ids: s.ids.card, name: 'Card' },
      { op: 'rename', component: '$9', name: 'Cards / Card' },
      { op: 'create-variant-set', component: '$9' },
    ]);
    expect(res.isError, res.text).toBe(false);
    const dup = compOfOp(res.text, 3)!;
    expect(comps[dup]!['deleted']).toBe(true);
    for (const id of [compOfOp(res.text, 0)!, compOfOp(res.text, 1)!]) {
      expect(comps[id]!['deleted']).toBeUndefined();
      expect([comps[id]!['path'], comps[id]!['name']]).toEqual(['Controls', 'Button']);
      expect(comps[id]!['variantProperties'].map((p: Rec) => p.name)).toEqual(['Kind']);
    }
    expect(comps[compOfOp(res.text, 9)!]!['variantId']).toBeTruthy();
  });

  it('instantiate into a flex row: last in the flow by default, index/above honoured', async () => {
    const s = scene();
    const { res, objs } = await run(s.file, [
      { op: 'create', ids: s.ids.card, name: 'Chip' },
      { op: 'instantiate', component: '$0', parent: s.ids.row },
      { op: 'instantiate', component: '$0', parent: s.ids.row },
      { op: 'instantiate', component: '$0', parent: s.ids.row, index: 0 },
      { op: 'instantiate', component: '$0', parent: s.ids.row, above: s.ids.r1 },
    ]);
    expect(res.isError, res.text).toBe(false);
    const ids = (n: number) => shapeOfOp(res.text, n);
    const flow = [...(objs[s.ids.row]!['shapes'] as string[])].reverse();
    expect(flow).toEqual([ids(3), ids(4), s.ids.r1, ids(1), ids(2)]);
  });
});

describe('components tool: warnings only when they apply', () => {
  it('set-level ops by set name: no default-variant warning; a fixed clash: no invalid-set warning', async () => {
    const s = scene();
    const { res } = await run(s.file, [
      ...SET_OPS(s),
      { op: 'rename-variant-property', component: 'Button', property: 'Property 1', name: 'Kind' },
      { op: 'add-variant-property', component: 'Button', name: 'Size', value: 'M' },
      { op: 'set-variant-property', component: '$3', property: 'Kind', value: 'Primary' },
      { op: 'set-variant-property', component: '$3', property: 'Size', value: 'L' },
    ]);
    expect(res.isError, res.text).toBe(false);
    expect(res.text).not.toMatch(/default variant/);
    expect(res.text).not.toMatch(/two variants/);
  });

  it('a clash left at the end is reported once', async () => {
    const s = scene();
    const { res } = await run(s.file, [
      ...SET_OPS(s),
      { op: 'set-variant-property', component: '$3', property: 'Property 1', value: 'Primary' },
    ]);
    expect(res.isError, res.text).toBe(false);
    expect(res.text.match(/has two variants with Property 1=Primary/g)).toHaveLength(1);
  });
});

describe('components tool: nested copies by layer, overrides kept', () => {
  /** Icon / Wind and Icon / Thermometer (a stroked Glyph each) and a Stat card board. */
  function iconScene() {
    const file = makeFile();
    const mk = (name: string, x: number) => {
      const f = frame({ name, x, y: 0, width: 24, height: 24, fills: [] });
      const g = rect({
        name: 'Glyph',
        parentId: f.id,
        frameId: f.id,
        x: x + 2,
        y: 2,
        width: 20,
        height: 20,
        fills: [],
        strokes: BLACK,
      });
      return [f, g];
    };
    const wind = mk('Icon / Wind', 500);
    const thermo = mk('Icon / Thermometer', 600);
    const stat = frame({ name: 'Stat', x: 0, y: 0, width: 200, height: 80 });
    seed(file, file.pageId, [...wind, ...thermo, stat]);
    return { file, ids: { wind: wind[0]!.id, thermo: thermo[0]!.id, stat: stat.id } };
  }
  const BLACK = [{ strokeColor: '#000000', strokeOpacity: 1, strokeWidth: 2 }];
  const RED = [{ strokeColor: '#FF3366', strokeOpacity: 1, strokeWidth: 2 }];
  const STAT_OPS = (s: ReturnType<typeof iconScene>) => [
    { op: 'create', ids: s.ids.wind },
    { op: 'create', ids: s.ids.thermo },
    { op: 'instantiate', component: '$0', parent: s.ids.stat, x: 8, y: 8 },
    { op: 'create', ids: s.ids.stat, name: 'Stat' },
    { op: 'instantiate', component: '$3', x: 0, y: 400 },
  ];

  it('swap takes a layer path inside the copy and keeps the stroke override + token', async () => {
    const s = iconScene();
    const setup = await run(s.file, [
      ...STAT_OPS(s),
      {
        op: 'override',
        id: '$4',
        layer: 'Icon / Wind / Glyph',
        props: { strokes: RED, appliedTokens: { strokeColor: 'color.accent' } },
      },
    ]);
    expect(setup.res.isError, setup.res.text).toBe(false);
    const copy = shapeOfOp(setup.res.text, 4);
    const res = await h!.callTool('components', {
      ops: [{ op: 'swap', id: copy, layer: 'Stat / Icon / Wind', component: 'Icon / Thermometer' }],
    });
    expect(res.isError, res.text).toBe(false);
    const objs = objectsOf(h!.penpotClient.server(s.file.id), s.file.data.pages[0]!);
    const head = objs[(objs[copy]!['shapes'] as string[])[0]!]!;
    expect(head['componentId']).toBe(compOfOp(setup.res.text, 1));
    const glyph = objs[(head['shapes'] as string[])[0]!]!;
    expect(glyph['strokes']).toEqual(RED);
    expect(glyph['appliedTokens']).toEqual({ strokeColor: 'color.accent' });
    // the diff line of the swapped copy says what was kept
    expect(res.text).toMatch(
      /~ Stat \/ Icon \/ Thermometer \[replaced, componentId, name, kept overrides: "Glyph" \(strokes, token strokeColor\), renamed "Icon \/ Wind" → "Icon \/ Thermometer" \(as Penpot\)\]/,
    );
  });

  it('keepOverrides: false is a plain swap', async () => {
    const s = iconScene();
    const { res, objs } = await run(s.file, [
      ...STAT_OPS(s),
      { op: 'override', id: '$4', layer: 'Glyph', props: { strokes: RED } },
      { op: 'swap', id: '$4', layer: 'Icon / Wind', component: '$1', keepOverrides: false },
    ]);
    expect(res.isError, res.text).toBe(false);
    const head = objs[(objs[shapeOfOp(res.text, 4)]!['shapes'] as string[])[0]!]!;
    expect(head['componentId']).toBe(compOfOp(res.text, 1));
    expect(objs[(head['shapes'] as string[])[0]!]!['strokes']).toEqual(BLACK);
  });

  it('a layer that is not a nested copy is refused, naming the copy to use', async () => {
    const s = iconScene();
    const { res } = await run(s.file, [
      ...STAT_OPS(s),
      { op: 'swap', id: '$4', layer: 'Glyph', component: '$1' },
    ]);
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(
      /layer "Glyph" .*is not a nested copy; its nested copy is "Icon \/ Wind"/,
    );
  });

  it('switch-variant takes a layer: the nested Button inside a Card copy', async () => {
    const s = scene();
    const { res, objs } = await run(s.file, [
      ...SET_OPS(s).slice(0, 3),
      { op: 'instantiate', component: '$0', parent: s.ids.card, x: 10, y: 210 },
      { op: 'create', ids: s.ids.card, name: 'Card' },
      { op: 'instantiate', component: '$4', x: 0, y: 600 },
      {
        op: 'switch-variant',
        id: '$5',
        layer: 'Button',
        property: 'Property 1',
        value: 'Secondary',
      },
    ]);
    expect(res.isError, res.text).toBe(false);
    const copy = shapeOfOp(res.text, 5);
    const nested = objs[(objs[copy]!['shapes'] as string[])[0]!]!;
    expect(nested['componentId']).toBe(compOfOp(res.text, 1));
    expect(nested['parentId']).toBe(copy);
  });
});

describe('components tool: op cap', () => {
  const renames = Array.from({ length: 199 }, (_, i) => ({
    op: 'rename',
    component: '$0',
    name: `Chip ${i}`,
  }));

  it('takes 200 ops in one call', async () => {
    const s = scene();
    const { res, comps } = await run(s.file, [
      { op: 'create', ids: s.ids.card, name: 'Chip' },
      ...renames,
    ]);
    expect(res.isError, res.text).toBe(false);
    expect(Object.values(comps)[0]!['name']).toBe('Chip 198');
  });

  it('names the ops of a batch that changed nothing', async () => {
    const s = scene();
    const { res } = await run(s.file, [
      { op: 'create', ids: s.ids.card, name: 'Chip' },
      { op: 'instantiate', component: '$0', x: 400, y: 0 },
      { op: 'override', id: '$1', props: { opacity: 0.5 } },
      { op: 'override', id: '$1', props: { opacity: 0.5 } },
      { op: 'override', id: '$1', props: { opacity: 0.5 } },
      { op: 'rename', component: '$0', name: 'Chip' },
    ]);
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(
      /nothing to change in 3 of 6 ops: #3, #4 override "Chip"; #5 rename "Chip"/,
    );
    expect(res.text).not.toMatch(/the copy already has those values/);
  });

  it('refuses 201', async () => {
    const s = scene();
    const { res } = await run(s.file, [
      { op: 'create', ids: s.ids.card, name: 'Chip' },
      ...renames,
      { op: 'rename', component: '$0', name: 'X' },
    ]);
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/200/);
  });
});

describe('annotate and duplicate', () => {
  it('annotate sets and removes the annotation; list_assets reads it back', async () => {
    const s = scene();
    const { res, server } = await run(s.file, [
      { op: 'create', ids: s.ids.card, name: 'Card' },
      { op: 'annotate', component: '$0', annotation: 'Use on light surfaces' },
    ]);
    expect(res.isError, res.text).toBe(false);
    const comp = Object.values(server.data.components as Rec).find(
      (c: Rec) => c.name === 'Card',
    ) as Rec;
    expect(comp.annotation).toBe('Use on light surfaces');
    const assets = await h!.callTool('list_assets', { kind: 'components' });
    expect(assets.text).toContain('Use on light surfaces');
    const del = await h!.callTool('components', {
      ops: [{ op: 'annotate', component: comp.id, annotation: null }],
    });
    expect(del.isError, del.text).toBe(false);
    expect(
      (h!.penpotClient.server(s.file.id).data.components as Rec)[comp.id].annotation,
    ).toBeUndefined();
  });

  it('duplicate makes a new component; on a variant it adds a variant', async () => {
    const s = scene();
    const { res, server } = await run(s.file, [
      ...SET_OPS(s),
      { op: 'create', ids: s.ids.card, name: 'Card' },
      { op: 'duplicate', component: '$4', name: 'Card copy' },
      { op: 'duplicate', component: '$1', name: 'Ignored' },
    ]);
    expect(res.isError, res.text).toBe(false);
    const names = Object.values(server.data.components as Rec).map((c: Rec) => c.name);
    expect(names).toContain('Card');
    expect(names).toContain('Card copy');
    expect(res.text).toMatch(/duplicated as a new variant of its set/);
    expect(res.text).toMatch(/name ignored: the new variant takes its set's name/);
    // Button had 3 variants (2 + add-variant): the duplicate makes 4
    expect(names.filter((n) => n === 'Button')).toHaveLength(4);
  });
});

describe('update-main', () => {
  it("a copy's override goes into its main; the other copy follows; undo restores all", async () => {
    const s = scene();
    const made = await run(s.file, [
      { op: 'create', ids: s.ids.card, name: 'Card' },
      { op: 'instantiate', component: '$0', x: 600, y: 0 },
      { op: 'instantiate', component: '$0', x: 900, y: 0 },
    ]);
    expect(made.res.isError, made.res.text).toBe(false);
    const copies = Object.values(made.objs).filter(
      (o: Rec) => o['componentRoot'] && !o['mainInstance'],
    ) as Rec[];
    expect(copies).toHaveLength(2);
    const [a, b] = copies as [Rec, Rec];
    const over = await h!.callTool('components', {
      ops: [
        {
          op: 'override',
          id: a['id'],
          props: { fills: [{ fillColor: '#ff0000', fillOpacity: 1 }] },
        },
      ],
    });
    expect(over.isError, over.text).toBe(false);
    const up = await h!.callTool('components', { ops: [{ op: 'update-main', id: a['id'] }] });
    expect(up.isError, up.text).toBe(false);
    const o = objectsOf(h!.penpotClient.server(s.file.id), s.file.pageId) as Record<string, Rec>;
    const main = Object.values(o).find((x) => x['mainInstance'] && x['name'] === 'Card')!;
    expect(main['fills'][0].fillColor).toBe('#ff0000');
    expect(o[b['id']]!['fills'][0].fillColor).toBe('#ff0000');
    expect(o[a['id']]!['touched'] ?? []).toEqual([]);
    const writeId = /writeId ([0-9a-f-]{36})/.exec(up.text)![1];
    const u = await h!.callTool('undo', { writeId });
    expect(u.isError, u.text).toBe(false);
    const back = objectsOf(h!.penpotClient.server(s.file.id), s.file.pageId) as Record<string, Rec>;
    expect(back[main['id']]!['fills'][0].fillColor).not.toBe('#ff0000');
    expect(back[a['id']]!['fills'][0].fillColor).toBe('#ff0000');
    expect(back[b['id']]!['fills'][0].fillColor).not.toBe('#ff0000');
  });
});

describe('update-main and a change since the read', () => {
  it("someone else's change to the copy since the read refuses it (not pushed unseen)", async () => {
    const s = scene();
    const made = await run(s.file, [
      { op: 'create', ids: s.ids.card, name: 'Card' },
      { op: 'instantiate', component: '$0', x: 600, y: 0 },
    ]);
    expect(made.res.isError, made.res.text).toBe(false);
    const copy = Object.values(made.objs).find(
      (o: Rec) => o['componentRoot'] && !o['mainInstance'],
    ) as Rec;
    const ov = await h!.callTool('components', {
      fileId: s.file.id,
      ops: [{ op: 'override', id: copy['id'], props: { opacity: 0.5 } }],
    });
    expect(ov.isError, ov.text).toBe(false);
    await h!.callTool('get_page_overview', { fileId: s.file.id });
    // the same group again: the copy's touched does not change, only its value
    h!.penpotClient.externalEdit(
      s.file.id as Uuid,
      [
        {
          type: 'mod-obj',
          pageId: s.file.pageId,
          id: copy['id'],
          operations: [{ type: 'set', attr: 'opacity', val: 0.6 }],
        },
      ] as never,
    );
    const up = await h!.callTool('components', {
      fileId: s.file.id,
      ops: [{ op: 'update-main', id: copy['id'] }],
    });
    expect(up.isError, up.text).toBe(true);
    expect(up.text).toMatch(/changed by someone else since your read/);
  });
});

describe('update-main on a copy missing a child', () => {
  it("the main loses that child too (Penpot's inverse sync), and an exact undo gives it back", async () => {
    const s = scene();
    const kid = rect({
      name: 'Kid',
      parentId: s.ids.card,
      frameId: s.ids.card,
      x: 10,
      y: 210,
      width: 20,
      height: 20,
    });
    seed(s.file, s.file.pageId, [kid]);
    const made = await run(s.file, [
      { op: 'create', ids: s.ids.card, name: 'Card' },
      { op: 'instantiate', component: '$0', x: 600, y: 0 },
    ]);
    expect(made.res.isError, made.res.text).toBe(false);
    const copy = Object.values(made.objs).find(
      (o: Rec) => o['componentRoot'] && !o['mainInstance'],
    ) as Rec;
    // someone else removed the copy's child (Penpot stores what it is sent)
    const child = (copy['shapes'] as string[])[0]!;
    h!.penpotClient.externalEdit(s.file.id, [
      { type: 'del-obj', pageId: s.file.pageId, id: child, ignoreTouched: true },
    ] as never);
    const over = await h!.callTool('components', {
      ops: [
        {
          op: 'override',
          id: copy['id'],
          props: { fills: [{ fillColor: '#ff0000', fillOpacity: 1 }] },
        },
      ],
    });
    expect(over.isError, over.text).toBe(false);
    const beforeUp = structuredClone(
      objectsOf(h!.penpotClient.server(s.file.id), s.file.pageId),
    ) as Record<string, Rec>;
    const up = await h!.callTool('components', { ops: [{ op: 'update-main', id: copy['id'] }] });
    expect(up.isError, up.text).toBe(false);
    const o = objectsOf(h!.penpotClient.server(s.file.id), s.file.pageId) as Record<string, Rec>;
    expect(o[copy['id']]!['shapes'] ?? []).toEqual([]);
    expect(o[kid.id]).toBeUndefined();
    expect(up.text).toMatch(
      /removed from the main of "Card" \(layers the copy no longer has\): "Kid"/,
    );
    expect(up.text).toMatch(/diff: .*1 deleted/);
    // an exact undo gives back the file as it was: the copy without its child again
    const u = await h!.callTool('undo', { writeId: /writeId ([0-9a-f-]{36})/.exec(up.text)![1] });
    expect(u.isError, u.text).toBe(false);
    const after = objectsOf(h!.penpotClient.server(s.file.id), s.file.pageId) as Record<
      string,
      Rec
    >;
    expect(Object.keys(after).sort()).toEqual(Object.keys(beforeUp).sort());
    expect(after[copy['id']]!['shapes']).toEqual(beforeUp[copy['id']]!['shapes']);
  });
});

describe("ops on a library's component from a consumer", () => {
  it("annotate / rename / delete say the component is the library's and where to edit it", async () => {
    const lib = makeFile();
    lib.name = 'Kit';
    const box = frame({ name: 'Box', width: 50, height: 50 });
    seed(lib, lib.pageId, [box]);
    const app = makeFile();
    h = await createTestServer({ files: [app, lib] });
    h.penpotClient.link(app.id, lib.id);
    const made = await h.callTool('components', {
      fileId: lib.id,
      ops: [{ op: 'create', ids: box.id, name: 'Box' }],
    });
    expect(made.isError, made.text).toBe(false);
    for (const op of [
      { op: 'annotate', annotation: 'x' },
      { op: 'rename', name: 'Other' },
      { op: 'delete' },
    ]) {
      const res = await h.callTool('components', {
        fileId: app.id,
        ops: [{ ...op, component: 'Box', libraryFileId: lib.id }],
      });
      expect(res.isError, `${op.op}: ${res.text}`).toBe(true);
      expect(res.text, op.op).toMatch(
        new RegExp(`is in library "Kit" ${lib.id}: ${op.op} it there \\(fileId:"${lib.id}"\\)`),
      );
      // by name alone too (as instantiate finds it)
      const bare = await h.callTool('components', {
        fileId: app.id,
        ops: [{ ...op, component: 'Box' }],
      });
      expect(bare.isError, `${op.op}: ${bare.text}`).toBe(true);
      expect(bare.text, op.op).toMatch(
        new RegExp(`is in library "Kit" ${lib.id}: ${op.op} it there`),
      );
    }
  });
});

describe('copy token values on several copies in one call', () => {
  it('each copy gets its own line (not merged into one)', async () => {
    const f = makeFile();
    withTokens(f, { base: { bg: ['color', '#111111'] } }, { activeSets: ['base'] });
    const box = frame({
      name: 'Box',
      width: 50,
      height: 50,
      fills: [{ fillColor: '#ffffff', fillOpacity: 1 }],
    });
    (box as unknown as Rec)['appliedTokens'] = { fill: 'bg' };
    seed(f, f.pageId, [box]);
    h = await createTestServer({ files: [f] });
    const res = await h.callTool('components', {
      ops: [
        { op: 'create', ids: box.id, name: 'Box' },
        { op: 'instantiate', component: '$0', x: 100, y: 0 },
        { op: 'instantiate', component: '$0', x: 200, y: 0 },
      ],
    });
    expect(res.isError, res.text).toBe(false);
    const lines = res.text
      .split('\n')
      .filter((l) => /of copy .* take this file's token values/.test(l));
    expect(lines).toHaveLength(2);
  });
});

describe('update-main on a copy of a library component', () => {
  async function libKit() {
    const lib = makeFile();
    lib.name = 'Kit';
    const card = frame({ name: 'Card', width: 100, height: 50 });
    const bg = rect({
      name: 'Bg',
      parentId: card.id,
      frameId: card.id,
      width: 100,
      height: 50,
      fills: [{ fillColor: '#ffffff', fillOpacity: 1 }],
    });
    seed(lib, lib.pageId, [card, bg]);
    const app = makeFile();
    h = await createTestServer({ files: [app, lib] });
    h.penpotClient.link(app.id, lib.id);
    const made = await h.callTool('components', {
      fileId: lib.id,
      ops: [{ op: 'create', ids: card.id, name: 'Card' }],
    });
    expect(made.isError, made.text).toBe(false);
    const inst = await h.callTool('components', {
      fileId: app.id,
      ops: [
        { op: 'instantiate', component: 'Card', libraryFileId: lib.id, x: 0, y: 0 },
        { op: 'instantiate', component: 'Card', libraryFileId: lib.id, x: 200, y: 0 },
      ],
    });
    expect(inst.isError, inst.text).toBe(false);
    const objs = () => objectsOf(h!.penpotClient.server(app.id), app.pageId) as Record<string, Rec>;
    const copies = Object.values(objs()).filter(
      (o) => o['componentRoot'] && o['componentFile'] === lib.id,
    );
    const kid = (headId: string) => objs()[(objs()[headId]!['shapes'] as string[])[0]!]!;
    const [a, b] = copies.map((c) => c['id'] as string);
    const ov = await h.callTool('components', {
      fileId: app.id,
      ops: [
        {
          op: 'override',
          id: a,
          layer: 'Bg',
          props: { fills: [{ fillColor: '#ff0000', fillOpacity: 1 }] },
        },
      ],
    });
    expect(ov.isError, ov.text).toBe(false);
    const libBg = () =>
      (objectsOf(h!.penpotClient.server(lib.id), lib.pageId) as Record<string, Rec>)[bg.id]!;
    return { lib, app, a: a!, b: b!, kid, libBg };
  }

  it('writes the main in the library, then clears the copy and syncs this file; undo both in order restores both', async () => {
    const k = await libKit();
    const libBefore = structuredClone(h!.penpotClient.server(k.lib.id).data);
    const appBefore = structuredClone(h!.penpotClient.server(k.app.id).data);
    // dry run: nothing written anywhere
    const dry = await h!.callTool('components', {
      fileId: k.app.id,
      ops: [{ op: 'update-main', id: k.a }],
      dryRun: true,
    });
    expect(dry.isError, dry.text).toBe(false);
    expect(dry.text).toMatch(/the main is in library "Kit" .*two writes, the library's first/);
    expect(h!.penpotClient.server(k.lib.id).data).toEqual(libBefore);
    expect(h!.penpotClient.server(k.app.id).data).toEqual(appBefore);
    const up = await h!.callTool('components', {
      fileId: k.app.id,
      ops: [{ op: 'update-main', id: k.a }],
    });
    expect(up.isError, up.text).toBe(false);
    expect(k.libBg()['fills'][0].fillColor).toBe('#ff0000');
    expect(k.kid(k.a)['fills'][0].fillColor).toBe('#ff0000');
    expect(k.kid(k.a)['touched'] ?? []).toEqual([]);
    expect(k.kid(k.b)['fills'][0].fillColor).toBe('#ff0000');
    expect(up.text).toMatch(/get its library-update notice/);
    const writeIds = [...up.text.matchAll(/writeId ([0-9a-f-]{36})/g)].map((m) => m[1]!);
    expect(new Set(writeIds).size).toBe(2);
    // undo, in the order the answer gives: the library's first, then this file's
    expect(up.text).toMatch(/undo: the library's writeId first, then this file's/);
    for (const id of [writeIds[0]!, writeIds[1]!]) {
      const u = await h!.callTool('undo', { writeId: id });
      expect(u.isError, u.text).toBe(false);
    }
    expect(k.libBg()['fills'][0].fillColor).toBe('#ffffff');
    expect(k.kid(k.a)['fills'][0].fillColor).toBe('#ff0000');
    expect(k.kid(k.a)['touched']).toContain('fill-group');
    expect(k.kid(k.b)['fills'][0].fillColor).toBe('#ffffff');
  });

  it('a layer the library gained and this file has not pulled is not removed without confirm', async () => {
    const k = await libKit();
    const extra = rect({
      name: 'New in Kit',
      parentId: k.libBg()['parentId'],
      frameId: k.libBg()['parentId'],
      width: 10,
      height: 10,
    });
    h!.penpotClient.externalEdit(
      k.lib.id as Uuid,
      [
        {
          type: 'add-obj',
          pageId: k.lib.pageId,
          id: extra.id,
          obj: extra,
          parentId: extra.parentId,
          frameId: extra.frameId,
        },
      ] as never,
    );
    const inLib = () =>
      (objectsOf(h!.penpotClient.server(k.lib.id), k.lib.pageId) as Record<string, Rec>)[extra.id];
    const revns = () => [k.lib.id, k.app.id].map((f) => h!.penpotClient.server(f).revn);
    const before = revns();
    const send = (more: Rec = {}, opts: Rec = {}) =>
      h!.callTool('components', {
        fileId: k.app.id,
        ops: [{ op: 'update-main', id: k.a, ...more }],
        ...opts,
      });
    const dry = await send({}, { dryRun: true });
    expect(dry.isError, dry.text).toBe(false);
    expect(dry.text).toMatch(/refused without confirm:true/);
    const up = await send();
    expect(up.isError, up.text).toBe(true);
    expect(up.text).toMatch(/nothing written \(neither file\).*"New in Kit".*pull-updates first/s);
    expect(revns()).toEqual(before);
    expect(inLib()).toBeTruthy();
    const sure = await send({ confirm: true });
    expect(sure.isError, sure.text).toBe(false);
    expect(inLib()).toBeUndefined();
  });

  it("someone else's change to the copy since the read refuses it before the library is written", async () => {
    const k = await libKit();
    await h!.callTool('get_page_overview', { fileId: k.app.id });
    const libRevn = h!.penpotClient.server(k.lib.id).revn;
    const pageId = k.app.pageId;
    const bgId = k.kid(k.a)['id'] as Uuid;
    h!.penpotClient.externalEdit(
      k.app.id as Uuid,
      [
        {
          type: 'mod-obj',
          pageId,
          id: bgId,
          operations: [
            { type: 'set', attr: 'fills', val: [{ fillColor: '#00ff00', fillOpacity: 1 }] },
          ],
        },
      ] as never,
    );
    const up = await h!.callTool('components', {
      fileId: k.app.id,
      ops: [{ op: 'update-main', id: k.a }],
    });
    expect(up.isError, up.text).toBe(true);
    expect(up.text).toMatch(/nothing written \(neither file\)/);
    expect(h!.penpotClient.server(k.lib.id).revn).toBe(libRevn);
    expect(k.libBg()['fills'][0].fillColor).toBe('#ffffff');
  });

  it('with other ops in the call it is refused, saying to send it alone', async () => {
    const k = await libKit();
    const res = await h!.callTool('components', {
      fileId: k.app.id,
      ops: [
        { op: 'update-main', id: k.a },
        { op: 'reset', id: k.b },
      ],
    });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(
      /the main of component "Card" \(copy "Card"\) is in library "Kit" \S+: send that update-main alone in its call/,
    );
    expect(res.text).not.toMatch(/planUpdateLibraryMain/);
  });
});

describe('write_markup data-component: the copy-token warning names the copy as the markup does', () => {
  it('says data-name, not the component name', async () => {
    const lib = makeFile();
    lib.name = 'Kit';
    withTokens(lib, { light: { bg: ['color', '#eeeeee'] } }, { activeSets: ['light'] });
    const box = frame({
      name: 'Badge',
      width: 50,
      height: 20,
      fills: [{ fillColor: '#eeeeee', fillOpacity: 1 }],
    });
    (box as unknown as Rec)['appliedTokens'] = { fill: 'bg' };
    seed(lib, lib.pageId, [box]);
    const app = makeFile();
    withTokens(app, { dark: { bg: ['color', '#111111'] } }, { activeSets: ['dark'] });
    h = await createTestServer({ files: [app, lib] });
    h.penpotClient.link(app.id, lib.id);
    const made = await h.callTool('components', {
      fileId: lib.id,
      ops: [{ op: 'create', ids: box.id, name: 'Badge' }],
    });
    expect(made.isError, made.text).toBe(false);
    const res = await h.callTool('write_markup', {
      fileId: app.id,
      mode: 'import',
      markup: '<div data-component="Badge" data-name="DC b1"></div>',
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/layer\(s\) of copy "DC b1" \S+ take this file's token values/);
    expect(res.text).not.toMatch(/of copy "Badge"/);
  });
});
