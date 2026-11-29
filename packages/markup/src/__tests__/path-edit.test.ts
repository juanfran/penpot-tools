/** Path layers in editable markup: every path has its id and paint, and is edited in place. */
import { describe, expect, it } from 'vitest';
import { applyChanges, type Change, type Uuid } from '@penpot-tools/penpot-edit';
import { MarkupError, planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects } from '../shapes.ts';
import { cardFile, sameSizeText } from './helpers.ts';

type Mod = Change & { id: string; operations: Array<{ attr: string; val: unknown }> };

const SVG =
  '<svg data-name="Wave" viewBox="0 0 100 50" style="position:absolute;left:10px;top:10px;width:100px;height:50px"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#67c4a9"/><stop offset="1" stop-color="#113d4e"/></linearGradient></defs><path data-name="Area" d="M0 50C30 10 70 10 100 40V50H0Z" fill="url(#g)"/><path data-name="Line" d="M0 30C30 0 70 0 100 20" fill="none" stroke="#00aa00" stroke-width="2"/></svg>';

/** A plain board holding an imported svg group (gradient area + stroked line, the line token-bound). */
async function scene() {
  const { file, ids } = cardFile();
  const base = await toEditableMarkup(file, [], { pageId: file.pageId });
  const anchor = new RegExp(`(<div data-id="${ids.dot}"[^\\n]*)`);
  const plan = await planMarkupPatch({
    file,
    pageId: file.pageId,
    target: 'page',
    markup: base.replace(anchor, `$1\n${SVG}`),
    measureText: sameSizeText,
  });
  applyChanges(file, plan.changes);
  const objects = pageObjects(file, file.pageId);
  const byName = (n: string) => Object.values(objects).find((s) => s.name === n)!.id as Uuid;
  const area = byName('Area');
  const line = byName('Line');
  objects[line]!['appliedTokens'] = { strokeColor: 'color.accent' };
  return { file, objects, area, line, group: byName('Wave') };
}

const read = (file: Awaited<ReturnType<typeof scene>>['file']) =>
  toEditableMarkup(file, [], { pageId: file.pageId, maxPathLength: Infinity });
const patch = (file: Awaited<ReturnType<typeof scene>>['file'], markup: string) =>
  planMarkupPatch({
    file,
    pageId: file.pageId,
    target: 'page',
    markup,
    measureText: sameSizeText,
  });
const svgOf = (markup: string, id: string) =>
  new RegExp(`<svg data-id="${id}"[^]*?</svg>`).exec(markup)![0];

describe('path layers in editable markup', () => {
  it('every path of a group has its own data-id, real fill and stroke, gradients in <defs>', async () => {
    const { file, area, line, group } = await scene();
    const m = await read(file);
    expect(m).toContain(`<div data-id="${group}" data-type="group"`);
    expect(svgOf(m, area)).toMatch(
      /<linearGradient id="fill-grad-[^"]+" gradientUnits="userSpaceOnUse"/,
    );
    expect(svgOf(m, area)).toMatch(/fill="url\(#fill-grad-/);
    expect(svgOf(m, line)).toContain('stroke="#00aa00"');
    expect(svgOf(m, line)).toContain('data-tokens="strokeColor:color.accent"');
    expect((await patch(file, m)).changes).toEqual([]);
  });

  it('a new d updates the path in place: same id, nothing added or deleted, tokens kept', async () => {
    const { file, objects, area, line } = await scene();
    const m = await read(file);
    const old = /<path d="([^"]+)"[^>]*stroke=/.exec(svgOf(m, line))![1]!;
    const p = await patch(file, m.replace(old, 'M510,150C540,100,580,100,610,120'));
    expect(p.changes.map((c) => c.type).filter((t) => t !== 'reg-objects')).toEqual(['mod-obj']);
    const mod = p.changes.find((c) => c.type === 'mod-obj') as Mod;
    expect(mod.id).toBe(line);
    expect(mod.operations.map((o) => o.attr)).toEqual(
      expect.arrayContaining(['content', 'selrect', 'points']),
    );
    expect(mod.operations.map((o) => o.attr)).not.toContain('strokes');
    expect(mod.operations.map((o) => o.attr)).not.toContain('appliedTokens');
    applyChanges(file, p.changes);
    expect(objects[line]!['appliedTokens']).toEqual({ strokeColor: 'color.accent' });
    // the curve's top (Bézier extremum), not its control points
    expect((objects[line]!['selrect'] as { y: number }).y).toBeCloseTo(107.5, 1);
    // the area did not move (its box in the regrown group did); a re-read writes nothing
    const again = await read(file);
    const drawing = (svg: string) => svg.replace(/ style="[^"]*"/, '');
    expect(drawing(svgOf(again, area))).toBe(drawing(svgOf(m, area)));
    expect((await patch(file, again)).changes).toEqual([]);
  });

  it('a gradient path with a new d keeps its page-space gradient', async () => {
    const { file, objects, area } = await scene();
    const m = await read(file);
    const before = svgOf(m, area);
    const grad = /<linearGradient[^]*?<\/linearGradient>/.exec(before)![0];
    const d = /<path d="([^"]+)"/.exec(before)![1]!;
    const p = await patch(file, m.replace(d, 'M510,160L560,120L610,160Z'));
    const mod = p.changes.find((c) => c.type === 'mod-obj') as Mod;
    expect(mod.id).toBe(area);
    applyChanges(file, p.changes);
    const g = (objects[area]!['fills'] as Array<{ fillColorGradient: { stops: unknown[] } }>)[0]!;
    expect(g.fillColorGradient.stops).toHaveLength(2);
    const after = /<linearGradient[^>]*gradientTransform="([^"]+)"/.exec(
      svgOf(await read(file), area),
    )![1];
    expect(after).toBe(/gradientTransform="([^"]+)"/.exec(grad)![1]);
  });

  it('a new stroke colour unbinds the colour token only, with a warning', async () => {
    const { file, objects, line } = await scene();
    objects[line]!['appliedTokens'] = { strokeColor: 'color.accent', strokeWidth: 'border.m' };
    const m = await read(file);
    const p = await patch(file, m.replace('stroke="#00aa00"', 'stroke="#ff0000"'));
    const mod = p.changes.find((c) => c.type === 'mod-obj') as Mod;
    expect(mod.id).toBe(line);
    expect(mod.operations.map((o) => o.attr).sort()).toEqual(['appliedTokens', 'strokes']);
    expect(p.warnings.join('\n')).toMatch(/strokeColor changed, token "color.accent" unbound/);
    applyChanges(file, p.changes);
    expect(objects[line]!['appliedTokens']).toEqual({ strokeWidth: 'border.m' });
    const s = (objects[line]!['strokes'] as Array<Record<string, unknown>>)[0]!;
    expect(s).toMatchObject({ strokeColor: '#ff0000', strokeWidth: 2 });
  });

  it('a new gradient stop is written on the fill; the elided d stays as stored', async () => {
    const { file, objects, area } = await scene();
    const m = await toEditableMarkup(file, [], { pageId: file.pageId, maxPathLength: 10 });
    expect(svgOf(m, area)).toContain('d="…"');
    const content = objects[area]!['content'];
    const p = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: 'page',
      markup: m.replace('stop-color="#113d4e"', 'stop-color="#000000"'),
      measureText: sameSizeText,
    });
    const mod = p.changes.find((c) => c.type === 'mod-obj') as Mod;
    expect(mod.operations.map((o) => o.attr)).toEqual(['fills']);
    applyChanges(file, p.changes);
    expect(objects[area]!['content']).toEqual(content);
    const stops = (objects[area]!['fills'] as any[])[0].fillColorGradient.stops;
    expect(stops[1].color).toBe('#000000');
  });

  it('elided or full path data both round-trip to nothing, whatever the read elided', async () => {
    const { file } = await scene();
    for (const maxPathLength of [10, 400, Infinity]) {
      const m = await toEditableMarkup(file, [], { pageId: file.pageId, maxPathLength });
      expect((await patch(file, m)).changes, String(maxPathLength)).toEqual([]);
    }
  });

  it('a second drawing inside a path layer is refused', async () => {
    const { file, line } = await scene();
    const m = await read(file);
    const svg = svgOf(m, line);
    await expect(
      patch(file, m.replace(svg, svg.replace('</svg>', '<circle cx="1" cy="1" r="1"/></svg>'))),
    ).rejects.toThrow(MarkupError);
    // path data that does not draw anything is refused, not dropped
    const d = /<path d="([^"]+)"/.exec(svg)![1]!;
    await expect(patch(file, m.replace(d, 'nonsense'))).rejects.toThrow(/could not be read/);
  });

  it('a var() stroke takes the token value and binds it; an unknown one uses its fallback', async () => {
    const { file, objects, area, line } = await scene();
    file.tokens = {
      sets: [
        {
          id: 'set' as Uuid,
          name: 'core',
          tokens: [{ id: 't1' as Uuid, name: 'color.ink', type: 'color', value: '#075e78' }],
        },
      ],
      themes: [{ id: 'th' as Uuid, name: 'light', group: 'mode', sets: ['core'] }],
      activeThemes: ['mode/light'],
    };
    const m = await read(file);
    const p = await patch(
      file,
      m
        .replace('stroke="#00aa00"', 'stroke="var(--color-ink, #166658)"')
        .replace(
          svgOf(m, area),
          svgOf(m, area).replace(/fill="url\(#[^)]+\)"/, 'fill="var(--color-nope, #ff0000)"'),
        ),
    );
    applyChanges(file, p.changes);
    expect(objects[line]!['appliedTokens']).toEqual({ strokeColor: 'color.ink' });
    expect((objects[line]!['strokes'] as Array<Record<string, unknown>>)[0]).toMatchObject({
      strokeColor: '#075e78',
      strokeWidth: 2,
    });
    expect(objects[area]!['appliedTokens']).toBeUndefined();
    expect((objects[area]!['fills'] as Array<Record<string, unknown>>)[0]).toMatchObject({
      fillColor: '#ff0000',
    });
    const w = p.warnings.join('\n');
    expect(w).toContain(
      '--color-nope is not an active token in this file; fill used its fallback #ff0000',
    );
    expect(w).not.toMatch(/unbound/);
    // read back: hex + data-tokens; that round trip writes nothing
    expect((await patch(file, await read(file))).changes).toEqual([]);
  });

  it('a new <svg> with a var() stroke links the token', async () => {
    const { file, ids } = cardFile();
    file.tokens = {
      sets: [
        {
          id: 'set' as Uuid,
          name: 'core',
          tokens: [{ id: 't1' as Uuid, name: 'color.ink', type: 'color', value: '#075e78' }],
        },
      ],
      themes: [{ id: 'th' as Uuid, name: 'light', group: 'mode', sets: ['core'] }],
      activeThemes: ['mode/light'],
    };
    const base = await toEditableMarkup(file, [], { pageId: file.pageId });
    const anchor = new RegExp(`(<div data-id="${ids.dot}"[^\\n]*)`);
    const icon =
      '<svg data-name="Icon" viewBox="0 0 24 24" fill="none" stroke="var(--color-ink, #166658)" style="position:absolute;left:4px;top:4px;width:24px;height:24px"><path d="M2 12H22"/></svg>';
    const p = await patch(file, base.replace(anchor, `$1\n${icon}`));
    applyChanges(file, p.changes);
    const path = Object.values(pageObjects(file, file.pageId)).find((o) => o['type'] === 'path')!;
    expect(path['appliedTokens']).toEqual({ strokeColor: 'color.ink' });
    expect((path['strokes'] as Array<Record<string, unknown>>)[0]!['strokeColor']).toBe('#075e78');
  });
});
