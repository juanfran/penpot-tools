/**
 * A length clamped by `max-width` / `max-height` (designer report, verifier
 * finding F1): the import stores the box the browser lays out, in block flow
 * and in flex / grid parents, and keeps `max-width: 100%` relative where
 * Penpot can (`fill` capped at the length).
 */
import { describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/converter/types';
import { buildShapesFromHtml } from './index';

const PAGE_ID = '00000000-0000-0000-0000-000000000001' as Uuid;

type S = Record<string, unknown> & { name: string };

async function build(html: string) {
  const built = await buildShapesFromHtml(html, { pageId: PAGE_ID, autoLoadFonts: false });
  const shapes = built.shapes as unknown as S[];
  const byName = (n: string) => shapes.find((s) => s.name === n)!;
  const box = (n: string) => {
    const s = byName(n);
    return [s['x'], s['y'], s['width'], s['height']];
  };
  return { byName, box, warnings: built.warnings.join('\n') };
}

describe('max-width / max-height clamps', () => {
  it('block flow: the clamped box, not the declared length', async () => {
    const { box, warnings } = await build(
      `<div data-name="Block" style="width:400px;padding:20px;background:#fff;box-sizing:border-box">
        <div data-name="Banner" style="width:600px;max-width:100%;height:40px;background:#f60"></div>
        <div data-name="Clamp" style="height:200px;max-height:60px;background:#06f;margin-top:10px"></div>
      </div>`,
    );
    // Chromium: Banner 20,20 360×40; Clamp 20,70 360×60
    expect(box('Banner')).toEqual([20, 20, 360, 40]);
    expect(box('Clamp')).toEqual([20, 70, 360, 60]);
    expect(box('Block')).toEqual([0, 0, 400, 150]);
    expect(warnings).not.toMatch(/Banner|Clamp/);
  });

  it('flex column: max-width:100% on a length stays relative (fill capped at it)', async () => {
    const { byName, box } = await build(
      `<div data-name="Col" style="display:flex;flex-direction:column;gap:16px;padding:20px;width:400px;background:#fff;box-sizing:border-box">
        <div data-name="Banner" style="width:600px;max-width:100%;height:40px;background:#f60"></div>
        <div data-name="Card" style="display:flex;flex-direction:column;background:#eee;padding:8px;box-sizing:border-box">
          <div data-name="Hero" style="width:500px;max-width:100%;height:30px;background:#06f"></div>
        </div>
        <div data-name="Fits" style="width:200px;max-width:100%;height:10px;background:#0f0"></div>
      </div>`,
    );
    expect(box('Banner')).toEqual([20, 20, 360, 40]);
    expect(byName('Banner')).toMatchObject({ layoutItemHSizing: 'fill', layoutItemMaxW: 600 });
    expect(box('Hero')).toEqual([28, 84, 344, 30]);
    expect(byName('Hero')).toMatchObject({ layoutItemHSizing: 'fill', layoutItemMaxW: 500 });
    // not clamped: the length, fixed
    expect(byName('Fits')).toMatchObject({ width: 200, layoutItemHSizing: 'fix' });
  });

  it('flex: a clamped height and a % max are the browser size, the % noted', async () => {
    const { byName, box, warnings } = await build(
      `<div data-name="Col" style="display:flex;flex-direction:column;gap:16px;padding:20px;width:520px;background:#fff;box-sizing:border-box">
        <div data-name="Clamp" style="height:200px;max-height:60px;background:#c69"></div>
        <div data-name="Half" style="width:400px;max-width:50%;height:20px;background:#69c"></div>
        <div data-name="FillHalf" style="width:100%;max-width:50%;height:20px;background:#69c"></div>
        <div data-name="Min" style="width:50px;min-width:150px;height:20px;background:#6c9"></div>
      </div>`,
    );
    expect(box('Clamp')).toEqual([20, 20, 480, 60]);
    expect(box('Half')).toEqual([20, 96, 240, 20]);
    expect(byName('Half')).toMatchObject({ layoutItemHSizing: 'fix' });
    expect(warnings).toContain(
      '"Half": max-width:50% holds it at 240px: stored fixed at that size (Penpot has no relative min / max size)',
    );
    expect(box('FillHalf')).toEqual([20, 132, 240, 20]);
    expect(byName('FillHalf')).toMatchObject({ layoutItemHSizing: 'fill', layoutItemMaxW: 240 });
    expect(warnings).toContain('"FillHalf": max-width:50% stored as 240px');
    expect(box('Min')).toEqual([20, 168, 150, 20]);
  });

  it('a tight flex row still keeps an authored 1px separator', async () => {
    const { byName } = await build(
      `<div data-name="Row" style="display:flex;width:100px">
        <div style="width:100px;height:10px;flex-shrink:0;background:#000"></div>
        <div data-name="Sep" style="width:1px;height:10px;background:#ccc"></div>
      </div>`,
    );
    expect(byName('Sep')['width']).toBe(1);
  });
});
