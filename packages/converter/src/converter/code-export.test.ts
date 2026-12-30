import { describe, expect, it } from 'vitest';
import type { HexColor, Shape, Uuid } from '../penpot.types';
import { pascal } from './utils/case';
import { settleVars, shapeToCode, type CodeLibrary } from './shape-code';
import type { ConverterContext } from './types';

const ctx: ConverterContext = { resolveImageUrl: (id) => `img/${id}` };
const I = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

function box(x: number, y: number, width: number, height: number) {
  return {
    x,
    y,
    width,
    height,
    selrect: { x, y, width, height, x1: x, y1: y, x2: x + width, y2: y + height },
    points: [],
    transform: I,
    transformInverse: I,
    rotation: 0,
  };
}

function frame(id: string, over: Record<string, unknown>): Shape {
  return {
    id: id as Uuid,
    name: id,
    type: 'frame',
    ...box(0, 0, 100, 100),
    shapes: [],
    parentId: 'root' as Uuid,
    frameId: 'root' as Uuid,
    fills: [],
    ...over,
  } as unknown as Shape;
}

function text(id: string, label: string, leaf: Record<string, unknown>, over = {}): Shape {
  return {
    id: id as Uuid,
    name: id,
    type: 'text',
    ...box(0, 0, 60, 20),
    parentId: 'root' as Uuid,
    frameId: 'root' as Uuid,
    growType: 'fixed',
    content: {
      type: 'root',
      children: [
        {
          type: 'paragraph-set',
          children: [{ type: 'paragraph', children: [{ text: label, ...leaf }], ...leaf }],
        },
      ],
    },
    ...over,
  } as unknown as Shape;
}

/** Objects map with a root frame holding `top`. */
function page(top: Shape, rest: Shape[] = []): Record<string, Shape> {
  const root = frame('root', { parentId: 'root', frameId: 'root', shapes: [top.id] });
  const objects: Record<string, Shape> = { root };
  for (const s of [top, ...rest]) objects[s.id] = s;
  return objects;
}

async function code(
  objects: Record<string, Shape>,
  id: string,
  opts: { library?: CodeLibrary; format?: 'html' | 'jsx'; styling?: 'css' | 'tailwind' } = {},
) {
  return shapeToCode(objects[id]!, objects, ctx, {
    format: opts.format ?? 'html',
    styling: opts.styling ?? 'css',
    library: opts.library,
  });
}

describe('tokens → var()', () => {
  it('every applied token the style shows becomes a var, listed in :root', async () => {
    const card = frame('card', {
      ...box(0, 0, 200, 100),
      layout: 'flex',
      layoutFlexDir: 'column',
      layoutGap: { rowGap: 8, columnGap: 8 },
      layoutPadding: { p1: 16, p2: 24, p3: 16, p4: 24 },
      r1: 12,
      r2: 12,
      r3: 12,
      r4: 12,
      opacity: 0.5,
      appliedTokens: {
        p1: 'space.md',
        p3: 'space.md',
        p2: 'space.lg',
        p4: 'space.lg',
        r1: 'radius.card',
        r2: 'radius.card',
        r3: 'radius.card',
        r4: 'radius.card',
        rowGap: 'space.sm',
        opacity: 'opacity.half',
      },
    });
    const r = await code(page(card), 'card');
    expect(r.css).toContain('padding: var(--space-md, 16px) var(--space-lg, 24px)');
    expect(r.css).toContain('border-radius: var(--radius-card, 12px)');
    expect(r.css).toContain('gap: var(--space-sm, 8px) 8px');
    expect(r.css).toContain('opacity: var(--opacity-half, 0.5)');
    expect(r.designCss).toContain('--space-md: 16px;');
    expect(r.designCss).toContain('--radius-card: 12px;');
  });

  it('text tokens apply to the paragraph font declarations', async () => {
    const t = text(
      't',
      'Hi',
      { fontFamily: 'Inter', fontSize: '14', fontWeight: '600', lineHeight: '1.4285714285714286' },
      { appliedTokens: { fontSize: 'font.size.body', fontWeight: 'font.weight.bold' } },
    );
    const r = await code(page(t), 't');
    expect(r.css).toContain('font-size: var(--font-size-body, 14px)');
    expect(r.css).toContain('font-weight: var(--font-weight-bold, 600)');
    expect(r.css).toContain('line-height: 1.4286');
  });
});

describe('library colours and typographies', () => {
  const library: CodeLibrary = {
    colors: {
      c1: { name: '100%', path: 'Brand / Black', color: '#1c1c1c', opacity: 1 },
      c2: { name: '20%', path: 'Black', color: '#000000', opacity: 0.20000000298023224 },
    },
    typographies: {
      ty: {
        name: '14 Regular',
        path: 'Body',
        fontFamily: 'Inter',
        fontSize: '14',
        fontWeight: '400',
        lineHeight: '1.4285714285714286',
        letterSpacing: '0',
        textTransform: 'none',
      },
    },
  };

  it('a library colour fill / stroke is a var', async () => {
    const card = frame('card', {
      fills: [{ fillColor: '#1c1c1c' as HexColor, fillOpacity: 1, fillColorRefId: 'c1' }],
      strokes: [
        {
          strokeColor: '#000000',
          strokeOpacity: 0.20000000298023224,
          strokeWidth: 1,
          strokeAlignment: 'inner',
          strokeStyle: 'solid',
          strokeColorRefId: 'c2',
        },
      ],
    });
    const r = await code(page(card), 'card', { library });
    expect(r.css).toContain('background-color: var(--color-brand-black-100, #1c1c1c)');
    expect(r.css).toContain('var(--color-black-20, rgba(0, 0, 0, 0.2))');
    expect(r.designCss).toContain('--color-brand-black-100: #1c1c1c;');
  });

  it('a library typography is one class; its declarations leave the paragraph', async () => {
    const leaf = {
      fontFamily: 'Inter',
      fontSize: '14',
      fontWeight: '400',
      lineHeight: '1.4285714285714286',
      typographyRefId: 'ty',
      fills: [{ fillColor: '#000000', fillOpacity: 0.20000000298023224, fillColorRefId: 'c2' }],
    };
    const t = text('t', 'Hi', leaf);
    const r = await code(page(t), 't', { library });
    expect(r.code).toMatch(/<p class="typo-body-14-regular [\w-]+">Hi<\/p>/);
    expect(r.designCss).toMatch(/\.typo-body-14-regular \{[^}]*font-size: 14px;[^}]*\}/);
    expect(r.designCss).toContain('line-height: 1.4286');
    const pRule = /\.t \{[^}]*\}/.exec(r.css)?.[0] ?? '';
    expect(pRule).not.toContain('font-size');
    expect(pRule).toContain('color: var(--color-black-20, rgba(0, 0, 0, 0.2))');
  });
});

describe('components', () => {
  it('copies carry data-component / data-variant and are summarised', async () => {
    const mk = (id: string, x: number) =>
      frame(id, {
        ...box(x, 0, 80, 32),
        name: 'Button',
        layoutItemHSizing: 'fix',
        layoutItemVSizing: 'fix',
        componentId: 'comp-1',
        componentFile: 'lib',
        componentRoot: true,
        shapeRef: 'main-1',
        parentId: 'row',
        frameId: 'row',
        fills: [{ fillColor: '#ff0000', fillOpacity: 1 }],
      });
    const row = frame('row', {
      ...box(0, 0, 200, 32),
      layout: 'flex',
      layoutFlexDir: 'row',
      shapes: ['b2', 'b1'],
    });
    const objects = page(row, [mk('b1', 0), mk('b2', 100)]);
    const library: CodeLibrary = {
      components: {
        'comp-1': {
          name: 'Primary',
          path: 'Buttons',
          mainInstanceId: 'main-1',
          variantProperties: [{ name: 'Size', value: 'M' }],
        },
      },
    };
    const r = await code(objects, 'row', { library });
    expect(r.code.match(/data-component="Buttons \/ Primary"/g)).toHaveLength(2);
    expect(r.code).toContain('data-variant="Size=M"');
    expect(r.components).toEqual([
      {
        name: 'Buttons / Primary',
        variant: 'Size=M',
        componentId: 'comp-1',
        mainId: 'main-1',
        count: 2,
        ids: ['b1', 'b2'],
      },
    ]);
    // identical copies share one class
    expect(r.css.match(/background-color: #ff0000/g)).toHaveLength(1);
  });
});

describe('repeated icons', () => {
  const icon = (id: string, parent: string, x: number, color: string): Shape[] => {
    const path = {
      id: `${id}-p` as Uuid,
      name: 'Vector',
      type: 'path',
      ...box(x + 2, 2, 12, 12),
      parentId: id as Uuid,
      frameId: id as Uuid,
      fills: [{ fillColor: color, fillOpacity: 1 }],
      content: [
        { command: 'move-to', params: { x: x + 2, y: 2 } },
        { command: 'line-to', params: { x: x + 14, y: 2 } },
        { command: 'line-to', params: { x: x + 14, y: 14 } },
        { command: 'line-to', params: { x: x + 11.5, y: 11.25 } },
        { command: 'line-to', params: { x: x + 8, y: 9 } },
        { command: 'line-to', params: { x: x + 4.5, y: 11.25 } },
        { command: 'line-to', params: { x: x + 3.25, y: 12.75 } },
        { command: 'line-to', params: { x: x + 2.5, y: 13.5 } },
        { command: 'line-to', params: { x: x + 2, y: 14 } },
        { command: 'close-path', params: {} },
      ],
    } as unknown as Shape;
    const g = frame(id, {
      ...box(x, 0, 16, 16),
      name: 'Star',
      shapes: [path.id],
      layoutItemHSizing: 'fix',
      layoutItemVSizing: 'fix',
      parentId: parent,
      frameId: parent,
    });
    return [g, path];
  };
  const row = frame('row', {
    ...box(0, 0, 100, 16),
    layout: 'flex',
    layoutFlexDir: 'row',
    shapes: ['i3', 'i2', 'i1'],
  });
  const objects = page(row, [
    ...icon('i1', 'row', 0, '#111111'),
    ...icon('i2', 'row', 20, '#111111'),
    ...icon('i3', 'row', 40, '#ff0000'),
  ]);

  it('html: one <symbol>, a <use> per copy, colour as currentColor', async () => {
    const r = await code(objects, 'row');
    expect(r.code.match(/<symbol id="icon-star"/g)).toHaveLength(1);
    expect(r.code.match(/<use href="#icon-star"/g)).toHaveLength(3);
    expect(r.code).toContain('fill="currentColor"');
    expect(r.css).toContain('color: #ff0000');
    expect(r.iconDefs).toBe(1);
  });

  it('jsx: one component, used per copy', async () => {
    const r = await code(objects, 'row', { format: 'jsx' });
    expect(r.code).toMatch(/function Star\(\{ className = "", \.\.\.props \}\)/);
    expect(r.code.match(/<Star className="[\w-]+" \/>/g)).toHaveLength(3);
  });
});

describe('fill / hug sizing', () => {
  it('fill = flex: 1 / stretch, hug = no length; fixed keeps px', async () => {
    const row = frame('row', {
      ...box(0, 0, 300, 60),
      layout: 'flex',
      layoutFlexDir: 'row',
      layoutAlignItems: 'start',
      shapes: ['hug', 'fill', 'fix'],
    });
    const child = (id: string, h: string, v: string, w: number, extra = {}) =>
      frame(id, {
        ...box(0, 0, w, id === 'fill' ? 60 : 40),
        layoutItemHSizing: h,
        layoutItemVSizing: v,
        parentId: 'row',
        frameId: 'row',
        ...extra,
      });
    const inner = frame('inner', {
      ...box(0, 0, 30, 40),
      parentId: 'hug',
      frameId: 'hug',
      layoutItemHSizing: 'fix',
      layoutItemVSizing: 'fix',
    });
    const objects = page(row, [
      child('hug', 'auto', 'fix', 30, {
        layout: 'flex',
        layoutFlexDir: 'row',
        shapes: ['inner'],
      }),
      child('fill', 'fill', 'fill', 200),
      child('fix', 'fix', 'fix', 70),
      inner,
    ]);
    const r = await code(objects, 'row');
    const rule = (cls: string) => new RegExp(`\\.${cls} \\{[^}]*\\}`).exec(r.css)?.[0] ?? '';
    expect(rule('hug')).not.toMatch(/\swidth:/);
    expect(rule('hug')).toContain('flex-shrink: 0');
    expect(rule('fill')).toContain('flex: 1');
    expect(rule('fill')).toContain('min-width: 0');
    expect(rule('fill')).toContain('align-self: stretch');
    expect(rule('fill')).not.toMatch(/\s(width|height):/);
    expect(rule('fix')).toContain('width: 70px');
  });
});

describe('design-system block = the design system, never a layer’s stale value', () => {
  const card = (id: string, x: number, r: number) =>
    frame(id, {
      ...box(x, 0, 40, 40),
      parentId: 'wrap',
      frameId: 'wrap',
      r1: r,
      r2: r,
      r3: r,
      r4: r,
      fills: [{ fillColor: '#eeeeee', fillOpacity: 1 }],
      appliedTokens: { r1: 'radius.md', r2: 'radius.md', r3: 'radius.md', r4: 'radius.md' },
    });
  const wrap = frame('wrap', { ...box(0, 0, 200, 40), shapes: ['a', 'b', 'c'] });
  // b stores the token's 8px; a and c a stale 4px
  const objects = page(wrap, [card('a', 0, 4), card('b', 50, 8), card('c', 100, 4)]);

  it(':root gives the token its resolved value; a layer storing another keeps its literal', async () => {
    const library: CodeLibrary = {
      tokens: { 'radius.md': { type: 'border-radius', resolved: 8 } },
    };
    const r = await code(objects, 'wrap', { library });
    expect(r.designCss).toContain('--radius-md: 8px;');
    expect(r.css).toContain('border-radius: var(--radius-md, 8px)');
    expect(r.css).toContain('border-radius: 4px');
    expect(r.css).not.toContain('var(--radius-md, 4px)');
  });

  it('no layer stores the token value: no var, every layer its literal', async () => {
    const library: CodeLibrary = {
      tokens: { 'radius.md': { type: 'border-radius', resolved: 12 } },
    };
    const r = await code(objects, 'wrap', { library });
    expect(r.css).not.toContain('var(--radius-md');
    expect(r.designCss).not.toContain('--radius-md');
  });

  it('token value unknown: the value most layers store, the others keep theirs, said so', async () => {
    const r = await code(objects, 'wrap');
    expect(r.designCss).toMatch(/--radius-md: 4px; \/\* the value most layers store/);
    expect(r.css).toContain('border-radius: var(--radius-md, 4px)');
    expect(r.css).toContain('border-radius: 8px');
  });

  it('settleVars compares colours by value, not spelling', () => {
    const html =
      '<div style="color: var(--c, rgba(255, 0, 0, 1))"></div><div style="color: var(--c, #00ff00)"></div>';
    const out = settleVars(html, { tokens: { c: { type: 'color', resolved: '#FF0000' } } });
    expect(out.html).toContain('var(--c, rgba(255, 0, 0, 1))');
    expect(out.html).toContain('color: #00ff00');
    expect(out.vars.get('c')).toBe('rgba(255, 0, 0, 1)');
  });

  it('a colour token without a stored value is still in the block', async () => {
    const t = text(
      't',
      'Hi',
      { fontFamily: 'Inter', fontSize: '14' },
      { appliedTokens: { fill: 'color.text' } },
    );
    const bare = await code(page(t), 't');
    expect(bare.css).toContain('color: var(--color-text)');
    expect(bare.designCss).toMatch(/\/\* --color-text: a design token the page holds no value/);
    const known = await code(page(t), 't', {
      library: { tokens: { 'color.text': { type: 'color', resolved: '#123456' } } },
    });
    expect(known.designCss).toContain('--color-text: #123456;');
  });

  it('a colour token the page map lacks: the stored colour is its fallback', async () => {
    const t = text(
      't',
      'Hi',
      { fontFamily: 'Inter', fontSize: '14', fills: [{ fillColor: '#123456', fillOpacity: 1 }] },
      { appliedTokens: { fill: 'color.text' } },
    );
    const r = await code(page(t), 't', {
      library: { tokens: { 'color.text': { type: 'color', resolved: '#123456' } } },
    });
    expect(r.css).toContain('color: var(--color-text, #123456)');
    expect(r.designCss).toContain('--color-text: #123456;');
  });

  it('stale stroke and text colour tokens keep the stored colour', async () => {
    const tokens = new Map([
      ['color.line', '#000000'],
      ['color.text', '#111111'],
    ]);
    const rect = (id: string, x: number, color: string, opacity: number) =>
      ({
        id: id as Uuid,
        name: id,
        type: 'rect',
        ...box(x, 0, 40, 40),
        parentId: 'w' as Uuid,
        frameId: 'w' as Uuid,
        fills: [],
        strokes: [
          {
            strokeColor: color,
            strokeOpacity: opacity,
            strokeWidth: 2,
            strokeAlignment: 'inner',
            strokeStyle: 'solid',
          },
        ],
        appliedTokens: { strokeColor: 'color.line' },
      }) as unknown as Shape;
    const label = (id: string, y: number, color: string) =>
      text(
        id,
        id,
        { fontFamily: 'Inter', fontSize: '14', fills: [{ fillColor: color, fillOpacity: 1 }] },
        {
          ...box(0, y, 60, 20),
          parentId: 'w',
          frameId: 'w',
          appliedTokens: { fill: 'color.text' },
        },
      );
    const w = frame('w', { ...box(0, 0, 200, 140), shapes: ['a', 'b', 'c', 'now', 'old'] });
    const objects = page(w, [
      rect('a', 0, '#000000', 1),
      rect('b', 50, '#ff0000', 1),
      rect('c', 100, '#000000', 0.3),
      label('now', 60, '#111111'),
      label('old', 90, '#ff00ff'),
    ]);
    const r = await shapeToCode(
      objects['w']!,
      objects,
      { ...ctx, tokens },
      {
        format: 'html',
        styling: 'css',
      },
    );
    expect(r.css.match(/border: 2px solid var\(--color-line, #000000\)/g)).toHaveLength(1);
    expect(r.css).toContain('border: 2px solid #ff0000');
    expect(r.css).toContain('border: 2px solid rgba(0, 0, 0, 0.3)');
    expect(/\.now \{[^}]*\}/.exec(r.css)?.[0]).toContain('var(--color-text, #111111)');
    expect(/\.old \{[^}]*\}/.exec(r.css)?.[0]).toContain('color: #ff00ff');
  });

  it('two library colours of one name get distinct vars', async () => {
    const library: CodeLibrary = {
      colors: {
        c1: { name: 'Primary', color: '#ff0000', opacity: 1 },
        c2: { name: 'primary', color: '#00ff00', opacity: 1 },
      },
    };
    const fill = (id: string, x: number, ref: string, color: string) =>
      frame(id, {
        ...box(x, 0, 40, 40),
        parentId: 'w',
        frameId: 'w',
        fills: [{ fillColor: color as HexColor, fillOpacity: 1, fillColorRefId: ref }],
      });
    const w = frame('w', { ...box(0, 0, 100, 40), shapes: ['x', 'y'] });
    const objects = page(w, [fill('x', 0, 'c1', '#ff0000'), fill('y', 50, 'c2', '#00ff00')]);
    const r = await code(objects, 'w', { library });
    expect(r.designCss).toContain('--color-primary: #ff0000;');
    expect(r.designCss).toContain('--color-primary-2: #00ff00;');
    expect(r.css).toContain('var(--color-primary, #ff0000)');
    expect(r.css).toContain('var(--color-primary-2, #00ff00)');
  });
});

describe('typography class = the library typography, only on texts that match it', () => {
  const library: CodeLibrary = {
    typographies: {
      ty: {
        name: 'Caps',
        fontFamily: 'Inter',
        fontSize: '14',
        fontWeight: '400',
        lineHeight: '1.2',
        letterSpacing: '2',
        textTransform: 'uppercase',
      },
    },
  };
  const leaf = (over: Record<string, unknown>) => ({
    fontFamily: 'Inter',
    fontSize: '14',
    fontWeight: '400',
    lineHeight: '1.2',
    typographyRefId: 'ty',
    fills: [{ fillColor: '#000000', fillOpacity: 1 }],
    ...over,
  });
  const caps = leaf({ letterSpacing: '2', textTransform: 'uppercase' });
  const plain = leaf({ letterSpacing: '0', textTransform: 'none' });

  it.each([
    ['the matching text first', ['one', 'two']],
    ['the differing text first', ['two', 'one']],
  ])('%s', async (_, order) => {
    const one = text('one', 'One', caps, { parentId: 'w', frameId: 'w' });
    const two = text('two', 'Two', plain, { ...box(0, 30, 60, 20), parentId: 'w', frameId: 'w' });
    const w = frame('w', { ...box(0, 0, 200, 60), shapes: order });
    const r = await code(page(w, [one, two]), 'w', { library });
    expect(r.code).toMatch(/<p class="typo-caps [\w-]+">One<\/p>/);
    expect(r.code).toMatch(/<p class="[\w-]+">Two<\/p>/);
    const cls = /\.typo-caps \{[^}]*\}/.exec(r.designCss)?.[0] ?? '';
    expect(cls).toContain('letter-spacing: 2px');
    expect(cls).toContain('text-transform: uppercase');
    const twoRule = /\.two \{[^}]*\}/.exec(r.css)?.[0] ?? '';
    expect(twoRule).toContain('font-size: 14px');
    expect(twoRule).not.toContain('uppercase');
  });

  it('a typography token: the class from its resolved value, a stale text keeps its own', async () => {
    const tok = { appliedTokens: { typography: 'type.body' }, parentId: 'w', frameId: 'w' };
    const now = text(
      'now',
      'Now',
      { fontFamily: 'Inter', fontSize: '16', fontWeight: '400', lineHeight: '1.5' },
      tok,
    );
    const old = text(
      'old',
      'Old',
      { fontFamily: 'Inter', fontSize: '14', fontWeight: '700', lineHeight: '1.2' },
      { ...tok, ...box(0, 30, 60, 20) },
    );
    const w = frame('w', { ...box(0, 0, 200, 60), shapes: ['old', 'now'] });
    const tokens = {
      'type.body': {
        type: 'typography',
        resolved: { fontFamily: ['Inter'], fontSize: 16, fontWeight: '400', lineHeight: 1.5 },
      },
    };
    const r = await code(page(w, [now, old]), 'w', { library: { tokens } });
    expect(r.code).toMatch(/<p class="typo-type-body now">Now<\/p>/);
    expect(r.code).toMatch(/<p class="old">Old<\/p>/);
    expect(/\.old \{[^}]*\}/.exec(r.css)?.[0]).toContain('font-weight: 700');
    expect(r.designCss).toMatch(/\.typo-type-body \{[^}]*font-size: 16px/);
  });
});

describe('a text is written once, as one paragraph', () => {
  const plain = { fontFamily: 'Inter', fontSize: '14', fontWeight: '400', textAlign: 'left' };
  const child = { parentId: 'w', frameId: 'w' };
  const two = (over = {}) => {
    const w = frame('w', { ...box(0, 0, 200, 60), shapes: ['one', 'two'] });
    const one = text('one', 'One', plain, { ...child, ...over });
    return page(w, [one, text('two', 'Two', plain, { ...child, ...box(0, 30, 80, 20), ...over })]);
  };

  it('no box around it with utilities; with classes a style two texts share stays one rule', async () => {
    const tw = await code(two(), 'w', { styling: 'tailwind' });
    expect(tw.code).toMatch(/<div class="[^"]*">\s*<p class="[^"]*">One<\/p>\s*<p/);
    const css = await code(two(), 'w');
    expect(css.code).toMatch(/<div class="one"><p class="one-text">One<\/p><\/div>/);
    expect(css.code).toMatch(/<div class="two"><p class="one-text">Two<\/p><\/div>/);
  });

  it('spans keep their paragraph: in a box centred by flex each would be an item', async () => {
    const rich = text('t', 'x', plain);
    const para = (
      rich as unknown as { content: { children: { children: { children: object[] }[] }[] } }
    ).content.children[0]!.children[0]!;
    para.children = [
      { text: 'a ', ...plain },
      { text: 'b', ...plain, fontWeight: '700' },
    ];
    const r = await code(page(rich), 't', { styling: 'tailwind' });
    expect(r.code).toMatch(/<div[^>]*>\s*<p[^>]*>\s*a\s+<span class="font-bold">b<\/span>/);
  });

  it('the normal weight goes, the alignment stays (a host page may centre)', async () => {
    const r = await code(page(text('t', 'T', plain)), 't');
    expect(r.css).not.toContain('font-weight');
    expect(r.css).toContain('text-align: left');
  });

  it('the measured size goes only from an auto-width text its corner places', async () => {
    const auto = { growType: 'auto-width' };
    expect((await code(two(auto), 'w')).css).not.toMatch(/\.one \{[^}]*width: 60px/);
    expect((await code(two(), 'w')).css).toMatch(/\.one \{[^}]*width: 60px/);
    const objects = two(auto);
    Object.assign(objects['w']!, { layout: 'flex', layoutFlexDir: 'row' });
    expect((await code(objects, 'w')).css).toMatch(/\.one \{[^}]*width: 60px/);
  });
});

describe('repeated icons named without letters', () => {
  it('pascal falls back to Icon', () => {
    expect(pascal('✕')).toBe('Icon');
    expect(pascal('→ next')).toBe('Next');
    expect(pascal('🔍')).toBe('Icon');
    expect(pascal('arrow-left')).toBe('ArrowLeft');
  });

  it('jsx: one component per icon, unique names', async () => {
    const icon = (id: string, x: number, name: string, k: number): Shape[] => {
      const path = {
        id: `${id}-p` as Uuid,
        name: 'Vector',
        type: 'path',
        ...box(x + 2, 2, 12, 12),
        parentId: id as Uuid,
        frameId: id as Uuid,
        fills: [{ fillColor: '#111111', fillOpacity: 1 }],
        content: [
          { command: 'move-to', params: { x: x + 2 + k, y: 2 } },
          { command: 'line-to', params: { x: x + 14, y: 2 } },
          { command: 'line-to', params: { x: x + 14, y: 14 } },
          { command: 'line-to', params: { x: x + 11.5, y: 11.25 } },
          { command: 'line-to', params: { x: x + 8, y: 9 } },
          { command: 'line-to', params: { x: x + 4.5, y: 11.25 } },
          { command: 'line-to', params: { x: x + 3.25, y: 12.75 } },
          { command: 'line-to', params: { x: x + 2, y: 14 - k } },
          { command: 'close-path', params: {} },
        ],
      } as unknown as Shape;
      const g = frame(id, {
        ...box(x, 0, 16, 16),
        name,
        shapes: [path.id],
        layoutItemHSizing: 'fix',
        layoutItemVSizing: 'fix',
        parentId: 'row',
        frameId: 'row',
      });
      return [g, path];
    };
    const row = frame('row', {
      ...box(0, 0, 100, 16),
      layout: 'flex',
      layoutFlexDir: 'row',
      shapes: ['d', 'c', 'b', 'a'],
    });
    const objects = page(row, [
      ...icon('a', 0, '✕', 0),
      ...icon('b', 20, '✕', 0),
      ...icon('c', 40, '→', 4),
      ...icon('d', 60, '→', 4),
    ]);
    const r = await code(objects, 'row', { format: 'jsx' });
    expect(r.code).toMatch(/function Icon\(\{ className = "", \.\.\.props \}\)/);
    expect(r.code).toMatch(/function Icon2\(\{ className = "", \.\.\.props \}\)/);
    expect(r.code.match(/<Icon className/g)).toHaveLength(2);
    expect(r.code.match(/<Icon2 className/g)).toHaveLength(2);
  });
});

describe('box model', () => {
  it('the css output starts with the reset the code assumes (border-box, no <p> margin)', async () => {
    const red = frame('b', { fills: [{ fillColor: '#ff0000', fillOpacity: 1 }] });
    const r = await code(page(red), 'b');
    expect(
      r.css.startsWith(
        '*,\n*::before,\n*::after {\n  box-sizing: border-box;\n}\np {\n  margin: 0;\n}',
      ),
    ).toBe(true);
    const tw = await code(page(red), 'b', { styling: 'tailwind' });
    expect(tw.css).toBe('');
  });
});

describe('class names never collide', () => {
  it("a suffixed name is not another layer's slug", async () => {
    // three "Rectangle"s (rectangle, rectangle-2, rectangle-3) and a layer
    // named "Rectangle 2": four distinct rules, four distinct classes
    const r = (id: string, name: string, x: number, color: string) =>
      frame(id, {
        ...box(x, 0, 10, 10),
        name,
        parentId: 'w',
        frameId: 'w',
        fills: [{ fillColor: color as HexColor, fillOpacity: 1 }],
      });
    const w = frame('w', { ...box(0, 0, 100, 10), shapes: ['n', 'a', 'b', 'c'] });
    const objects = page(w, [
      r('n', 'Rectangle 2', 0, '#000001'),
      r('a', 'Rectangle', 20, '#000002'),
      r('b', 'Rectangle', 40, '#000003'),
      r('c', 'Rectangle', 60, '#000004'),
    ]);
    const out = await code(objects, 'w');
    const classes = Object.values(out.classByShapeId);
    expect(new Set(classes).size).toBe(classes.length);
    for (const c of classes) expect(out.css.match(new RegExp(`\\.${c} \\{`, 'g'))).toHaveLength(1);
    expect(out.classByShapeId['n']).toBe('rectangle-2');
  });

  it('a layer named like a design-system class does not restyle its texts', async () => {
    const library: CodeLibrary = {
      typographies: {
        ty: {
          name: 'Body',
          fontFamily: 'Inter',
          fontSize: '14',
          fontWeight: '400',
          lineHeight: '1.2',
        },
      },
    };
    const t = text(
      't',
      'Hi',
      {
        fontFamily: 'Inter',
        fontSize: '14',
        fontWeight: '400',
        lineHeight: '1.2',
        typographyRefId: 'ty',
      },
      { parentId: 'w', frameId: 'w' },
    );
    const boxed = frame('x', {
      ...box(0, 30, 10, 10),
      name: 'Typo Body',
      parentId: 'w',
      frameId: 'w',
      fills: [{ fillColor: '#ff0000', fillOpacity: 1 }],
    });
    const w = frame('w', { ...box(0, 0, 100, 60), shapes: ['t', 'x'] });
    const out = await code(page(w, [t, boxed]), 'w', { library });
    expect(out.classByShapeId['x']).not.toBe('typo-body');
    expect(out.css).not.toMatch(/\.typo-body \{/);
  });
});

describe('outline sizes', () => {
  const icon = (id: string, x: number): Shape[] => {
    const path = {
      id: `${id}-p` as Uuid,
      name: 'Vector',
      type: 'path',
      ...box(x + 2, 2, 12, 12),
      parentId: id as Uuid,
      frameId: id as Uuid,
      fills: [{ fillColor: '#111111', fillOpacity: 1 }],
      content: [
        { command: 'move-to', params: { x: x + 2, y: 2 } },
        { command: 'line-to', params: { x: x + 14, y: 2 } },
        { command: 'line-to', params: { x: x + 14, y: 14 } },
        { command: 'line-to', params: { x: x + 11.5, y: 11.25 } },
        { command: 'line-to', params: { x: x + 8, y: 9 } },
        { command: 'line-to', params: { x: x + 4.5, y: 11.25 } },
        { command: 'line-to', params: { x: x + 3.25, y: 12.75 } },
        { command: 'line-to', params: { x: x + 2.5, y: 13.5 } },
        { command: 'line-to', params: { x: x + 2, y: 14 } },
        { command: 'close-path', params: {} },
      ],
    } as unknown as Shape;
    const g = frame(id, {
      ...box(x, 0, 16, 16),
      name: 'Star',
      shapes: [path.id],
      parentId: 'icons',
      frameId: 'icons',
    });
    return [g, path];
  };

  it('icon definitions count in the layers that use them, not in what every part repeats', async () => {
    const icons = frame('icons', {
      ...box(0, 0, 100, 16),
      parentId: 'w',
      frameId: 'w',
      layout: 'flex',
      layoutFlexDir: 'row',
      shapes: ['i2', 'i1'],
    });
    const plain = frame('plain', {
      ...box(0, 20, 100, 16),
      parentId: 'w',
      frameId: 'w',
      fills: [{ fillColor: '#eeeeee', fillOpacity: 1 }],
    });
    const w = frame('w', { ...box(0, 0, 100, 40), shapes: ['icons', 'plain'] });
    const r = await code(page(w, [icons, plain, ...icon('i1', 0), ...icon('i2', 20)]), 'w');
    expect(r.iconDefs).toBe(1);
    const symbol = /<symbol[\s\S]*?<\/symbol>/.exec(r.code)![0].length;
    expect(r.sizeByShapeId['icons']!).toBeGreaterThan(symbol);
    // each size is close to that layer's own export (its own build)
    const objects = page(w, [icons, plain, ...icon('i1', 0), ...icon('i2', 20)]);
    // i1 draws the icon once: its own export has it in place, not as a symbol
    for (const id of ['icons', 'plain', 'i1']) {
      const own = await code(objects, id);
      const real = own.code.length + own.css.length + own.designCss.length;
      const est = r.sizeByShapeId[id]!;
      expect(real / est, id).toBeGreaterThan(0.75);
      expect(real / est, id).toBeLessThan(1.25);
    }
    expect(r.sizeByShapeId['plain']!).toBeLessThan(r.sizeByShapeId['icons']! - symbol);
  });
});

describe('JSX icon names', () => {
  it('an icon never takes a component or React name', async () => {
    const path = (id: string, x: number, k = 0) =>
      ({
        id: `${id}-p` as Uuid,
        name: 'Vector',
        type: 'path',
        ...box(x + 2, 2, 12, 12),
        parentId: id as Uuid,
        frameId: id as Uuid,
        fills: [{ fillColor: '#111111', fillOpacity: 1 }],
        content: [
          { command: 'move-to', params: { x: x + 2 + k, y: 2 } },
          { command: 'line-to', params: { x: x + 14, y: 2 } },
          { command: 'line-to', params: { x: x + 14, y: 14 } },
          { command: 'line-to', params: { x: x + 11.5, y: 11.25 } },
          { command: 'line-to', params: { x: x + 8, y: 9 } },
          { command: 'line-to', params: { x: x + 4.5, y: 11.25 } },
          { command: 'line-to', params: { x: x + 3.25, y: 12.75 } },
          { command: 'line-to', params: { x: x + 2.5, y: 13.5 } },
          { command: 'line-to', params: { x: x + 2, y: 14 } },
          { command: 'close-path', params: {} },
        ],
      }) as unknown as Shape;
    const ic = (id: string, x: number, name: string, parent: string, k = 0): Shape[] => [
      frame(id, {
        ...box(x, 0, 16, 16),
        name,
        shapes: [`${id}-p`],
        parentId: parent,
        frameId: parent,
      }),
      path(id, x, k),
    ];
    const copy = frame('copy', {
      ...box(0, 0, 100, 16),
      name: 'Sidebar',
      componentId: 'comp',
      componentFile: 'lib',
      componentRoot: true,
      shapeRef: 'main',
      parentId: 'w',
      frameId: 'w',
      layout: 'flex',
      layoutFlexDir: 'row',
      shapes: ['r2', 'r1', 's2', 's1'],
    });
    const w = frame('w', { ...box(0, 0, 100, 16), shapes: ['copy'] });
    const objects = page(w, [
      copy,
      ...ic('s1', 0, 'Sidebar', 'copy'),
      ...ic('s2', 20, 'Sidebar', 'copy'),
      ...ic('r1', 40, 'React', 'copy', 3),
      ...ic('r2', 60, 'React', 'copy', 3),
    ]);
    const r = await code(objects, 'w', {
      format: 'jsx',
      library: { components: { comp: { name: 'Sidebar', mainInstanceId: 'main' } } },
    });
    expect(r.code).toMatch(/function SidebarIcon\(\{ className = "", \.\.\.props \}\)/);
    expect(r.code).not.toMatch(/function Sidebar\(/);
    expect(r.code).toMatch(/function ReactIcon\(\{ className = "", \.\.\.props \}\)/);
  });
});

describe('token names with characters a CSS name cannot hold', () => {
  it('`$` is escaped where the var is written and read', async () => {
    const card = frame('card', {
      ...box(0, 0, 100, 40),
      r1: 6,
      r2: 6,
      r3: 6,
      r4: 6,
      fills: [{ fillColor: '#eeeeee', fillOpacity: 1 }],
      appliedTokens: { r1: 'radius$sm', r2: 'radius$sm', r3: 'radius$sm', r4: 'radius$sm' },
    });
    const r = await code(page(card), 'card', {
      library: { tokens: { radius$sm: { type: 'border-radius', resolved: 6 } } },
    });
    expect(r.css).toContain('border-radius: var(--radius\\$sm, 6px)');
    expect(r.designCss).toContain('--radius\\$sm: 6px;');
  });

  it('Tailwind: colour and radius tokens are theme utilities, defined in @theme', async () => {
    const card = frame('card', {
      ...box(0, 0, 100, 40),
      r1: 12,
      r2: 12,
      r3: 12,
      r4: 12,
      fills: [{ fillColor: '#4f46e5', fillOpacity: 1 }],
      appliedTokens: {
        fill: 'color.accent',
        r1: 'radius.card',
        r2: 'radius.card',
        r3: 'radius.card',
        r4: 'radius.card',
        p1: 'space.md',
      },
      layout: 'flex',
      layoutPadding: { p1: 16, p2: 0, p3: 0, p4: 0 },
    });
    const library = {
      tokens: {
        'color.accent': { type: 'color', resolved: '#4F46E5' },
        'radius.card': { type: 'border-radius', resolved: 12 },
        'space.md': { type: 'spacing', resolved: 16 },
      },
    };
    const objects = page(card);
    const withMap = { ...ctx, tokens: new Map([['color.accent', '#4f46e5']]) };
    const r = await shapeToCode(card, objects, withMap, {
      format: 'html',
      styling: 'tailwind',
      library,
    });
    expect(r.code).toMatch(/\bbg-accent\b/);
    expect(r.code).toMatch(/\brounded-card\b/);
    expect(r.code).not.toContain('var(--color-accent');
    // a spacing token has no theme utility here: the var stays
    expect(r.code).toContain('var(--space-md');
    expect(r.designCss).toMatch(/@theme \{[^}]*--color-accent: #4f46e5;[^}]*--radius-card: 12px;/);
    expect(r.designCss).toMatch(/:root \{[^}]*--space-md: 16px;/);
    // a name Tailwind reads as another utility (`rounded-s`: the start
    // corners) keeps the var
    const small = {
      ...card,
      appliedTokens: { r1: 'radius.s', r2: 'radius.s', r3: 'radius.s', r4: 'radius.s' },
    } as Shape;
    const s = await shapeToCode(small, page(small), withMap, {
      format: 'html',
      styling: 'tailwind',
      library: { tokens: { 'radius.s': { type: 'border-radius', resolved: 12 } } },
    });
    expect(s.code).not.toMatch(/\brounded-s\b/);
    expect(s.code).toContain('var(--radius-s');
    expect(s.designCss).not.toContain('@theme');
    // nor a colour named like Tailwind's own (`bg-transparent`)
    const clear = {
      ...card,
      appliedTokens: { fill: 'color.transparent' },
    } as Shape;
    const t = await shapeToCode(
      clear,
      page(clear),
      { ...ctx, tokens: new Map([['color.transparent', '#4f46e5']]) },
      {
        format: 'html',
        styling: 'tailwind',
        library: { tokens: { 'color.transparent': { type: 'color', resolved: '#4F46E5' } } },
      },
    );
    expect(t.code).not.toMatch(/\bbg-transparent\b/);
    expect(t.code).toContain('var(--color-transparent');
    // without the design system loaded (the viewer's export) the vars stay
    const plain = await shapeToCode(card, objects, withMap, {
      format: 'html',
      styling: 'tailwind',
    });
    expect(plain.code).toContain('var(--color-accent');
    // css keeps the vars
    const css = await shapeToCode(card, objects, withMap, {
      format: 'html',
      styling: 'css',
      library,
    });
    expect(css.css).toContain('var(--color-accent');
    expect(css.designCss).not.toContain('@theme');
  });

  it.each(['space_md', 'space$md'])(
    'Tailwind: the design block keeps the value of `%s` (escaped in the class)',
    async (token) => {
      const card = frame('card', {
        ...box(0, 0, 100, 40),
        layout: 'flex',
        layoutFlexDir: 'column',
        layoutPadding: { p1: 16, p2: 16, p3: 16, p4: 16 },
        fills: [{ fillColor: '#eeeeee', fillOpacity: 1 }],
        appliedTokens: { p1: token, p2: token, p3: token, p4: token },
      });
      const r = await code(page(card), 'card', {
        styling: 'tailwind',
        library: { tokens: { [token]: { type: 'spacing', resolved: 16 } } },
      });
      expect(r.code).toContain(`var(--space\\${token[5]}md`);
      const ident = token.replace('$', '\\$');
      expect(r.designCss).toContain(`--${ident}: 16px;`);
      expect(r.designCss).not.toContain('holds no value');
      expect(r.designCss.match(/--space/g)).toHaveLength(1);
      // the size model reads the same block
      expect(r.sizeByShapeId['card']).toBeGreaterThan(r.designCss.length);
    },
  );
});
