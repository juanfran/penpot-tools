/**
 * An import written without `tokenize` says, in one line, what is linked to
 * tokens and which literal values equal one and are not: agents spent one to
 * three calls to find out.
 */
import { describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/penpot-edit';
import { planMarkupImport, tokenLinksLine } from '../import.ts';
import { cardFile } from './helpers.ts';

const MARKUP = `<div data-name="Card" style="display:flex;flex-direction:column;width:200px;gap:12px;padding:12px;background:#0f172a;border-radius:8px">
  <div data-name="Chip" style="display:flex;padding:12px;border-radius:8px;background:#6366f1"><p data-name="Label" style="color:#ffffff">Hi</p></div>
  <div data-name="Bar" style="height:4px;background:#123456"></div>
</div>`;

function withTokens() {
  const { file } = cardFile();
  file.tokens = {
    sets: [
      {
        id: 'set' as Uuid,
        name: 'core',
        tokens: [
          { id: 't1' as Uuid, name: 'color.surface', type: 'color', value: '#0f172a' },
          { id: 't2' as Uuid, name: 'color.primary', type: 'color', value: '#6366f1' },
          { id: 't3' as Uuid, name: 'space.md', type: 'spacing', value: '12' },
          { id: 't4' as Uuid, name: 'radius.sm', type: 'border-radius', value: '8' },
        ],
      },
    ],
    themes: [],
    activeThemes: [],
  };
  return file;
}

describe('tokenLinksLine', () => {
  const lineOf = async (markup: string) => {
    const file = withTokens();
    const plan = await planMarkupImport({
      file,
      pageId: file.pageId,
      markup,
      build: { autoLoadFonts: false },
    });
    return tokenLinksLine(file, file.pageId, plan);
  };

  it('names the layers whose value equals a token', async () => {
    const line = await lineOf(MARKUP);
    expect(line).toMatch(
      /^tokens: 0 properties linked; not linked though equal to a token or library style: /,
    );
    expect(line).toContain('fill #6366f1 = {color.primary} on "Chip"');
    expect(line).toContain('fill #0f172a = {color.surface} on "Card"');
    expect(line).not.toContain('"Bar"');
  });

  it('says so when everything that can be linked is', async () => {
    const line = await lineOf(
      `<div data-name="Card" style="width:200px;height:50px;background:var(--color-surface, #0f172a)"></div>`,
    );
    expect(line).toBe('tokens: 1 properties linked, no other value equals a token');
  });

  it('does not say that nothing is left when a value equals two tokens', async () => {
    const file = withTokens();
    file.tokens!.sets[0]!.tokens.push({
      id: 't5' as Uuid,
      name: 'color.button',
      type: 'color',
      value: '#6366f1',
    });
    const plan = await planMarkupImport({
      file,
      pageId: file.pageId,
      markup: `<div data-name="Buy" style="width:200px;height:50px;background:#6366f1"></div>`,
      build: { autoLoadFonts: false },
    });
    expect(tokenLinksLine(file, file.pageId, plan)).toBe(
      'tokens: 0 properties linked; 1 more match in part or match several',
    );
  });

  it('nothing to say when no value equals a token', async () => {
    const { file } = cardFile();
    const plan = await planMarkupImport({
      file,
      pageId: file.pageId,
      markup: MARKUP,
      build: { autoLoadFonts: false },
    });
    expect(tokenLinksLine(file, file.pageId, plan)).toBeUndefined();
  });
});
