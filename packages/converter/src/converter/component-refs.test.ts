import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import type { Shape, Uuid } from '../penpot.types';
import { applyExportPasses, type CodeLibrary } from './code-export';
import { expandComponentRefs, referenceComponents } from './component-refs';
import { camel, pascal } from './utils/case';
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
    // Penpot keeps a layer a copy hides, `hidden` (drawn `display: none`)
    {
      add(
        shape(`badge-${i}`, {
          name: 'Badge',
          ...(sp.hideBadge ? { hidden: true } : {}),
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

/** Element by element: tag, attributes, declarations (as a map), text; hidden ones draw nothing. */
function drawing(html: string): string[] {
  const out: string[] = [];
  const hidden = (e: { attrs: Map<string, string> }) =>
    /display:\s*none/.test(e.attrs.get('style') ?? '');
  for (const e of elements(parseFragment(html)!)) {
    let skip = false;
    for (let p: typeof e | null = e; p; p = p.parent) if (hidden(p)) skip = true;
    if (skip) continue;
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
    // every prop has a default; a slot's is its drawing (a use passing null empties it)
    expect(jsx.code).toMatch(/badgeStyle = \{\},\s*icon = <Icon \/>,?\s*\}\)/);
    expect(jsx.code).toMatch(/\n\s*\{icon\}\n/);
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
    // the default variant (the one used most; the first on a tie) is explicit
    expect(jsx.code).toMatch(/function Card\(\{ state = "Default", \.\.\.props \}\) \{/);
    expect(jsx.code).toMatch(/if \(state === "Hover"\) return <CardHover \{\.\.\.props\} \/>;/);
    expect(jsx.code).toMatch(/return <CardDefault \{\.\.\.props\} \/>;\n\}/);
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

// ---------------------------------------------------------------------------
// JSX that compiles and draws what each copy draws
// ---------------------------------------------------------------------------

// esbuild as tsx (a dev dependency) ships it: no dependency of its own
const esbuild = createRequire(createRequire(import.meta.url).resolve('tsx'))('esbuild') as {
  transformSync(code: string, options: Record<string, string>): { code: string };
};

interface VNode {
  tag: string;
  props: Record<string, unknown>;
  children: (VNode | string)[];
}

/**
 * The reference JSX compiled with esbuild (a syntax error throws) and run
 * with a tiny JSX runtime: the drawn tree, function components called.
 */
function renderJsx(code: string): (VNode | string)[] {
  const cut = code.lastIndexOf('\n}\n');
  const fns = cut < 0 ? '' : code.slice(0, cut + 2);
  const body = cut < 0 ? code : code.slice(cut + 2);
  const src = `${fns}\nreturn (<>${body}</>);`;
  const js = esbuild.transformSync(`function __page() {\n${src}\n}`, {
    loader: 'jsx',
    jsx: 'transform',
    jsxFactory: 'h',
    jsxFragment: 'F',
  }).code;
  const F = 'fragment';
  const flat = (xs: unknown[]): (VNode | string)[] =>
    xs.flatMap((x) =>
      Array.isArray(x)
        ? flat(x)
        : x === null || x === undefined || x === false || x === true
          ? []
          : x && typeof x === 'object' && (x as VNode).tag === F
            ? (x as VNode).children
            : [typeof x === 'object' ? (x as VNode) : String(x)],
    );
  const h = (type: unknown, props: Record<string, unknown> | null, ...kids: unknown[]): unknown => {
    if (typeof type === 'function')
      return (type as (p: unknown) => unknown)({ ...props, children: kids });
    return { tag: type as string, props: props ?? {}, children: flat(kids) };
  };
  const page = new Function('h', 'F', `${js}\nreturn __page();`)(h, F) as VNode;
  return page.children;
}

const textOf = (n: VNode | string): string =>
  typeof n === 'string' ? n : n.children.map(textOf).join('');

describe('component references: JSX names', () => {
  const library = (props: Record<string, { name: string; value: string }[]>): CodeLibrary => ({
    components: Object.fromEntries(
      Object.entries(props).map(([id, variantProperties]) => [
        id,
        { name: 'Card', variantProperties },
      ]),
    ),
  });

  it('a text named like a variant property is another prop: the variant and the text both reach the copy', async () => {
    const { objects, list } = cards([...SPECS, ...SPECS]);
    for (let i = 0; i < 12; i++) {
      (objects[`title-${i}`] as { name: string }).name = 'State';
      if (i >= 6) (objects[`card${i}`] as { componentId: string }).componentId = 'c-card-idle';
    }
    const lib = library({
      'c-card': [{ name: 'State', value: 'Active' }],
      'c-card-idle': [{ name: 'State', value: 'Idle' }],
    });
    const jsx = await shapeToCode(list, objects, ctx, {
      format: 'jsx',
      styling: 'css',
      library: lib,
      components: 'reference',
    });
    expect(jsx.code).toMatch(/function Card\(\{ state = "Active", \.\.\.props \}\)/);
    // the text is qualified by its parent layer, never `state`
    expect(jsx.code).toMatch(/function CardIdle\(\{[^)]*\bcardState = "Revenue"/);
    expect(jsx.code).not.toMatch(/\bstate = "Revenue"/);
    expect(jsx.code).toMatch(/<Card state="Idle" cardState="Visits"/);
    // drawn: the Idle copies keep their own texts
    const drawn = renderJsx(jsx.code);
    const listEl = drawn.find((n): n is VNode => typeof n !== 'string')!;
    const cardsDrawn = listEl.children.filter((n): n is VNode => typeof n !== 'string');
    expect(cardsDrawn).toHaveLength(12);
    expect(cardsDrawn.map((c) => textOf(c).split(/Details/)[0])).toEqual(
      [...SPECS, ...SPECS].map((sp) => `${sp.title}${sp.value}`),
    );
  });

  it('JS reserved words never become a binding: layer and variant property names take a suffix', async () => {
    const { objects, list } = cards([...SPECS, ...SPECS]);
    const words = ['New', 'Default', 'Delete', 'Class', 'Switch', 'Case', 'Return', 'This'];
    for (let i = 0; i < 12; i++) {
      (objects[`title-${i}`] as { name: string }).name = 'New';
      (objects[`value-${i}`] as { name: string }).name = 'Default';
      if (i >= 6) (objects[`card${i}`] as { componentId: string }).componentId = 'c-card-b';
    }
    const lib = library({
      'c-card': [
        { name: 'Class', value: 'A' },
        { name: 'Switch', value: 'On' },
      ],
      'c-card-b': [
        { name: 'Class', value: 'B' },
        { name: 'Switch', value: 'Off' },
      ],
    });
    const jsx = await shapeToCode(list, objects, ctx, {
      format: 'jsx',
      styling: 'css',
      library: lib,
      components: 'reference',
    });
    expect(jsx.code).toMatch(/newText = "Revenue"/);
    expect(jsx.code).toMatch(/defaultText = "\$12,400"/);
    expect(jsx.code).toMatch(
      /function Card\(\{ classValue = "A", switchValue = "On", \.\.\.props \}\)/,
    );
    expect(jsx.code).toMatch(/<Card classValue="B" switchValue="Off"/);
    // no parameter is a reserved word
    const params = [...jsx.code.matchAll(/function \w+\(\{([^)]*)\}\)/g)].flatMap((m) =>
      m[1]!.split(',').map((p) => p.trim().split(/\s*=|\s/)[0]!),
    );
    expect(params.length).toBeGreaterThan(5);
    for (const w of words) expect(params).not.toContain(w.toLowerCase());
    // compiles, and each copy draws its texts
    const listEl = renderJsx(jsx.code).find((n): n is VNode => typeof n !== 'string')!;
    expect(listEl.children.filter((n) => typeof n !== 'string')).toHaveLength(12);
    expect(textOf(listEl)).toContain('Visits3,671');
  });

  it('a layer a copy hides (Penpot `hidden`) is a boolean, also for a nested copy', async () => {
    const specs: CardSpec[] = SPECS.map((sp, i) => (i === 1 ? { ...sp, hideBadge: true } : sp));
    const { objects, list } = cards(specs);
    // a hidden nested copy: the icon of the fourth card
    (objects['icon-3'] as { hidden?: boolean }).hidden = true;
    const out = await shapeToCode(list, objects, ctx, {
      format: 'jsx',
      styling: 'css',
      components: 'reference',
    });
    expect(out.componentDefs.find((d) => d.name === 'Card')!.props).toEqual(
      expect.arrayContaining(['showBadge', 'showIcon']),
    );
    expect(out.code).toMatch(/showBadge=\{false\}/);
    expect(out.code).toMatch(/\{showIcon && icon\}/);
    expect(out.code).not.toMatch(/display: ?"?none/);
    const html = await shapeToCode(list, objects, ctx, {
      format: 'html',
      styling: 'css',
      components: 'reference',
    });
    expect(html.code).toMatch(/data-p-show-icon="false"/);
    expect(html.code.match(/data-p-show-badge="false"/g)).toHaveLength(2);
  });

  it('marks name their prop as the use does (kebab case), slot fillings too', async () => {
    const { reference } = await trees();
    expect(reference).toContain('data-style-prop="badge-style"');
    expect(reference).toContain('data-show="show-badge"');
    expect(reference).toContain('data-p-badge-style=');
    expect(reference).toMatch(/<template data-p="icon">/);
  });

  it('a repeated layer name is qualified by the layers above it before it is numbered', async () => {
    const { objects, list } = cards(SPECS);
    // the value text also named "title", in another parent ("Stats")
    for (let i = 0; i < SPECS.length; i++) {
      (objects[`value-${i}`] as { name: string }).name = 'title';
    }
    const out = await shapeToCode(list, objects, ctx, {
      format: 'jsx',
      styling: 'css',
      components: 'reference',
    });
    const props = out.componentDefs.find((d) => d.name === 'Card')!.props;
    expect(props.slice(0, 2)).toEqual(['title', 'cardTitle']);
    expect(props.join(',')).not.toMatch(/\d/);
  });

  it('names keep accented letters as their base letter', () => {
    expect(pascal('Botón')).toBe('Boton');
    expect(pascal('Título')).toBe('Titulo');
    expect(pascal('Ñandú')).toBe('Nandu');
    expect(camel('Título principal')).toBe('tituloPrincipal');
    expect(pascal('✕')).toBe('Icon');
  });

  it('the JSX of every reference fixture compiles (esbuild)', async () => {
    const { objects, list } = cards(SPECS);
    for (const styling of ['css', 'tailwind'] as const) {
      const out = await shapeToCode(list, objects, ctx, {
        format: 'jsx',
        styling,
        components: 'reference',
      });
      expect(() => renderJsx(out.code)).not.toThrow();
    }
  });
});
