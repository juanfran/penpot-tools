/** Layer names without `data-name`, through the real walker. */
import { describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/converter/types';
import { htmlToChanges } from './index';

const PAGE_ID = '00000000-0000-0000-0000-000000000001' as Uuid;

describe('layer names without data-name', () => {
  it('texts take their content; frames their id, aria-label, first class, else the tag', async () => {
    const bundle = await htmlToChanges(
      `<div data-name="Dashboard" style="display:flex;flex-direction:column;gap:8px;width:400px">
        <header id="top-bar" class="bar dark" style="display:flex;gap:4px;padding:4px"><span>Good   morning,
          grower</span><span>Profile</span></header>
        <nav aria-label="Main menu" class="menu" style="display:flex;padding:4px"><a>Home</a><a>Stats</a></nav>
        <section class="card wide" style="display:flex;padding:4px"><p>Card body</p><div style="width:10px;height:10px;background:#000"></div></section>
        <div style="display:flex;padding:4px"><span>Plain</span><div style="width:10px;height:10px;background:#000"></div></div>
      </div>`,
      { pageId: PAGE_ID, autoLoadFonts: false },
    );
    const names = (bundle.shapes as unknown as Array<{ name: string; type: string }>).map(
      (s) => `${s.type}:${s.name}`,
    );
    expect(names).toEqual(
      expect.arrayContaining([
        'frame:Dashboard',
        'frame:top-bar',
        'text:Good morning, grower',
        'text:Profile',
        'frame:Main menu',
        'text:Home',
        'frame:card',
        'text:Card body',
        'frame:div',
        'text:Plain',
      ]),
    );
    expect(names.some((n) => /^text:(span|a|p)$/.test(n))).toBe(false);
  });

  it("svg children keep their data-name, else their id, else the svg's name and their tag", async () => {
    const bundle = await htmlToChanges(
      `<svg data-name="Logo" viewBox="0 0 24 24" style="width:24px;height:24px"><path data-name="Curve" d="M4 12l5 5L20 6" stroke="#000" fill="none"/><path id="stem" d="M1 1L2 2" stroke="#000"/><circle cx="12" cy="12" r="3"/></svg>`,
      { pageId: PAGE_ID, autoLoadFonts: false },
    );
    const names = (bundle.shapes as unknown as Array<{ name: string; type: string }>).map(
      (s) => `${s.type}:${s.name}`,
    );
    expect(names.slice(-4)).toEqual([
      'frame:Logo',
      'path:Curve',
      'path:stem',
      'circle:Logo circle',
    ]);
  });

  it('the paths of an svg without names are named after the svg (one path: "<name> path")', async () => {
    const one = await htmlToChanges(
      `<svg data-name="Star icon" viewBox="0 0 24 24" style="width:24px;height:24px"><path d="M12 2l3 7h7l-6 5 2 7-6-4-6 4 2-7-6-5h7z" fill="#000"/></svg>`,
      { pageId: PAGE_ID, autoLoadFonts: false },
    );
    const n1 = (one.shapes as unknown as Array<{ name: string; type: string }>)
      .filter((s) => s.name !== 'New design')
      .map((s) => `${s.type}:${s.name}`);
    expect(n1).toEqual(['frame:Star icon', 'path:Star icon path']);
    const many = await htmlToChanges(
      `<svg data-name="Clock" viewBox="0 0 24 24" style="width:24px;height:24px"><g><path d="M1 1L2 2" stroke="#000"/><path d="M3 3L4 4" stroke="#000"/></g><path d="M5 5L6 6" stroke="#000"/><rect x="1" y="1" width="2" height="2"/></svg>`,
      { pageId: PAGE_ID, autoLoadFonts: false },
    );
    const n2 = (many.shapes as unknown as Array<{ name: string; type: string }>)
      .filter((s) => s.name !== 'New design')
      .map((s) => `${s.type}:${s.name}`);
    expect(n2).toEqual([
      'frame:Clock',
      'group:Clock group',
      'path:Clock path',
      'path:Clock path 2',
      'path:Clock path 3',
      'rect:Clock rect',
    ]);
  });
});
