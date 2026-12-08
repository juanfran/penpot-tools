/**
 * `data-tokens` edited in a patch is Penpot's apply-token: the link and the
 * token's value, so the layer shows what it says it uses.
 */
import { describe, expect, it } from 'vitest';
import { simulate, type ReplicaFile } from '@penpot-tools/penpot-edit';
import { planMarkupImport } from '../import.ts';
import { planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects } from '../shapes.ts';
import { pricingFile } from './helpers.ts';

type Rec = Record<string, unknown>;

async function withCard() {
  const file = pricingFile();
  const plan = await planMarkupImport({
    file,
    pageId: file.pageId as never,
    markup: `<div data-name="Card" data-tokens="fill:color.surface, r1:radius.s, p1:space.s" style="display:flex;flex-direction:column;width:200px;background:#f4f5f7;border-top-left-radius:8px;padding-top:8px"><p data-name="T" data-tokens="fill:color.text" style="margin:0;color:#111827">Hi</p></div>`,
    build: { autoLoadFonts: false },
  });
  const post = simulate(file, plan.changes).post as ReplicaFile & { pageId: string };
  post.pageId = file.pageId;
  const markup = await toEditableMarkup(post, [], { pageId: file.pageId as never });
  return { file: post, markup };
}

async function patch(file: ReplicaFile & { pageId: string }, markup: string) {
  const plan = await planMarkupPatch({
    file,
    pageId: file.pageId as never,
    target: 'page',
    markup,
    serialize: { pageId: file.pageId as never },
  });
  const objects = pageObjects(simulate(file, plan.changes).post, file.pageId as never) as Record<
    string,
    Rec
  >;
  const byName = (n: string) => Object.values(objects).find((s) => s['name'] === n)!;
  return { plan, byName, warnings: plan.warnings.join('\n') };
}

describe('data-tokens in a patch', () => {
  it('a relinked slot takes the new token value', async () => {
    const { file, markup } = await withCard();
    expect(markup).toContain('data-tokens="p1:space.s, r1:radius.s"');
    const { byName } = await patch(
      file,
      markup.replace(
        'data-tokens="p1:space.s, r1:radius.s"',
        'data-tokens="p1:space.l, r1:radius.m, strokeWidth:space.xs"',
      ),
    );
    const card = byName('Card');
    expect(card['appliedTokens']).toMatchObject({
      r1: 'radius.m',
      p1: 'space.l',
    });
    expect(card['r1']).toBe(16);
    expect((card['layoutPadding'] as Rec)['p1']).toBe(24);
  }, 30_000);

  it("a text's fill is its colour", async () => {
    const { file, markup } = await withCard();
    const { byName } = await patch(
      file,
      markup.replace('data-name="T"', 'data-name="T" data-tokens="fill:color.muted"'),
    );
    const t = byName('T');
    expect(t['appliedTokens']).toMatchObject({ fill: 'color.muted' });
    expect(JSON.stringify(t['content'])).toContain('"fillColor":"#6b7280"');
  }, 30_000);

  it('an entry without a slot is warned, not dropped silently', async () => {
    const { file, markup } = await withCard();
    const { warnings } = await patch(
      file,
      markup.replace('p1:space.s, r1:radius.s', 'p1:space.s, r1:radius.s, color.muted'),
    );
    expect(warnings).toMatch(/data-tokens "color\.muted" has no slot/);
  }, 30_000);

  it('what import would not link is warned and not linked: unknown slot, unknown token, wrong type', async () => {
    const { file, markup } = await withCard();
    const { byName, warnings } = await patch(
      file,
      markup.replace(
        'data-tokens="p1:space.s, r1:radius.s"',
        'data-tokens="p1:space.s, r1:radius.s, background:color.muted, r2:color.accent, r3:radius.nope"',
      ),
    );
    expect(byName('Card')['appliedTokens']).toEqual({
      fill: 'color.surface',
      p1: 'space.s',
      r1: 'radius.s',
    });
    expect(warnings).toMatch(/data-tokens "background" is not a token attribute/);
    expect(warnings).toMatch(/"color\.accent" is a color token and cannot go on r2; not linked/);
    expect(warnings).toMatch(/"radius\.nope" is not a token in this file.*; not linked/);
  }, 30_000);
});
