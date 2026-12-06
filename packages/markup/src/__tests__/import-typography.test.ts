import { describe, expect, it } from 'vitest';
import { simulate, type Uuid } from '@penpot-tools/penpot-edit';
import { planMarkupImport } from '../import.ts';
import { pageObjects } from '../shapes.ts';
import { cardFile } from './helpers.ts';

type Rec = Record<string, unknown>;

const HEADING = {
  id: 'aaaaaaaa-0000-4000-8000-000000000001' as Uuid,
  name: 'Heading',
  path: 'Brand',
  fontId: 'sourcesanspro',
  fontFamily: 'sourcesanspro',
  fontVariantId: 'bold',
  fontSize: '32',
  fontWeight: '700',
  fontStyle: 'normal',
  lineHeight: '1.25',
  letterSpacing: '0.5',
  textTransform: 'uppercase',
};

function nodes(content: unknown): Rec[] {
  const out: Rec[] = [];
  for (const set of ((content as Rec)['children'] as Rec[]) ?? [])
    for (const p of (set['children'] as Rec[]) ?? []) {
      out.push(p);
      for (const l of (p['children'] as Rec[]) ?? []) out.push(l);
    }
  return out;
}

describe('planMarkupImport data-typography', () => {
  it('links a library typography, lays the text out with it, warns on what it overrides', async () => {
    const { file } = cardFile();
    (file.data as unknown as Rec)['typographies'] = { [HEADING.id]: HEADING };
    const plan = await planMarkupImport({
      file,
      pageId: file.pageId,
      markup: `<div data-name="Promo" style="display:flex;flex-direction:column;gap:8px;padding:16px;width:320px">
  <p data-name="Promo title" data-typography="brand/heading" style="font-size:20px">Hello <b>world</b></p>
  <p data-name="Promo body" data-typography="Nope" style="font-size:14px">Body</p>
</div>`,
      build: { autoLoadFonts: false },
    });
    const objects = pageObjects(simulate(file, plan.changes).post, file.pageId);
    const all = Object.values(objects) as Rec[];
    const title = all.find((s) => s['name'] === 'Promo title')!;
    const body = all.find((s) => s['name'] === 'Promo body')!;
    for (const n of nodes(title['content'])) {
      expect(n).toMatchObject({
        fontId: 'sourcesanspro',
        fontVariantId: 'bold',
        fontSize: '32',
        fontWeight: '700',
        letterSpacing: '0.5',
        textTransform: 'uppercase',
        typographyRefId: HEADING.id,
        typographyRefFile: file.id,
      });
    }
    expect(nodes(title['content'])[0]).toMatchObject({ lineHeight: '1.25' });
    // Chromium laid it out with the typography: one 32px × 1.25 line.
    expect(Number(title['height'])).toBeCloseTo(40, 0);
    // Unknown typography: own styles, no ref.
    for (const n of nodes(body['content'])) {
      expect(n['typographyRefId']).toBeUndefined();
      expect(n['fontSize']).toBe('14');
    }
    const w = plan.warnings.join('\n');
    expect(w).toContain(
      'data-typography "brand/heading" overrides font-size:20px (typography 32px)',
    );
    expect(w).toContain('data-typography "Nope" is not a typography of this file');
  });

  it('an unknown typography suggests close names', async () => {
    const { file } = cardFile();
    (file.data as unknown as Rec)['typographies'] = { [HEADING.id]: HEADING };
    const plan = await planMarkupImport({
      file,
      pageId: file.pageId,
      markup: `<p data-name="T" data-typography="brand/headng">Hi</p>`,
      build: { autoLoadFonts: false },
    });
    expect(plan.warnings.join('\n')).toContain(
      'data-typography "brand/headng" is not a typography of this file; did you mean "Brand / Heading"?',
    );
  });

  it('a typography on a container reaches its texts; a token on them is replaced', async () => {
    const { file } = cardFile();
    (file.data as unknown as Rec)['typographies'] = { [HEADING.id]: HEADING };
    file.tokens = {
      sets: [
        {
          id: 'set' as Uuid,
          name: 'core',
          tokens: [{ id: 't1' as Uuid, name: 'font.l', type: 'font-size', value: '32' }],
        },
      ],
      themes: [],
      activeThemes: [],
    };
    const plan = await planMarkupImport({
      file,
      pageId: file.pageId,
      markup: `<div data-name="Hero" data-typography="id:${HEADING.id}" style="display:flex;flex-direction:column;width:320px">
  <p data-name="Hero one" style="font-size:var(--font-l)">One</p>
  <p data-name="Hero two">Two</p>
</div>`,
      build: { autoLoadFonts: false },
    });
    const all = Object.values(pageObjects(simulate(file, plan.changes).post, file.pageId)) as Rec[];
    for (const name of ['Hero one', 'Hero two']) {
      const s = all.find((x) => x['name'] === name)!;
      expect(nodes(s['content']).every((n) => n['typographyRefId'] === HEADING.id)).toBe(true);
      expect((s['appliedTokens'] as Rec | undefined)?.['fontSize']).toBeUndefined();
    }
    expect(plan.warnings.join('\n')).toContain(
      'the library typography replaces token(s) fontSize=font.l',
    );
  });
});
