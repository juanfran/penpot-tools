/** A top-level element without a width takes the measuring viewport's: warned. */
import { describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/converter/types';
import { buildShapesFromHtml } from './index';

const PAGE_ID = '00000000-0000-0000-0000-000000000001' as Uuid;

const build = (html: string, maxWidth?: number) =>
  buildShapesFromHtml(html, {
    pageId: PAGE_ID,
    autoLoadFonts: false,
    ...(maxWidth ? { maxWidth } : {}),
  });

describe('top-level width from the import viewport', () => {
  it('keeps the CSS width (the viewport) and warns how to fix it', async () => {
    const built = await build(
      `<div data-name="Hero" style="display:flex;flex-direction:column;padding:24px"><h1>Hi</h1><div style="height:10px;background:#000"></div></div>`,
    );
    const hero = built.shapes.find((s) => s.name === 'Hero')!;
    expect(hero.width).toBe(2400);
    expect(built.warnings).toContain(
      '"Hero": no width set: it took the 2400px import viewport; set a width (or width:fit-content)',
    );
  });

  it('names the viewport actually used', async () => {
    const built = await build(
      `<section data-name="Page"><h1>Hi</h1><div style="height:10px;background:#000"></div></section>`,
      1440,
    );
    expect(built.warnings.join('\n')).toContain('"Page": no width set: it took the 1440px');
  });

  it('does not warn for an authored width, fit-content, or a narrower box', async () => {
    for (const style of [
      'width:360px',
      'width:fit-content',
      'display:inline-flex',
      'max-width:600px',
    ]) {
      const built = await build(
        `<div data-name="Card" style="${style}"><h1>Hi</h1><div style="width:10px;height:10px;background:#000"></div></div>`,
      );
      expect(built.warnings.join('\n'), style).not.toMatch(/import viewport/);
    }
  });
});

describe("topLevel: 'page' (the markup import on a page)", () => {
  const page = (html: string) =>
    buildShapesFromHtml(html, {
      pageId: PAGE_ID,
      autoLoadFonts: false,
      topLevel: 'page',
      rootPosition: { x: 1000, y: 50 },
    });
  const SET = `<div data-name="Set" style="display:flex;gap:8px;padding:8px"><div style="width:30px;height:20px;background:#111"></div><div style="width:30px;height:20px;background:#222"></div></div>`;
  const named = (built: Awaited<ReturnType<typeof page>>, n: string) =>
    built.shapes.find((s) => s.name === n) as unknown as Record<string, unknown>;

  it('each top-level element is a root, hugging its content, side by side 100px apart', async () => {
    const built = await page(
      `${SET}<div data-name="Screen" style="width:390px;height:200px;margin:0 auto;display:flex;background:#eee"></div><p data-name="Note" style="font-size:14px">A note</p>`,
    );
    expect(built.rootIds.map((id) => built.shapes.find((s) => s.id === id)!.name)).toEqual([
      'Set',
      'Screen',
      'Note',
    ]);
    expect(named(built, 'Set')).toMatchObject({
      x: 1000,
      y: 50,
      width: 84,
      layoutItemHSizing: 'auto',
    });
    expect(named(built, 'Screen')).toMatchObject({
      x: 1184,
      y: 50,
      width: 390,
      layoutItemHSizing: 'fix',
    });
    expect(named(built, 'Note')).toMatchObject({ x: 1674, y: 50, growType: 'auto-width' });
    expect(built.warnings.join('\n')).not.toMatch(/import viewport/);
  });

  it('data-viewport is the width a screen fills; width:100% without one is warned', async () => {
    const built = await page(
      `<div data-name="Screen" data-viewport="390" style="width:100%;display:flex;flex-direction:column"><div style="height:40px;background:#333"></div></div><div data-name="Wide" style="width:100%;height:10px;display:flex"></div>`,
    );
    expect(named(built, 'Screen')).toMatchObject({ x: 1000, width: 390 });
    expect(named(built, 'Wide')).toMatchObject({ x: 1490, width: 2400 });
    expect(built.warnings).toContain(
      '"Wide": width:100% took the 2400px import viewport; set a width, or data-viewport="<px>" (the screen width it fills)',
    );
  });

  it('a single data-viewport is the viewport too (media queries, vw)', async () => {
    const built = await page(
      `<style>.s { background: #00ff00 } @media (max-width: 500px) { .s { background: #ff0000 } }</style><div data-name="Screen" class="s" data-viewport="390" style="width:100vw;height:20px;display:flex"></div>`,
    );
    expect(named(built, 'Screen')['width']).toBe(390);
    expect(named(built, 'Screen')['fills']).toEqual([{ fillColor: '#ff0000', fillOpacity: 1 }]);
  });

  it('left/top are page coordinates; the others go in the row', async () => {
    const built = await page(
      `<div data-name="Pinned" style="position:absolute;left:-200px;top:300px;width:50px;height:50px;background:#111"></div>${SET}<div data-name="Fixed" style="position:fixed;top:10px;left:20px;width:5px;height:5px;background:#222"></div>`,
    );
    expect([named(built, 'Pinned')['x'], named(built, 'Pinned')['y']]).toEqual([-200, 300]);
    expect([named(built, 'Fixed')['x'], named(built, 'Fixed')['y']]).toEqual([20, 10]);
    expect([named(built, 'Set')['x'], named(built, 'Set')['y']]).toEqual([1000, 50]);
  });
});
