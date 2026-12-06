import { describe, expect, it } from 'vitest';
import type { HexColor, Shape, Uuid } from '../penpot.types';
import { shapeToCode, type CodeLibrary } from './shape-code';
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
    const pRule = /\.t-text \{[^}]*\}/.exec(r.css)?.[0] ?? '';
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
    expect(r.code).toMatch(/function Star\(props\)/);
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
