/**
 * `line-height: normal` is stored as the line box Chromium used, so imported
 * text stacks exactly like the page: no 0.2–0.6px shortfall per line that
 * accumulates down a flex column (the old forced 1.2).
 */
import { describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/converter/types';
import { htmlToChanges, measureHtml } from './index';

const PAGE_ID = '00000000-0000-0000-0000-000000000001' as Uuid;

type Rec = Record<string, unknown>;
const paragraphs = (shape: Rec) =>
  (shape['content'] as { children: { children: Rec[] }[] }).children[0]!.children;

async function build(html: string) {
  const [{ nodes }, bundle] = await Promise.all([
    measureHtml({ html }),
    htmlToChanges(html, { pageId: PAGE_ID }),
  ]);
  const shapes = bundle.shapes as unknown as Rec[];
  const byName = (name: string) => shapes.find((s) => s['name'] === name)!;
  const node = (name: string) => nodes.find((n) => n.dataAttrs['data-name'] === name)!;
  return { byName, node, warnings: bundle.warnings };
}

describe('line-height: normal', () => {
  it('stores used px / font size per text; heights add up like Chromium down a column', async () => {
    const sizes = [13, 14, 20, 28, 32];
    const html = `<div data-name="Column" style="display:flex; flex-direction:column; gap:4px; width:400px; font-family:sans-serif">
      ${sizes.map((s) => `<div data-name="T${s}" style="font-size:${s}px">Size ${s}</div>`).join('')}
      <div data-name="After" style="width:10px; height:10px; background:#000"></div>
    </div>`;
    const { byName, node } = await build(html);
    for (const s of sizes) {
      const n = node(`T${s}`);
      expect(n.computedStyle.lineHeight).toBe('normal');
      const used = n.textLineHeights![0]!;
      expect(used).toBe(n.rect.height);
      const lh = Number(paragraphs(byName(`T${s}`))[0]!['lineHeight']);
      expect(lh).toBe(Math.round((used / s) * 1000) / 1000);
      // Penpot's line: lineHeight × size, rounded (Skia) → Chromium's box.
      expect(Math.round(lh * s)).toBe(used);
    }
    // Nothing drifts: the board below the texts sits where Chromium put it.
    expect(byName('After')['y']).toBe(node('After').rect.y);
  }, 30_000);

  it('authored line heights are unchanged (px, unitless, %)', async () => {
    const html = `<div data-name="Box" style="display:flex; flex-direction:column; width:300px; font-family:sans-serif; font-size:14px">
      <div data-name="Px" style="line-height:20px">a</div>
      <div data-name="Unitless" style="line-height:1.5">b</div>
      <div data-name="Percent" style="line-height:150%">c</div>
      <div data-name="Inherited" style="line-height:inherit">d</div>
    </div>`;
    const { byName, node } = await build(html);
    const lh = (name: string) => paragraphs(byName(name))[0]!['lineHeight'];
    expect(lh('Px')).toBe('1.429');
    expect(lh('Unitless')).toBe('1.5');
    expect(lh('Percent')).toBe('1.5');
    expect(node('Px').textLineHeights).toBeUndefined();
    expect(node('Unitless').textLineHeights).toBeUndefined();
    // inherits `normal` from the preflight: measured
    expect(node('Inherited').textLineHeights).toHaveLength(1);
  }, 30_000);

  it('mixed sizes in one line: the line box over the largest run', async () => {
    const html = `<div data-name="Box" style="width:400px; font-family:sans-serif">
      <div data-name="Mixed" style="font-size:14px">Total <span style="font-size:28px">41%</span> today</div>
      <div data-name="Small" style="font-size:20px"><span style="font-size:12px">tiny run, big strut</span></div>
    </div>`;
    const { byName, node } = await build(html);
    const mixed = node('Mixed');
    expect(mixed.textLineHeights![0]).toBe(mixed.rect.height);
    const lh = Number(paragraphs(byName('Mixed'))[0]!['lineHeight']);
    expect(Math.round(lh * 28)).toBe(mixed.rect.height);
    // Chromium keeps the 20px block's strut: a 12px run alone gets that height.
    const small = node('Small');
    expect(small.textLineHeights![0]).toBe(small.rect.height);
    const lhSmall = Number(paragraphs(byName('Small'))[0]!['lineHeight']);
    expect(Math.round(lhSmall * 12)).toBe(small.rect.height);
  }, 30_000);

  it('collapsed <p>s get one line height each', async () => {
    const html = `<div data-name="Copy" style="width:300px; font-family:sans-serif; font-size:13px"><p style="font-size:28px">Title</p><p>Body line</p></div>`;
    const { byName, node } = await build(html);
    const n = node('Copy');
    expect(n.textLineHeights).toHaveLength(2);
    const [a, b] = n.textLineHeights!;
    expect(a! + b!).toBeCloseTo(n.rect.height, 5);
    const ps = paragraphs(byName('Copy'));
    expect(ps.map((p) => p['lineHeight'])).toEqual([
      String(Math.round((a! / 28) * 1000) / 1000),
      String(Math.round((b! / 13) * 1000) / 1000),
    ]);
  }, 30_000);
});
