/**
 * `topLevel` (the markup import): artboards side by side, a flowing document
 * as one page board, nothing collapsing to ~0 wide (`measure/tops.ts`).
 */
import { describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/converter/types';
import { buildShapesFromHtml } from './index';
import type { BuildContext, ExistingObject } from './types';

const PAGE_ID = '00000000-0000-0000-0000-000000000001' as Uuid;
type Built = Awaited<ReturnType<typeof buildShapesFromHtml>>;
type Rec = Record<string, unknown>;

const page = (html: string, extra: Partial<BuildContext> = {}) =>
  buildShapesFromHtml(html, {
    pageId: PAGE_ID,
    autoLoadFonts: false,
    topLevel: 'page',
    rootPosition: { x: 1000, y: 50 },
    ...extra,
  });
const named = (built: Built, n: string) => built.shapes.find((s) => s.name === n) as unknown as Rec;
const roots = (built: Built) =>
  built.rootIds.map((id) => built.shapes.find((s) => s.id === id)!.name);
const childrenOf = (built: Built, n: string) =>
  ((named(built, n)['shapes'] as string[]) ?? []).map(
    (id) => built.shapes.find((s) => s.id === id)!.name,
  );

const SET = `<div data-name="Set" data-variants="Chip" style="display:flex;gap:8px;padding:8px"><div style="width:30px;height:20px;background:#111"></div><div style="width:30px;height:20px;background:#222"></div></div>`;
const CARD = (n: number) =>
  `<div data-name="Card ${n}" style="background:#eeeeee;padding:16px"><p style="font-size:14px">Card ${n} text</p></div>`;
const GRID = `<section data-name="Grid" style="display:grid;grid-template-columns:repeat(3,1fr);gap:24px;padding:24px">${CARD(1)}${CARD(2)}${CARD(3)}</section>`;

describe("topLevel: 'page': artboards", () => {
  it('a component set, a sized screen and a lone text are boards side by side, 100px apart', async () => {
    const built = await page(
      `${SET}<div data-name="Screen" style="width:390px;height:200px;margin:0 auto;display:flex;background:#eee"></div><p data-name="Note" style="font-size:14px">A note</p>`,
    );
    expect(roots(built)).toEqual(['Set', 'Screen', 'Note']);
    expect(named(built, 'Set')).toMatchObject({ x: 1000, y: 50, width: 84 });
    expect(named(built, 'Set')['layoutItemHSizing']).toBe('auto');
    expect(named(built, 'Screen')).toMatchObject({ x: 1184, y: 50, width: 390 });
    expect(named(built, 'Note')).toMatchObject({ x: 1674, y: 50, growType: 'auto-width' });
    expect(built.warnings.join('\n')).not.toMatch(/page width|viewport|one document/);
  });

  it('an empty sized element is a board too; data-type and what is inside a board stay', async () => {
    const built = await page(
      `<div data-name="Screen" style="width:390px;height:844px;background:#fff"></div><div data-name="Bar" data-type="rect" style="width:90px;height:4px;background:#000"></div><div data-name="Box" style="width:90px;padding:8px"><div data-name="Dot" style="height:9px;background:#000"></div></div>`,
    );
    expect(['Screen', 'Bar', 'Box', 'Dot'].map((n) => named(built, n)['type'])).toEqual([
      'frame',
      'rect',
      'frame',
      'rect',
    ]);
    expect(named(built, 'Screen')).toMatchObject({
      width: 390,
      height: 844,
      fills: [{ fillColor: '#ffffff', fillOpacity: 1 }],
      shapes: [],
    });
  });

  it('content-box widening is warned once per import, with box-sizing:border-box as the fix', async () => {
    const built = await page(
      `<div data-name="Desktop" data-viewport="1440" style="width:1440px;padding:0 80px;height:100px"><div data-name="Card" style="width:200px;padding:10px;border:1px solid #000"></div></div>`,
    );
    expect(named(built, 'Desktop')['width']).toBe(1600);
    const lines = built.warnings.filter((w) => w.startsWith('content-box sizing'));
    expect(lines).toEqual([
      'content-box sizing: "Desktop" is 1600 wide for width:1440px, "Card" is 222 wide for width:200px: padding and border add to the declared width, as in a browser. Add box-sizing:border-box (or *{box-sizing:border-box}) to keep the widths you wrote',
    ]);
    const fixed = await page(
      `<div data-name="Desktop" data-viewport="1440" style="width:1440px;padding:0 80px;height:100px;box-sizing:border-box"></div>`,
    );
    expect(named(fixed, 'Desktop')['width']).toBe(1440);
    expect(fixed.warnings.join('\n')).not.toMatch(/content-box/);
  });

  it('a flex-grown item or a form control is not listed as content-box widened', async () => {
    const built = await page(
      `<div data-name="Row" style="display:flex;width:600px;gap:8px"><input data-name="Grow" style="flex:1;padding:4px"><div data-name="Fl" style="flex:1;width:100px;padding:10px;height:20px"></div><button>Go</button></div>`,
    );
    expect(built.warnings.join('\n')).not.toMatch(/content-box sizing/);
  });

  it('the row is packed with the width Penpot gives a hugging board (padding as written)', async () => {
    const built = await page(
      `<div data-name="Set" data-variants="S" style="display:flex;gap:8px;padding:8px"><div style="display:flex;padding:4px;border:1px solid #000"><div style="width:20px;height:10px;background:#000"></div></div></div><div data-name="Next" style="width:10px;height:10px"></div>`,
    );
    // Chromium: 8 + (1 + 4 + 20 + 4 + 1) + 8 = 46; Penpot hugs the bordered child at 28: 44
    expect(named(built, 'Set')['width']).toBe(46);
    expect(named(built, 'Next')['x']).toBe(1144);
  });

  it('data-viewport is the width a screen fills; width:100% alone takes the 1440 page width', async () => {
    const screen = await page(
      `<div data-name="Screen" data-viewport="390" style="width:100%;display:flex;flex-direction:column"><div style="height:40px;background:#333"></div></div>${SET}`,
    );
    expect(named(screen, 'Screen')).toMatchObject({ x: 1000, width: 390 });
    expect(named(screen, 'Set')).toMatchObject({ x: 1490 });
    // without a width of its own the screen is that wide too (it does not hug)
    const bare = await page(
      `<div data-name="Phone" data-viewport="390" style="display:flex;flex-direction:column"><p>Short</p></div>`,
    );
    expect(named(bare, 'Phone')).toMatchObject({ width: 390 });
    const wide = await page(
      `<div data-name="Wide" style="width:100%;height:10px;display:flex"></div>`,
    );
    expect(named(wide, 'Wide')).toMatchObject({ x: 1000, width: 1440 });
    expect(wide.warnings).toContain(
      '"Wide": no width of its own: laid out at the default 1440px page width (<body data-viewport="<px>"> sets another); set a width or data-viewport="<px>"',
    );
  });

  it('a single data-viewport is the viewport too (media queries, vw)', async () => {
    const built = await page(
      `<style>.s { background: #00ff00 } @media (max-width: 500px) { .s { background: #ff0000 } }</style><div data-name="Screen" class="s" data-viewport="390" style="width:100vw;height:20px;display:flex"></div>`,
    );
    expect(named(built, 'Screen')['width']).toBe(390);
    expect(named(built, 'Screen')['fills']).toEqual([{ fillColor: '#ff0000', fillOpacity: 1 }]);
  });

  it('an artboard that cannot hug (fr columns) or measures ~0 wide is fixed, never collapsed', async () => {
    const built = await page(
      GRID.replace('data-name="Grid"', 'data-name="Grid" data-main') +
        `<div data-name="Band" data-main style="height:40px;background:linear-gradient(90deg,#ff0000,#0000ff)"></div>`,
    );
    const grid = named(built, 'Grid');
    expect(grid['layoutItemHSizing']).not.toBe('auto');
    expect(Number(grid['width'])).toBeGreaterThan(300);
    expect(Number(grid['width'])).toBeLessThanOrEqual(1440);
    const cards = [1, 2, 3].map((n) => named(built, `Card ${n}`));
    for (const c of cards) expect(Number(c['width'])).toBeGreaterThan(50);
    expect(Number(cards[1]!['x'])).toBeGreaterThanOrEqual(
      Number(cards[0]!['x']) + Number(cards[0]!['width']),
    );
    expect(named(built, 'Band')).toMatchObject({ width: 1440, height: 40 });
    expect(built.warnings).toContain(
      `"Grid": its fr / % columns need a width (Penpot cannot hug them): fixed at ${grid['width']}px; set a width`,
    );
    expect(built.warnings).toContain(
      '"Band": no width and no content to size it: fixed at 1440px (its column); set a width',
    );
  });

  it('left/top (not 0) are page coordinates, warned over existing content; 0/0 goes in the row', async () => {
    const existing: Record<string, ExistingObject> = {
      a: { id: 'a' as Uuid, type: 'frame', selrect: { x: -250, y: 280, width: 100, height: 100 } },
    };
    const built = await page(
      `<div data-name="Pinned" style="position:absolute;left:-200px;top:300px;width:50px;height:50px;background:#111"></div>${SET}<div data-name="Overlay" style="position:fixed;inset:0;width:60px;height:60px;background:#222"></div>`,
      { existingObjects: existing },
    );
    expect([named(built, 'Pinned')['x'], named(built, 'Pinned')['y']]).toEqual([-200, 300]);
    expect([named(built, 'Set')['x'], named(built, 'Set')['y']]).toEqual([1000, 50]);
    expect([named(built, 'Overlay')['x'], named(built, 'Overlay')['y']]).toEqual([1184, 50]);
    expect(built.warnings).toContain(
      '"Pinned": placed at its left/top page coordinates (-200, 300), over 1 existing layer; drop left/top to place it beside them',
    );
  });
});

describe("topLevel: 'page': a flowing document", () => {
  it('header / main / footer are ONE page board, a flex column at <body data-viewport>', async () => {
    const built = await page(
      `<body data-viewport="1200" data-name="Home" style="background:#fafafa"><header data-name="Header" style="display:flex;justify-content:space-between;padding:16px;background:#222222;color:#fff"><span>Logo</span><span>Menu</span></header><main data-name="Main" style="padding:24px"><h1>Title</h1><p>Body</p></main><footer data-name="Footer" style="height:60px;background:#dddddd"></footer></body>`,
    );
    expect(roots(built)).toEqual(['Home']);
    const home = named(built, 'Home');
    expect(home).toMatchObject({ x: 1000, y: 50, width: 1200, layout: 'flex' });
    expect(home['layoutFlexDir']).toBe('column');
    expect(home['layoutItemVSizing']).toBe('auto');
    expect(home['fills']).toEqual([{ fillColor: '#fafafa', fillOpacity: 1 }]);
    expect(childrenOf(built, 'Home').sort()).toEqual(['Footer', 'Header', 'Main']);
    for (const n of ['Header', 'Main', 'Footer']) {
      expect(named(built, n)['width'], n).toBe(1200);
      expect(named(built, n)['layoutItemHSizing'], n).toBe('fill');
    }
    expect(built.warnings).toContain(
      '"Header", "Main", "Footer": top-level elements without a width of their own flow as one document: its <body> is imported as one page board "Home" at the 1200px page width; give each a width (or data-viewport, data-main) to import them as separate boards',
    );
  });

  it('a single flowing element is the board, at the page width: an fr grid, a gradient band', async () => {
    const grid = await page(GRID);
    expect(roots(grid)).toEqual(['Grid']);
    expect(named(grid, 'Grid')).toMatchObject({ x: 1000, width: 1440, layout: 'grid' });
    // implicit rows grow with their content
    expect(named(grid, 'Grid')['layoutGridRows']).toEqual([{ type: 'auto' }]);
    // and one card holds the row (Penpot sizes an auto row without its fill items)
    const v = [1, 2, 3].map((n) => named(grid, `Card ${n}`)['layoutItemVSizing']);
    expect(v.filter((x) => x !== 'fill')).toHaveLength(1);
    const band = await page(
      `<div data-name="Hero" style="height:400px;background:linear-gradient(90deg,#ff0000,#0000ff)"></div>`,
    );
    expect(named(band, 'Hero')).toMatchObject({ width: 1440, height: 400 });
  });

  it('components stay boards of their own beside the page; positioned elements stay in it', async () => {
    const built = await page(
      `${SET}<header data-name="Header" style="height:40px;background:#222"></header><main data-name="Main" style="height:100px"></main><div data-name="Modal" style="position:fixed;top:20px;left:30px;width:50px;height:50px;background:#f00"></div>`,
    );
    expect(roots(built)).toEqual(['Set', 'Page']);
    expect(named(built, 'Set')).toMatchObject({ x: 1000, y: 50 });
    expect(named(built, 'Page')).toMatchObject({ x: 1184, y: 50, width: 1440 });
    expect(childrenOf(built, 'Page')).toContain('Modal');
    expect(named(built, 'Modal')).toMatchObject({ x: 1214, y: 70, layoutItemAbsolute: true });
  });
});

describe("topLevel: 'hug' (into a board)", () => {
  const into = (html: string, layout?: 'flex' | 'grid', row?: boolean) =>
    buildShapesFromHtml(html, {
      pageId: PAGE_ID,
      autoLoadFonts: false,
      topLevel: 'hug',
      wrap: 'never',
      rootPosition: { x: 0, y: 0 },
      cssParent: {
        x: 0,
        y: 0,
        width: 600,
        height: 400,
        ...(layout ? { layout, ...(row !== undefined ? { row } : {}) } : {}),
      },
    });

  it('a divider takes the board width; a text and a sized box hug; an fr grid is fixed', async () => {
    const built = await into(
      `<div data-name="Divider" style="height:1px;background:#ccc"></div><p data-name="Label" style="font-size:14px">Label</p>${GRID}`,
      'flex',
      false,
    );
    expect(named(built, 'Divider')['width']).toBe(600);
    expect(named(built, 'Label')['growType']).toBe('auto-width');
    const grid = named(built, 'Grid');
    expect(Number(grid['width'])).toBeGreaterThan(300);
    expect(Number(grid['width'])).toBeLessThanOrEqual(600);
  });

  it('in a flex row, a box without a width hugs; an empty one is not left ~0 wide', async () => {
    const built = await into(
      `<div data-name="Box" style="display:flex;padding:4px"><span>Hi</span></div><div data-name="Empty" style="height:4px;background:#000"></div>`,
      'flex',
      true,
    );
    expect(Number(named(built, 'Box')['width'])).toBeLessThan(100);
    expect(named(built, 'Empty')['width']).toBe(600);
  });

  it('vh is a screen height here too: the stored min-height is the height laid out', async () => {
    const built = await into(
      `<section data-name="Hero" style="min-height:50vh;display:flex;align-items:center;background:#111"><p>Hi</p></section>`,
      'flex',
      false,
    );
    expect(named(built, 'Hero')['height']).toBe(450);
    expect([undefined, 450]).toContain(named(built, 'Hero')['layoutItemMinH']);
    expect(built.warnings).toContain(
      'vh units resolve against a 2400×900 screen; the layers keep the px sizes',
    );
  });
});

/** The first leaf of a text: its font size, weight and fill. */
const leaf = (built: Built, n: string) => {
  const c = named(built, n)['content'] as {
    children: { children: { children: Rec[] }[] }[];
  };
  const l = c.children[0]!.children[0]!.children[0]!;
  return {
    size: Number(l['fontSize']),
    weight: String(l['fontWeight']),
    fill: (l['fills'] as Rec[])[0]!['fillColor'],
  };
};

describe("topLevel: 'page': the page board is the document's <body>", () => {
  it('a margin:0 auto container keeps its width, centred, in the flex column', async () => {
    const built = await page(
      `<style>.container{max-width:1200px;margin:0 auto;padding:0 24px}</style><nav data-name="Nav" style="height:50px;background:#111"></nav><div class="container" data-name="Container"><section data-name="Hero" style="padding:96px 0;text-align:center"><h1>Ship it</h1></section></div>`,
    );
    expect(named(built, 'Page')).toMatchObject({
      width: 1440,
      layout: 'flex',
      layoutFlexDir: 'column',
    });
    expect(named(built, 'Container')).toMatchObject({
      // content-box, as in a browser: 1200 + 2 × 24 padding
      x: 1096,
      width: 1248,
      layoutItemHSizing: 'fix',
    });
    expect(named(built, 'Container')['layoutItemAlignSelf']).toBe('center');
    // Tailwind's mx-auto max-w-5xl: same
    const tw = await page(
      `<style>.max-w-5xl{max-width:1024px}.mx-auto{margin-left:auto;margin-right:auto}</style><header data-name="Top" style="height:20px"></header><main data-name="Main" class="max-w-5xl mx-auto"><p>Body copy</p></main>`,
    );
    expect(named(tw, 'Main')).toMatchObject({ x: 1208, width: 1024 });
  });

  it('a margin that collapses through a section keeps the CSS flow: a plain board', async () => {
    const built = await page(
      `<header data-name="Header" style="height:50px;background:#222"></header><section data-name="Section" style="background:#eee"><h2 style="margin-top:40px;font-size:20px">Features</h2></section><footer data-name="Footer" style="height:30px;background:#222"></footer>`,
    );
    expect(named(built, 'Page')['layout']).toBeUndefined();
    expect(named(built, 'Section')).toMatchObject({ y: 140 });
    expect(Number(named(built, 'Section')['height'])).toBeLessThan(30);
    // the h2's bottom margin (UA 0.83em) collapses through the section too
    const bottom = 140 + Number(named(built, 'Section')['height']);
    expect(Number(named(built, 'Footer')['y']) - bottom).toBeCloseTo(16.6, 0);
  });

  it("body's class, style and rules apply: body > header, .dark h2, its background and colour", async () => {
    const built = await page(
      `<html class="theme"><head><style>.bg{background:#0f172a}.text-white{color:#fff}.dark h2{color:#ff00ff}body > header{display:flex;gap:16px}.theme body{padding-top:8px}</style></head><body class="bg text-white dark"><header data-name="Header"><span>Logo</span><span>Menu</span></header><main data-name="Main"><h2 data-name="Title">Title</h2><p data-name="Copy">Body copy</p></main></body></html>`,
    );
    expect(roots(built)).toEqual(['Page']);
    expect(named(built, 'Page')['fills']).toEqual([{ fillColor: '#0f172a', fillOpacity: 1 }]);
    expect(named(built, 'Header')['layout']).toBe('flex');
    expect(named(built, 'Header')['y']).toBe(58);
    expect(leaf(built, 'Title').fill).toBe('#ff00ff');
    expect(leaf(built, 'Copy').fill).toBe('#ffffff');
  });

  it('body max-width / padding / grid lay the page out as in a browser', async () => {
    const centred = await page(
      `<html><head><style>body{max-width:960px;margin:0 auto;padding:24px}</style></head><body><header data-name="Header" style="height:20px"></header><section data-name="Section" style="height:40px"></section></body></html>`,
    );
    // content-box, as in a browser: 960 + 2 × 24 padding
    expect(named(centred, 'Page')['width']).toBe(1008);
    expect(named(centred, 'Header')).toMatchObject({ x: 1024, width: 960 });
    expect(centred.warnings.join('\n')).toContain('page board "Page" at 1008px (its own width)');
    const grid = await page(
      `<html><head><style>body{min-height:100vh;display:grid;place-items:center;background:#e5e7eb}</style></head><body><div data-name="Card" style="padding:32px;background:#fff"><p>Welcome back</p></div></body></html>`,
    );
    expect(roots(grid)).toEqual(['Page']);
    expect(named(grid, 'Page')).toMatchObject({ width: 1440, height: 900, layout: 'grid' });
    const card = named(grid, 'Card');
    expect(Number(card['x']) - 1000 + Number(card['width']) / 2).toBeCloseTo(720, 0);
    expect(Number(card['y']) - 50 + Number(card['height']) / 2).toBeCloseTo(450, 0);
  });

  it('components move out of <body> keeping what they inherited from it', async () => {
    const built = await page(
      `<html><head><style>body{color:#ff0000;--accent:#00ff00}</style></head><body><div data-name="Btn" data-main="Button" style="padding:8px;border:1px solid var(--accent)"><span data-name="Label">Go</span></div><header data-name="Header" style="height:40px"></header><main data-name="Main" style="height:40px"></main></body></html>`,
    );
    expect(roots(built)).toEqual(['Btn', 'Page']);
    expect(childrenOf(built, 'Page').sort()).toEqual(['Header', 'Main']);
    expect(leaf(built, 'Label').fill).toBe('#ff0000');
    expect(named(built, 'Btn')['strokes']).toMatchObject([{ strokeColor: '#00ff00' }]);
  });

  it('vh is a screen height (900, data-viewport="WxH"), warned', async () => {
    const hero = `<section data-name="Hero" style="min-height:100vh;background:#111"></section><section data-name="Next" style="height:40px"></section>`;
    const built = await page(hero);
    expect(named(built, 'Hero')).toMatchObject({ height: 900, layoutItemVSizing: 'fix' });
    expect(built.warnings).toContain(
      'vh units resolve against a 1440×900 screen (data-viewport="1440x<height>" on <body> or the screen sets another height); the layers keep the px sizes',
    );
    const phone = await page(`<body data-viewport="390">${hero}</body>`);
    expect(named(phone, 'Hero')['height']).toBe(844);
    const set = await page(`<body data-viewport="1280x720">${hero}</body>`);
    expect(named(set, 'Hero')).toMatchObject({ height: 720, width: 1280 });
  });

  it('a standard landing page: centred containers, an fr grid of cards, a vh hero', async () => {
    const built = await page(`<html><head><style>
body{margin:0;font-family:Inter, sans-serif;color:#111}
.container{max-width:1100px;margin:0 auto;padding:0 24px}
header{display:flex;justify-content:space-between;align-items:center;padding:20px 0}
.hero{min-height:60vh;display:flex;flex-direction:column;justify-content:center;gap:16px;background:#eeeeff}
.hero h1{font-size:56px;line-height:1.1;margin:0}
.features{display:grid;grid-template-columns:repeat(3,1fr);gap:24px;padding:64px 0}
.card{border:1px solid #e5e7eb;border-radius:12px;padding:24px}
</style></head><body>
<div class="container"><header data-name="Header"><strong>Acme</strong><nav data-name="Nav" style="display:flex;gap:24px"><a>Docs</a><a>Pricing</a><a>Blog</a></nav></header></div>
<section class="hero" data-name="Hero"><div class="container"><h1>Ship faster with Acme</h1><p>Everything you need.</p></div></section>
<div class="container"><section class="features" data-name="Features"><div class="card" data-name="C1"><h3>Fast</h3><p>Blazing performance.</p></div><div class="card" data-name="C2"><h3>Secure</h3><p>Built-in protection.</p></div><div class="card" data-name="C3"><h3>Scalable</h3><p>Grows with you.</p></div></section></div>
</body></html>`);
    expect(roots(built)).toEqual(['Page']);
    // the header spans its 1100px container: space-between puts the nav at the end
    const header = named(built, 'Header');
    expect(header).toMatchObject({ x: 1170, width: 1100, layoutJustifyContent: 'space-between' });
    const nav = named(built, 'Nav');
    expect(Number(nav['x']) + Number(nav['width'])).toBeCloseTo(1170 + 1100, 0);
    // the fr grid keeps the container's width; the cards share it, side by side
    expect(named(built, 'Features')['width']).toBe(1100);
    const cards = ['C1', 'C2', 'C3'].map((n) => named(built, n));
    for (const c of cards) expect(Number(c['width'])).toBeGreaterThan(330);
    expect(Number(cards[1]!['x'])).toBeGreaterThan(Number(cards[0]!['x']) + 330);
    // 60vh of a 900px screen; the stored min-height is the height laid out
    const hero = named(built, 'Hero');
    expect(hero['height']).toBe(540);
    expect(hero['layoutItemMinH']).toBe(540);
    // Penpot sizes a hugging board from its content, ignoring its min: fixed
    expect(hero['layoutItemVSizing']).toBe('fix');
  });

  it('headings, paragraphs and lists keep the browser defaults, margins included', async () => {
    const built = await page(
      `<main data-name="Main"><h3 data-name="H">Fast</h3><ul data-name="List"><li>One</li><li>Two</li></ul></main>`,
    );
    expect(leaf(built, 'H')).toMatchObject({ size: 18.72, weight: '700' });
    expect(named(built, 'H')['y']).toBeCloseTo(50 + 18.72, 1);
    expect(built.shapes.filter((s) => s.name === 'Marker')).toHaveLength(2);
  });
});

describe("topLevel: 'page': file images", () => {
  const ID = '11111111-2222-3333-4444-555555555555';
  const img = (style = '') =>
    `<img data-name="Photo" style="${style}" src="penpot-media:${ID}" data-penpot-media-id="${ID}" data-penpot-media-width="800" data-penpot-media-height="600" data-penpot-media-type="image/png">`;

  it('a top-level image is an artboard at its natural size (it never loads in the sandbox)', async () => {
    const built = await page(img());
    expect(roots(built)).toEqual(['Photo']);
    const photo = named(built, 'Photo');
    expect(photo).toMatchObject({ type: 'rect', width: 800, height: 600 });
    expect((photo['fills'] as Rec[])[0]!['fillImage']).toMatchObject({ id: ID, width: 800 });
  });

  it('CSS sizes win; height:auto keeps the aspect ratio', async () => {
    const built = await page(
      `<div data-name="Card" style="width:300px">${img('width:100%;height:auto')}</div>`,
    );
    expect(named(built, 'Photo')).toMatchObject({ width: 300, height: 225 });
  });

  it('a url(penpot-media:<id>) background with BuildContext.media is an image fill', async () => {
    const built = await page(
      `<div data-name="Hero" style="width:400px;height:200px;background:url(penpot-media:${ID}) center/cover"></div>`,
      { media: { [ID]: { width: 800, height: 600, mtype: 'image/png' } } },
    );
    expect((named(built, 'Hero')['fills'] as Rec[])[0]!['fillImage']).toMatchObject({
      id: ID,
      keepAspectRatio: true,
    });
  });
});
