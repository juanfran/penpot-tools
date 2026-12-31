/**
 * A single top-level container is the board itself, with its own fill,
 * radius and shadow; only several top-level elements get a synthetic board.
 */
import { describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/converter/types';
import { htmlToChanges } from './index';

const PAGE_ID = '00000000-0000-0000-0000-000000000001' as Uuid;
const PAGE_ROOT_ID = '00000000-0000-0000-0000-000000000000';

type Obj = Record<string, unknown> & {
  x: number;
  y: number;
  shadow?: unknown[];
};

async function build(html: string, rootName?: string) {
  const built = await htmlToChanges(html, { pageId: PAGE_ID, rootName });
  const shapes = built.shapes as unknown as Obj[];
  return {
    ...built,
    tops: shapes.filter((s) => s['parentId'] === PAGE_ROOT_ID),
    byName: (name: string) => shapes.find((s) => s['name'] === name)!,
  };
}

const CARD_HTML = `<div data-name="property-card" style="position:relative; width:560px; height:720px; background:#FAF7F2; border-radius:18px; box-shadow:0 24px 48px rgba(26,26,26,0.12); box-sizing:border-box;">

  <div data-name="hero-image" style="position:absolute; top:40px; left:40px; width:380px; height:360px; border-radius:12px; background:linear-gradient(135deg, #C8956D 0%, #8B5E3C 48%, #3E4F3A 100%);"></div>

  <div data-name="address-pill" style="position:absolute; top:24px; left:300px; width:236px; height:88px; padding:18px 22px; background:#FFFFFF; border-radius:14px; box-sizing:border-box;">
    <div data-name="address-line" style="font-size:18px; font-weight:600;">144 Orchard St</div>
  </div>

  <div data-name="price-plate" style="position:absolute; top:300px; left:240px; width:280px; height:128px; padding:22px 26px; background:#1A1A1A; border-radius:14px; box-sizing:border-box;">
    <div data-name="price-value" style="font-size:32px; color:#FAF7F2;">$2,450,000</div>
  </div>

  <div data-name="cta" style="position:absolute; top:628px; left:344px; width:184px; height:52px; background:#1A1A1A; border-radius:999px; color:#FAF7F2;">Schedule viewing</div>

</div>`;

describe('integration — property-card root promotion', () => {
  it('promotes the single top-level container to the board', async () => {
    const { tops, rootShapeId, rootShapeName } = await build(CARD_HTML);

    // Exactly one shape with parentId = page root: the user's wrapper. No
    // synthetic frame in front of it.
    expect(tops).toHaveLength(1);
    expect(tops[0]!['name']).toBe('property-card');
    expect(tops[0]!['id']).toBe(rootShapeId);
    expect(rootShapeName).toBe('property-card');
  }, 20_000);

  it('preserves the wrapper background, radius, shadow, and dimensions', async () => {
    const { byName } = await build(CARD_HTML);
    const wrapper = byName('property-card');

    expect(wrapper['type']).toBe('frame');
    expect(wrapper['width']).toBe(560);
    expect(wrapper['height']).toBe(720);
    expect(wrapper['fills']).toEqual(
      expect.arrayContaining([expect.objectContaining({ fillColor: '#faf7f2' })]),
    );
    expect(wrapper['r1']).toBe(18);
    expect(wrapper.shadow).toBeDefined();
    expect(wrapper.shadow!.length).toBeGreaterThanOrEqual(1);
  }, 20_000);

  it('keeps absolute children at their authored x/y inside the wrapper', async () => {
    const { byName } = await build(CARD_HTML);
    const wrapper = byName('property-card');
    const hero = byName('hero-image');
    const pill = byName('address-pill');
    const cta = byName('cta');

    // Children are page-absolute; subtract wrapper origin to recover the
    // per-card-edge offset the LLM authored (40px breathing room).
    expect(hero.x - wrapper.x).toBe(40);
    expect(hero.y - wrapper.y).toBe(40);
    expect(pill.x - wrapper.x).toBe(300);
    expect(pill.y - wrapper.y).toBe(24);
    expect(cta.x - wrapper.x).toBe(344);
    expect(cta.y - wrapper.y).toBe(628);
  }, 20_000);

  it('uses caller-provided rootName as the board layer name', async () => {
    // Explicit `rootName` (the MCP `name` parameter) overrides the top
    // element's `data-name` — the LLM sometimes wants a board named
    // independently from the layer authored in HTML.
    const { tops, rootShapeName } = await build(CARD_HTML, 'Property listing — Orchard');
    expect(tops[0]!['name']).toBe('Property listing — Orchard');
    expect(rootShapeName).toBe('Property listing — Orchard');
  }, 20_000);

  it('keeps a synthetic board when the user authored multiple top-level elements', async () => {
    // Two siblings with no shared wrapper — the synthetic frame is still
    // needed so they share a parent on the page.
    const html = `<div data-name="A" style="width:100px; height:100px; background:#000;"></div>
                  <div data-name="B" style="width:100px; height:100px; background:#0F0; margin-left:120px;"></div>`;
    const { tops, byName, rootShapeName } = await build(html, 'Pair');
    expect(tops).toHaveLength(1);
    expect(tops[0]!['name']).toBe('Pair');
    expect(rootShapeName).toBe('Pair');
    // The synthetic board contains the two siblings.
    const a = byName('A');
    const b = byName('B');
    expect(a['parentId']).toBe(tops[0]!['id']);
    expect(b['parentId']).toBe(tops[0]!['id']);
  }, 20_000);
});
