/**
 * `write_markup` import into a flex board: CSS append semantics (new layers
 * are the last items), `index`/`above`/`below` as in `edit`, several
 * top-level elements as children in document order, and the layout pass
 * re-laying the board out.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { frame, makeFile, objectsOf, rect, seed } from '@penpot-tools/penpot-edit/testing';
import { createTestServer, type TestServer } from '../../testing/test-server.ts';

let h: TestServer | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const box = (name: string) =>
  `<div data-name="${name}" style="width:40px;height:40px;background:#ff0000"></div>`;

function scene() {
  const file = makeFile();
  const row = frame({
    name: 'Row',
    x: 0,
    y: 0,
    width: 500,
    height: 80,
    layout: 'flex',
    layoutFlexDir: 'row',
    layoutGap: { rowGap: 10, columnGap: 10 },
    layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
    layoutAlignItems: 'start',
    layoutJustifyContent: 'start',
  });
  const r1 = rect({ name: 'R1', parentId: row.id, frameId: row.id, width: 20, height: 20 });
  seed(file, file.pageId, [row, r1]);
  return { file, row: row.id, r1: r1.id };
}

describe('write_markup import into a flex board', () => {
  it('appends as the last items in document order, honours above, and lays the board out', async () => {
    const s = scene();
    h = await createTestServer({ files: [s.file] });
    const res = await h.callTool('write_markup', {
      mode: 'import',
      target: s.row,
      markup: box('N1') + box('N2'),
    });
    expect(res.isError, res.text).toBe(false);
    // bounds after the layout pass, relative to the board
    expect(res.text).toMatch(
      /created "N1" [0-9a-f-]{36}: item 2 of 3 of flex row "Row" · at 30,0 40×40/,
    );
    expect(res.text).toMatch(
      /created "N2" [0-9a-f-]{36}: item 3 of 3 of flex row "Row" · at 80,0 40×40/,
    );
    let objs = objectsOf(h.penpotClient.server(s.file.id), s.file.pageId);
    const id = (name: string) => String(Object.values(objs).find((o) => o['name'] === name)!['id']);
    const flow = () => [...(objs[s.row]!['shapes'] as string[])].reverse();
    expect(flow()).toEqual([s.r1, id('N1'), id('N2')]);
    // re-laid out: R1 (20) + gap 10 → N1 at 30, N2 at 80
    expect([objs[id('N1')]!['x'], objs[id('N2')]!['x']]).toEqual([30, 80]);

    const first = await h.callTool('write_markup', {
      mode: 'import',
      target: s.row,
      markup: box('N0'),
      above: s.r1,
    });
    expect(first.isError, first.text).toBe(false);
    objs = objectsOf(h.penpotClient.server(s.file.id), s.file.pageId);
    expect(flow()).toEqual([id('N0'), s.r1, id('N1'), id('N2')]);
    expect(objs[s.r1]!['x']).toBe(50);
  });
});

describe('write_markup import into a board without layout', () => {
  it('places position:absolute elements at their left/top in the board', async () => {
    const file = makeFile();
    const plain = frame({ name: 'Plain', x: 200, y: 100, width: 300, height: 200 });
    seed(file, file.pageId, [plain]);
    h = await createTestServer({ files: [file] });
    const res = await h.callTool('write_markup', {
      mode: 'import',
      target: plain.id,
      markup: `<div data-name="Badge" style="position:absolute;left:24px;top:16px;width:40px;height:20px;background:#00f"></div>`,
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/created "Badge" [0-9a-f-]{36}: on top in "Plain" · at 24,16 40×20/);
    const objs = objectsOf(h.penpotClient.server(file.id), file.pageId);
    const badge = Object.values(objs).find((o) => o['name'] === 'Badge')!;
    expect([badge['x'], badge['y']]).toEqual([224, 116]);
  });
});

describe('write_markup: data-component copies', () => {
  function withTile() {
    const s = scene();
    const tile = frame({ name: 'Tile', x: 0, y: 300, width: 60, height: 40 });
    const bg = rect({
      name: 'Bg',
      parentId: tile.id,
      frameId: tile.id,
      x: 0,
      y: 300,
      width: 60,
      height: 40,
    });
    seed(s.file, s.file.pageId, [tile, bg]);
    return { ...s, tile: tile.id };
  }

  it('import: copies in the flex flow, overrides, one write; reported compactly', async () => {
    const s = withTile();
    h = await createTestServer({ files: [s.file] });
    const made = await h.callTool('components', { ops: [{ op: 'create', ids: s.tile }] });
    expect(made.isError, made.text).toBe(false);
    const res = await h.callTool('write_markup', {
      mode: 'import',
      target: s.row,
      markup:
        '<div data-component="Tile"></div>' +
        '<div data-component="Tile" style="width:90px"><div data-name="Bg" style="background:#00ff00"></div></div>',
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toContain('copies: "Tile" ×2 (Tile) · 1 override');
    const objs = objectsOf(h.penpotClient.server(s.file.id), s.file.pageId);
    const flow = [...(objs[s.row]!['shapes'] as string[])].reverse().map((id) => objs[id]!);
    expect(flow.map((o) => o['name'])).toEqual(['R1', 'Tile', 'Tile']);
    expect(flow[1]!['componentRoot']).toBe(true);
    // laid out by the layout pass: R1 (20) + gap 10, then 60 + gap 10
    expect([flow[1]!['x'], flow[2]!['x']]).toEqual([30, 100]);
    expect(flow[2]!['width']).toBe(90);
  });

  it('components instantiate: above without parent lands next to that sibling', async () => {
    const s = withTile();
    h = await createTestServer({ files: [s.file] });
    const res = await h.callTool('components', {
      ops: [
        { op: 'create', ids: s.tile },
        { op: 'instantiate', component: '$0', above: s.r1 },
      ],
    });
    expect(res.isError, res.text).toBe(false);
    const objs = objectsOf(h.penpotClient.server(s.file.id), s.file.pageId);
    const flow = [...(objs[s.row]!['shapes'] as string[])].reverse();
    expect(flow).toHaveLength(2);
    expect(objs[flow[0]!]!['componentRoot']).toBe(true);
    expect(flow[1]).toBe(s.r1);
  });
});

describe('write_markup images', () => {
  const PNG =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  it('uploads only once the call is checked: a refused call uploads nothing', async () => {
    const s = scene();
    h = await createTestServer({ files: [s.file] });
    const img = `<img data-name="Pic" src="${PNG}" style="width:20px;height:20px">`;
    const calls = [
      { target: '00000000-0000-0000-0000-00000000dead', markup: img },
      {
        target: s.row,
        markup: img + '<img src="penpot-media:00000000-0000-0000-0000-000000000bad">',
      },
      { target: s.row, markup: img, cell: { row: 0 } },
    ];
    for (const c of calls) {
      const res = await h.callTool('write_markup', { mode: 'import', ...c });
      expect(res.isError, JSON.stringify(c).slice(0, 80)).toBe(true);
    }
    expect(h.penpotClient.uploads).toEqual([]);
    const ok = await h.callTool('write_markup', { mode: 'import', target: s.row, markup: img });
    expect(ok.isError, ok.text).toBe(false);
    expect(h.penpotClient.uploads).toHaveLength(1);
  });
});
