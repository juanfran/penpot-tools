/**
 * The `components` tool resolves `component` references exactly: an id or
 * "$N" is that very component (a variant too); only a set name falls back
 * to the default variant, and the response says so. One test per op that
 * takes `component`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ReplicaFile } from '@penpot-tools/penpot-edit';
import { frame, makeFile, objectsOf, rect, seed } from '@penpot-tools/penpot-edit/testing';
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

  it('instantiate / swap by id use that variant; a set name defaults and says so', async () => {
    const s = scene();
    const { res, objs, comps } = await run(s.file, [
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
    void comps;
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
    const ids = (n: number) =>
      new RegExp(`op #${n} [^\\n]*shapes ([0-9a-f-]{36})`).exec(res.text)![1]!;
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
