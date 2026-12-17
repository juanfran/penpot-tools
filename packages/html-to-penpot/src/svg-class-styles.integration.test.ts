/**
 * An inline `<svg>` painted by a `<style>` rule (`.a{stroke:…;fill:none}`
 * on the svg, inherited by its paths, as in a browser) must import like the
 * same paint written inline: a stroke, no fill.
 */
import { describe, expect, it } from 'vitest';
import { buildShapesFromHtml } from './index';

const PAGE = '00000000-0000-0000-0000-000000000001' as never;
const PATH = '<path data-name="line" d="M2 12 L22 12 M12 2 L12 22"/>';

async function pathOf(html: string) {
  const built = await buildShapesFromHtml(html, { pageId: PAGE });
  const p = built.shapes.find((s) => s.type === 'path') as Record<string, any>;
  return { p, warnings: built.warnings };
}

describe('inline svg painted by a <style> rule', () => {
  it('inline style: stroke, no fill (control)', async () => {
    const { p } = await pathOf(
      `<svg data-name="Icon" width="24" height="24" viewBox="0 0 24 24" style="stroke:#8f9da3;fill:none">${PATH}</svg>`,
    );
    expect(p['fills'] ?? []).toEqual([]);
    expect(p['strokes']?.[0]?.strokeColor).toBe('#8f9da3');
  });

  it('class rule on the svg: the same stroke, no fill', async () => {
    const { p } = await pathOf(
      `<style>.a{stroke:#8f9da3;fill:none}</style><svg class="a" data-name="Icon" width="24" height="24" viewBox="0 0 24 24">${PATH}</svg>`,
    );
    expect(p['fills'] ?? []).toEqual([]);
    expect(p['strokes']?.[0]?.strokeColor).toBe('#8f9da3');
  });

  it('a var() in the rule stays a token reference (the fallback when the token is unknown)', async () => {
    const { p } = await pathOf(
      `<style>.a{stroke:var(--line, #8f9da3);fill:none}</style><svg class="a" data-name="Icon" width="24" height="24" viewBox="0 0 24 24">${PATH}</svg>`,
    );
    expect(p['fills'] ?? []).toEqual([]);
    expect(p['strokes']?.[0]?.strokeColor).toBe('#8f9da3');
  });

  it('class rule on the path: the same stroke, no fill', async () => {
    const { p } = await pathOf(
      `<style>.b{stroke:#8f9da3;fill:none}</style><svg data-name="Icon" width="24" height="24" viewBox="0 0 24 24"><path class="b" data-name="line" d="M2 12 L22 12 M12 2 L12 22"/></svg>`,
    );
    expect(p['fills'] ?? []).toEqual([]);
    expect(p['strokes']?.[0]?.strokeColor).toBe('#8f9da3');
  });
});

describe('inline style and a rule on the same svg', () => {
  it('both apply: the rule fills in what the inline style leaves', async () => {
    const built = await buildShapesFromHtml(
      `<style>.a{stroke:#8f9da3}</style><svg class="a" data-name="Icon" width="24" height="24" viewBox="0 0 24 24" style="fill:none ">${PATH}</svg>`,
      { pageId: PAGE },
    );
    const p = built.shapes.find((s) => s.type === 'path') as Record<string, any>;
    expect(p['fills'] ?? []).toEqual([]);
    expect(p['strokes']?.[0]?.strokeColor).toBe('#8f9da3');
  });
});

describe('a <style> inside the svg with a selector the svg parser does not read', () => {
  it('the browser applied it: the value is kept and no "ignored" warning is given', async () => {
    const built = await buildShapesFromHtml(
      `<svg class="q" data-name="Icon" width="24" height="24" viewBox="0 0 24 24"><style>.q{stroke:#8f9da3;fill:none} .q path{stroke-width:3}</style>${PATH}</svg>`,
      { pageId: PAGE },
    );
    const p = built.shapes.find((s) => s.type === 'path') as Record<string, any>;
    expect(p['strokes']?.[0]?.strokeColor).toBe('#8f9da3');
    expect(p['strokes']?.[0]?.strokeWidth).toBe(3);
    expect(built.warnings.join('\n')).not.toMatch(/unsupported CSS selector/);
  });
});
