/**
 * `download_asset` layer exports: names from the layers, refusals, and the
 * converter fallback when Penpot's render page is not there (the fake
 * Penpot serves none), marked APPROXIMATE. The Penpot-rendered path
 * (`renderEachWithPenpot`) is checked live (README: live checks).
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/penpot-edit';
import { frame, group, makeFile, rect, seed } from '@penpot-tools/penpot-edit/testing';
import { tidySvgNumbers } from '../render/penpot-render.ts';
import { textShape } from '../testing/fixture.ts';
import { createTestServer, type TestServer } from '../testing/test-server.ts';
import { slug } from './export-shapes.ts';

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
      /"Card" svg: not exported \(holds text, images or effects: needs Penpot's render page \(Penpot's render page is unavailable/,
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

  it('refusals: no dir, both targets, scale on svg, image args mixed in, nothing matched', async () => {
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
    const svgScale = await h.callTool('download_asset', {
      shapeIds: [s.ids.icon],
      format: 'svg',
      scale: 2,
      dir: '/tmp/x',
    });
    expect(svgScale.text).toContain('scale applies to png');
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
  it('slug: kebab-case ASCII from layer and component names', () => {
    expect(slug('Icons / Arrow left')).toBe('icons-arrow-left');
    expect(slug('Botón Ñandú — Primary, Hover')).toBe('boton-nandu-primary-hover');
    expect(slug('///')).toBe('');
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
