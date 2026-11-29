import { describe, expect, it } from 'vitest';
import { simulate, type Uuid } from '@penpot-tools/penpot-edit';
import { planMarkupImport } from '../import.ts';
import { planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects, rootIdOf } from '../shapes.ts';
import { cardFile, sameSizeText } from './helpers.ts';

const HTML = `<div data-name="Promo" style="display:flex;flex-direction:column;gap:8px;padding:16px;width:240px;background:#fff7e6;border-radius:12px">
  <p style="font-size:18px;font-weight:700;color:#3b2a14">Weekend offer</p>
  <p style="font-size:13px;color:#6b5a44">Two coffees for one</p>
</div>`;

describe('planMarkupImport', () => {
  it('refuses a target that cannot hold layers (a rect): Penpot would not draw them', async () => {
    const { file, ids } = cardFile();
    await expect(
      planMarkupImport({
        file,
        pageId: file.pageId,
        parentId: ids.dot,
        markup: '<div data-name="X" style="width:10px;height:10px;background:#f00"></div>',
        build: { autoLoadFonts: false },
      }),
    ).rejects.toThrow(/is a rect: import into a board or a group/);
  });

  it('creates a new board on top, right of the existing content', async () => {
    const { file } = cardFile();
    const plan = await planMarkupImport({
      file,
      pageId: file.pageId,
      markup: HTML,
      build: { autoLoadFonts: false },
    });
    const post = simulate(file, plan.changes).post;
    const objects = pageObjects(post, file.pageId);
    const root = objects[rootIdOf(objects)]!;
    const board = objects[plan.rootIds[0]!]!;
    expect(board).toMatchObject({ type: 'frame', name: 'Promo', x: 800, y: 100 });
    expect((root['shapes'] as string[]).at(-1)).toBe(board.id);
    expect(plan.diff.filter((d) => d.kind === 'created').length).toBeGreaterThanOrEqual(2);
    expect(plan.inverse.some((c) => c.type === 'del-obj')).toBe(true);
  });

  it('the imported board reads back as editable markup that round-trips', async () => {
    const { file } = cardFile();
    const plan = await planMarkupImport({
      file,
      pageId: file.pageId,
      markup: HTML,
      position: { x: 0, y: 600 },
      build: { autoLoadFonts: false },
    });
    const post = simulate(file, plan.changes).post;
    const markup = await toEditableMarkup(post, plan.rootIds, { pageId: file.pageId });
    expect(markup).toContain('Weekend offer');
    const again = await planMarkupPatch({
      file: post,
      pageId: file.pageId,
      target: plan.rootIds[0]!,
      markup,
      measureText: sameSizeText,
    });
    expect(again.changes).toEqual([]);
  });

  it('links var() references to the file tokens by CSS name, never to a missing one', async () => {
    const { file } = cardFile();
    file.tokens = {
      sets: [
        {
          id: 'set' as Uuid,
          name: 'core',
          tokens: [
            { id: 't1' as Uuid, name: 'color.surface', type: 'color', value: '#0f172a' },
            { id: 't2' as Uuid, name: 'color.primary', type: 'color', value: '#6366f1' },
            { id: 't3' as Uuid, name: 'spacing.md', type: 'spacing', value: '12' },
          ],
        },
      ],
      themes: [],
      activeThemes: [],
    };
    const plan = await planMarkupImport({
      file,
      pageId: file.pageId,
      markup: `<div data-name="Card" style="display:flex;width:200px;gap:var(--spacing-md, 8px);padding:var(--spacing-md);background:var(--color-surface, #000);border:1px solid var(--color-primary, #f00);border-radius:var(--radius-card, 16px)">
  <p data-name="Label" style="color:var(--color-primary)">Hi</p>
</div>`,
      build: { autoLoadFonts: false },
    });
    const post = simulate(file, plan.changes).post;
    const objects = pageObjects(post, file.pageId);
    const card = objects[plan.rootIds[0]!]!;
    expect(card['appliedTokens']).toEqual({
      fill: 'color.surface',
      strokeColor: 'color.primary',
      rowGap: 'spacing.md',
      columnGap: 'spacing.md',
      p1: 'spacing.md',
      p2: 'spacing.md',
      p3: 'spacing.md',
      p4: 'spacing.md',
    });
    // Laid out with the token value, not the fallback.
    expect(card['fills']).toEqual([{ fillColor: '#0f172a', fillOpacity: 1 }]);
    expect((card['layoutGap'] as { columnGap: number }).columnGap).toBe(12);
    const text = Object.values(objects).find((o) => o['parentId'] === card.id)!;
    expect(text['appliedTokens']).toEqual({ fill: 'color.primary' });
    expect(plan.warnings.join('\n')).toContain(
      '--radius-card is not a token in this file; the value was used without a link',
    );
  });

  it('resolves var() paints in inline SVG to the token value and links them', async () => {
    const { file } = cardFile();
    file.tokens = {
      sets: [
        {
          id: 'set' as Uuid,
          name: 'core',
          tokens: [{ id: 't1' as Uuid, name: 'color.accent', type: 'color', value: '#075e78' }],
        },
      ],
      themes: [],
      activeThemes: [],
    };
    const plan = await planMarkupImport({
      file,
      pageId: file.pageId,
      markup: `<div data-name="Icons" style="display:flex;width:80px;height:40px">
  <svg data-name="Wave" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="var(--color-accent, #166658)"><path d="M2 12h20"/><path style="fill:var(--color-missing, #ff0000)" d="M2 2h4v4h-4z"/></svg>
</div>`,
      build: { autoLoadFonts: false },
    });
    const objects = pageObjects(simulate(file, plan.changes).post, file.pageId);
    const paths = Object.values(objects).filter((o) => o['type'] === 'path');
    expect(paths).toHaveLength(2);
    expect(
      paths.map((p) => (p['strokes'] as Array<{ strokeColor: string }>)[0]!.strokeColor),
    ).toEqual(['#075e78', '#075e78']);
    expect(paths.map((p) => p['appliedTokens'])).toEqual([
      { strokeColor: 'color.accent' },
      { strokeColor: 'color.accent' },
    ]);
    expect((paths[1]!['fills'] as Array<{ fillColor: string }>)[0]!.fillColor).toBe('#ff0000');
    const w = plan.warnings.join('\n');
    expect(w).toContain(
      '--color-missing is not an active token in this file; fill used its fallback #ff0000',
    );
    expect(w).not.toContain('invalid stroke');
  });
});
