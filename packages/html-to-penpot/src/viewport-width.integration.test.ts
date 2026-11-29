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
