/**
 * An import written without `tokenize` says, in one line, how many literal
 * values equal tokens of the file (design trial r6, Opus friction #4).
 */
import { describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/penpot-edit';
import { planMarkupImport, tokenizeHint } from '../import.ts';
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

describe('tokenizeHint', () => {
  it('counts the values tokenize would link, by kind, in one line', async () => {
    const file = withTokens();
    const plan = await planMarkupImport({
      file,
      pageId: file.pageId,
      markup: MARKUP,
      build: { autoLoadFonts: false },
    });
    const hint = tokenizeHint(file, file.pageId, plan);
    expect(hint).toMatch(
      /^\d+ values equal tokens of the file \((spacing|radius|colour) ×\d+(, (spacing|radius|colour) ×\d+)*\): tokenize:true would link them$/,
    );
    expect(hint).toContain('colour ×2');
    expect(hint).toContain('radius ×');
    expect(hint).toContain('spacing ×');
  });

  it('nothing to say when no value equals a token', async () => {
    const { file } = cardFile();
    const plan = await planMarkupImport({
      file,
      pageId: file.pageId,
      markup: MARKUP,
      build: { autoLoadFonts: false },
    });
    expect(tokenizeHint(file, file.pageId, plan)).toBeUndefined();
  });
});
