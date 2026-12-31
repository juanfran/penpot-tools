/**
 * End-to-end integration tests: drive the real headless renderer + buildTree
 * pipeline and assert on the resulting Penpot Shape[]. These tests are the
 * truth-table for what an LLM can rely on — if a CSS pattern works here, the
 * MCP tools should reproduce it on a real Penpot file.
 *
 * Slow (~1s per case for the headless boot), so we keep the suite focused on
 * regressions that are hard to catch with unit tests: positioning quirks
 * (right:/bottom:), occlusion and the chip auto-split.
 */
import { describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/converter/types';
import { htmlToChanges } from './index';

const PAGE_ID = '00000000-0000-0000-0000-000000000001' as Uuid;

type Obj = Record<string, unknown> & {
  x: number;
  y: number;
  width: number;
  height: number;
  content?: { verticalAlign?: string; children?: { children?: { textAlign?: string }[] }[] };
};

async function build(html: string) {
  const { shapes, warnings } = await htmlToChanges(html, { pageId: PAGE_ID });
  const byName = (name: string) => (shapes as unknown as Obj[]).find((s) => s['name'] === name);
  return { byName, warnings };
}

describe('integration — root containing-block trap', () => {
  it('keeps right:/bottom: children inside the root when the root is position:relative', async () => {
    // The root establishes the containing block; else they resolve against the body.
    const html = `<div data-name="Card" style="position:relative; width:440px; height:640px; background:#F5F1EA;">
      <div data-name="Left" style="position:absolute; left:8px; top:50px; width:80px; height:30px; background:#000;"></div>
      <div data-name="Right" style="position:absolute; right:14px; top:50px; width:46px; height:46px; background:#0F0;"></div>
      <div data-name="CTA" style="position:absolute; right:24px; bottom:24px; width:160px; height:40px; background:#00F;"></div>
    </div>`;

    const { byName } = await build(html);
    const card = byName('Card');
    const left = byName('Left');
    const right = byName('Right');
    const cta = byName('CTA');

    expect(card).toBeDefined();
    expect(card!.width).toBe(440);
    expect(card!.height).toBe(640);

    // Left chip: x = 8 (its `left:8` resolved against the card).
    expect(left!.x).toBe(8);
    expect(left!.y).toBe(50);

    // Right chip: x = 440 - 14 - 46 = 380 (its `right:14` resolved against the card).
    expect(right!.x).toBe(380);
    expect(right!.y).toBe(50);

    // CTA: x = 440 - 24 - 160 = 256, y = 640 - 24 - 40 = 576.
    expect(cta!.x).toBe(256);
    expect(cta!.y).toBe(576);
  }, 20_000);
});

describe('integration — occlusion warning', () => {
  it('flags a small element fully covered by a later opaque sibling', async () => {
    // A photo counter under an opaque block painted later.
    const html = `<div data-name="Card" style="position:relative; width:400px; height:400px; background:#fff;">
      <div data-name="Counter" style="position:absolute; left:44px; top:200px; width:62px; height:27px; background:rgba(0,0,0,0.55); border-radius:99px;"></div>
      <div data-name="Block" style="position:absolute; left:0; top:180px; width:200px; height:80px; background:#F5F1EA;"></div>
    </div>`;

    const { warnings } = await build(html);
    const occlusion = warnings.find((w) => w.includes('Counter') && w.includes('Block'));
    expect(occlusion).toBeDefined();
    expect(occlusion).toContain('invisible');
  }, 20_000);

  it('does not warn for a shaded gradient overlay (semi-transparent)', async () => {
    // Common pattern: photo + linear-gradient shade for legibility. The shade
    // covers the photo bbox but at <0.95 opacity, so it's NOT occluding.
    const html = `<div data-name="Card" style="position:relative; width:400px; height:400px; background:#fff;">
      <div data-name="Photo" style="position:absolute; left:0; top:0; width:400px; height:300px; background:#3E4A3C;"></div>
      <div data-name="Shade" style="position:absolute; left:0; top:0; width:400px; height:300px; background:linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0.5) 100%);"></div>
    </div>`;

    const { warnings } = await build(html);
    const occlusion = warnings.find((w) => w.includes('Photo'));
    expect(occlusion).toBeUndefined();
  }, 20_000);
});

describe('integration — chip auto-split with circular radius', () => {
  it('renders a circular icon button (chip + border-radius:50%) as frame + text', async () => {
    // Split into a frame (r = half its side) and a centred text.
    const html = `<div data-name="Card" style="width:200px; height:200px;">
      <div data-name="Save" style="width:46px; height:46px; border-radius:50%; background:#000; color:#fff; font-size:20px; padding:0; display:flex; align-items:center; justify-content:center;">+</div>
    </div>`;

    const { byName, warnings } = await build(html);
    expect(warnings).toEqual([]);
    expect(byName('Save')).toMatchObject({ type: 'frame', r1: 23, r2: 23, r3: 23, r4: 23 });
    expect(byName('Save text')).toBeDefined();
  }, 20_000);

  it('centres the glyph inside a flex-centred icon button (avatar pattern)', async () => {
    // The board keeps its flex centring and the text is a tight auto-width
    // layer that the layout centres (it stays centred when the label changes).
    const html = `<div data-name="Frame" style="width:200px; height:200px;">
      <div data-name="Avatar" style="width:44px; height:44px; border-radius:50%; background:#1E2128; color:#B6F09C; font-size:14px; font-weight:700; display:flex; align-items:center; justify-content:center;">JF</div>
    </div>`;

    const { byName, warnings } = await build(html);
    expect(warnings).toEqual([]);
    const board = byName('Avatar')!;
    const text = byName('Avatar text')!;
    expect(board).toMatchObject({
      layout: 'flex',
      layoutJustifyContent: 'center',
      layoutAlignItems: 'center',
      width: 44,
      height: 44,
    });
    expect(text['growType']).toBe('auto-width');
    expect(text['layoutItemHSizing']).toBe('auto');
    expect(text['layoutItemVSizing']).toBe('auto');
    // Centred in the 44×44 box.
    expect(Math.abs(text.x + text.width / 2 - (board.x + 22))).toBeLessThan(0.6);
    expect(Math.abs(text.y + text.height / 2 - (board.y + 22))).toBeLessThan(0.6);
    // textAlign is a paragraph attribute in Penpot (root → paragraph-set → paragraph).
    const paragraph = text.content?.children?.[0]?.children?.[0] as { textAlign?: string };
    expect(paragraph?.textAlign).toBe('center');
  }, 20_000);

  it('keeps a non-flex chip with text-align:right anchored to the right', async () => {
    // Negative control: a chip that is not a flex container keeps its text-align.
    const html = `<div data-name="Frame" style="width:300px; height:60px;">
      <div data-name="Pill" style="width:200px; height:40px; padding:0 16px; background:#000; color:#fff; text-align:right;">trailing</div>
    </div>`;

    const { byName } = await build(html);
    const text = byName('Pill text');

    expect(text).toBeDefined();
    expect(text!.content?.verticalAlign).toBe('top');
    const paragraph = text!.content?.children?.[0]?.children?.[0] as { textAlign?: string };
    expect(paragraph?.textAlign).toBe('right');
  }, 20_000);
});
