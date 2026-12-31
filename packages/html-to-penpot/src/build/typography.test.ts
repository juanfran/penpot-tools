import { describe, expect, it } from 'vitest';
import type { Typography } from '@penpot-tools/converter/types';
import {
  findTypography,
  resolveTypographies,
  typographyConflicts,
  typographyRefsInHtml,
} from './typography';

const H1 = {
  id: 'h1',
  name: 'H1',
  path: 'Brand / Headings',
  fontId: 'gfont-inter',
  fontFamily: 'Inter',
  fontVariantId: '700',
  fontSize: '32',
  fontWeight: '700',
  fontStyle: 'normal',
  lineHeight: '1.25',
  letterSpacing: '0',
  textTransform: 'none',
} as unknown as Typography;

describe('data-typography', () => {
  it('finds a typography by path / name, name or id, ignoring case and spaces', () => {
    for (const ref of ['Brand / Headings / H1', 'brand/headings/h1', 'H1', 'id:h1'])
      expect(findTypography([H1], ref)).toBe(H1);
    expect(findTypography([H1], 'Brand / H1')).toBeUndefined();
  });

  it('reads attribute values as the DOM does', () => {
    expect(
      typographyRefsInHtml(`<p data-typography="A &amp; B">x</p><p data-typography='C'></p>`),
    ).toEqual(['A & B', 'C']);
  });

  it('reads a character code no character has as the DOM does, without throwing', () => {
    expect(typographyRefsInHtml('<p data-typography="A&#1114112;&#x0;">x</p>')).toEqual([
      'A\ufffd\ufffd',
    ]);
  });

  it('forces the typography on its element and inherits it below; unknown names listed', () => {
    const r = resolveTypographies(
      `<div data-typography="H1"><p data-typography="Nope">x</p></div>`,
      { fileId: 'f', typographies: [H1] },
    );
    expect([...r.resolved.keys()]).toEqual(['H1']);
    expect(r.unknown).toEqual(['Nope']);
    expect(r.css).toContain('[data-typography="H1"] * { font-family: inherit !important;');
    expect(r.css).toContain(
      '[data-typography="H1"] { font-family: "Inter" !important; font-size: 32px !important; font-weight: 700 !important; font-style: normal !important; line-height: 1.25 !important; letter-spacing: 0px !important; text-transform: none !important; }',
    );
  });

  it('reports the inline declarations it overrides with another value', () => {
    expect(
      typographyConflicts(
        [
          'font-size:32px;line-height:40px;font-family:"Inter", sans-serif;color:red',
          'font-weight:bold;letter-spacing:normal',
          'font-size:var(--x, 20px);text-transform:uppercase',
        ],
        H1,
      ),
    ).toEqual([
      'font-size:var(--x, 20px) (typography 32px)',
      'text-transform:uppercase (typography none)',
    ]);
  });
});
