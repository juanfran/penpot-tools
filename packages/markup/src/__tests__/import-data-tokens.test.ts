/**
 * `data-tokens="slot:token"` (what get_html({editable:true}) prints) on
 * import: every token is linked and its value applied (Penpot's apply-token),
 * the typography composite included; what cannot be applied is warned.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { simulate } from '@penpot-tools/penpot-edit';
import { planMarkupImport } from '../import.ts';
import { pageObjects } from '../shapes.ts';
import { pricingFile } from './helpers.ts';

type Rec = Record<string, unknown>;

async function importMarkup(markup: string) {
  const file = pricingFile();
  const plan = await planMarkupImport({
    file,
    pageId: file.pageId as never,
    markup,
    build: { autoLoadFonts: false },
  });
  const objects = pageObjects(simulate(file, plan.changes).post, file.pageId as never) as Record<
    string,
    Rec
  >;
  const byName = (n: string) => Object.values(objects).find((s) => s['name'] === n)!;
  return { plan, byName, warnings: plan.warnings.join('\n') };
}

/** Text leaves of a content tree. */
function leaves(content: unknown): Rec[] {
  const out: Rec[] = [];
  const visit = (n: unknown) => {
    const o = n as Rec;
    if (typeof o['text'] === 'string') out.push(o);
    for (const c of (o['children'] as unknown[]) ?? []) visit(c);
  };
  visit(content);
  return out;
}

describe('data-tokens on import', () => {
  it('typography: linked on the text, laid out and stored with its values', async () => {
    const { byName, warnings } = await importMarkup(
      `<div data-name="Col" style="display:flex;flex-direction:column;width:400px">
  <p data-name="T" data-tokens="typography:type.body" style="margin:0;font-size:30px;font-weight:700">Hello</p>
</div>`,
    );
    const t = byName('T');
    expect(t['appliedTokens']).toEqual({ typography: 'type.body' });
    for (const l of leaves(t['content']))
      expect(l).toMatchObject({ fontSize: '16', fontWeight: '400' });
    // one 16px × 1.5 line, as the token says (not the 30px the style asked for)
    expect(Number(t['height'])).toBeCloseTo(24, 0);
    expect(warnings).not.toMatch(/data-tokens/);
  }, 30_000);

  it('the pricing title keeps typography:type.heading, which replaces the atomic font size', async () => {
    const { byName } = await importMarkup(
      readFileSync(new URL('./__fixtures__/pricing-rules.html', import.meta.url), 'utf8'),
    );
    expect(byName('Title')['appliedTokens']).toEqual({
      typography: 'type.heading',
      fill: 'color.text',
    });
  }, 30_000);

  it('box tokens: linked and their values written over the CSS ones', async () => {
    const { byName, warnings } = await importMarkup(
      `<div data-name="B" data-tokens="fill:color.accent, r1:radius.s, p1:space.m, columnGap:space.s" style="display:flex;width:200px;background:#ffffff;gap:2px"><span data-name="a">a</span><span data-name="b">b</span></div>`,
    );
    const b = byName('B');
    expect(b['appliedTokens']).toEqual({
      fill: 'color.accent',
      r1: 'radius.s',
      p1: 'space.m',
      columnGap: 'space.s',
    });
    expect(b['fills']).toEqual([{ fillColor: '#4f46e5', fillOpacity: 1 }]);
    expect(b['r1']).toBe(8);
    expect((b['layoutPadding'] as Rec)['p1']).toBe(16);
    expect((b['layoutGap'] as Rec)['columnGap']).toBe(8);
    expect(warnings).not.toMatch(/data-tokens/);
  }, 30_000);

  it('fill on a text is its colour', async () => {
    const { byName } = await importMarkup(
      `<p data-name="P" data-tokens="fill:color.muted" style="margin:0;width:200px;color:#000000">Muted</p>`,
    );
    const p = byName('P');
    expect(p['appliedTokens']).toEqual({ fill: 'color.muted' });
    for (const l of leaves(p['content']))
      expect(l['fills']).toEqual([{ fillColor: '#6b7280', fillOpacity: 1 }]);
  }, 30_000);

  it('warns about what it cannot link: unknown slot, unknown token, wrong type', async () => {
    const { byName, warnings } = await importMarkup(
      `<div data-name="B" data-tokens="bogus:color.accent, fill:color.nope, r2:color.accent, r1:radius.s" style="width:100px;height:40px;background:#ffffff"></div>`,
    );
    expect(byName('B')['appliedTokens']).toEqual({ r1: 'radius.s' });
    expect(warnings).toMatch(/data-tokens "bogus" is not a token attribute/);
    expect(warnings).toMatch(/data-tokens: "color\.nope" is not a token in this file; not linked/);
    expect(warnings).toMatch(/data-tokens: "color\.accent" is a color token and cannot go on r2/);
  }, 30_000);

  it('warns about an entry without a slot instead of dropping it silently', async () => {
    const { byName, warnings } = await importMarkup(
      `<div data-name="B" data-tokens="color.accent, r1:radius.s" style="width:100px;height:40px;background:#ffffff"></div>`,
    );
    expect(byName('B')['appliedTokens']).toEqual({ r1: 'radius.s' });
    expect(warnings).toMatch(/data-tokens "color\.accent" has no slot/);
  }, 30_000);
});
