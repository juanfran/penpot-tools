/**
 * Absolute children: placed where Chromium drew them, warned when their
 * containing block is not their parent, and their insets kept as Penpot
 * constraints so a resized board keeps them anchored.
 */
import { describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/converter/types';
import { buildShapesFromHtml } from './index';

const PAGE_ID = '00000000-0000-0000-0000-000000000001' as Uuid;

const build = (html: string) =>
  buildShapesFromHtml(html, {
    pageId: PAGE_ID,
    autoLoadFonts: false,
    rootPosition: { x: 0, y: 0 },
  });

const box = (name: string, style: string) =>
  `<div data-name="${name}" style="background:#ff0000;${style}"></div>`;

describe('absolute children', () => {
  it('a badge without a positioned parent: drawn where the browser puts it, warned', async () => {
    const built = await build(
      `<div data-name="Top bar" style="position:relative;display:flex;justify-content:flex-end;gap:8px;width:400px;height:60px;padding:10px">
        <div data-name="Bell" style="display:flex;width:40px;height:40px;background:#eeeeee">
          ${box('Badge', 'position:absolute;top:0;right:0;width:8px;height:8px')}
        </div>
        <div data-name="Avatar" style="position:relative;width:40px;height:40px;background:#dddddd">
          ${box('Dot', 'position:absolute;right:0;bottom:0;width:6px;height:6px')}
        </div>
      </div>`,
    );
    const s = (n: string) => built.shapes.find((x) => x.name === n)! as Record<string, any>;
    // Chromium anchored the badge to the top bar's corner, not the bell's
    expect([s('Badge').x, s('Badge').y]).toEqual([392, 0]);
    expect(s('Badge').parentId).toBe(s('Bell').id);
    expect(built.warnings).toContain(
      '"Badge": absolute; its containing block is "Top bar", not its parent "Bell": add position:relative to "Bell" if it should anchor there.',
    );
    // anchored to its parent: no warning, and the insets are constraints
    expect(built.warnings.join('\n')).not.toMatch(/"Dot"/);
    expect([s('Dot').x, s('Dot').y]).toEqual([384, 44]);
    expect(s('Dot')).toMatchObject({ constraintsH: 'right', constraintsV: 'bottom' });
    // not anchored to its Penpot parent: no constraint from its insets
    expect(s('Badge').constraintsH).toBeUndefined();
  });

  it('insets → constraints: right, bottom, both edges, centred', async () => {
    const built = await build(
      `<div data-name="Hero" style="position:relative;width:600px;height:300px">
        ${box('Art', 'position:absolute;right:0;top:20px;width:100px;height:100px')}
        ${box('Band', 'position:absolute;left:0;right:0;bottom:0;height:10px')}
        ${box('Fill', 'position:absolute;inset:10px')}
        ${box('Mid', 'position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:40px;height:40px')}
        ${box('Auto', 'position:absolute;left:0;right:0;margin:0 auto;width:40px;top:0;height:10px')}
        ${box('Plain', 'position:absolute;left:10px;top:10px;width:10px;height:10px')}
      </div>`,
    );
    const s = (n: string) => built.shapes.find((x) => x.name === n)! as Record<string, any>;
    const c = (n: string) => [s(n).constraintsH, s(n).constraintsV];
    expect(c('Art')).toEqual(['right', undefined]);
    expect(c('Band')).toEqual(['leftright', 'bottom']);
    expect(c('Fill')).toEqual(['leftright', 'topbottom']);
    expect(c('Mid')).toEqual(['center', 'center']);
    expect(c('Auto')).toEqual(['center', undefined]);
    expect(c('Plain')).toEqual([undefined, undefined]);
    expect([s('Art').x, s('Mid').x, s('Mid').y, s('Auto').x]).toEqual([500, 280, 130, 280]);
  });
});

describe('top-level position:fixed in a board without layout (cssParent)', () => {
  const inBoard = (html: string) =>
    buildShapesFromHtml(html, {
      pageId: PAGE_ID,
      parentId: '00000000-0000-0000-0000-000000000002' as Uuid,
      wrap: 'never',
      cssParent: { x: 1000, y: 500, width: 400, height: 300 },
      rootPosition: { x: 1450, y: 500 },
      autoLoadFonts: false,
    });

  it('lands where position:absolute would, in the board, warned', async () => {
    const abs = await inBoard(
      box('Badge', 'position:absolute;right:0;bottom:0;width:20px;height:20px'),
    );
    const fixed = await inBoard(
      box('Badge', 'position:fixed;right:0;bottom:0;width:20px;height:20px'),
    );
    const at = (b: typeof abs) => {
      const s = b.shapes.find((x) => x.name === 'Badge')! as Record<string, any>;
      return [s.x, s.y, s.width, s.height, s.constraintsH, s.constraintsV];
    };
    expect(at(abs)).toEqual([1380, 780, 20, 20, 'right', 'bottom']);
    expect(at(fixed)).toEqual(at(abs));
    expect(fixed.warnings).toContain(
      '"Badge": position:fixed in a board without layout: placed as position:absolute in the board (Penpot has no viewport to fix it to)',
    );
    expect(abs.warnings.join('\n')).not.toMatch(/fixed/);
  });
});
