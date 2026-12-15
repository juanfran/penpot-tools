/** Gradients round-trip exactly: markup and converter share one formula. */
import { describe, expect, it } from 'vitest';
import { applyChanges, type Uuid } from '@penpot-tools/penpot-edit';
import { frame, makeFile, rect, seed, uuid } from '@penpot-tools/penpot-edit/testing';
import { gradientFillFromBackgroundImage } from '@penpot-tools/html-to-penpot';
import { planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects } from '../shapes.ts';
import { sameSizeText } from './helpers.ts';

// what a `linear-gradient(160deg, red, blue)` import stores on a 300×100 box
const G160 = {
  type: 'linear',
  startX: 0.3879454766391995,
  startY: -0.42360181804464914,
  endX: 0.6120545233608005,
  endY: 1.423601818044649,
  width: 1,
  stops: [
    { color: '#ff0000', opacity: 1, offset: 0 },
    { color: '#0000ff', opacity: 1, offset: 1 },
  ],
};

function scene(gradient: unknown = G160) {
  const file = makeFile();
  const board = frame({ id: uuid(), name: 'Board', x: 0, y: 0, width: 400, height: 200 });
  const banner = rect({
    id: uuid(),
    name: 'Banner',
    x: 20,
    y: 20,
    width: 300,
    height: 100,
    parentId: board.id,
    frameId: board.id,
    fills: [{ fillColorGradient: gradient, fillOpacity: 1 }],
  });
  seed(file, file.pageId, [board, banner]);
  return { file, banner: banner.id as Uuid };
}

const plan = (file: ReturnType<typeof makeFile>, markup: string) =>
  planMarkupPatch({ file, pageId: file.pageId, target: 'page', markup, measureText: sameSizeText });

describe('gradients in patch mode', () => {
  it('a 160deg gradient on a 300×100 box reads back as 160deg; an unchanged round trip writes nothing', async () => {
    const { file } = scene();
    const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
    expect(markup).toContain('linear-gradient(160deg, #ff0000 0%, #0000ff 100%)');
    expect((await plan(file, markup)).changes).toEqual([]);
  });

  it('a background edit keeps the unchanged gradient layer exactly', async () => {
    const { file, banner } = scene();
    const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
    const layer = 'linear-gradient(160deg, #ff0000 0%, #0000ff 100%)';
    const p = await plan(
      file,
      markup.replace(layer, `linear-gradient(90deg, #ffffff 0%, #000000 100%), ${layer}`),
    );
    applyChanges(file, p.changes);
    const fills = pageObjects(file, file.pageId)[banner]!['fills'] as any[];
    expect(fills).toHaveLength(2);
    expect(fills).toContainEqual({ fillColorGradient: G160, fillOpacity: 1 });
  });

  it('a new angle is stored for the box and reads back as written (stops too)', async () => {
    const { file, banner } = scene();
    const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
    const css = 'linear-gradient(70deg, #ff0000 0%, #00ff00 35%, #0000ff 100%)';
    const p = await plan(file, markup.replace(/linear-gradient\(160deg[^)]*\)/, css));
    applyChanges(file, p.changes);
    const g = (pageObjects(file, file.pageId)[banner]!['fills'] as any[])[0].fillColorGradient;
    expect(g.stops.map((s: any) => s.offset)).toEqual([0, 0.35, 1]);
    const again = await toEditableMarkup(file, [], { pageId: file.pageId });
    expect(again).toContain(css);
    expect((await plan(file, again)).changes).toEqual([]);
  });

  it('a circle radial gradient on a non-square box stays a circle and round-trips', async () => {
    const { file, banner } = scene();
    const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
    const css = 'radial-gradient(circle at 50% 50%, #ff0000 0%, #0000ff 100%)';
    const p = await plan(file, markup.replace(/linear-gradient\(160deg[^)]*\)/, css));
    applyChanges(file, p.changes);
    const g = (pageObjects(file, file.pageId)[banner]!['fills'] as any[])[0].fillColorGradient;
    // exactly the import's mapping on the 300×100 box
    const imported = gradientFillFromBackgroundImage(
      'radial-gradient(circle at 50% 50%, rgb(255, 0, 0) 0%, rgb(0, 0, 255) 100%)',
      { width: 300, height: 100 },
    )!.fillColorGradient as any;
    expect(g).toEqual({
      ...imported,
      stops: imported.stops.map((s: any) => ({ ...s, color: s.color.toLowerCase() })),
    });
    // a circle in pixels on 300×100: rx/ry in box units = (r/300)/(r/100)
    expect(g.width).toBeCloseTo(1 / 3, 6);
    const again = await toEditableMarkup(file, [], { pageId: file.pageId });
    expect(again).toContain(css);
    expect((await plan(file, again)).changes).toEqual([]);
  });

  it('stacked fills keep their order: fills[0] is on top in Penpot and the first CSS layer', async () => {
    const red = { fillColor: '#ff0000', fillOpacity: 1 };
    const blue = { fillColor: '#0000ff', fillOpacity: 1 };
    const { file, banner } = scene();
    (pageObjects(file, file.pageId)[banner] as Record<string, unknown>)['fills'] = [red, blue];
    const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
    const top = markup.indexOf('#ff0000');
    expect(top).toBeGreaterThan(-1);
    expect(top).toBeLessThan(markup.indexOf('#0000ff'));
    expect((await plan(file, markup)).changes).toEqual([]);
    // recolour the bottom layer only: the top one stays first
    const p = await plan(file, markup.replace(/#0000ff/g, '#00ff00'));
    applyChanges(file, p.changes);
    expect(pageObjects(file, file.pageId)[banner]!['fills']).toEqual([
      red,
      { fillColor: '#00ff00', fillOpacity: 1 },
    ]);
  });

  it('a transparent stop keeps its colour (rgba) or takes its neighbour (transparent)', async () => {
    const { file, banner } = scene();
    const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
    const layer = 'linear-gradient(160deg, #ff0000 0%, #0000ff 100%)';
    const p = await plan(
      file,
      markup.replace(
        layer,
        'linear-gradient(180deg, #6911D4 0%, rgba(105,17,212,0) 100%), linear-gradient(90deg, #E11D48, transparent)',
      ),
    );
    applyChanges(file, p.changes);
    const after = pageObjects(file, file.pageId)[banner]!;
    const fills = after['fills'] as Array<{
      fillOpacity: number;
      fillColorGradient: { stops: unknown[] };
    }>;
    expect(fills.map((f) => f.fillOpacity)).toEqual([1, 1]);
    expect(fills[0]!.fillColorGradient.stops).toEqual([
      { color: '#6911d4', opacity: 1, offset: 0 },
      { color: '#6911d4', opacity: 0, offset: 1 },
    ]);
    expect(fills[1]!.fillColorGradient.stops).toEqual([
      { color: '#e11d48', opacity: 1, offset: 0 },
      { color: '#e11d48', opacity: 0, offset: 1 },
    ]);
  });

  it('layers keep CSS order: the first layer is fills[0] (Penpot paints it on top), the colour last', async () => {
    const { file, banner } = scene();
    const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
    const layer = 'linear-gradient(160deg, #ff0000 0%, #0000ff 100%)';
    const top = 'linear-gradient(90deg, #ffffff 0%, rgba(255, 255, 255, 0) 100%)';
    const p = await plan(
      file,
      markup.replace(`background:${layer}`, `background:${top}, ${layer} #cbd5e1`),
    );
    expect(p.changes).toHaveLength(1);
    applyChanges(file, p.changes);
    const fills = pageObjects(file, file.pageId)[banner]!['fills'] as any[];
    expect(fills.map((f) => f.fillColor ?? f.fillColorGradient.stops[0].color)).toEqual([
      '#ffffff',
      '#ff0000',
      '#cbd5e1',
    ]);
    const again = await toEditableMarkup(file, [], { pageId: file.pageId });
    expect(again.indexOf('#ffffff 0%')).toBeLessThan(again.indexOf('#ff0000 0%'));
    expect((await plan(file, again)).changes).toEqual([]);
  });
});

describe('gradient stop colours in patch mode are read as the browser reads them', () => {
  const RED_HALF = [
    'rgba(255,0,0,.5)',
    'rgba(255, 0, 0, 0.5)',
    'rgba(255,0,0,50%)',
    'rgb(255 0 0 / 50%)',
    'rgb(255 0 0 / .5)',
    'rgba(255 0 0 / 0.5)',
    'rgb(100% 0% 0% / 50%)',
    'hsl(0 100% 50% / 50%)',
    'hsl(0deg 100% 50% / .5)',
    'hsla(0, 100%, 50%, .5)',
    'hsla(360, 100%, 50%, 0.5)',
  ];
  const RED_OPAQUE = [
    'red',
    'RED',
    '#f00',
    '#ff0000',
    '#FF0000',
    'rgb(255,0,0)',
    'hsl(0, 100%, 50%)',
  ];
  const RED_HEX_ALPHA: Array<[string, number]> = [
    ['#ff000080', 0.502],
    ['#f008', 0.5333],
  ];

  async function firstStop(color: string) {
    const { file, banner } = scene();
    const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
    const p = await plan(
      file,
      markup.replace(
        /linear-gradient\(160deg[^)]*\)/,
        `linear-gradient(90deg, ${color} 0%, rgba(0,0,255,.75) 100%)`,
      ),
    );
    applyChanges(file, p.changes);
    const fill = (pageObjects(file, file.pageId)[banner]!['fills'] as any[])[0];
    expect(fill.fillOpacity).toBe(1);
    const stops = fill.fillColorGradient.stops;
    expect(stops[1]).toEqual({ color: '#0000ff', opacity: 0.75, offset: 1 });
    return stops[0];
  }

  it.each(RED_HALF)('%s → #ff0000 at opacity 0.5', async (c) => {
    expect(await firstStop(c)).toEqual({ color: '#ff0000', opacity: 0.5, offset: 0 });
  });
  it.each(RED_OPAQUE)('%s → #ff0000 opaque', async (c) => {
    expect(await firstStop(c)).toEqual({ color: '#ff0000', opacity: 1, offset: 0 });
  });
  it.each(RED_HEX_ALPHA)('%s → #ff0000 at its hex alpha', async (c, a) => {
    const s = await firstStop(c);
    expect(s.color).toBe('#ff0000');
    expect(s.opacity).toBeCloseTo(a, 3);
  });

  it('dropping the read-back background-size/position/repeat for one shorthand warns about nothing', async () => {
    const { file, banner } = scene();
    (pageObjects(file, file.pageId)[banner] as Record<string, unknown>)['fills'] = [
      { fillColorGradient: G160, fillOpacity: 1 },
      { fillColor: '#00ff00', fillOpacity: 1 },
    ];
    const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
    expect(markup).toContain('background-size');
    const p = await plan(
      file,
      markup.replace(
        /background-image:[^;"]*;\s*background-size:[^;"]*;\s*background-position:[^;"]*;\s*background-repeat:[^;"]*/,
        'background:linear-gradient(90deg, #ffffff 0%, #000000 100%), #22c55e',
      ),
    );
    expect(p.changes.length).toBeGreaterThan(0);
    expect(p.warnings.join('\n')).not.toMatch(/background-(size|position|repeat)/);
  });

  it('a real background-size on a layer is still warned', async () => {
    const { file } = scene();
    const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
    const p = await plan(
      file,
      markup.replace(
        /background:(linear-gradient\(160deg[^)]*\))/,
        'background:$1;background-size:50% 50%',
      ),
    );
    // a gradient fills the whole layer (F6: not an image fill's "cover")
    expect(p.warnings.join('\n')).toContain(
      'background-size "50% 50%" on a gradient is not supported; the gradient fills the whole shape',
    );
  });
});
