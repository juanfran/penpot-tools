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

describe('write_markup import: a cell that cannot be honoured lands nearest, warned', () => {
  it('a row without a column, an unknown area, a cell outside a grid', async () => {
    const s = scene();
    const grid = frame({
      name: 'Grid',
      x: 0,
      y: 200,
      width: 200,
      height: 100,
      layout: 'grid',
      layoutGridRows: [{ type: 'flex', value: 1 }],
      layoutGridColumns: [
        { type: 'flex', value: 1 },
        { type: 'flex', value: 1 },
      ],
      layoutGridCells: Object.fromEntries(
        [1, 2].map((column) => {
          const id = `00000000-0000-4000-8000-00000000000${column}`;
          return [
            id,
            { id, row: 1, rowSpan: 1, column, columnSpan: 1, position: 'auto', shapes: [] },
          ];
        }),
      ),
    });
    seed(s.file, s.file.pageId, [grid]);
    h = await createTestServer({ files: [s.file] });
    const cases: Array<[string, Record<string, unknown>, RegExp]> = [
      [
        'lone row',
        { target: grid.id, cell: { row: 1 } },
        /cell has row 1 and no column; placed in its first free column \(row 1, column 1\)/,
      ],
      [
        'unknown area',
        { target: grid.id, cell: { area: 'nope' } },
        /no grid area "nope" \(it has no named areas\); placed in the next free cell \(row 1, column 2\)/,
      ],
      [
        'flex target',
        { target: s.row, cell: { row: 1, column: 1 } },
        /cell: "Row" .* is not a grid board; the cell is ignored/,
      ],
    ];
    for (const [what, args, msg] of cases) {
      const res = await h.callTool('write_markup', { mode: 'import', markup: box('X'), ...args });
      expect(res.isError, `${what}: ${res.text}`).toBe(false);
      expect(res.text, what).toMatch(/created "X"/);
      expect(res.text, what).toMatch(msg);
    }
    // the shape of the argument is still checked
    const bad = await h.callTool('write_markup', {
      mode: 'import',
      markup: box('X'),
      target: grid.id,
      cell: { row: 0 },
    });
    expect(bad.isError, bad.text).toBe(true);
    expect(bad.text).toMatch(/cell\.row: 0 is not an integer ≥ 1/);
  });
});

describe('write_markup patch: "new layers have ids now" only once they do', () => {
  it('a dry run and a refused patch do not say it; a written one does', async () => {
    const s = scene();
    h = await createTestServer({ files: [s.file] });
    const read = await h.callTool('get_html', { shapeId: s.row, editable: true });
    const body = read.text.slice(read.text.indexOf('<!-- penpot')).split('\n```')[0]!;
    const added = body.replace(/(<\/div>\s*)$/, `${box('New')}$1`);
    expect(added).toContain('data-name="New"');
    const said = /new layers have ids now/;
    const dry = await h.callTool('write_markup', { markup: added, dryRun: true });
    expect(dry.isError, dry.text).toBe(false);
    expect(dry.text, dry.text).toMatch(/\+ Row \/ New/);
    expect(dry.text).not.toMatch(said);
    const moved = await h.callTool('edit', {
      ops: [{ op: 'set', ids: s.r1, props: { opacity: 0.5 } }],
    });
    expect(moved.isError, moved.text).toBe(false);
    const stale = added.replace(/(data-name="R1"[^>]*style=")/, '$1opacity:0.8;');
    const refused = await h.callTool('write_markup', { markup: stale });
    expect(refused.isError, refused.text).toBe(true);
    expect(refused.text).not.toMatch(said);
    const again = await h.callTool('get_html', { shapeId: s.row, editable: true });
    const fresh = again.text
      .slice(again.text.indexOf('<!-- penpot'))
      .split('\n```')[0]!
      .replace(/(<\/div>\s*)$/, `${box('New')}$1`);
    const ok = await h.callTool('write_markup', { markup: fresh });
    expect(ok.isError, ok.text).toBe(false);
    expect(ok.text).toMatch(said);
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

  it('says when the texts it imports overlap', async () => {
    const file = makeFile();
    const plain = frame({ name: 'Plain', x: 0, y: 0, width: 400, height: 200 });
    seed(file, file.pageId, [plain]);
    h = await createTestServer({ files: [file] });
    const t = (name: string, left: number, top: number) =>
      `<p data-name="${name}" style="position:absolute;margin:0;left:${left}px;top:${top}px;width:150px;font-size:14px">Some words</p>`;
    const res = await h.callTool('write_markup', {
      mode: 'import',
      target: plain.id,
      markup: t('One', 10, 10) + t('Two', 30, 14),
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/layout: "Plain \/ Two" overlaps "One" by/);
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

  it('import: a Tailwind class on a copy styles nothing, and says so', async () => {
    const s = withTile();
    h = await createTestServer({ files: [s.file] });
    const made = await h.callTool('components', { ops: [{ op: 'create', ids: s.tile }] });
    expect(made.isError, made.text).toBe(false);
    const res = await h.callTool('write_markup', {
      mode: 'import',
      target: s.row,
      markup: '<div data-name="Tw" class="w-[260px] tile" data-component="Tile"></div>',
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(
      /- class names no <style> rule .*: w-\[260px\]\. Write them as style=/,
    );
    const objs = objectsOf(h.penpotClient.server(s.file.id), s.file.pageId);
    expect(Object.values(objs).find((o) => o['name'] === 'Tw')!['width']).toBe(60);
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
  it('uploads only when the write is sent: a refused call uploads nothing', async () => {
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

  it('a client that cannot upload media: an image to upload refuses the write, as upload_media does', async () => {
    const s = scene();
    h = await createTestServer({ files: [s.file] });
    (h.penpotClient as { uploadMedia?: unknown }).uploadMedia = undefined;
    const before = objectsOf(h.penpotClient.server(s.file.id), s.file.pageId);
    const img = `<img data-name="Pic" src="${PNG}" style="width:20px;height:20px">`;
    const res = await h.callTool('write_markup', { mode: 'import', target: s.row, markup: img });
    expect(res.isError, res.text).toBe(true);
    expect(res.text).toContain('write_markup: this client cannot upload media.');
    expect(objectsOf(h.penpotClient.server(s.file.id), s.file.pageId)).toEqual(before);
    // a dry run still plans with made-up ids, and markup without images writes
    const dry = await h.callTool('write_markup', {
      mode: 'import',
      target: s.row,
      markup: img,
      dryRun: true,
    });
    expect(dry.isError, dry.text).toBe(false);
    const plain = await h.callTool('write_markup', {
      mode: 'import',
      target: s.row,
      markup: '<div data-name="Box" style="width:20px;height:20px"></div>',
    });
    expect(plain.isError, plain.text).toBe(false);
  });

  it('a responsive background: only the one the layout takes is uploaded and counted', async () => {
    const s = scene();
    h = await createTestServer({ files: [s.file] });
    const svg = (w: number) =>
      `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="20"></svg>`).toString('base64')}`;
    const markup =
      `<style>.hero{background-image:url(${svg(41)})}` +
      ` @media (max-width:768px){.hero{background-image:url(${svg(42)})}}</style>` +
      `<div class="hero" data-name="Hero" style="width:40px;height:40px"></div>`;
    const dry = await h.callTool('write_markup', {
      mode: 'import',
      target: s.row,
      markup,
      dryRun: true,
    });
    expect(dry.isError, dry.text).toBe(false);
    expect(dry.text).toMatch(/dry run: would upload 1 image\b/);
    const ok = await h.callTool('write_markup', { mode: 'import', target: s.row, markup });
    expect(ok.isError, ok.text).toBe(false);
    expect(ok.text).toMatch(/uploaded 1 image\b/);
    expect(h.penpotClient.uploads).toHaveLength(1);
  });

  it('a page without a width takes the background of its 1440 px layout', async () => {
    const s = scene();
    h = await createTestServer({ files: [s.file] });
    const svg = (w: number) =>
      `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="20"></svg>`).toString('base64')}`;
    const markup =
      `<style>.hero{background-image:url(${svg(32)})}` +
      ` @media (min-width:1024px){.hero{background-image:url(${svg(33)})}}` +
      ` @media (min-width:1366px){.hero{background-image:url(${svg(34)})}}` +
      ` @media (min-width:1920px){.hero{background-image:url(${svg(35)})}}</style>` +
      `<main data-name="Main"><div class="hero" data-name="HeroB" style="height:40px"></div></main>`;
    const ok = await h.callTool('write_markup', { mode: 'import', markup });
    expect(ok.isError, ok.text).toBe(false);
    expect(ok.text).toMatch(/uploaded 1 image\b/);
    expect(ok.text).not.toMatch(/is not an image of this file/);
    const objs = objectsOf(h.penpotClient.server(s.file.id), s.file.pageId);
    const hero = Object.values(objs).find((o) => o['name'] === 'HeroB')!;
    const fills = hero['fills'] as Array<Record<string, any>>;
    expect(fills.some((f) => f['fillImage']?.['width'] === 34)).toBe(true);
  });

  it('a corrupt image is a warning and an empty box; the good one beside it is uploaded once', async () => {
    const s = scene();
    h = await createTestServer({ files: [s.file] });
    const png = Buffer.from(PNG.slice(PNG.indexOf(',') + 1), 'base64');
    const corrupt = Buffer.concat([png.subarray(0, 33), Buffer.from('junk, not image data')]);
    const markup =
      `<img data-name="Good" src="${PNG}" style="width:20px;height:20px">` +
      `<img data-name="Bad" src="data:image/png;base64,${corrupt.toString('base64')}" style="width:20px;height:20px">`;
    const dry = await h.callTool('write_markup', {
      mode: 'import',
      target: s.row,
      markup,
      dryRun: true,
    });
    expect(dry.text).toMatch(/would upload 1 image\b/);
    expect(dry.text).toMatch(/<img data-name="Bad">: image .* not uploaded \(not a valid image/);
    const res = await h.callTool('write_markup', { mode: 'import', target: s.row, markup });
    expect(res.isError, res.text).toBe(false);
    expect(h.penpotClient.uploads).toHaveLength(1);
    expect(res.text.split('\n').filter((l) => /"Bad"/.test(l))).toHaveLength(2); // created + one warning
  });

  it('a write that fails after its images went up says which media are left', async () => {
    const s = scene();
    h = await createTestServer({ files: [s.file] });
    h.penpotClient.updateFile = async () => {
      throw new Error('update-file failed: HTTP 500');
    };
    const res = await h.callTool('write_markup', {
      mode: 'import',
      target: s.row,
      markup: `<img data-name="Pic" src="${PNG}" style="width:20px;height:20px">`,
    });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(
      /the 1 image uploaded for this write \(media [0-9a-f-]{36}\) is unused: Penpot's file cleanup removes unused media/,
    );
  });

  it('a blocked image source is one warning, not three', async () => {
    const s = scene();
    h = await createTestServer({ files: [s.file] });
    const res = await h.callTool('write_markup', {
      mode: 'import',
      target: s.row,
      markup:
        '<img data-name="Pic" src="http://127.0.0.1:9/x.png" style="width:20px;height:20px">' +
        '<div data-name="Bg" style="width:20px;height:20px;background:url(http://127.0.0.1:9/y.png)"></div>',
    });
    expect(res.isError, res.text).toBe(false);
    const about = (u: string) => res.text.split('\n').filter((l) => l.includes(u));
    expect(about('127.0.0.1:9/x.png'), res.text).toHaveLength(1);
    expect(about('127.0.0.1:9/y.png'), res.text).toHaveLength(1);
  });

  it('a call refused while planning or by the write checks uploads nothing', async () => {
    const s = scene();
    // a board of 55 layers for the prune guard
    const big = frame({ name: 'Big', x: 0, y: 300, width: 600, height: 600 });
    const dots = Array.from({ length: 55 }, (_, i) =>
      rect({
        name: `Dot ${i}`,
        x: (i % 20) * 30,
        y: 300 + Math.floor(i / 20) * 30,
        width: 10,
        height: 10,
        parentId: big.id,
        frameId: big.id,
      }),
    );
    seed(s.file, s.file.pageId, [big, ...dots]);
    h = await createTestServer({ files: [s.file] });
    const img = `<img data-name="Pic" src="${PNG}" style="width:20px;height:20px">`;
    const refusals: Array<[string, Record<string, unknown>]> = [
      ['index + above', { mode: 'import', target: s.row, index: 0, above: s.r1, markup: img }],
      ['a rect as target', { mode: 'import', target: s.r1, markup: img }],
      ['basedOn ahead of the file', { mode: 'import', target: s.row, basedOn: 9999, markup: img }],
    ];
    for (const [what, args] of refusals) {
      const res = await h.callTool('write_markup', args);
      expect(res.isError, `${what}: ${res.text}`).toBe(true);
      expect(res.text, what).not.toMatch(/uploaded \d+ image/);
      expect(h.penpotClient.uploads, what).toEqual([]);
    }
    // patch: a prune of 55 layers without confirm
    const read = await h.callTool('get_html', { shapeId: big.id, editable: true });
    const lines = read.text.split('\n');
    const open = lines.findIndex((l) => l.includes(`data-id="${big.id}"`));
    const pruned = lines
      .filter((l) => !l.includes('data-name="Dot '))
      .flatMap((l, i) => (i === open ? [l, img] : [l]))
      .join('\n');
    expect(pruned).toContain('data-name="Pic"');
    const prune = await h.callTool('write_markup', { markup: pruned, prune: true });
    expect(prune.isError, prune.text).toBe(true);
    expect(h.penpotClient.uploads, 'prune guard').toEqual([]);
    // patch: a layer changed since the read
    const row = await h.callTool('get_html', { shapeId: s.row, editable: true });
    const moved = await h.callTool('edit', {
      ops: [{ op: 'set', ids: s.r1, props: { opacity: 0.5 } }],
    });
    expect(moved.isError, moved.text).toBe(false);
    const stale = row.text
      .replace(/(data-id="[^"]+"[^>]*data-name="R1"[^>]*style=")/, '$1opacity:0.8;')
      .replace(/(<div[^>]*data-name="R1"[^>]*>)/, `$1`)
      .replace(/(<\/div>\s*)$/, `${img}$1`);
    expect(stale).toContain('data-name="Pic"');
    expect(stale).toContain('opacity:0.8');
    const changed = await h.callTool('write_markup', { markup: stale });
    expect(changed.isError, changed.text).toBe(true);
    expect(changed.text).toMatch(/failed preconditions|changed since/);
    expect(h.penpotClient.uploads, 'stale patch').toEqual([]);

    // a write that goes: one upload, and the layer holds the uploaded id (not a made-up one)
    const ids: string[] = [];
    const upload = h.penpotClient.uploadMedia.bind(h.penpotClient);
    h.penpotClient.uploadMedia = async (...a: Parameters<typeof upload>) => {
      const m = await upload(...a);
      ids.push(m.id);
      return m;
    };
    const ok = await h.callTool('write_markup', { mode: 'import', target: s.row, markup: img });
    expect(ok.isError, ok.text).toBe(false);
    expect(ok.text).toMatch(/uploaded 1 image/);
    expect(ids).toHaveLength(1);
    const objs = objectsOf(h.penpotClient.server(s.file.id), s.file.pageId);
    const pic = Object.values(objs).find((o) => o['name'] === 'Pic')!;
    expect(JSON.stringify(pic)).toContain(ids[0]);
  });
});

describe('write_markup patch with only the changed elements', () => {
  it('takes the header and one element of the target: patched where it is', async () => {
    const s = scene();
    h = await createTestServer({ files: [s.file] });
    const read = await h.callTool('get_html', { shapeId: s.row, editable: true });
    const lines = read.text.split('\n');
    const header = lines.find((l) => l.startsWith('<!-- penpot '))!;
    const item = lines.find((l) => l.includes(`data-id="${s.r1}"`))!.trim();
    const res = await h.callTool('write_markup', {
      markup: `${header}\n${item.replace(/width: ?20px/, 'width:30px')}`,
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).not.toMatch(/not in markup|warning/);
    const objs = objectsOf(h.penpotClient.server(s.file.id), s.file.pageId);
    expect(objs[s.r1]).toMatchObject({ width: 30, parentId: s.row });
    expect(objs[s.row]!['shapes']).toEqual([s.r1]);
  });
});
