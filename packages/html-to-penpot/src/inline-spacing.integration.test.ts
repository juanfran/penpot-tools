/**
 * Inline items spaced by their own side margins / padding are texts of their
 * own (one text would lose the spacing: "FeaturesPricingDocs").
 */
import { describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/converter/types';
import { buildShapesFromHtml } from './index';

const PAGE_ID = '00000000-0000-0000-0000-000000000001' as Uuid;
type Rec = Record<string, unknown>;

const build = (html: string) =>
  buildShapesFromHtml(html, {
    pageId: PAGE_ID,
    autoLoadFonts: false,
    rootPosition: { x: 0, y: 0 },
  });

describe('inline items with side spacing', () => {
  it('nav a { margin-left: 24px }: three texts where the browser draws them', async () => {
    const built = await build(
      `<nav data-name="Nav" style="width:400px;font-size:16px"><a style="margin-left:24px">Features</a><a style="margin-left:24px">Pricing</a><a style="margin-left:24px">Docs</a></nav>`,
    );
    const texts = built.shapes.filter((s) => s.type === 'text') as unknown as Rec[];
    expect(texts.map((t) => t['name']).sort()).toEqual(['Docs', 'Features', 'Pricing']);
    const x = (n: string) => Number(texts.find((t) => t['name'] === n)!['x']);
    const w = (n: string) => Number(texts.find((t) => t['name'] === n)!['width']);
    expect(x('Features')).toBeCloseTo(24, 0);
    expect(x('Pricing') - (x('Features') + w('Features'))).toBeGreaterThan(20);
  });

  it('running text around a spaced inline stays one text', async () => {
    const built = await build(
      `<p data-name="P" style="width:400px">Read the <a style="padding:0 4px">docs</a> first</p>`,
    );
    const texts = built.shapes.filter((s) => s.type === 'text');
    expect(texts).toHaveLength(1);
  });
});
