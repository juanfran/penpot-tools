import { describe, expect, it } from 'vitest';
import { planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects } from '../shapes.ts';
import { cardFile, sameSizeText } from './helpers.ts';

type Rec = Record<string, any>;

const TYPO = {
  id: 'aaaaaaaa-0000-4000-8000-0000000000aa',
  name: 'Title',
  path: 'Brand',
  fontId: 'sourcesanspro',
  fontFamily: 'sourcesanspro',
  fontVariantId: 'regular',
  fontSize: '20',
  fontWeight: '400',
  fontStyle: 'normal',
  lineHeight: '1.2',
  letterSpacing: '0',
  textTransform: 'none',
};

describe('patch: a text style set by value on a typography-linked text', () => {
  it('detaches the typography and says so', async () => {
    const { file, ids } = cardFile();
    (file.data as unknown as Rec)['typographies'] = { [TYPO.id]: TYPO };
    const title = pageObjects(file, file.pageId)[ids.title] as Rec;
    const walk = (n: Rec) => {
      if (n['type'] === 'paragraph' || typeof n['text'] === 'string') {
        n['typographyRefId'] = TYPO.id;
        n['typographyRefFile'] = file.id;
      }
      for (const c of (n['children'] as Rec[] | undefined) ?? []) walk(c);
    };
    walk(title['content']);
    const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
    const line = markup.split('\n').find((l) => l.includes(`data-id="${ids.title}"`))!;
    expect(line).toContain('data-typography');
    const edited = markup.replace(line, line.replace(/font-size:20px/, 'font-size:22px'));
    expect(edited).not.toBe(markup);
    const plan = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: 'page',
      markup: edited,
      measureText: sameSizeText,
    });
    expect(plan.warnings.join('\n')).toMatch(
      /font-size set by value detached it from its library typography/,
    );
  });

  it('a new line-height detaches it too (as Penpot, on any typography value)', async () => {
    const { file, ids } = cardFile();
    (file.data as unknown as Rec)['typographies'] = { [TYPO.id]: TYPO };
    const title = pageObjects(file, file.pageId)[ids.title] as Rec;
    const walk = (n: Rec) => {
      if (n['type'] === 'paragraph' || typeof n['text'] === 'string') {
        n['typographyRefId'] = TYPO.id;
        n['typographyRefFile'] = file.id;
      }
      for (const c of (n['children'] as Rec[] | undefined) ?? []) walk(c);
    };
    walk(title['content']);
    const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
    const line = markup.split('\n').find((l) => l.includes(`data-id="${ids.title}"`))!;
    const edited = markup.replace(line, line.replace(/line-height:1\.2/, 'line-height:1.5'));
    expect(edited).not.toBe(markup);
    const plan = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: 'page',
      markup: edited,
      measureText: sameSizeText,
    });
    expect(plan.warnings.join('\n')).toMatch(
      /line-height set by value detached it from its library typography/,
    );
    const op = plan.changes.flatMap((c) => (c as Rec)['operations'] ?? []) as Rec[];
    const content = op.find((o) => o['attr'] === 'content')!['val'] as Rec;
    const refs: unknown[] = [];
    const collect = (n: Rec) => {
      if (n['type'] === 'paragraph' || typeof n['text'] === 'string')
        refs.push(n['typographyRefId'] ?? null);
      for (const c of (n['children'] as Rec[] | undefined) ?? []) collect(c);
    };
    collect(content);
    expect(refs.length).toBeGreaterThan(0);
    expect(refs).toEqual(refs.map(() => null));
  });
});
