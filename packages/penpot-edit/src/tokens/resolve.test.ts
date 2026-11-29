import { describe, expect, it } from 'vitest';
import { makeFile } from '../testing/index.ts';
import { evaluate } from './math.ts';
import { parseTokenColor } from './color.ts';
import { resolveTokenList, resolveTokens, type InputToken } from './resolve.ts';
import { withTokens } from './testing.ts';

const list = (spec: Record<string, [string, unknown]>, base?: number) =>
  resolveTokenList(
    Object.entries(spec).map(([name, [type, value]]): InputToken => ({ name, type, value })),
    base ? { baseFontSize: base } : {},
  );

describe('math', () => {
  it('evaluates + - * / ^ and parentheses with units', () => {
    expect(evaluate('4 * 2')).toEqual({ n: 8, unit: '' });
    expect(evaluate('(16px - 4px) / 2')).toEqual({ n: 6, unit: 'px' });
    expect(evaluate('2 * 3px')).toEqual({ n: 6, unit: 'px' });
    expect(evaluate('-4px + 10')).toEqual({ n: 6, unit: 'px' });
    expect(evaluate('2 ^ 3')).toEqual({ n: 8, unit: '' });
    expect(evaluate('1rem + 4px')).toEqual({ n: 20, unit: 'px' });
    expect(evaluate('1rem + 4px', { remPx: 10 })).toEqual({ n: 14, unit: 'px' });
    expect(evaluate('max(4px, 1rem)')).toEqual({ n: 16, unit: 'px' });
    expect(evaluate('round(10 / 3)')).toEqual({ n: 3, unit: '' });
    expect(evaluate('10 / 3').n).toBe(3.3333);
  });

  it('rejects mixed units, division by zero and several values', () => {
    expect(() => evaluate('1px + 1%')).toThrow(/cannot mix units/);
    expect(() => evaluate('4 / 0')).toThrow(/division by zero/);
    expect(() => evaluate('4px 8px')).toThrow(/single value/);
    expect(() => evaluate('foo(2)')).toThrow(/unknown function/);
  });
});

describe('colour values', () => {
  it('accepts what Penpot (tinycolor) accepts', () => {
    expect(parseTokenColor('#FF0000')).toEqual({ hex: '#ff0000', opacity: 1 });
    expect(parseTokenColor('#f00')).toEqual({ hex: '#ff0000', opacity: 1 });
    expect(parseTokenColor('#ff000080')?.opacity).toBeCloseTo(0.502, 3);
    expect(parseTokenColor('rgb(0 128 255)')).toEqual({ hex: '#0080ff', opacity: 1 });
    expect(parseTokenColor('rgba(0, 0, 0, 0.25)')).toEqual({ hex: '#000000', opacity: 0.25 });
    expect(parseTokenColor('rgba(#3366ff, 0.5)')).toEqual({ hex: '#3366ff', opacity: 0.5 });
    expect(parseTokenColor('hsl(0, 100%, 50%)')).toEqual({ hex: '#ff0000', opacity: 1 });
    expect(parseTokenColor('hsv(120, 100%, 100%)')).toEqual({ hex: '#00ff00', opacity: 1 });
    expect(parseTokenColor('rebeccapurple')).toEqual({ hex: '#663399', opacity: 1 });
    expect(parseTokenColor('transparent')).toEqual({ hex: '#000000', opacity: 0 });
  });

  it('rejects a hex without # (Penpot does too) and garbage', () => {
    expect(parseTokenColor('ff0000')).toBeNull();
    expect(parseTokenColor('not-a-color')).toBeNull();
  });
});

describe('resolveTokenList', () => {
  it('resolves alias chains and math through references', () => {
    const r = list({
      'spacing.base': ['spacing', '8'],
      'spacing.lg': ['spacing', '{spacing.base} * 2'],
      'spacing.xl': ['spacing', '{spacing.lg} + {spacing.base}'],
      'radius.card': ['border-radius', '{spacing.lg}'],
    });
    expect(r.get('spacing.lg')!.resolved).toBe(16);
    expect(r.get('spacing.xl')!.resolved).toBe(24);
    expect(r.get('radius.card')!.resolved).toBe(16);
    expect(r.get('spacing.xl')!.references).toEqual(['spacing.lg', 'spacing.base']);
  });

  it('converts rem with the base font size and keeps px', () => {
    const r = list({ a: ['sizing', '2rem'], b: ['sizing', '{a} + 4px'] }, 10);
    expect(r.get('a')!.resolved).toBe(20);
    expect(r.get('b')!.resolved).toBe(24);
  });

  it('detects cycles with a clear path', () => {
    const r = list({
      a: ['spacing', '{b}'],
      b: ['spacing', '{c} + 1'],
      c: ['spacing', '{a}'],
      self: ['color', '{self}'],
    });
    expect(r.get('a')!.errors[0]).toBe('circular reference: a → b → c → a');
    expect(r.get('b')!.errors[0]).toMatch(/^circular reference/);
    expect(r.get('self')!.errors[0]).toBe('circular reference: self → self');
  });

  it('reports missing and broken references', () => {
    const r = list({ a: ['color', '{nope}'], b: ['color', '{a}'] });
    expect(r.get('a')!.errors).toEqual(['missing reference {nope}']);
    expect(r.get('b')!.errors[0]).toMatch(/references \{a\}, which does not resolve/);
    expect(r.get('b')!.resolved).toBeUndefined();
  });

  it('applies the per-type unit rules', () => {
    const r = list({
      op: ['opacity', '50%'],
      op2: ['opacity', '0.25'],
      opBad: ['opacity', '1.5'],
      rot: ['rotation', '45deg'],
      num: ['number', '1.5'],
      numPx: ['number', '4px'],
      size: ['sizing', '50%'],
      stroke: ['stroke-width', '-1'],
      ls: ['letter-spacing', '0.5'],
      lsPct: ['letter-spacing', '10%'],
    });
    expect(r.get('op')!.resolved).toBe(0.5);
    expect(r.get('op2')!.resolved).toBe(0.25);
    expect(r.get('opBad')!.errors[0]).toMatch(/outside 0\.\.1/);
    expect(r.get('rot')!.resolved).toBe(45);
    expect(r.get('num')!.resolved).toBe(1.5);
    expect(r.get('numPx')!.errors[0]).toMatch(/cannot have a unit/);
    expect(r.get('size')!.errors[0]).toMatch(/does not accept "%"/);
    expect(r.get('stroke')!.errors[0]).toMatch(/negative/);
    expect(r.get('ls')!.resolved).toBe(0.5);
    expect(r.get('lsPct')!.errors[0]).toMatch(/percentage/);
  });

  it('resolves colours, including references inside colour functions', () => {
    const r = list({
      'c.base': ['color', '#3366FF'],
      'c.alias': ['color', '{c.base}'],
      'c.soft': ['color', 'rgba({c.base}, 0.5)'],
      'c.bad': ['color', 'blurple'],
    });
    expect(r.get('c.alias')!.resolved).toBe('#3366ff');
    expect(r.get('c.soft')!.resolved).toBe('rgba(51, 102, 255, 0.5)');
    expect(r.get('c.bad')!.errors[0]).toMatch(/invalid color/);
  });

  it('resolves text keywords and font weights like Penpot', () => {
    const r = list({
      w1: ['font-weight', 'bold'],
      w2: ['font-weight', 'semibold italic'],
      w3: ['font-weight', '650'],
      tc: ['text-case', 'UPPERCASE'],
      td: ['text-decoration', 'strike-through'],
      tdBad: ['text-decoration', 'line-through'],
      fam: ['font-family', 'Inter, "Open Sans", sans-serif'],
      famList: ['font-family', ['Roboto', '{fam}']],
    });
    expect(r.get('w1')!.resolved).toBe('700');
    expect(r.get('w2')!.resolved).toBe('600 italic');
    expect(r.get('w3')!.errors[0]).toMatch(/invalid font weight/);
    expect(r.get('tc')!.resolved).toBe('uppercase');
    expect(r.get('td')!.resolved).toBe('strike-through');
    expect(r.get('tdBad')!.errors.length).toBe(1);
    expect(r.get('fam')!.resolved).toEqual(['Inter', 'Open Sans', 'sans-serif']);
    expect(r.get('famList')!.resolved).toEqual(['Roboto', 'Inter', 'Open Sans', 'sans-serif']);
  });

  it('resolves typography composites (refs, line height %, px and ratio)', () => {
    const r = list({
      'font.base': ['font-family', ['Inter']],
      'size.md': ['font-size', '16'],
      'type.body': [
        'typography',
        {
          fontFamily: '{font.base}',
          fontSize: '{size.md}',
          fontWeight: 'bold',
          lineHeight: '150%',
          letterSpacing: '0.2',
          textCase: 'none',
          textDecoration: 'underline',
        },
      ],
      'type.px': ['typography', { 'font-size': '20', 'line-height': '30px' }],
      'type.ratio': ['typography', { fontSize: '{size.md}', lineHeight: '1.25' }],
      'type.alias': ['typography', '{type.body}'],
      'type.bad': ['typography', { lineHeight: '24px' }],
    });
    expect(r.get('type.body')!.resolved).toEqual({
      fontFamily: ['Inter'],
      fontSize: 16,
      fontWeight: '700',
      lineHeight: 1.5,
      letterSpacing: 0.2,
      textCase: 'none',
      textDecoration: 'underline',
    });
    expect(r.get('type.px')!.resolved).toEqual({ fontSize: 20, lineHeight: 1.5 });
    expect(r.get('type.ratio')!.resolved).toEqual({ fontSize: 16, lineHeight: 1.25 });
    expect(r.get('type.alias')!.resolved).toEqual(r.get('type.body')!.resolved);
    expect(r.get('type.bad')!.errors[0]).toMatch(/needs a font size/);
  });

  it('resolves shadow composites', () => {
    const r = list({
      'sh.x': ['dimensions', '2'],
      'c.shadow': ['color', 'rgba(0, 0, 0, 0.25)'],
      'shadow.md': [
        'shadow',
        [
          {
            offsetX: '{sh.x}',
            offsetY: '4',
            blur: '8',
            spread: '0',
            color: '{c.shadow}',
            inset: false,
          },
          { 'offset-x': '0', 'offset-y': '1', blur: '2', spread: '1', color: '#000', inset: true },
        ],
      ],
      'shadow.alias': ['shadow', '{shadow.md}'],
      'shadow.bad': [
        'shadow',
        [{ offsetX: '0', offsetY: '0', blur: '-2', spread: '0', color: '#000' }],
      ],
    });
    expect(r.get('shadow.md')!.resolved).toEqual([
      { offsetX: 2, offsetY: 4, blur: 8, spread: 0, color: 'rgba(0, 0, 0, 0.25)', inset: false },
      { offsetX: 0, offsetY: 1, blur: 2, spread: 1, color: '#000000', inset: true },
    ]);
    expect(r.get('shadow.alias')!.resolved).toEqual(r.get('shadow.md')!.resolved);
    expect(r.get('shadow.bad')!.errors[0]).toMatch(/blur/);
  });

  it('refuses composites inside expressions', () => {
    const r = list({ t: ['typography', { fontSize: '12' }], x: ['sizing', '{t} * 2'] });
    expect(r.get('x')!.errors[0]).toMatch(/cannot be used inside an expression/);
  });
});

describe('resolveTokens (file, active sets)', () => {
  it('uses only active sets, later sets override earlier ones', () => {
    const file = makeFile();
    withTokens(
      file,
      {
        core: { 'c.brand': ['color', '#111111'], 'c.text': ['color', '{c.brand}'] },
        light: { 'c.brand': ['color', '#eeeeee'] },
        dark: { 'c.brand': ['color', '#222222'] },
      },
      {
        themes: { 'mode/light': ['core', 'light'], 'mode/dark': ['core', 'dark'] },
        activeThemes: ['mode/light'],
      },
    );
    const r = resolveTokens(file);
    expect(r.get('c.brand')!.resolved).toBe('#eeeeee');
    expect(r.get('c.brand')!.setName).toBe('light');
    // the alias resolves against the merged map
    expect(r.get('c.text')!.resolved).toBe('#eeeeee');
    expect(resolveTokens(file, { scope: 'all' }).get('c.brand')!.resolved).toBe('#222222');
  });

  it('falls back to the legacy active themes when the file has no tokensStatus', () => {
    const file = makeFile();
    withTokens(
      file,
      { a: { x: ['sizing', '1'] }, b: { x: ['sizing', '2'] } },
      { themes: { '/A': ['a'], '/B': ['b'] } },
    );
    delete (file.data as unknown as { tokensStatus?: unknown }).tokensStatus;
    file.tokens!.activeThemes = ['/B'];
    expect(resolveTokens(file).get('x')!.resolved).toBe(2);
  });

  it('forces in an inactive set with the lowest precedence', () => {
    const file = makeFile();
    const ids = withTokens(
      file,
      { a: { x: ['sizing', '1'], y: ['sizing', '5'] }, b: { x: ['sizing', '2'] } },
      { activeSets: ['b'] },
    );
    const r = resolveTokens(file, { forceSetId: ids.sets['a'] });
    expect(r.get('x')!.resolved).toBe(2);
    expect(r.get('y')!.resolved).toBe(5);
  });
});
