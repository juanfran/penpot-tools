/**
 * Full pipeline in the sandboxed Chromium: HTML → walker → shapes. Checks the
 * write-engine mappings (text runs, paragraphs, transforms, SVG, grid, layout
 * items, ids, placement) and that every bundle passes penpot-model's
 * `validateChanges` (the shape Penpot's schemas accept).
 */
import { describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/converter/types';
import { validateChanges } from '@penpot-tools/penpot-model';
import { buildShapesFromHtml, htmlToChanges } from './index';
import { SETTINGS_PANEL_HTML } from './__fixtures__/settings-panel';

const PAGE_ID = '00000000-0000-0000-0000-000000000001' as Uuid;
const ROOT = '00000000-0000-0000-0000-000000000000' as Uuid;
type S = Record<string, unknown> & { id: Uuid; name: string; type: string };
type Content = {
  verticalAlign: string;
  children: { children: (Record<string, unknown> & { children: Record<string, string>[] })[] }[];
};

async function build(html: string, extra: Partial<Parameters<typeof htmlToChanges>[1]> = {}) {
  const bundle = await htmlToChanges(html, { pageId: PAGE_ID, autoLoadFonts: false, ...extra });
  expect(validateChanges(bundle.changes)).toEqual({ ok: true });
  const shapes = bundle.shapes as unknown as S[];
  const byName = (n: string) => {
    const s = shapes.find((x) => x.name === n);
    if (!s) throw new Error(`no shape named ${n}: ${shapes.map((x) => x.name).join(', ')}`);
    return s;
  };
  return { bundle, shapes, byName };
}

const paragraphs = (s: S) => (s['content'] as Content).children[0]!.children;

describe('builder integration — text', () => {
  it('keeps inline <b>/<em>/<a>/<u>/<s>/<span> as styled leaves of ONE text', async () => {
    const { byName, shapes } = await build(
      `<p data-name="Copy" style="font-family:Inter; font-size:16px; width:600px;">Read <b>bold</b>, <em>italic</em>, <a style="color:#2563eb; text-decoration:underline">a link</a>, <u>under</u>, <s>struck</s> and <span style="letter-spacing:2px; text-transform:uppercase">caps</span>.</p>`,
    );
    expect(shapes.filter((s) => s.type === 'text')).toHaveLength(1);
    const leaves = paragraphs(byName('Copy'))[0]!.children;
    const find = (t: string) => leaves.find((l) => l['text'] === t)!;
    expect(find('bold')).toMatchObject({ fontWeight: '700', fontVariantId: '700' });
    expect(find('italic')).toMatchObject({ fontStyle: 'italic', fontVariantId: 'italic' });
    expect(find('a link')).toMatchObject({
      textDecoration: 'underline',
      fills: [{ fillColor: '#2563eb', fillOpacity: 1 }],
    });
    expect(find('under')).toMatchObject({ textDecoration: 'underline' });
    expect(find('struck')).toMatchObject({ textDecoration: 'line-through' });
    expect(find('caps')).toMatchObject({ textTransform: 'uppercase', letterSpacing: '2' });
    expect(leaves.map((l) => l['text']).join('')).toBe(
      'Read bold, italic, a link, under, struck and caps.',
    );
  }, 20_000);

  it('turns <br> and plain <p> children into paragraphs of one text', async () => {
    const { byName } = await build(
      `<div data-name="Wrap" style="width:300px; background:#fff; padding:8px;"><div data-name="Address" style="font-size:14px">Casa<br>Olivar</div><div data-name="Stack"><p>First</p><p style="font-weight:700; text-align:center">Second</p></div></div>`,
    );
    expect(
      paragraphs(byName('Address')).map((p) => p.children.map((l) => l['text']).join('')),
    ).toEqual(['Casa', 'Olivar']);
    const stack = paragraphs(byName('Stack'));
    expect(stack.map((p) => p.children.map((l) => l['text']).join(''))).toEqual([
      'First',
      'Second',
    ]);
    expect(stack[1]!.children[0]).toMatchObject({ fontWeight: '700' });
  }, 20_000);

  it('infers grow types: hugging label → auto-width, wrapped paragraph → auto-height, centred box → fixed', async () => {
    const { byName } =
      await build(`<div data-name="Root" style="position:relative; width:400px; height:300px;">
      <span data-name="Label" style="position:absolute; left:0; top:0; font-size:14px;">Short label</span>
      <p data-name="Para" style="position:absolute; left:0; top:40px; width:160px; font-size:14px;">A paragraph long enough to wrap onto several lines here.</p>
      <div data-name="Centred" style="position:absolute; left:200px; top:0; width:120px; height:60px; display:flex; align-items:center; justify-content:center; font-size:14px;">OK</div>
    </div>`);
    expect(byName('Label')['growType']).toBe('auto-width');
    expect(byName('Para')).toMatchObject({ growType: 'auto-height', width: 160 });
    const centred = byName('Centred');
    expect(centred).toMatchObject({ growType: 'fixed', width: 120, height: 60 });
    expect((centred['content'] as Content).verticalAlign).toBe('center');
    expect(paragraphs(centred)[0]).toMatchObject({ textAlign: 'center' });
  }, 20_000);
});

describe('builder integration — geometry', () => {
  it('measures the untransformed box and applies rotate()/scaleX(-1) like the browser', async () => {
    const { byName } =
      await build(`<div data-name="Root" style="position:relative; width:400px; height:300px;">
      <div data-name="Tilted" style="position:absolute; left:100px; top:100px; width:120px; height:40px; transform:rotate(30deg); background:#f00;">
        <div data-name="Inner" style="position:absolute; left:10px; top:10px; width:20px; height:20px; transform:rotate(30deg); background:#00f;"></div>
      </div>
      <div data-name="Mirror" style="position:absolute; left:250px; top:200px; width:80px; height:30px; transform:scaleX(-1); background:#0f0;"></div>
    </div>`);
    const tilted = byName('Tilted');
    expect(tilted).toMatchObject({ x: 100, y: 100, width: 120, height: 40, rotation: 30 });
    const pts = tilted['points'] as { x: number; y: number }[];
    const c = { x: 160, y: 120 };
    const rad = Math.PI / 6;
    expect(pts[0]!.x).toBeCloseTo(c.x + -60 * Math.cos(rad) - -20 * Math.sin(rad), 6);
    expect(pts[0]!.y).toBeCloseTo(c.y + -60 * Math.sin(rad) + -20 * Math.cos(rad), 6);
    // A rotated child of a rotated parent: rotations add up, centre follows the parent.
    const inner = byName('Inner');
    expect(inner['rotation']).toBe(60);
    const local = { x: 110 + 10 - c.x, y: 110 + 10 - c.y };
    const sel = inner['selrect'] as { x: number; y: number };
    expect(sel.x + 10).toBeCloseTo(c.x + local.x * Math.cos(rad) - local.y * Math.sin(rad), 1);
    expect(sel.y + 10).toBeCloseTo(c.y + local.x * Math.sin(rad) + local.y * Math.cos(rad), 1);
    expect(byName('Mirror')).toMatchObject({ x: 250, y: 200, flipX: true, rotation: 0 });
  }, 20_000);

  it('places a new board right of the page content and appends it on top', async () => {
    const existing = {
      [ROOT]: { id: ROOT, type: 'frame', shapes: ['11111111-1111-4111-8111-111111111111' as Uuid] },
      '11111111-1111-4111-8111-111111111111': {
        id: '11111111-1111-4111-8111-111111111111' as Uuid,
        parentId: ROOT,
        selrect: { x: 0, y: 50, width: 500, height: 400 },
      },
    };
    const { bundle } = await build(
      `<div data-name="New" style="width:100px; height:80px; background:#000"><span>x</span></div>`,
      {
        existingObjects: existing,
      },
    );
    const root = bundle.shapes[0] as unknown as S;
    expect(root).toMatchObject({ x: 600, y: 50, parentId: ROOT });
    const first = bundle.changes[0] as { type: string; index?: number };
    expect(first.type).toBe('add-obj');
    expect(first.index).toBeUndefined();
  }, 20_000);
});

describe('builder integration — SVG, grid, layout items, visuals', () => {
  it('turns inline <svg> into a board with its CSS box holding paths with computed geometry', async () => {
    const { byName, shapes } =
      await build(`<div data-name="Root" style="display:flex; gap:8px; color:#334155">
      <svg data-name="Check" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 6 9 17l-5-5"/><rect x="2" y="2" width="20" height="20" rx="4"/></svg>
      <span>Done</span></div>`);
    const icon = byName('Check');
    expect(icon).toMatchObject({
      type: 'frame',
      width: 32,
      height: 32,
      fills: [],
      showContent: false, // inline <svg> clips (UA overflow: hidden)
      layoutItemHSizing: 'fix',
      layoutItemVSizing: 'fix',
    });
    const kids = (icon['shapes'] as Uuid[]).map((id) => shapes.find((s) => s.id === id)!);
    expect(kids.map((k) => k.type).sort()).toEqual(['path', 'rect']);
    const path = kids.find((k) => k.type === 'path')!;
    expect((path['strokes'] as { strokeColor: string }[])[0]!.strokeColor).toBe('#334155');
    expect(path['selrect']).toBeDefined();
    expect(shapes.some((s) => s.type === 'svg-raw')).toBe(false);
  }, 20_000);

  it('imports an empty flex/grid container as a board, not a rect', async () => {
    const { byName } =
      await build(`<div data-name="Root" style="display:flex; flex-direction:column; gap:8px; width:300px">
      <div data-name="Form" style="display:flex; flex-direction:column; gap:12px; height:120px; padding:8px; background:#f1f5f9"></div>
      <div data-name="Results" style="display:grid; grid-template-columns:1fr 1fr; height:40px"></div>
    </div>`);
    expect(byName('Form')).toMatchObject({
      type: 'frame',
      layout: 'flex',
      layoutFlexDir: 'column',
      height: 120,
      layoutItemVSizing: 'fix',
      shapes: [],
    });
    expect(byName('Results')).toMatchObject({ type: 'frame', layout: 'grid', height: 40 });
  }, 20_000);

  it('hugs an empty flex board whose CSS size comes from its content', async () => {
    const { byName } =
      await build(`<div data-name="Root" style="display:flex; flex-direction:column; align-items:flex-start; width:300px">
      <div data-name="Filters" style="display:flex; gap:8px; padding:4px"></div>
    </div>`);
    expect(byName('Filters')).toMatchObject({
      type: 'frame',
      layoutItemHSizing: 'auto',
      layoutItemVSizing: 'auto',
    });
  }, 20_000);

  it('lays out var(--dotted.names) (invalid CSS idents) with their fallback or token', async () => {
    const { byName } = await build(
      `<div data-name="Pill" style="width:80px; height:30px; border-radius:var(--radius.pill, 999px); background:var(--color.accent, #2f7d5b)"></div>`,
    );
    expect(byName('Pill')['fills']).toEqual([{ fillColor: '#2f7d5b', fillOpacity: 1 }]);
    expect(byName('Pill')['r1']).toBe(999);
  }, 20_000);

  it('sizes a hugging row from its tallest stretched child (it hugs; the others fill)', async () => {
    const { byName } =
      await build(`<div data-name="Repro row" style="width:600px;display:flex;gap:20px;padding:20px;background:#fff">
      <div data-name="Tall" style="flex:1;display:flex;flex-direction:column;gap:10px;background:#dde"><div data-name="A" style="height:200px;background:#99c"></div></div>
      <div data-name="Short" style="width:200px;display:flex;flex-direction:column;background:#edd;border-left:2px solid #c66"><div data-name="B" style="height:60px;background:#c99"></div></div>
    </div>`);
    expect(byName('Repro row')).toMatchObject({ height: 240, layoutItemVSizing: 'auto' });
    // Penpot sizes the row from Tall's content: 200 + padding = 240, as CSS,
    // and it grows with Tall (no min frozen at the measured stretch).
    expect(byName('Tall')).toMatchObject({ height: 200, layoutItemVSizing: 'auto' });
    expect(byName('Short')).toMatchObject({ height: 200, layoutItemVSizing: 'fill' });
    expect(byName('Tall')['layoutItemMinH']).toBeUndefined();
    expect(byName('Short')['layoutItemMinH']).toBeUndefined();
  }, 20_000);

  it('stretches items to their wrapped line (fill on the cross axis, no derived min)', async () => {
    const { byName } =
      await build(`<div data-name="Kit" style="width:300px;display:flex;flex-wrap:wrap;gap:10px;padding:10px">
      <div data-name="Large" style="width:120px;height:47px;background:#2f7d5b"></div>
      <div data-name="Small" style="width:100px;display:flex;padding:8px;background:#2f7d5b"><div data-name="Dot" style="width:16px;height:16px;background:#fff"></div></div>
      <div data-name="Next line" style="width:200px;display:flex;padding:7px;background:#eee"><div data-name="Bar" style="width:20px;height:16px;background:#000"></div></div>
    </div>`);
    // Chromium stretches Small to its line (47); Penpot's fill does the same.
    // Large (fixed) holds the first line.
    expect(byName('Small')).toMatchObject({ height: 47, layoutItemVSizing: 'fill' });
    expect(byName('Small')['layoutItemMinH']).toBeUndefined();
    // A line of fill items alone: its tallest hugs its content.
    expect(byName('Next line')).toMatchObject({ height: 30, layoutItemVSizing: 'auto' });
    expect(byName('Kit')).toMatchObject({
      height: 10 + 47 + 10 + 30 + 10,
      layoutItemVSizing: 'auto',
    });
  }, 20_000);

  it('maps grid spans/areas, absolute children in flex, margins and min sizes', async () => {
    const { byName } =
      await build(`<div data-name="Root" style="display:flex; flex-direction:column; gap:10px; width:400px; position:relative;">
      <div data-name="Grid" style="display:grid; grid-template-columns:100px 1fr; grid-template-areas:'side main' 'foot foot'; gap:6px;">
        <div data-name="Side" style="grid-area:side; height:30px; background:#eee"></div>
        <div data-name="Main" style="grid-area:main; height:30px; background:#ddd"></div>
        <div data-name="Foot" style="grid-area:foot; height:20px; background:#ccc"></div>
      </div>
      <div data-name="Pinned" style="position:absolute; right:0; top:0; width:20px; height:20px; background:red"></div>
      <div data-name="Spaced" style="margin:4px 8px; min-width:50px; height:12px; background:#000"></div>
    </div>`);
    const grid = byName('Grid');
    expect(grid).toMatchObject({
      layout: 'grid',
      layoutGridColumns: [
        { type: 'fixed', value: 100 },
        { type: 'flex', value: 1 },
      ],
      layoutGap: { rowGap: 6, columnGap: 6 },
    });
    const cells = Object.values(grid['layoutGridCells'] as Record<string, Record<string, unknown>>);
    const foot = cells.find((c) => (c['shapes'] as Uuid[]).includes(byName('Foot').id))!;
    expect(foot).toMatchObject({
      row: 2,
      column: 1,
      columnSpan: 2,
      position: 'area',
      areaName: 'foot',
    });
    expect(byName('Pinned')).toMatchObject({ layoutItemAbsolute: true });
    expect(byName('Spaced')).toMatchObject({
      layoutItemMargin: { m1: 4, m2: 8, m3: 4, m4: 8 },
      layoutItemMinW: 50,
      layoutItemHSizing: 'fill',
    });
  }, 20_000);

  it('maps stacked backgrounds, several shadows, blur, blend, opacity and per-side borders', async () => {
    const { byName, bundle } =
      await build(`<div data-name="Root" style="width:300px; height:200px; position:relative;">
      <div data-name="Fx" style="position:absolute; inset:20px; background:linear-gradient(90deg, rgba(255,255,255,0.4), transparent), #4f46e5; box-shadow:0 1px 2px rgba(0,0,0,.2), 0 8px 24px rgba(0,0,0,.25); filter:blur(1px); mix-blend-mode:multiply; opacity:.9; border-bottom:3px solid #111; backdrop-filter:blur(6px)"></div>
    </div>`);
    const fx = byName('Fx');
    const fills = fx['fills'] as Record<string, unknown>[];
    expect(fills).toHaveLength(2);
    expect(fills[0]!['fillColorGradient']).toBeDefined();
    expect(fills[1]).toEqual({ fillColor: '#4f46e5', fillOpacity: 1 });
    expect(fx['shadow']).toHaveLength(2);
    expect(fx).toMatchObject({
      blur: { type: 'layer-blur', value: 1 },
      backgroundBlur: { type: 'background-blur', value: 6 },
      blendMode: 'multiply',
      opacity: 0.9,
    });
    expect((fx['strokes'] as Record<string, unknown>[])[0]).toMatchObject({
      strokeWidthBottom: 3,
      strokeWidthTop: 0,
      strokeColor: '#111111',
    });
    expect(bundle.warnings).toEqual([]);
  }, 20_000);

  it('warns for what it cannot map instead of dropping it silently', async () => {
    const { bundle } =
      await build(`<div data-name="Root" style="width:200px; height:100px; position:relative;">
      <div data-name="Clipped" style="position:absolute; inset:0; clip-path:circle(40%); filter:sepia(1); background:#000"></div>
      <p data-name="Fancy" style="position:absolute; top:0; font-family:'Comic Neue Pro X'; text-decoration:overline">Hi <mark>there</mark></p>
    </div>`);
    const w = bundle.warnings.join('\n');
    expect(w).toContain('clip-path');
    expect(w).toContain('sepia');
    expect(w).toContain('Comic Neue Pro X');
    expect(w).toContain('overline');
    expect(w).toContain('inline span');
  }, 20_000);
});

describe('builder integration — patch-mode API', () => {
  it('buildShapesFromHtml keeps data-id, maps walker nodes to shapes and builds no changes', async () => {
    const A = 'aaaaaaaa-0000-4000-8000-000000000001';
    const B = 'aaaaaaaa-0000-4000-8000-000000000002';
    const built = await buildShapesFromHtml(
      `<div data-id="${A}" data-name="Card" style="display:flex; padding:8px; background:#fff"><div data-id="${B}" data-type="text" data-name="Title">Hello</div><div data-name="New"></div></div>`,
      {
        pageId: PAGE_ID,
        preserveIds: true,
        wrap: 'never',
        autoLoadFonts: false,
        rootPosition: { x: 0, y: 0 },
      },
    );
    expect(built.rootIds).toEqual([A]);
    const card = built.measured.find((n) => n.dataAttrs['data-id'] === A)!;
    const title = built.measured.find((n) => n.dataAttrs['data-id'] === B)!;
    expect(built.nodeToShape.get(card.index)).toBe(A);
    expect(built.nodeToShape.get(title.index)).toBe(B);
    expect(built.shapeToNode.get(B as Uuid)).toBe(title.index);
    expect(built.shapes.find((s) => s.id === B)!.type).toBe('text');
    const fresh = built.measured.find((n) => n.dataAttrs['data-name'] === 'New')!;
    expect(built.nodeToShape.get(fresh.index)).toMatch(/^[0-9a-f-]{36}$/);
  }, 20_000);

  it('every bundle of the bigger fixtures validates', async () => {
    const { bundle } = await build(SETTINGS_PANEL_HTML);
    expect(bundle.shapes.length).toBeGreaterThan(30);
  }, 30_000);
});
