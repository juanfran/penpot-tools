import { describe, expect, it } from 'vitest';
import {
  normalizeValue,
  parseColor,
  parseStyle,
  parseVar,
  expandBox,
  substituteVars,
} from '../css.ts';
import { parseHtml, serializeNodes, type MElement } from '../html.ts';
import { parseSizing, parseTokenList, formatTokenList } from '../dialect.ts';
import { readTextParagraphs, looksLikeText, textsEqual } from '../text.ts';
import { toEditableMarkup } from '../serialize.ts';
import { fileFromPage, cardFile, fixturePage } from './helpers.ts';

describe('HTML parser', () => {
  it('parses elements, attributes, void and self-closing tags, entities', () => {
    const { nodes, errors } = parseHtml(
      `<!DOCTYPE html><html><body><div data-id="x" class=a hidden style='color: red'>A &amp; B<br>C<img src="i.png"><svg viewbox="0 0 1 1"><path d="M0 0"/></svg></div><!-- c --></body></html>`,
    );
    expect(errors).toEqual([]);
    const div = nodes[0] as MElement;
    expect([...div.attrs]).toEqual([
      ['data-id', 'x'],
      ['class', 'a'],
      ['hidden', ''],
      ['style', 'color: red'],
    ]);
    expect(div.children.map((c) => (c.type === 'text' ? c.text : c.tag))).toEqual([
      'A & B',
      'br',
      'C',
      'img',
      'svg',
    ]);
    const svg = div.children[4] as MElement;
    expect(svg.attrs.get('viewBox')).toBe('0 0 1 1');
    expect((svg.children[0] as MElement).tag).toBe('path');
    expect(serializeNodes(nodes)).toBe(
      '<div data-id="x" class="a" hidden style="color: red">A &amp; B<br>C<img src="i.png"><svg viewBox="0 0 1 1"><path d="M0 0"/></svg></div>',
    );
  });

  it('reports unclosed and stray tags', () => {
    expect(parseHtml('<div><span></div>').errors[0]).toMatch(/closes unclosed <span>/);
    expect(parseHtml('<div></p></div>').errors[0]).toMatch(/stray closing tag <\/p>/);
    expect(parseHtml('<div>').errors[0]).toMatch(/unclosed <div>/);
  });
});

describe('CSS helpers', () => {
  it('parses inline styles with the cascade and nested parens', () => {
    const s = parseStyle(
      'width: 10px; background: url("a;b.png"); width:20px !important; color:VAR(--x, #FFF)',
    );
    expect([...s]).toEqual([
      ['background', 'url("a;b.png")'],
      ['width', '20px'],
      ['color', 'VAR(--x, #FFF)'],
    ]);
  });

  it('normalizes values for comparison', () => {
    expect(normalizeValue('color', '#FFFFFF')).toBe(normalizeValue('color', '#ffffff'));
    expect(normalizeValue('box-shadow', '0px 4px 8px 0px rgba(0, 0, 0, 0.5)')).toBe(
      normalizeValue('box-shadow', '0 4px 8px 0 rgba(0,0,0,.5)'),
    );
    expect(normalizeValue('font-family', "'Inter'")).toBe(normalizeValue('font-family', 'Inter'));
    expect(normalizeValue('width', '10.50px')).toBe('10.5px');
  });

  it('reads var(), colours and boxes', () => {
    expect(parseVar('var(--radius-m, 8px)')).toEqual({ name: 'radius-m', fallback: '8px' });
    expect(
      substituteVars('var(--a, 1px) var(--b, var(--c, 2px))', (n) =>
        n === 'a' ? '5px' : undefined,
      ),
    ).toBe('5px 2px');
    expect(parseColor('rgba(255, 0, 0, 0.5)')).toEqual({ hex: '#ff0000', alpha: 0.5 });
    expect(parseColor('#abc')).toEqual({ hex: '#aabbcc', alpha: 1 });
    expect(parseColor('hsl(0, 100%, 50%)')).toEqual({ hex: '#ff0000', alpha: 1 });
    expect(parseColor('SteelBlue')).toEqual({ hex: '#4682b4', alpha: 1 });
    expect(parseColor('rebeccapurple')).toEqual({ hex: '#663399', alpha: 1 });
    expect(parseColor('nocolour')).toBeNull();
    expect(expandBox('1px 2px 3px')).toEqual(['1px', '2px', '3px', '2px']);
  });
});

describe('dialect attributes', () => {
  it('data-sizing and data-tokens', () => {
    expect(parseSizing('fill auto')).toEqual(['fill', 'auto']);
    expect(parseSizing('fix')).toEqual(['fix', 'fix']);
    expect(parseSizing('big small')).toBeNull();
    expect(parseTokenList('fill:brand.primary, r1:radius-m')).toEqual({
      fill: 'brand.primary',
      r1: 'radius-m',
    });
    expect(formatTokenList({ r1: 'a', fill: 'b' })).toBe('fill:b, r1:a');
  });

  it('text elements: paragraphs, runs, br, inline tags', () => {
    const el = parseHtml(
      '<div data-type="text"><p style="font-size:16px;color:#111">Hello <b>bold</b><span style="color:red"> red</span><br>next</p><p><br></p></div>',
    ).nodes[0] as MElement;
    const paras = readTextParagraphs(el);
    expect(paras.map((p) => p.leaves.map((l) => l.text))).toEqual([
      ['Hello ', 'bold', ' red'],
      ['next'],
      [],
    ]);
    expect(paras[0]!.leaves[1]!.decls.get('font-weight')).toBe('700');
    expect(paras[0]!.leaves[2]!.decls.get('color')).toBe('red');
    expect(paras[0]!.leaves[2]!.decls.get('font-size')).toBe('16px');
    // whitespace-only differences are equal
    const el2 = parseHtml(
      '<div data-type="text">\n  <p style="font-size:16px;color:#111">Hello   <b>bold</b><span style="color:red"> red</span><br>next</p><p><br></p></div>',
    ).nodes[0] as MElement;
    expect(textsEqual(paras, readTextParagraphs(el2))).toBe(true);
    expect(looksLikeText(parseHtml('<button>Go <i>now</i></button>').nodes[0] as MElement)).toBe(
      true,
    );
    expect(looksLikeText(parseHtml('<div><div>x</div><img></div>').nodes[0] as MElement)).toBe(
      false,
    );
  });
});

describe('toEditableMarkup', () => {
  it('emits ids, dialect attributes, token vars and a legend', async () => {
    const { file, ids } = cardFile();
    const out = await toEditableMarkup(file, [], { pageId: file.pageId });
    expect(out.startsWith('<!-- penpot markup')).toBe(true);
    // boards carry no data-type (absent = board)
    expect(out).toContain(`data-id="${ids.card}" data-name="Card" data-sizing="fix auto"`);
    expect(out).toContain(`data-id="${ids.a}" data-type="rect"`);
    expect(out).toContain('border-radius:var(--radius-m, 12px)');
    expect(out).toContain('data-grow="auto-width"');
    // flex children in visual order
    expect(out.indexOf(`data-id="${ids.a}"`)).toBeLessThan(out.indexOf(`data-id="${ids.c}"`));
  });

  it('is compact: no duplicated declarations, no default noise', async () => {
    const file = fileFromPage(fixturePage('card'));
    const out = await toEditableMarkup(file, []);
    for (const m of out.matchAll(/style="([^"]*)"/g)) {
      const props = m[1]!.split(';').map((d) => d.split(':')[0]);
      expect(new Set(props).size).toBe(props.length);
    }
    expect(out).not.toMatch(/border-radius:0px|text-transform:none/);
    // CSS defaults are left out; boxes use the shorthand
    expect(out).not.toMatch(
      /flex-direction:row[;"]|justify-content:flex-start|align-items:stretch|text-align:left|font-weight:400|padding:(\S+) \1 \1 \1[;"]/,
    );
  });

  it('elides long path data and keeps shapes of one target only', async () => {
    const file = fileFromPage(fixturePage('svg-group'));
    const out = await toEditableMarkup(file, [], { maxPathLength: 40 });
    expect(out).toContain('d="…"');
    const objects = file.data.pagesIndex[file.pageId]!.objects as Record<
      string,
      { type: string; parentId: string }
    >;
    const pathId = Object.values(objects).find((s) => s.type === 'path')!;
    const one = await toEditableMarkup(file, [(pathId as unknown as { id: string }).id], {
      legend: false,
    });
    expect(one.startsWith('<svg')).toBe(true);
  });
});
