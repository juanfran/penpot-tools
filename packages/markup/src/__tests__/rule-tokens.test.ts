/**
 * `var(--token)` in a `<style>` rule links the token on import exactly like
 * the same declaration written inline: an agent that styles with classes
 * keeps every token link (a theme switch then recolours the layers).
 * The pricing page is the dogfood case: the `<style>` version and its
 * inlined twin must carry the same `appliedTokens` on every layer.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { simulate, type ReplicaFile } from '@penpot-tools/penpot-edit';
import { planMarkupImport } from '../import.ts';
import { pageObjects } from '../shapes.ts';
import { pricingFile } from './helpers.ts';

type Rec = Record<string, unknown>;

const fixture = (name: string) =>
  readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8');

async function importMarkup(file: ReplicaFile & { pageId: string }, markup: string) {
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
  return { plan, objects };
}

/** `name / path` → appliedTokens of every layer under the import's roots. */
function tokensByPath(objects: Record<string, Rec>, rootIds: readonly string[]) {
  const out: Record<string, Rec> = {};
  const visit = (id: string, prefix: string) => {
    const s = objects[id];
    if (!s) return;
    const path = prefix ? `${prefix} / ${String(s['name'])}` : String(s['name']);
    if (s['appliedTokens'] && Object.keys(s['appliedTokens'] as Rec).length)
      out[path] = s['appliedTokens'] as Rec;
    for (const k of (s['shapes'] as string[] | undefined) ?? []) visit(k, path);
  };
  for (const r of rootIds) visit(r, '');
  return out;
}

describe('var() in <style> rules links tokens on import', () => {
  it('links a rule token like the inline one', async () => {
    const file = pricingFile();
    const { objects, plan } = await importMarkup(
      file,
      `<style>.card{display:flex;flex-direction:column;padding:var(--space-m,16px);background:var(--color-surface,#F4F5F7);border-radius:var(--radius-m,16px)} .card p{margin:0;color:var(--color-muted,#6B7280)}</style>
<div class="card" data-name="Card" style="width:200px"><p data-name="Body">Hello</p><p data-name="Foot">World</p></div>`,
    );
    const card = Object.values(objects).find((s) => s['name'] === 'Card')!;
    const body = Object.values(objects).find((s) => s['name'] === 'Body')!;
    expect(card['appliedTokens']).toEqual({
      p1: 'space.m',
      p2: 'space.m',
      p3: 'space.m',
      p4: 'space.m',
      fill: 'color.surface',
      r1: 'radius.m',
      r2: 'radius.m',
      r3: 'radius.m',
      r4: 'radius.m',
    });
    expect(body['appliedTokens']).toEqual({ fill: 'color.muted' });
    expect(plan.warnings.join('\n')).not.toMatch(/not linked/);
  }, 30_000);

  it('inline style wins per property; a more specific literal rule clears the token', async () => {
    const file = pricingFile();
    const { objects } = await importMarkup(
      file,
      `<style>.box{display:flex;padding:var(--space-m,16px);background:var(--color-surface,#F4F5F7)} #b.box{background:#ff0000}</style>
<div id="b" class="box" data-name="Box" style="width:100px;height:40px;padding-left:3px"><span data-name="T">x</span></div>`,
    );
    const box = Object.values(objects).find((s) => s['name'] === 'Box')!;
    expect(box['appliedTokens']).toEqual({ p1: 'space.m', p2: 'space.m', p3: 'space.m' });
  }, 30_000);

  it('rules on the runs of a text: linked when every run has the token, else reported', async () => {
    const file = pricingFile();
    const { objects, plan } = await importMarkup(
      file,
      `<style>.m,.note p{margin:0;color:var(--color-muted,#6B7280)}</style>
<div data-name="Col" style="display:flex;flex-direction:column;width:240px"><p data-name="Price">$24<span class="m">/month</span></p><div class="note" data-name="Note"><p>One</p><p>Two</p></div></div>`,
    );
    const all = Object.values(objects);
    expect(all.find((s) => s['name'] === 'Price')!['appliedTokens']).toBeUndefined();
    const note = all.find((s) => s['name'] === 'Note')!;
    expect({ type: note['type'], tokens: note['appliedTokens'] }).toEqual({
      type: 'text',
      tokens: { fill: 'color.muted' },
    });
    expect(plan.warnings.join('\n')).toMatch(
      /"Price": --color-muted \(color\) on part of the text is not linked/,
    );
  }, 30_000);

  it('says which rule tokens reach no layer (root, states, pseudo-elements), once', async () => {
    const file = pricingFile();
    const { plan } = await importMarkup(
      file,
      `<style>:root{color:var(--color-text,#111827)} .b:hover{background:var(--color-accent,#4F46E5)} .b::before{content:'';background:var(--color-muted,#6B7280)} .unused{color:var(--color-bg,#fff)} .b{background:var(--color-surface,#F4F5F7)}</style>
<div class="b" data-name="B" style="width:100px;height:40px"></div>`,
    );
    const w = plan.warnings.join('\n');
    expect(w).toMatch(
      /3 var\(--…\) in <style> rules not linked: ":root" \(--color-text\): the document root/,
    );
    expect(w).toMatch(/"\.b:hover" \(--color-accent\): Penpot has no interaction states/);
    expect(w).toMatch(/"\.b::before" \(--color-muted\): a pseudo-element is not a layer/);
    // a rule that styles nothing in the markup is not reported
    expect(w).not.toMatch(/\.unused/);
  }, 30_000);

  it('the pricing page: <style> rules and inlined styles carry the same token links', async () => {
    const a = await importMarkup(pricingFile(), fixture('pricing-rules.html'));
    const b = await importMarkup(pricingFile(), fixture('pricing-inline.html'));
    const rules = tokensByPath(a.objects, a.plan.rootIds);
    const inline = tokensByPath(b.objects, b.plan.rootIds);
    expect(Object.keys(inline).length).toBeGreaterThan(20);
    expect(rules).toEqual(inline);
    // a typography token replaces the atomic font size
    expect(rules['Pricing Desktop / Hero / Title']).toEqual({
      typography: 'type.heading',
      fill: 'color.text',
    });
    expect(rules['Pricing Desktop / Tiers / Card Pro']).toMatchObject({
      fill: 'color.surface',
      strokeColor: 'color.accent',
      p1: 'space.l',
      r1: 'radius.m',
    });
  }, 60_000);
});
