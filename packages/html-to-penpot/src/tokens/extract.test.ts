import { describe, expect, it } from 'vitest';
import { tokenClaimsOfCascade } from './extract';
import { TokenLinker, type CatalogToken, type LinkTarget } from './link';

const COLOR = ['fill', 'strokeColor'];
const SIDES = ['strokeWidthTop', 'strokeWidthRight', 'strokeWidthBottom', 'strokeWidthLeft'];
const DIMENSIONS = [
  'rowGap',
  'columnGap',
  'p1',
  'p2',
  'p3',
  'p4',
  'm1',
  'm2',
  'm3',
  'm4',
  'width',
  'height',
  'r1',
  'r2',
  'r3',
  'r4',
  ...SIDES,
];

const frame: LinkTarget = {
  type: 'frame',
  layout: 'flex',
  parentHasLayout: true,
  hasBorder: false,
};

const tokenClaimsInInlineStyle = (style: string) => tokenClaimsOfCascade(undefined, style);

/** Box claims of `style` linked without a catalog (CSS name = token name). */
function legacy(style: string, target: LinkTarget = frame) {
  const warnings: string[] = [];
  const out = new TokenLinker().link(tokenClaimsInInlineStyle(style).box, target, (w) =>
    warnings.push(w),
  );
  return { applied: Object.fromEntries([...out].filter(([, v]) => v)), warnings };
}

function linked(style: string, tokens: CatalogToken[], target: LinkTarget = frame) {
  const warnings: string[] = [];
  const linker = new TokenLinker({ tokens });
  const c = tokenClaimsInInlineStyle(style);
  const out = linker.link([...c.box, ...c.text], target, (w) => warnings.push(w));
  return {
    applied: Object.fromEntries([...out].filter(([, v]) => v)),
    warnings,
  };
}

describe('tokenClaimsInInlineStyle (no catalog)', () => {
  it('returns nothing when the style has no var()', () => {
    expect(legacy('background: #fff; color: red;').applied).toEqual({});
  });

  it('maps background / background-color to fill', () => {
    expect(legacy('background-color: var(--brand-primary, #2E51C4);').applied).toEqual({
      fill: 'brand-primary',
    });
    expect(legacy('background: var(--accent, #f00);').applied).toEqual({ fill: 'accent' });
  });

  it('keeps color as a text claim (never the box fill)', () => {
    const c = tokenClaimsInInlineStyle('color: var(--fg, #000);');
    expect(c.box).toEqual([]);
    expect(c.text).toEqual([
      { prop: 'color', attrs: ['fill'], ref: { css: 'fg', fallback: '#000' } },
    ]);
  });

  it('expands border-radius per corner (TL TR BR BL)', () => {
    expect(legacy('border-radius: var(--radius-md, 8px);').applied).toEqual({
      r1: 'radius-md',
      r2: 'radius-md',
      r3: 'radius-md',
      r4: 'radius-md',
    });
    expect(legacy('border-radius: var(--a) 0 var(--b);').applied).toEqual({ r1: 'a', r3: 'b' });
    expect(legacy('border-top-left-radius: var(--rad-tl, 0px);').applied).toEqual({ r1: 'rad-tl' });
    expect(legacy('border-bottom-left-radius: var(--bl);').applied).toEqual({ r4: 'bl' });
  });

  it('expands padding / margin shorthands per side', () => {
    expect(legacy('padding: var(--y) var(--x);').applied).toEqual({
      p1: 'y',
      p2: 'x',
      p3: 'y',
      p4: 'x',
    });
    expect(legacy('margin: 0 var(--m);').applied).toEqual({ m2: 'm', m4: 'm' });
    expect(legacy('padding-left: var(--l);').applied).toEqual({ p4: 'l' });
  });

  it('lets a later literal clear an earlier token', () => {
    expect(legacy('padding: var(--s); padding-left: 4px').applied).toEqual({
      p1: 's',
      p2: 's',
      p3: 's',
    });
  });

  it('keeps an !important token over a later normal declaration', () => {
    expect(legacy('padding: var(--s) !important; padding: 4px').applied).toEqual({
      p1: 's',
      p2: 's',
      p3: 's',
      p4: 's',
    });
  });

  it('maps gap, row-gap, column-gap', () => {
    expect(legacy('gap: var(--gap-2, 8px);').applied).toEqual({
      rowGap: 'gap-2',
      columnGap: 'gap-2',
    });
    expect(legacy('gap: var(--r) var(--c);').applied).toEqual({ rowGap: 'r', columnGap: 'c' });
    expect(legacy('column-gap: var(--c);').applied).toEqual({ columnGap: 'c' });
  });

  it('splits the border shorthand into colour and per-side widths', () => {
    expect(legacy('border: 1px solid var(--color-primary, #6366f1)').applied).toEqual({
      strokeColor: 'color-primary',
    });
    expect(legacy('border: var(--bw, 2px) solid var(--bc, red)').applied).toEqual({
      strokeColor: 'bc',
      strokeWidthTop: 'bw',
      strokeWidthRight: 'bw',
      strokeWidthBottom: 'bw',
      strokeWidthLeft: 'bw',
    });
    expect(legacy('border-top: var(--bw, 2px) solid red').applied).toEqual({
      strokeWidthTop: 'bw',
    });
    expect(legacy('border-color: var(--c)').applied).toEqual({ strokeColor: 'c' });
    expect(legacy('border-width: var(--a) 0').applied).toEqual({
      strokeWidthTop: 'a',
      strokeWidthBottom: 'a',
    });
  });

  it('links outline and ring shadows only when there is no border', () => {
    expect(legacy('outline: 2px solid var(--focus)').applied).toEqual({ strokeColor: 'focus' });
    const r = legacy('outline: 2px solid var(--focus)', { ...frame, hasBorder: true });
    expect(r.applied).toEqual({});
    expect(r.warnings[0]).toMatch(/--focus \(outline\) is not linked/);
    expect(legacy('box-shadow: inset 0 0 0 1px var(--ring, #f59e0b)').applied).toEqual({
      strokeColor: 'ring',
    });
    expect(legacy('box-shadow: var(--shadow-card)').applied).toEqual({ shadow: 'shadow-card' });
  });

  it('maps sizes, opacity and rotation', () => {
    expect(legacy('width: var(--w); min-height: var(--mh); opacity: var(--o)').applied).toEqual({
      width: 'w',
      layoutItemMinH: 'mh',
      opacity: 'o',
    });
    expect(legacy('transform: rotate(var(--r))').applied).toEqual({ rotation: 'r' });
  });

  it('claims the font properties as text claims', () => {
    const c = tokenClaimsInInlineStyle(
      'font-size: var(--fs); font-family: var(--ff); font-weight: var(--fw); line-height: var(--lh); letter-spacing: var(--ls); text-transform: var(--tc); text-decoration: var(--td)',
    );
    expect(c.text.map((t) => t.attrs[0])).toEqual([
      'fontSize',
      'fontFamily',
      'fontWeight',
      'lineHeight',
      'letterSpacing',
      'textCase',
      'textDecoration',
    ]);
  });

  it('reports a var() that is not the whole value', () => {
    const r = legacy('background: linear-gradient(var(--a), red); padding: calc(var(--s) * 2)');
    expect(r.applied).toEqual({});
    expect(new Set(r.warnings).size).toBe(2);
    expect(r.warnings[0]).toMatch(/--a \(background\) is not linked: a token inside a gradient/);
  });

  it('reports a var() in a property without a token attribute', () => {
    const r = legacy('cursor: var(--never-mapped);');
    expect(r.applied).toEqual({});
    expect(r.warnings[0]).toMatch(/cursor has no Penpot token attribute/);
  });
});

describe('TokenLinker with the file tokens', () => {
  const tokens: CatalogToken[] = [
    { name: 'color.surface', type: 'color', attrs: COLOR },
    { name: 'color.primary', type: 'color', attrs: COLOR },
    { name: 'color.brand-primary', type: 'color', attrs: COLOR },
    { name: 'border.thin', type: 'stroke-width', attrs: SIDES },
    { name: 'spacing.md', type: 'spacing', attrs: DIMENSIONS.slice(0, 10) },
    { name: 'radius.card', type: 'border-radius', attrs: ['r1', 'r2', 'r3', 'r4'] },
  ];

  it('links a CSS name to the dotted token name', () => {
    const r = linked('background: var(--color-surface, #0f172a)', tokens);
    expect(r.applied).toEqual({ fill: 'color.surface' });
    expect(r.warnings).toEqual([]);
  });

  it('handles DTCG names with dots and dashes', () => {
    expect(linked('background: var(--color-brand-primary)', tokens).applied).toEqual({
      fill: 'color.brand-primary',
    });
  });

  it('never links a name that is not a token', () => {
    const r = linked('background: var(--x-y, #fff)', tokens);
    expect(r.applied).toEqual({});
    expect(r.warnings).toEqual([
      '--x-y is not a token in this file; the value was used without a link',
    ]);
    expect(linked('background: var(--color-primay)', tokens).warnings).toEqual([
      '--color-primay is not a token in this file; the value was used without a link; did you mean var(--color-primary)?',
    ]);
  });

  it('refuses a token of the wrong type', () => {
    const r = linked('background: var(--spacing-md)', tokens);
    expect(r.applied).toEqual({});
    expect(r.warnings[0]).toMatch(/--spacing-md is a spacing token and cannot go on fill/);
  });

  it('classifies a border component without fallback by its token type', () => {
    expect(linked('border: var(--border-thin) solid var(--color-primary)', tokens).applied).toEqual(
      {
        strokeColor: 'color.primary',
        strokeWidthTop: 'border.thin',
        strokeWidthRight: 'border.thin',
        strokeWidthBottom: 'border.thin',
        strokeWidthLeft: 'border.thin',
      },
    );
    expect(linked('border: var(--color-primary) 1px solid', tokens).applied).toEqual({
      strokeColor: 'color.primary',
    });
  });

  it('prefers the exact name when two tokens share a CSS name', () => {
    const r = linked('background: var(--a-b)', [
      { name: 'a.b', type: 'color', attrs: COLOR },
      { name: 'a-b', type: 'color', attrs: COLOR },
    ]);
    expect(r.applied).toEqual({ fill: 'a-b' });
    expect(r.warnings[0]).toMatch(/matches several tokens/);
  });

  it('drops attributes the shape does not accept', () => {
    const warnings: string[] = [];
    const linker = new TokenLinker({
      tokens,
      appliable: (attrs, shape) => attrs.filter((a) => !a.startsWith('p') || !!shape.layout),
    });
    const out = linker.link(
      tokenClaimsInInlineStyle('padding: var(--spacing-md); border-radius: var(--radius-card)').box,
      { type: 'frame', parentHasLayout: false, hasBorder: false },
      (w) => warnings.push(w),
    );
    expect(Object.fromEntries([...out].filter(([, v]) => v))).toEqual({
      r1: 'radius.card',
      r2: 'radius.card',
      r3: 'radius.card',
      r4: 'radius.card',
    });
    expect(warnings[0]).toMatch(
      /token spacing.md \(padding\) cannot go on p1 of this board without/,
    );
  });
});

describe('tokenClaimsOfCascade (matched <style> rules + inline)', () => {
  const link = (rules: string[], inline: string) =>
    Object.fromEntries(
      [...new TokenLinker().link(tokenClaimsOfCascade(rules, inline).box, frame, () => {})].filter(
        ([, v]) => v,
      ),
    );

  it('reads rules in cascade order, then inline: the later declaration wins per attribute', () => {
    expect(link(['padding: var(--a);', 'padding-left: var(--b);'], 'padding-top: 2px')).toEqual({
      p2: 'a',
      p3: 'a',
      p4: 'b',
    });
  });

  it('an !important rule declaration beats inline; an !important inline one beats it', () => {
    expect(link(['background: var(--a) !important;'], 'background: #fff')).toEqual({ fill: 'a' });
    expect(link(['background: var(--a) !important;'], 'background: #fff !important')).toEqual({});
  });

  it('without rules it is the inline style', () => {
    expect(link([], 'opacity: var(--o)')).toEqual({ opacity: 'o' });
  });
});
