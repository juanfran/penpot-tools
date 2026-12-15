/**
 * `<svg data-type="path">` in a flex / grid board (designer-report verifier
 * 8ca3e6f, slice B, F3): the bare path keeps the svg's box in the layout
 * (the viewport space around its drawing as margins), so a button with a
 * 20px icon is as large as with the default wrapper board, and the arrow
 * sits where the browser draws it.
 */
import { describe, expect, it } from 'vitest';
import { simulate, withLayout } from '@penpot-tools/penpot-edit';
import { planMarkupImport } from '../import.ts';
import { toEditableMarkup } from '../serialize.ts';
import { planMarkupPatch } from '../patch.ts';
import { pageObjects, type Rec } from '../shapes.ts';
import { cardFile, sameSizeText } from './helpers.ts';

const ICON = `<svg data-name="%NAME%" %TYPE% width="20" height="20" viewBox="0 0 24 24"><path d="M5 12h14M13 6l6 6-6 6" stroke="#fff" stroke-width="2" fill="none"/></svg>`;
const btn = (name: string, icon: string) =>
  `<div data-name="${name}" style="display:flex;align-items:center;gap:8px;padding:8px 14px;background:#111827;border-radius:8px">${icon}<div data-name="${name} label" style="width:62px;height:20px;background:#fff"></div></div>`;
const HTML = `<div data-name="Btns" style="box-sizing:border-box;width:400px;padding:20px;display:flex;flex-direction:column;gap:12px;align-items:flex-start">
${btn('Wrapped', ICON.replace('%NAME%', 'Arrow wrapped').replace('%TYPE%', ''))}
${btn('Bare', ICON.replace('%NAME%', 'Arrow bare').replace('%TYPE%', 'data-type="path"'))}
<div data-name="Grid" style="display:grid;grid-template-columns:40px 40px;width:80px">${ICON.replace('%NAME%', 'Arrow cell').replace('%TYPE%', 'data-type="path"')}</div>
</div>`;

describe('F3: a bare path keeps its svg box in a layout', () => {
  it.each(['svg', 'wasm'] as const)('%s layout: Bare is as large as Wrapped', async (renderer) => {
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
    const after = simulate(file, lay.changes).post;
    const named = (n: string): Rec =>
      Object.values(pageObjects(after, file.pageId)).find((o) => o['name'] === n)!;
    const box = (s: Rec) => {
      const r = s['selrect'] as Record<string, number>;
      return [r['x'], r['y'], r['width'], r['height']].map((v) => Math.round(v! * 100) / 100);
    };
    const [wx, wy, ww, wh] = box(named('Wrapped'));
    const [bx, by, bw, bh] = box(named('Bare'));
    expect([bw, bh]).toEqual([ww, wh]);
    expect([ww, wh]).toEqual([118, 36]);
    // the arrow where the wrapper's path is, relative to its button
    const [px, py] = box(named('Arrow wrapped path'));
    const [qx, qy] = box(named('Arrow bare'));
    expect([qx! - bx!, qy! - by!]).toEqual([px! - wx!, py! - wy!]);
    expect(named('Arrow bare')['type']).toBe('path');
    // in a grid cell too: 20×20 box at the cell start
    const [gx, gy] = box(named('Grid'));
    const [cx, cy] = box(named('Arrow cell'));
    expect([cx! - gx!, cy! - gy!]).toEqual([qx! - (bx! + 14), qy! - (by! + 8)]);
    expect(plan.warnings.join('\n')).not.toMatch(/drawing's bounds/);
    // the read-back round-trips: nothing written
    const target = named('Btns')['id'] as never;
    const again = await planMarkupPatch({
      file: after,
      pageId: file.pageId,
      target,
      markup: await toEditableMarkup(after, [target], { pageId: file.pageId, renderer }),
      measureText: sameSizeText,
      serialize: { renderer },
    });
    expect(again.changes).toEqual([]);
  });

  it('a patch adds a new <svg data-type="path"> as the same bare path (verifier 284a4b8 B)', async () => {
    const { file } = cardFile();
    const base = `<div data-name="Btns" style="box-sizing:border-box;width:400px;padding:20px;display:flex;flex-direction:column;gap:12px;align-items:flex-start">
${btn('Wrapped', ICON.replace('%NAME%', 'Arrow wrapped').replace('%TYPE%', ''))}
<div data-name="Bare" style="display:flex;align-items:center;gap:8px;padding:8px 14px;background:#111827;border-radius:8px"><div data-name="Bare label" style="width:62px;height:20px;background:#fff"></div></div>
</div>`;
    const plan = await planMarkupImport({
      file,
      pageId: file.pageId,
      markup: base,
      position: { x: 0, y: 800 },
      build: { autoLoadFonts: false },
    });
    const lay = await withLayout(file, plan.changes, { measureText: sameSizeText as never });
    const built = simulate(file, lay.changes).post;
    const find = (f: typeof built, n: string): Rec =>
      Object.values(pageObjects(f, file.pageId)).find((o) => o['name'] === n)!;
    const target = find(built, 'Btns')['id'] as never;
    const markup = await toEditableMarkup(built, [target], { pageId: file.pageId });
    const icon = ICON.replace('%NAME%', 'Arrow bare').replace('%TYPE%', 'data-type="path"');
    const edited = markup.replace(/(<div [^>]*data-name="Bare"[^>]*>)/, `$1${icon}`);
    expect(edited).not.toBe(markup);
    const patch = await planMarkupPatch({
      file: built,
      pageId: file.pageId,
      target,
      markup: edited,
      measureText: sameSizeText,
    });
    const lay2 = await withLayout(built, patch.changes, { measureText: sameSizeText as never });
    const after = simulate(built, lay2.changes).post;
    expect(find(after, 'Arrow bare')['type']).toBe('path');
    const box = (s: Rec) => {
      const r = s['selrect'] as Record<string, number>;
      return [r['x'], r['y'], r['width'], r['height']].map((v) => Math.round(v! * 100) / 100);
    };
    const [wx, wy, ww, wh] = box(find(after, 'Wrapped'));
    const [bx, by, bw, bh] = box(find(after, 'Bare'));
    expect([bw, bh]).toEqual([ww, wh]);
    const [px, py] = box(find(after, 'Arrow wrapped path'));
    const [qx, qy] = box(find(after, 'Arrow bare'));
    expect([qx! - bx!, qy! - by!]).toEqual([px! - wx!, py! - wy!]);
  });
});
