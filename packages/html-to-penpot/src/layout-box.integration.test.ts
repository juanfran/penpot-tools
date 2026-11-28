/**
 * A transformed item of a flex/grid board keeps its CSS layout box: Penpot
 * lays items out by their transformed bounds, so the builder puts an
 * unrotated wrapper board with the CSS box in the layout and the rotated
 * shape inside it.
 */
import { describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/converter/types';
import { htmlToChanges } from './index';

const PAGE_ID = '00000000-0000-0000-0000-0000000000bb' as Uuid;
type Obj = Record<string, unknown>;

async function build(html: string) {
  const b = await htmlToChanges(html, { pageId: PAGE_ID, autoLoadFonts: false });
  const shapes = b.shapes as unknown as Obj[];
  const byName = (n: string) => shapes.find((s) => s['name'] === n)!;
  return { byName, warnings: b.warnings };
}

describe('layout box of transformed items', () => {
  it('wraps a rotated item of a flex row in a fixed, unfilled, unclipped board', async () => {
    const { byName, warnings } = await build(
      `<div data-name="Header" style="display:flex; align-items:center; gap:8px; width:300px">
        <div data-name="Title" style="width:100px; height:30px; background:#000"></div>
        <div data-name="Badge" style="width:60px; height:20px; background:#f59e0b; transform:rotate(-8deg)"></div>
      </div>`,
    );
    expect(warnings).toEqual([]);
    const header = byName('Header');
    const box = byName('Badge (layout box)');
    const badge = byName('Badge');
    // The row is as tall as CSS made it (30), not the rotated bounds.
    expect(header['height']).toBe(30);
    expect(box).toMatchObject({
      type: 'frame',
      parentId: header['id'],
      x: 108,
      y: 5,
      width: 60,
      height: 20,
      rotation: 0,
      fills: [],
      strokes: [],
      showContent: true,
      layoutItemHSizing: 'fix',
      layoutItemVSizing: 'fix',
      shapes: [badge['id']],
    });
    expect(box['layout']).toBeUndefined();
    // The rotated shape sits inside, centred as in CSS, out of any layout.
    expect(badge).toMatchObject({ parentId: box['id'], frameId: box['id'], rotation: 352 });
    expect(badge['layoutItemHSizing']).toBeUndefined();
    const sel = badge['selrect'] as { x: number; y: number; width: number; height: number };
    expect(sel.x + sel.width / 2).toBeCloseTo(108 + 30, 1);
    expect(sel.y + sel.height / 2).toBeCloseTo(5 + 10, 1);
    // The header lists the wrapper, not the rotated shape.
    expect(header['shapes']).toContain(box['id']);
    expect(header['shapes']).not.toContain(badge['id']);
  }, 20_000);

  it('leaves rotated shapes outside layouts as they are', async () => {
    const { byName } = await build(
      `<div data-name="Canvas" style="position:relative; width:200px; height:100px">
        <div data-name="Sticker" style="position:absolute; left:20px; top:20px; width:60px; height:20px; background:#f00; transform:rotate(10deg)"></div>
        <div data-name="Other" style="width:10px; height:10px; background:#00f"></div>
      </div>`,
    );
    expect(byName('Sticker (layout box)')).toBeUndefined();
    expect(byName('Sticker')['rotation']).toBe(10);
  }, 20_000);
});
