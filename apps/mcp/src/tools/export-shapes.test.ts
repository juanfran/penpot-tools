/**
 * `download_asset` layer exports: names from the layers, refusals, and the
 * converter fallback when Penpot's render page is not there (the fake
 * Penpot serves none), marked APPROXIMATE. The Penpot-rendered path
 * (`renderEachWithPenpot`) is checked live (README: live checks).
 */
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/penpot-edit';
import { frame, group, makeFile, rect, seed } from '@penpot-tools/penpot-edit/testing';
import { tidySvgNumbers } from '../render/penpot-render.ts';
import { textShape } from '../testing/fixture.ts';
import { createTestServer, type TestServer } from '../testing/test-server.ts';
import { slug, uniqueNames } from './export-shapes.ts';

let h: TestServer | undefined;
let dir: string | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

function scene() {
  const file = makeFile();
  file.name = 'Icons';
  const icon = group({ name: 'Icons / Star', x: 0, y: 0, width: 24, height: 24 });
  const dot = rect({
    name: 'Dot',
    parentId: icon.id,
    x: 4,
    y: 4,
    width: 16,
    height: 16,
    fills: [{ fillColor: '#ff0000', fillOpacity: 1 }],
  });
  const icon2 = group({ name: 'Icons / Star', x: 40, y: 0, width: 24, height: 24 });
  const dot2 = rect({ name: 'Dot', parentId: icon2.id, x: 44, y: 4, width: 16, height: 16 });
  // an icon main as import makes them: a flex board without paint
  const box = frame({
    name: 'Icons / Box',
    x: 80,
    y: 0,
    width: 24,
    height: 24,
    fills: [],
    layout: 'flex',
    layoutFlexDir: 'row',
  });
  const inner = rect({
    name: 'Inner',
    parentId: box.id,
    frameId: box.id,
    x: 84,
    y: 4,
    width: 16,
    height: 16,
  });
  const card = frame({ name: 'Card', x: 0, y: 100, width: 200, height: 80 });
  const label = textShape({
    id: '11111111-1111-4111-8111-111111111111' as Uuid,
    name: 'Label',
    x: 10,
    y: 110,
    width: 60,
    height: 20,
    parentId: card.id,
    text: 'Hello',
  });
  seed(file, file.pageId, [icon, dot, icon2, dot2, box, inner, card, label]);
  return { file, ids: { icon: icon.id, icon2: icon2.id, box: box.id, card: card.id } };
}

describe('download_asset layer exports', () => {
  it('svg: the converter writes vector layers; text ones need Penpot render (absent here)', async () => {
    const s = scene();
    h = await createTestServer({ files: [s.file] });
    dir = await mkdtemp(join(tmpdir(), 'export-'));
    const res = await h.callTool('download_asset', {
      shapeIds: [s.ids.icon, s.ids.icon2, s.ids.box, s.ids.card],
      format: 'svg',
      dir,
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(
      /^download_asset: exported 3 of 4 file\(s\) for 4 layer\(s\) of file "Icons"/,
    );
    expect(res.text).toContain(`→ ${join(dir, 'icons-box.svg')}`);
    expect(res.text).toContain(
      'source svg: penpot-tools converter (vector layers: compact, exact geometry)',
    );
    expect(res.text).toContain(`→ ${join(dir, 'icons-star.svg')}`);
    expect(res.text).toContain(`→ ${join(dir, 'icons-star-2.svg')}`);
    expect(res.text).toMatch(
      /"Card" svg: not exported \(not a vector-only layer the converter draws exactly: needs Penpot's render \(Penpot's render page is unavailable/,
    );
    const svg = await readFile(join(dir, 'icons-star.svg'), 'utf8');
    expect(svg).toMatch(
      /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="24" height="24"[^>]* viewBox="0 0 24 24"/,
    );
    expect(res.text).toMatch(/icons-star\.svg \(24×24, \d+ B\)/);
    expect(svg).toContain('#ff0000');
    expect(svg).not.toMatch(/data-|style="/);
    // existing files are kept unless overwrite
    const again = await h.callTool('download_asset', {
      shapeIds: [s.ids.icon],
      format: 'svg',
      dir,
    });
    expect(again.isError).toBe(true);
    expect(again.text).toContain('already exists; pass overwrite:true');
    // a scale on an svg export is ignored, warned
    const scaled = await h.callTool('download_asset', {
      shapeIds: [s.ids.icon],
      format: 'svg',
      scale: 2,
      dir,
      overwrite: true,
    });
    expect(scaled.isError, scaled.text).toBe(false);
    expect(scaled.text).toContain('warning: scale 2 ignored: it applies to png / jpeg / webp');
    expect(scaled.text).toContain(`→ ${join(dir, 'icons-star.svg')}`);
  });

  it('png by selector: approximate preview at @2x, named after the layers', async () => {
    const s = scene();
    h = await createTestServer({ files: [s.file] });
    dir = await mkdtemp(join(tmpdir(), 'export-'));
    const res = await h.callTool('download_asset', {
      selector: { name: 'Card' },
      scale: 2,
      dir,
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toContain(
      "source png: APPROXIMATE: penpot-tools converter preview, not Penpot's renderer",
    );
    expect(res.text).toContain(`→ ${join(dir, 'card@2x.png')} (400×160 px`);
    const png = await readFile(join(dir, 'card@2x.png'));
    expect(png.subarray(1, 4).toString()).toBe('PNG');
  }, 60_000);

  it('jpeg / webp: rendered, then encoded (.jpg / .webp)', async () => {
    const s = scene();
    h = await createTestServer({ files: [s.file] });
    dir = await mkdtemp(join(tmpdir(), 'export-'));
    for (const format of ['jpeg', 'webp'] as const) {
      const res = await h.callTool('download_asset', { selector: { name: 'Card' }, format, dir });
      expect(res.isError, res.text).toBe(false);
      expect(res.text).toContain(`source ${format}: APPROXIMATE`);
      // the per-layer fallback marks each file
      expect(res.text).toMatch(/card\.(jpg|webp) \(.*APPROXIMATE\)/);
    }
    const jpg = await readFile(join(dir, 'card.jpg'));
    expect([...jpg.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    const webp = await readFile(join(dir, 'card.webp'));
    expect(webp.subarray(8, 12).toString()).toBe('WEBP');
  }, 60_000);

  it('names stay distinct within a call: "icon", "icon", "icon 2" → three files, overwrite or not', async () => {
    const file = makeFile();
    file.name = 'Names';
    const shapes = ['icon', 'icon', 'icon 2'].map((name, i) =>
      group({ name, x: i * 40, y: 0, width: 24, height: 24 }),
    );
    const kids = shapes.map((g, i) =>
      rect({
        name: 'Dot',
        parentId: g.id,
        x: i * 40 + 4,
        y: 4,
        width: 16,
        height: 16,
        fills: [{ fillColor: '#123456', fillOpacity: 1 }],
      }),
    );
    seed(file, file.pageId, [...shapes, ...kids]);
    h = await createTestServer({ files: [file] });
    dir = await mkdtemp(join(tmpdir(), 'export-'));
    for (const overwrite of [false, true]) {
      const res = await h.callTool('download_asset', {
        shapeIds: shapes.map((s) => s.id),
        format: 'svg',
        dir,
        overwrite,
      });
      expect(res.isError, res.text).toBe(false);
      expect(res.text).toMatch(/exported 3 of 3 file/);
    }
    expect((await readdir(dir)).sort()).toEqual(['icon-2.svg', 'icon-3.svg', 'icon.svg']);
  });

  it('rects and painted boards are written by the converter', async () => {
    const file = makeFile();
    file.name = 'Shapes';
    const square = rect({
      name: 'Square',
      x: 0,
      y: 0,
      width: 24,
      height: 24,
      fills: [{ fillColor: '#ff0000', fillOpacity: 1 }],
    });
    const badge = frame({
      name: 'Badge',
      x: 40,
      y: 0,
      width: 24,
      height: 24,
      fills: [{ fillColor: '#00ff00', fillOpacity: 1 }],
    });
    const dot = rect({
      name: 'Dot',
      parentId: badge.id,
      frameId: badge.id,
      x: 44,
      y: 4,
      width: 16,
      height: 16,
      fills: [{ fillColor: '#0000ff', fillOpacity: 1 }],
    });
    // a centred stroke goes past the box: Penpot's render, not the converter
    const outlined = rect({
      name: 'Outlined',
      x: 80,
      y: 0,
      width: 24,
      height: 24,
      strokes: [{ strokeColor: '#000000', strokeWidth: 2, strokeAlignment: 'center' }],
    });
    seed(file, file.pageId, [square, badge, dot, outlined]);
    h = await createTestServer({ files: [file] });
    dir = await mkdtemp(join(tmpdir(), 'export-'));
    const res = await h.callTool('download_asset', {
      shapeIds: [square.id, badge.id, outlined.id],
      format: 'svg',
      dir,
    });
    expect(res.text).toMatch(/exported 2 of 3 file/);
    expect(await readFile(join(dir, 'square.svg'), 'utf8')).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><rect x="0" y="0" width="24" height="24" fill="#ff0000" /></svg>',
    );
    expect(await readFile(join(dir, 'badge.svg'), 'utf8')).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><rect x="0" y="0" width="24" height="24" fill="#00ff00" /><rect x="4" y="4" width="16" height="16" fill="#0000ff" /></svg>',
    );
    expect(res.text).toMatch(/"Outlined" svg: not exported/);
  });

  it('long non-Latin names are written (bytes, not characters, are cut)', async () => {
    const file = makeFile();
    file.name = 'Long';
    const g = group({ name: 'Иконка стрелки '.repeat(20), x: 0, y: 0, width: 24, height: 24 });
    const d = rect({
      name: 'Dot',
      parentId: g.id,
      x: 4,
      y: 4,
      width: 16,
      height: 16,
      fills: [{ fillColor: '#123456', fillOpacity: 1 }],
    });
    seed(file, file.pageId, [g, d]);
    h = await createTestServer({ files: [file] });
    dir = await mkdtemp(join(tmpdir(), 'export-'));
    const res = await h.callTool('download_asset', {
      shapeIds: [g.id],
      format: 'both',
      scale: 2,
      dir,
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/exported 2 of 2 file/);
  }, 60_000);

  it("content past the box (a board that shows it, a stroke past a group) is not the converter's", async () => {
    const file = makeFile();
    file.name = 'Overflow';
    const board = frame({
      name: 'Shows content',
      x: 0,
      y: 0,
      width: 40,
      height: 40,
      fills: [{ fillColor: '#eeeeee', fillOpacity: 1 }],
      clipContent: false,
    });
    const child = rect({
      name: 'Past',
      parentId: board.id,
      frameId: board.id,
      x: 20,
      y: 20,
      width: 40,
      height: 40,
      fills: [{ fillColor: '#ff0000', fillOpacity: 1 }],
    });
    const clipping = frame({
      name: 'Clips',
      x: 100,
      y: 0,
      width: 40,
      height: 40,
      fills: [{ fillColor: '#eeeeee', fillOpacity: 1 }],
    });
    const cut = rect({
      name: 'Cut',
      parentId: clipping.id,
      frameId: clipping.id,
      x: 120,
      y: 20,
      width: 40,
      height: 40,
      fills: [{ fillColor: '#ff0000', fillOpacity: 1 }],
    });
    const g = group({ name: 'Edge', x: 200, y: 0, width: 24, height: 24 });
    const edge = rect({
      name: 'Stroked',
      parentId: g.id,
      x: 200,
      y: 0,
      width: 24,
      height: 24,
      strokes: [{ strokeColor: '#000000', strokeWidth: 2, strokeAlignment: 'center' }],
    });
    seed(file, file.pageId, [board, child, clipping, cut, g, edge]);
    h = await createTestServer({ files: [file] });
    dir = await mkdtemp(join(tmpdir(), 'export-'));
    const res = await h.callTool('download_asset', {
      shapeIds: [board.id, clipping.id, g.id],
      format: 'svg',
      dir,
    });
    // only the clipping board is exact in the converter (its svg clips as Penpot does)
    expect(res.text).toMatch(/exported 1 of 3 file/);
    expect(res.text).toContain(`→ ${join(dir, 'clips.svg')}`);
    expect(res.text).toMatch(/"Shows content" svg: not exported/);
    expect(res.text).toMatch(/"Edge" svg: not exported/);
  });

  it("effects inside a group (a path's shadow, an inner shadow, a dash) are Penpot's", async () => {
    const file = makeFile();
    file.name = 'Effects';
    const path = (name: string, parentId: Uuid, x: number, extra: Record<string, unknown>) => ({
      ...rect({ name, parentId, x, y: 0, width: 60, height: 60 }),
      // as Penpot stores a path: geometry in selrect / content only
      x: null,
      y: null,
      width: null,
      height: null,
      type: 'path',
      content: `M${x},0L${x + 60},0L${x + 60},60Z`,
      fills: [{ fillColor: '#cc00cc', fillOpacity: 1 }],
      ...extra,
    });
    const shadow = (style: string) => [
      {
        id: '99999999-9999-4999-8999-999999999999',
        style,
        offsetX: 25,
        offsetY: 25,
        blur: 0,
        spread: 0,
        hidden: false,
        color: { color: '#000000', opacity: 0.5 },
      },
    ];
    const drop = group({ name: 'Drop', x: 0, y: 0, width: 60, height: 60 });
    const inner = group({ name: 'Inner', x: 100, y: 0, width: 60, height: 60 });
    const dashed = group({ name: 'Dashed', x: 200, y: 0, width: 60, height: 60 });
    const glass = group({ name: 'Glass', x: 400, y: 0, width: 60, height: 60 });
    const plain = group({ name: 'Plain', x: 300, y: 0, width: 60, height: 60 });
    const kids = [
      path('P1', drop.id, 0, { shadow: shadow('drop-shadow') }),
      path('P2', inner.id, 100, { shadow: shadow('inner-shadow') }),
      path('P3', dashed.id, 200, {
        strokes: [{ strokeColor: '#000000', strokeWidth: 2, strokeStyle: 'dashed' }],
      }),
      path('P5', glass.id, 400, {
        backgroundBlur: { type: 'background-blur', value: 8, hidden: false },
      }),
      // a hidden shadow is no effect
      path('P4', plain.id, 300, { shadow: [{ ...shadow('drop-shadow')[0], hidden: true }] }),
    ];
    seed(file, file.pageId, [drop, inner, dashed, glass, plain, ...(kids as never[])]);
    h = await createTestServer({ files: [file] });
    dir = await mkdtemp(join(tmpdir(), 'export-'));
    const res = await h.callTool('download_asset', {
      shapeIds: [drop.id, inner.id, dashed.id, glass.id, plain.id],
      format: 'svg',
      dir,
    });
    // Penpot's render page is absent here: only the plain one is written (by the converter)
    expect(res.text).toMatch(/exported 1 of 5 file/);
    for (const name of ['Drop', 'Inner', 'Dashed', 'Glass'])
      expect(res.text).toMatch(new RegExp(`"${name}" svg: not exported`));
    expect(await readFile(join(dir, 'plain.svg'), 'utf8')).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60" viewBox="0 0 60 60" fill="none"><path d="M0 0L60 0L60 60Z" fill="#cc00cc" /></svg>',
    );
  });

  it("a lone path: fill-rule kept; a stroke past its box (centred, round caps) is Penpot's", async () => {
    const file = makeFile();
    file.name = 'Lone';
    const lone = (name: string, x: number, content: string, extra: Record<string, unknown>) => ({
      ...rect({ name, x, y: 0, width: 40, height: 40 }),
      // as Penpot stores a path: geometry in selrect / points, content in page coordinates
      x: null,
      y: null,
      width: null,
      height: null,
      type: 'path',
      content,
      ...extra,
    });
    const ring = lone('Ring', 0, 'M0,0L40,0L40,40L0,40ZM10,10L30,10L30,30L10,30Z', {
      fills: [{ fillColor: '#123456', fillOpacity: 1 }],
      svgAttrs: { fillRule: 'evenodd' },
    });
    const stroked = lone('Stroked', 100, 'M100,0L140,0L140,40L100,40Z', {
      fills: [],
      strokes: [{ strokeColor: '#000000', strokeWidth: 8, strokeAlignment: 'center' }],
    });
    const line = lone('Line', 200, 'M200,20L240,20', {
      selrect: { x: 200, y: 20, width: 40, height: 0 },
      points: [
        { x: 200, y: 20 },
        { x: 240, y: 20 },
        { x: 240, y: 20 },
        { x: 200, y: 20 },
      ],
      fills: [],
      strokes: [
        { strokeColor: '#000000', strokeWidth: 4, strokeCapStart: 'round', strokeCapEnd: 'round' },
      ],
    });
    seed(file, file.pageId, [ring, stroked, line] as never[]);
    h = await createTestServer({ files: [file] });
    dir = await mkdtemp(join(tmpdir(), 'export-'));
    const res = await h.callTool('download_asset', {
      shapeIds: [ring.id, stroked.id, line.id],
      format: 'svg',
      dir,
    });
    // Penpot's render page is absent here: the stroked two are not written, not cropped
    expect(res.text).toMatch(/exported 1 of 3 file/);
    expect(res.text).toMatch(/"Stroked" svg: not exported/);
    expect(res.text).toMatch(/"Line" svg: not exported/);
    expect(await readFile(join(dir, 'ring.svg'), 'utf8')).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40" fill="none"><path d="M0 0L40 0L40 40L0 40ZM10 10L30 10L30 30L10 30Z" fill="#123456" fill-rule="evenodd" /></svg>',
    );
  });

  it("the cap counts the selector's set (selector.limit) and points at batches that work", async () => {
    const file = makeFile();
    file.name = 'Many';
    seed(
      file,
      file.pageId,
      Array.from({ length: 201 }, (_, i) =>
        rect({ name: `r${i}`, x: i * 30, y: 0, width: 24, height: 24 }),
      ),
    );
    h = await createTestServer({ files: [file] });
    dir = await mkdtemp(join(tmpdir(), 'export-'));
    const all = await h.callTool('download_asset', {
      selector: { type: 'rect' },
      format: 'svg',
      dir,
    });
    expect(all.isError).toBe(true);
    expect(all.text).toContain('selector matched 201 layers; at most 200 per call');
    expect(all.text).toContain('find({selector, limit:200, offset})');
    const some = await h.callTool('download_asset', {
      selector: { type: 'rect', limit: 3 },
      format: 'svg',
      dir,
    });
    expect(some.isError, some.text).toBe(false);
    expect(some.text).toMatch(/exported 3 of 3 file\(s\) for 3 layer/);
  });

  it('refusals: no dir, both targets, image args mixed in, nothing matched', async () => {
    const s = scene();
    h = await createTestServer({ files: [s.file] });
    const noDir = await h.callTool('download_asset', { shapeIds: [s.ids.icon] });
    expect(noDir.text).toContain('needs dir');
    const both = await h.callTool('download_asset', {
      shapeIds: [s.ids.icon],
      selector: { name: 'Card' },
      dir: '/tmp/x',
    });
    expect(both.text).toContain('shapeIds or selector, not both');
    const mixed = await h.callTool('download_asset', {
      ids: ['x'],
      shapeIds: [s.ids.icon],
      dir: '/tmp/x',
    });
    expect(mixed.text).toContain('id / ids / outputPath are for images');
    const fmtOnly = await h.callTool('download_asset', { id: 'x', format: 'svg' });
    expect(fmtOnly.text).toContain('go with shapeIds or selector');
    const none = await h.callTool('download_asset', { selector: { name: 'Nope' }, dir: '/tmp/x' });
    expect(none.isError).toBe(true);
    expect(none.text).toContain('selector matched no layer');
    const missing = await h.callTool('download_asset', {
      shapeIds: ['22222222-2222-4222-8222-222222222222'],
      dir: '/tmp/x',
    });
    expect(missing.text).toContain('layer(s) not found in the file');
  });
});

describe('export helpers', () => {
  it('slug: kebab-case from layer and component names, Latin folded to ASCII', () => {
    expect(slug('Icons / Arrow left')).toBe('icons-arrow-left');
    expect(slug('Botón Ñandú — Primary, Hover')).toBe('boton-nandu-primary-hover');
    expect(slug('Ünïcødé')).toBe('unicode');
    expect(slug('Straße Æsir Łódź')).toBe('strasse-aesir-lodz');
    // other scripts keep their letters
    expect(slug('Иконка / Стрелка')).toBe('иконка-стрелка');
    expect(slug('图标 2')).toBe('图标-2');
    // marks of other scripts are letters' spelling: kept, recomposed (NFC)
    expect(slug('ガギグ')).toBe('ガギグ');
    expect(slug('हिन्दी')).toBe('हिन्दी');
    expect(slug('한국어 아이콘')).toBe('한국어-아이콘');
    expect(slug('한국어')).toBe('한국어'.normalize('NFC'));
    expect(slug('Ελληνικά')).toBe('ελληνικά');
    expect(slug('///')).toBe('');
  });

  it('slug: at most 200 UTF-8 bytes, cut between characters; Windows-reserved names get a "-"', () => {
    const long = slug('Иконка '.repeat(60));
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(200);
    expect(Buffer.byteLength(long)).toBeGreaterThan(190);
    expect(long).toMatch(/^(иконка-)+[иконка]+$/u);
    expect(slug('😀'.repeat(80))).toBe('');
    const cjk = slug('图'.repeat(100));
    expect(Buffer.byteLength(cjk)).toBe(198);
    expect(slug('CON')).toBe('con-');
    expect(slug('Lpt1')).toBe('lpt1-');
    expect(slug('Console')).toBe('console');
  });

  it('uniqueNames: suffixes never take a name another layer holds', () => {
    expect(uniqueNames(['icon', 'icon', 'icon-2'])).toEqual(['icon', 'icon-3', 'icon-2']);
    expect(uniqueNames(['a', 'a', 'a'])).toEqual(['a', 'a-2', 'a-3']);
    expect(uniqueNames(['con-', 'con-'])).toEqual(['con-', 'con-2']);
  });

  it('tidySvgNumbers rounds geometry attributes only', () => {
    expect(
      tidySvgNumbers(
        '<svg viewBox="0 0 92.3994140625 41.08221435546875"><path d="M0,0L59.643310546875,1.63519287109375Z" style="fill: rgb(217, 181, 123)"/><text x="1.23456">3.14159</text></svg>',
      ),
    ).toBe(
      '<svg viewBox="0 0 92.399 41.082"><path d="M0,0L59.643,1.635Z" style="fill: rgb(217, 181, 123)"/><text x="1.235">3.14159</text></svg>',
    );
  });
});
