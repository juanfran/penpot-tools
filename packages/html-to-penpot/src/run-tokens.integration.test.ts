/**
 * Tokens on the runs of a merged text (plain `<p>`s collapsed into one text,
 * inline spans): linked when every run has the token, reported otherwise.
 */
import { describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/converter/types';
import { htmlToChanges } from './index';

const PAGE_ID = '00000000-0000-0000-0000-0000000000aa' as Uuid;
const COLOR = ['fill', 'strokeColor'];
const tokens = {
  tokens: [
    { name: 'color.fg', type: 'color', attrs: COLOR },
    { name: 'color.muted', type: 'color', attrs: COLOR },
  ],
};

async function textOf(html: string) {
  const b = await htmlToChanges(html, { pageId: PAGE_ID, autoLoadFonts: false, tokens });
  const text = (b.shapes as unknown as Record<string, unknown>[]).find(
    (s) => s['type'] === 'text',
  )!;
  return { text, warnings: b.warnings };
}

describe('tokens on the runs of a merged text', () => {
  it('links a token every merged paragraph has', async () => {
    const { text, warnings } = await textOf(
      `<div data-name="Note" style="width:200px"><p style="color:var(--color-fg, #111)">One</p><p style="color:var(--color-fg, #111)">Two</p></div>`,
    );
    expect(text['appliedTokens']).toEqual({ fill: 'color.fg' });
    expect(warnings).toEqual([]);
  }, 20_000);

  it('reports a token only part of the runs have, naming element, token and property', async () => {
    const { text, warnings } = await textOf(
      `<div data-name="Note" style="width:200px"><p style="color:var(--color-fg, #111)">One</p><p style="color:#ff0000">Two</p></div>`,
    );
    expect(text['appliedTokens']).toBeUndefined();
    expect(warnings.join('\n')).toMatch(
      /"Note": --color-fg \(color\) on part of the text is not linked: Penpot links a text token to every run/,
    );
  }, 20_000);

  it('reports a token on an inline span', async () => {
    const { text, warnings } = await textOf(
      `<p data-name="Price" style="width:200px">$24<span style="color:var(--color-muted, #94a3b8)">/month</span></p>`,
    );
    expect(text['appliedTokens']).toBeUndefined();
    expect(warnings.join('\n')).toMatch(
      /"Price": --color-muted \(color\) on part of the text is not linked/,
    );
  }, 20_000);
});

describe('tokens of <style> rules', () => {
  it('a :where() rule weighs nothing, whatever it holds', async () => {
    const { text } = await textOf(
      `<style>p{color:var(--color-fg, #111)} :where(.a .b p){color:var(--color-muted, #999)}</style><div class="a" data-name="A"><div class="b"><p data-name="T">One</p></div></div>`,
    );
    expect(text['appliedTokens']).toEqual({ fill: 'color.fg' });
  }, 20_000);
});
