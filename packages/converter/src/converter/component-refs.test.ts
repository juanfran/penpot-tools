import { describe, expect, it } from 'vitest';
import type { Shape, Uuid } from '../penpot.types';
import { applyExportPasses, type CodeLibrary } from './code-export';
import { expandComponentRefs, referenceComponents } from './component-refs';
import { convertShape } from './index';
import { shapeToCode } from './shape-code';
import type { ConverterContext } from './types';
import { elements, parseFragment, parseStyle, serializeNodes } from './utils/html-tree';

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

const shape = (id: string, over: Record<string, unknown>): Shape =>
  ({
    id: id as Uuid,
    name: id,
    type: 'frame',
    ...box(0, 0, 100, 100),
    shapes: [],
    fills: [],
    ...over,
  }) as unknown as Shape;

const leaf = {
  fontSize: '14',
  fontFamily: 'Inter',
  fontWeight: '400',
  fillColor: '#111111',
  fillOpacity: 1,
};
const text = (id: string, parent: string, label: string, over = {}): Shape =>
  shape(id, {
    type: 'text',
    name: id.split('-')[0],
    ...box(0, 0, 120, 20),
    parentId: parent,
    frameId: parent,
    growType: 'fixed',
    layoutItemHSizing: 'fix',
    layoutItemVSizing: 'fix',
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
  });

const flex = (dir: string) => ({
  layout: 'flex',
  layoutFlexDir: dir,
  layoutGap: { rowGap: 8, columnGap: 8 },
  layoutPadding: { p1: 12, p2: 12, p3: 12, p4: 12 },
  layoutAlignItems: 'start',
  layoutJustifyContent: 'start',
});

/**
 * A list of Card copies (component `c-card`): a title, a value, a badge and
 * an icon (a nested copy of `c-icon`). Overrides: `title` / `value` texts,
 * a hidden badge, a badge fill, a swapped icon (`c-star`).
 */
interface CardSpec {
  title: string;
  value: string;
  hideBadge?: boolean;
  badge?: string;
  star?: boolean;
}

function cards(specs: CardSpec[]) {
  const objects: Record<string, Shape> = {};
  const add = (s: Shape) => (objects[s.id] = s);
  const list = add(
    shape('list', {
      name: 'List',
      ...box(0, 0, 400, 200 * specs.length),
      parentId: 'root',
      frameId: 'root',
      ...flex('column'),
      fills: [{ fillColor: '#f4f4f5', fillOpacity: 1 }],
    }),
  );
  add(shape('root', { parentId: 'root', frameId: 'root', shapes: ['list'] }));
  specs.forEach((sp, i) => {
    const c = `card${i}`;
    const kids: string[] = [];
    const t = add(text(`title-${i}`, c, sp.title));
    const v = add(text(`value-${i}`, c, sp.value, { name: 'value' }));
    kids.push(t.id, v.id);
    if (!sp.hideBadge) {
      add(
        shape(`badge-${i}`, {
          name: 'Badge',
          ...box(0, 0, 40, 12),
          parentId: c,
          frameId: c,
          layoutItemHSizing: 'fix',
          layoutItemVSizing: 'fix',
          r1: 6,
          r2: 6,
          r3: 6,
          r4: 6,
          fills: [{ fillColor: sp.badge ?? '#22c55e', fillOpacity: 1 }],
        }),
      );
      kids.push(`badge-${i}`);
    }
    // the icon: a nested copy (three dots), or a swapped one (a star)
    const dots = sp.star ? ['star'] : ['dot-a', 'dot-b', 'dot-c'];
    dots.forEach((d, j) =>
      add(
        shape(`${d}-${i}`, {
          name: d,
          ...box(0, 0, 4, 4),
          parentId: `icon-${i}`,
          frameId: `icon-${i}`,
          layoutItemHSizing: 'fix',
          layoutItemVSizing: 'fix',
          fills: [
            {
              fillColor: sp.star ? '#eab308' : ['#3b82f6', '#6366f1', '#a855f7'][j]!,
              fillOpacity: 1,
            },
          ],
        }),
      ),
    );
    add(
      shape(`icon-${i}`, {
        name: 'Icon',
        ...box(0, 0, 32, 16),
        parentId: c,
        frameId: c,
        ...flex('row'),
        layoutPadding: { p1: 2, p2: 2, p3: 2, p4: 2 },
        layoutItemHSizing: 'fix',
        layoutItemVSizing: 'fix',
        componentId: sp.star ? 'c-star' : 'c-icon',
        shapes: dots.map((d) => `${d}-${i}`).reverse(),
      }),
    );
    kids.push(`icon-${i}`);
    // a footer every card has as it is
    const links = ['Details', 'Share', 'More'];
    links.forEach((l) =>
      add(text(`${l}-${i}`, `footer-${i}`, l, { name: l, ...box(0, 0, 60, 20) })),
    );
    add(
      shape(`footer-${i}`, {
        name: 'Footer',
        ...box(0, 0, 352, 28),
        parentId: c,
        frameId: c,
        ...flex('row'),
        layoutItemHSizing: 'fix',
        layoutItemVSizing: 'fix',
        fills: [{ fillColor: '#fafafa', fillOpacity: 1 }],
        shapes: links.map((l) => `${l}-${i}`).reverse(),
      }),
    );
    kids.push(`footer-${i}`);
    add(
      shape(c, {
        name: 'Card',
        ...box(0, 0, 376, 180),
        parentId: 'list',
        frameId: 'list',
        ...flex('column'),
        layoutItemHSizing: 'fix',
        layoutItemVSizing: 'fix',
        fills: [{ fillColor: '#ffffff', fillOpacity: 1 }],
        r1: 12,
        r2: 12,
        r3: 12,
        r4: 12,
        componentId: 'c-card',
        componentRoot: true,
        shapes: kids.reverse(), // Penpot stores flex children back to front
      }),
    );
  });
  (list as { shapes: string[] }).shapes = specs.map((_, i) => `card${i}`).reverse();
  return { objects, list };
}

const SPECS: CardSpec[] = [
  { title: 'Revenue', value: '$12,400' },
  { title: 'Visits', value: '3,671' },
  { title: 'Users', value: '256', hideBadge: true },
  { title: 'Orders', value: '1,024', badge: '#ef4444' },
  { title: 'Refunds', value: '12', star: true },
  { title: 'Revenue', value: '$9,100' },
];

/** The export tree (inline styles) of the list, inline and with references. */
async function trees(specs = SPECS) {
  const { objects, list } = cards(specs);
  const { html } = await convertShape(list, objects, { ...ctx, compact: true, format: false });
  const a = parseFragment(html)!;
  applyExportPasses(a, objects, { format: 'html' });
  const b = parseFragment(html)!;
  applyExportPasses(b, objects, { format: 'html' });
  const refs = referenceComponents(b, objects);
  return { objects, list, inline: serializeNodes(a), reference: serializeNodes(b), refs };
}

/** Element by element: tag, attributes, declarations (as a map), text. */
function drawing(html: string): string[] {
  const out: string[] = [];
  for (const e of elements(parseFragment(html)!)) {
    const attrs = [...e.attrs].filter(
      ([k]) => k !== 'style' && !/^data-(id|name|type|component|variant|main)$/.test(k),
    );
    const style = [...new Map(parseStyle(e.attrs.get('style')))].sort();
    const txt = e.children.map((c) => (c.type === 'text' ? c.raw : '')).join('');
    out.push(JSON.stringify([e.name, attrs.sort(), style, txt]));
  }
  return out;
}

describe('component references', () => {
  it('defines a repeated component once; every copy is a reference that expands to its own drawing', async () => {
    const { inline, reference, refs } = await trees();
    // the nested icon first (five copies; the sixth card has a star instead)
    expect(refs.defs.map((d) => [d.name, d.uses])).toEqual([
      ['Icon', 5],
      ['Card', 6],
    ]);
    expect(reference.match(/<template data-define="Card">/g)).toHaveLength(1);
    expect(reference.match(/data-use="Card"/g)).toHaveLength(6);
    expect(drawing(expandComponentRefs(reference))).toEqual(drawing(inline));
  });

  it('what a copy overrides becomes a prop', async () => {
    const { reference, refs } = await trees();
    const props = refs.defs.find((d) => d.name === 'Card')!.props;
    // the texts, the hidden badge, the badge fill, the swapped icon
    expect(props).toEqual(['title', 'value', 'showBadge', 'badgeStyle', 'icon']);
    // a text's default is the value most copies have: no prop for those
    expect(reference).toMatch(/<p[^>]*data-text="title"[^>]*>Revenue</);
    expect(reference.match(/data-p-title="/g)).toHaveLength(4);
    expect(reference).toContain('data-p-show-badge="false"');
    // the colour most badges have is the definition's; only the red one is passed
    expect(reference.match(/data-p-badge-style=/g)).toHaveLength(1);
    expect(reference).toMatch(/data-p-badge-style="background-color: #ef4444;?"/);
    // the swapped copy fills the icon slot with its own layer
    expect(reference).toMatch(/<template data-p="icon"><div[^>]*data-id="icon-4"/);
    expect(reference).toMatch(/<div[^>]*data-use="Icon"[^>]*data-slot="icon"/);
  });

  it('copies too small or too different to be worth a definition stay inline', async () => {
    // two copies whose every text differs and whose badges differ: the props
    // would be as long as the copies
    const { refs } = await trees([
      { title: 'A', value: '1', badge: '#111111' },
      { title: 'B', value: '2', badge: '#222222', hideBadge: true, star: true },
    ]);
    expect(refs.defs).toEqual([]);
  });

  it('HTML: the code has the definition and the references; JSX: a function component', async () => {
    const { objects, list } = cards(SPECS);
    const html = await shapeToCode(list, objects, ctx, {
      format: 'html',
      styling: 'css',
      components: 'reference',
    });
    expect(html.code).toMatch(/<template data-define="Card">/);
    expect(html.code).toMatch(
      /<div data-use="Card" data-p-title="Visits" data-p-value="3,671"><\/div>/,
    );
    expect(html.code).toMatch(/<p class="[^"]+" data-text="title">Revenue<\/p>/);
    const card = html.componentDefs.find((d) => d.name === 'Card')!;
    expect(card).toMatchObject({ uses: 6, fromMain: false });
    // the summary says which copies are defined once, and how
    expect(html.components).toContainEqual(
      expect.objectContaining({ definedAs: 'Card', count: 6, props: card.props }),
    );

    const jsx = await shapeToCode(list, objects, ctx, {
      format: 'jsx',
      styling: 'css',
      components: 'reference',
    });
    expect(jsx.code).toMatch(/function Card\(\{\s*className = "",\s*title = "Revenue",/);
    expect(jsx.code).toMatch(/<p className="[^"]+">\{title\}<\/p>/);
    expect(jsx.code).toMatch(
      /\{showBadge && <div className="[^"]+" style=\{badgeStyle\}><\/div>\}/,
    );
    expect(jsx.code).toMatch(/\{icon \?\? <Icon \/>\}/);
    expect(jsx.code).toMatch(/<Card title="Visits" value="3,671" \/>/);
    expect(jsx.code).toMatch(/showBadge=\{false\}/);
    expect(jsx.code).toMatch(/badgeStyle=\{\{ backgroundColor: "#ef4444" \}\}/);
    expect(jsx.code).toMatch(/icon=\{\s*<div className="[^"]+">/);
    expect(jsx.code).not.toMatch(/data-(define|use|text|slot|show)/);

    // inline (the default) is unchanged
    const plain = await shapeToCode(list, objects, ctx, { format: 'html', styling: 'css' });
    expect(plain.code).not.toMatch(/data-define|data-use/);
    expect(plain.componentDefs).toEqual([]);
  });

  it('a part counts each definition it uses once', async () => {
    const { objects, list } = cards(SPECS);
    const out = await shapeToCode(list, objects, ctx, {
      format: 'html',
      styling: 'css',
      components: 'reference',
    });
    const whole = out.code.length + out.css.length + out.designCss.length;
    const est = out.sizeByShapeId['list']!;
    expect(whole / est).toBeGreaterThan(0.75);
    expect(whole / est).toBeLessThan(1.25);
    // a copy's own answer holds the definition (it is the card)
    const def = /<template data-define="Card">[\s\S]*?<\/template>/.exec(out.code)![0].length;
    expect(out.sizeByShapeId['card1']!).toBeGreaterThan(def);
  });

  it('variants of a set are one JSX component dispatching on its properties', async () => {
    const { objects, list } = cards([...SPECS, ...SPECS]);
    // cards 0–5 are variant "State=Default", 6–11 "State=Hover" (another component)
    for (let i = 6; i < 12; i++)
      (objects[`card${i}`] as { componentId: string }).componentId = 'c-card-hover';
    const library: CodeLibrary = {
      components: {
        'c-card': { name: 'Card', variantProperties: [{ name: 'State', value: 'Default' }] },
        'c-card-hover': { name: 'Card', variantProperties: [{ name: 'State', value: 'Hover' }] },
      },
    };
    const jsx = await shapeToCode(list, objects, ctx, {
      format: 'jsx',
      styling: 'css',
      library,
      components: 'reference',
    });
    expect(jsx.code).toMatch(/function CardDefault\(\{/);
    expect(jsx.code).toMatch(/function CardHover\(\{/);
    expect(jsx.code).toMatch(/function Card\(\{ state, \.\.\.props \}\) \{/);
    expect(jsx.code).toMatch(/if \(state === "Default"\) return <CardDefault \{\.\.\.props\} \/>;/);
    expect(jsx.code).toMatch(/<Card state="Hover"/);
    const html = await shapeToCode(list, objects, ctx, {
      format: 'html',
      styling: 'css',
      library,
      components: 'reference',
    });
    expect(html.code).toMatch(/<template data-define="Card" data-variant="State=Default">/);
    expect(html.code).toMatch(/<template data-define="Card" data-variant="State=Hover">/);
    expect(html.code).toMatch(/data-use="Card" data-variant="State=Hover"/);
  });
});
