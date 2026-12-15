/**
 * A straight bare path (`<svg data-type="path">` drawing a horizontal or
 * vertical line: a divider, an arrow, a capped line) in a flex / grid board
 * (designer report §4.4, verifier ff30c4f slice B F1). Its selrect is 0.01
 * across; the read-back printed `height:0.01px` with a 32.01-tall viewBox,
 * which a browser scales to nothing, and importing that read-back stored a
 * 0.01×0.01 point. The read-back now draws in a box whose viewBox maps 1:1
 * (grown into the layout margins), and both a patch and an import of it
 * give back the same layer.
 */
import { describe, expect, it } from 'vitest';
import { simulate, withLayout } from '@penpot-tools/penpot-edit';
import type { ReplicaFile, Uuid } from '@penpot-tools/penpot-edit';
import { convertShape } from '@penpot-tools/converter';
import { planMarkupImport } from '../import.ts';
import { toEditableMarkup } from '../serialize.ts';
import { planMarkupPatch } from '../patch.ts';
import { pageObjects, type Rec } from '../shapes.ts';
import { cardFile, sameSizeText } from './helpers.ts';

const LINES = (p: string) => `
<svg data-name="${p} divider" data-type="path" width="80" height="2" viewBox="0 0 80 2"><path d="M0 1 L80 1" stroke="#64748b" stroke-width="2"/></svg>
<svg data-name="${p} vline" data-type="path" width="2" height="40" viewBox="0 0 2 40"><path d="M1 0 L1 40" stroke="#0f172a" stroke-width="2"/></svg>
<svg data-name="${p} capped" data-type="path" data-strokes="center 3px solid #0ea5e9 cap-start:circle-marker cap-end:triangle-arrow" width="120" height="20" viewBox="0 0 120 20"><path d="M10 10 L110 10" stroke="#16a34a" stroke-width="4" stroke-linecap="round" fill="none"/></svg>
<svg data-name="${p} margined" data-type="path" width="60" height="4" viewBox="0 0 60 4" style="margin:6px 4px"><path d="M0 2 L60 2" stroke="#dc2626" stroke-width="2"/></svg>`;

const HTML = `<div data-name="Lines" style="box-sizing:border-box;width:640px;padding:20px;display:flex;flex-direction:column;gap:12px;background:#fff">
<div data-name="Row" style="display:flex;align-items:center;gap:16px">${LINES('R')}</div>
<div data-name="Col" style="display:flex;flex-direction:column;align-items:flex-start;gap:8px">${LINES('C')}</div>
<div data-name="Grid" style="display:grid;grid-template-columns:140px 140px;gap:8px">${LINES('G')}</div>
</div>`;

const PATHS = ['divider', 'vline', 'capped', 'margined'].flatMap((n) =>
  ['R', 'C', 'G'].map((p) => `${p} ${n}`),
);

type Box = [number, number, number, number];
const r2 = (v: number) => Math.round(v * 100) / 100;
const selBox = (s: Rec): Box => {
  const r = s['selrect'] as Record<string, number>;
  return [r['x']!, r['y']!, r['width']!, r['height']!].map(r2) as Box;
};
const margins = (s: Rec) => {
  const m = (s['layoutItemMargin'] as Record<string, number> | undefined) ?? {};
  return ['m1', 'm2', 'm3', 'm4'].map((k) => r2(m[k] ?? 0));
};

async function imported(renderer: 'svg' | 'wasm') {
  const { file } = cardFile();
  const plan = await planMarkupImport({
    file,
    pageId: file.pageId,
    markup: HTML,
    position: { x: 0, y: 800 },
    build: { autoLoadFonts: false },
  });
  const lay = await withLayout(file, plan.changes, {
    measureText: sameSizeText as never,
    renderer,
  });
  return { file, after: simulate(file, lay.changes).post };
}

const named = (f: ReplicaFile, pageId: Uuid, n: string): Rec =>
  Object.values(pageObjects(f, pageId)).find((o) => o['name'] === n)!;

/** Every `<svg data-type="path">` of the markup: CSS size and viewBox size. */
function pathSvgs(markup: string) {
  const out: Array<{ name: string; css: [number, number]; vb: [number, number] }> = [];
  for (const m of markup.matchAll(/<svg\b[^>]*data-type="path"[^>]*>/g)) {
    const tag = m[0];
    const name = /data-name="([^"]*)"/.exec(tag)?.[1] ?? '';
    const style = /style="([^"]*)"/.exec(tag)?.[1] ?? '';
    const css = (p: string) =>
      Number(new RegExp(`(?:^|;)\\s*${p}:\\s*([\\d.]+)px`).exec(style)?.[1]);
    const vb = /viewBox="([^"]*)"/
      .exec(tag)![1]!
      .split(/[\s,]+/)
      .map(Number);
    out.push({ name, css: [css('width'), css('height')], vb: [vb[2]!, vb[3]!] });
  }
  return out;
}

describe('a straight bare path in a flex / grid board reads back drawable and round-trips', () => {
  it.each(['svg', 'wasm'] as const)('%s layout', async (renderer) => {
    const { file, after } = await imported(renderer);
    const pageId = file.pageId;
    const target = named(after, pageId, 'Lines')['id'] as Uuid;
    const markup = await toEditableMarkup(after, [target], { pageId, renderer });

    // drawable: the viewBox maps 1:1 on a box at least 1px on each axis
    const svgs = pathSvgs(markup).filter((s) => PATHS.includes(s.name));
    expect(svgs.map((s) => s.name).sort()).toEqual([...PATHS].sort());
    for (const s of svgs) {
      expect(s.css[0], s.name).toBeGreaterThanOrEqual(1);
      expect(s.css[1], s.name).toBeGreaterThanOrEqual(1);
      expect(r2(s.vb[0]), s.name).toBe(r2(s.css[0]));
      expect(r2(s.vb[1]), s.name).toBe(r2(s.css[1]));
    }
    // the authored svg box comes back (its viewport around the line was the margins)
    expect(markup).toMatch(
      /data-name="R divider"[^>]*style="width:80px;height:2px;flex-shrink:0;overflow:visible"/,
    );

    // an unchanged read-back writes nothing
    const again = await planMarkupPatch({
      file: after,
      pageId,
      target,
      markup,
      measureText: sameSizeText,
      serialize: { renderer },
    });
    expect(again.changes).toEqual([]);

    // importing the read-back (an agent copying the section) gives the same lines
    const copyMarkup = markup
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/ data-id="[^"]*"/g, '')
      .replace(/data-name="([^"]*)"/g, 'data-name="K $1"');
    const plan2 = await planMarkupImport({
      file: after,
      pageId,
      markup: copyMarkup,
      position: { x: 0, y: 1600 },
      build: { autoLoadFonts: false },
    });
    expect(plan2.warnings.join('\n')).not.toMatch(/viewBox/);
    const lay2 = await withLayout(after, plan2.changes, {
      measureText: sameSizeText as never,
      renderer,
    });
    const copied = simulate(after, lay2.changes).post;
    const [ox, oy] = selBox(named(after, pageId, 'Lines'));
    const [kx, ky] = selBox(named(copied, pageId, 'K Lines'));
    for (const n of PATHS) {
      const a = named(after, pageId, n);
      const b = named(copied, pageId, `K ${n}`);
      expect(b['type'], n).toBe('path');
      const [ax, ay, aw, ah] = selBox(a);
      const [bx, by, bw, bh] = selBox(b);
      expect([bw, bh], n).toEqual([aw, ah]);
      expect([r2(bx - kx), r2(by - ky)], n).toEqual([r2(ax - ox), r2(ay - oy)]);
      expect(margins(b), n).toEqual(margins(a));
    }
  });

  it('the code output draws the same box', async () => {
    const { file, after } = await imported('wasm');
    const objects = pageObjects(after, file.pageId) as never;
    // what the code export (get_html) renders before its CSS passes
    const { html } = await convertShape(named(after, file.pageId, 'Lines') as never, objects, {
      resolveImageUrl: (id: string) => id,
      compact: true,
    });
    expect(html.match(/viewBox="0 0 /g)?.length).toBeGreaterThanOrEqual(PATHS.length);
    // compact: `viewBox="0 0 w h"`, the size in the style or the attributes
    for (const m of html.matchAll(/<svg\b[^>]*viewBox="0 0 ([\d.]+) ([\d.]+)"[^>]*>/g)) {
      const tag = m[0];
      const style = /style="([^"]*)"/.exec(tag)?.[1] ?? '';
      const h = Number(
        /(?:^|;)\s*height:\s*([\d.]+)px/.exec(style)?.[1] ?? /\bheight="([\d.]+)"/.exec(tag)?.[1],
      );
      const w = Number(
        /(?:^|;)\s*width:\s*([\d.]+)px/.exec(style)?.[1] ?? /\bwidth="([\d.]+)"/.exec(tag)?.[1],
      );
      expect(r2(Number(m[2])), tag).toBe(r2(h));
      expect(r2(Number(m[1])), tag).toBe(r2(w));
    }
    expect(html).not.toMatch(/height:\s*0\.01px/);
    expect(html).not.toMatch(/width:\s*0\.01px/);
  });

  it('a line with no margin is padded, with margins that keep its layout box', async () => {
    const { file, after } = await imported('wasm');
    const pageId = file.pageId;
    const div = named(after, pageId, 'R divider');
    // as drawn in Penpot: a line with no layout margin
    delete div['layoutItemMargin'];
    div['layoutItemMarginType'] = 'simple';
    const target = named(after, pageId, 'Lines')['id'] as Uuid;
    const markup = await toEditableMarkup(after, [target], { pageId });
    expect(markup).toMatch(
      /data-name="R divider"[^>]*style="width:80px;height:32\.01px;flex-shrink:0;margin:-16px 0px;overflow:visible"/,
    );
    const again = await planMarkupPatch({
      file: after,
      pageId,
      target,
      markup,
      measureText: sameSizeText,
    });
    expect(again.changes).toEqual([]);
  });

  it('a patch editing the margin of a read-back line keeps the svg box semantics', async () => {
    const { file, after } = await imported('wasm');
    const pageId = file.pageId;
    const target = named(after, pageId, 'Lines')['id'] as Uuid;
    const markup = await toEditableMarkup(after, [target], { pageId });
    // the divider's svg box is 80×2, the line in its middle: a 4px top margin
    // moves the box 4px down, so the stored margin is 4 + the 1px above the line
    const edited = markup.replace(
      /(data-name="R divider"[^>]*style="width:80px;height:2px;flex-shrink:0;)/,
      '$1margin-top:4px;',
    );
    expect(edited).not.toBe(markup);
    const patch = await planMarkupPatch({
      file: after,
      pageId,
      target,
      markup: edited,
      measureText: sameSizeText,
    });
    const lay = await withLayout(after, patch.changes, { measureText: sameSizeText as never });
    const post = simulate(after, lay.changes).post;
    expect(margins(named(post, pageId, 'R divider'))).toEqual([5, 0, 0.99, 0]);
  });
});
