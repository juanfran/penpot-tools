import '@vitest/browser/matchers';
import { describe, it, expect } from 'vitest';
import { convertShape } from '../converter/index';
import type { ConverterContext } from '../converter/index';
import { extractTokens } from '../converter/tokens';
import { getPage } from './utils';
import { mount } from './mount';
import { codeExportInline, type CodeLibrary } from '../converter/shape-code';
import { expandComponentRefs } from '../converter/component-refs';
import type { Shape } from '../penpot.types';

// Deterministic placeholder for image fills so screenshots don't depend on network.
// 1x1 PNG with a neutral gray pixel.
const PLACEHOLDER_IMAGE =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC';

const ctx: ConverterContext = {
  resolveImageUrl: () => PLACEHOLDER_IMAGE,
  format: false,
  inferWrapFromPositions: true,
};

describe('integration', () => {
  it('basic', async () => {
    const page1 = getPage('example1');
    const shape = page1.objects['00000000-0000-0000-0000-000000000000'];
    const { html, fonts } = await convertShape(shape, page1.objects, ctx);
    const el = await mount({ html, fonts });
    await expect(el).toMatchScreenshot('example1');
  });

  it('svg group renders as <svg> with viewBox', async () => {
    const page = getPage('svg-group');
    const shape = page.objects['183a99e5-79eb-8075-8007-d6f23cf397ee'];
    const { html, fonts } = await convertShape(shape, page.objects, ctx);
    const el = await mount({ html, fonts });
    await expect(el).toMatchScreenshot('svg-group');
  });

  it('card group positions children relative to parent, not page', async () => {
    const page = getPage('card');
    const shape = page.objects['5526cb94-722e-8010-8007-d712339272fd'];
    const { html, fonts } = await convertShape(shape, page.objects, ctx);
    const el = await mount({ html, fonts });
    await expect(el).toMatchScreenshot('card');
  });

  it('grid frame with stroke, shadow, overflow and padding', async () => {
    const page = getPage('grid-stroke-shadow-overflow');
    const shape = page.objects['4300202f-9c79-80a5-8007-d842dc435658'];
    const { html, fonts } = await convertShape(shape, page.objects, ctx);
    const el = await mount({ html, fonts });
    await expect(el).toMatchScreenshot('grid-stroke-shadow-overflow');
  });

  it('design tokens render as CSS custom properties', async () => {
    const page = getPage('tokens');
    const shape = page.objects['4300202f-9c79-80a5-8007-d85d33499c1b'];
    const tokens = extractTokens(page.objects);
    const { html, fonts } = await convertShape(shape, page.objects, { ...ctx, tokens });
    const el = await mount({ html, fonts, tokens });
    await expect(el).toMatchScreenshot('tokens');
  });

  it('rect with fillImage and keepAspectRatio:true uses background-size: cover, not contain', async () => {
    const page = getPage('image-fill-cover');
    const shape = page.objects['a1b2c3d4-0000-0000-0000-000000000001'];
    const { html, fonts } = await convertShape(shape, page.objects, ctx);
    const el = await mount({ html, fonts });
    await expect(el).toMatchScreenshot('image-fill-cover');
  });

  it('rect with fillImage renders as inline background-image style', async () => {
    const page = getPage('image-fill');
    const shape = page.objects['0d3e2d55-6b68-8009-8007-d9885486fad8'];
    const { html, fonts } = await convertShape(shape, page.objects, ctx);
    const el = await mount({ html, fonts });
    await expect(el).toMatchScreenshot('image-fill');
  });

  it('svg group with stroke-only paths renders strokes', async () => {
    const page = getPage('icon-menu');
    const shape = page.objects['eaa1384c-05db-801a-8007-d98e7c8afad3'];
    const { html, fonts } = await convertShape(shape, page.objects, ctx);
    const el = await mount({ html, fonts });
    await expect(el).toMatchScreenshot('icon-menu');
  });

  it('button with inner stroke renders border style on rect', async () => {
    const page = getPage('button-stroke');
    const shape = page.objects['eaa1384c-05db-801a-8007-d98c8c7c6455'];
    const { html, fonts } = await convertShape(shape, page.objects, ctx);
    const el = await mount({ html, fonts });
    await expect(el).toMatchScreenshot('button-stroke');
  });

  it('flex auto-sized children emit own explicit height, not 100%', async () => {
    const page = getPage('flex-auto-sizing');
    const shape = page.objects['col-container'];
    const { html, fonts } = await convertShape(shape, page.objects, ctx);
    const el = await mount({ html, fonts });
    await expect(el).toMatchScreenshot('flex-auto-sizing');
  });

  it('absolutely-placed flex item uses parent-relative coordinates', async () => {
    const page = getPage('flex-absolute-item');
    const shape = page.objects['flex-container'];
    const { html, fonts } = await convertShape(shape, page.objects, ctx);
    const el = await mount({ html, fonts });
    await expect(el).toMatchScreenshot('flex-absolute-item');
  });

  it('flex column children render in top-to-bottom visual order', async () => {
    const page = getPage('flex-column-order');
    const shape = page.objects['col-container'];
    const { html, fonts } = await convertShape(shape, page.objects, ctx);
    const el = await mount({ html, fonts });
    await expect(el).toMatchScreenshot('flex-column-order');
  });

  it('text with growType auto-width gets white-space: nowrap, auto-height does not', async () => {
    const page = getPage('text-grow-type');
    const shape = page.objects['frame-a'];
    const { html, fonts } = await convertShape(shape, page.objects, ctx);
    const el = await mount({ html, fonts });
    await expect(el).toMatchScreenshot('text-grow-type');
  });

  it('stale paragraph font-size does not inflate lines past the auto-height text box', async () => {
    // Annotation board whose paragraph node says 21px/600 while its leaves are
    // 16px/400. Penpot sizes lines from the leaves only (5 lines × 19.2px ≈ 95px).
    const page = getPage('text-stale-paragraph-font');
    const shape = page.objects['0bd8b953-af75-808e-8008-ad4bc037b969'];
    const { html, fonts } = await convertShape(shape, page.objects, ctx);
    const el = await mount({ html, fonts });
    const text = el.querySelector<HTMLElement>('[data-id="0bd8b953-af75-808e-8008-ad4bc037b96a"]')!;
    expect(text.scrollHeight).toBeLessThanOrEqual(text.clientHeight + 1);
    await expect(el).toMatchScreenshot('text-stale-paragraph-font');
  });

  it('row-reverse and column-reverse emit flex-row/flex-col and preserve visual child order', async () => {
    const page = getPage('flex-reverse-direction');

    const rowShape = page.objects['row-rev-panel'];
    const row = await convertShape(rowShape, page.objects, ctx);
    const rowEl = await mount({ html: row.html, fonts: row.fonts });
    await expect(rowEl).toMatchScreenshot('flex-reverse-direction-row');

    const colShape = page.objects['col-rev-panel'];
    const col = await convertShape(colShape, page.objects, ctx);
    const colEl = await mount({ html: col.html, fonts: col.fonts });
    await expect(colEl).toMatchScreenshot('flex-reverse-direction-col');
  });

  it('returns fonts used in the shape', async () => {
    const page1 = getPage('example1');
    const shape = page1.objects['00000000-0000-0000-0000-000000000000'];
    const { fonts } = await convertShape(shape, page1.objects, ctx);

    expect(Array.isArray(fonts)).toBe(true);
    for (const font of fonts) {
      expect(typeof font.fontFamily).toBe('string');
    }
  });

  it('column flex: fill hSizing child uses explicit px width to prevent overflow inflation', async () => {
    const page = getPage('flex-fill-cross-overflow');
    const shape = page.objects['outer-row'];
    const { html, fonts } = await convertShape(shape, page.objects, ctx);
    const el = await mount({ html, fonts });
    await expect(el).toMatchScreenshot('flex-fill-cross-overflow');
  });

  it('path-image-fill', async () => {
    const page = getPage('path-image-fill');
    const shape = page.objects['eaa1384c-05db-801a-8007-d9937f4003e2'];
    const { html, fonts } = await convertShape(shape, page.objects, ctx);
    const el = await mount({ html, fonts });
    await expect(el).toMatchScreenshot('path-image-fill');
  });

  it('group with text + arrow-path renders text and full-width arrow with tip', async () => {
    const page = getPage('group-text-arrow');
    const shape = page.objects['00000000-0000-0000-0000-000000000000'];
    const { html, fonts } = await convertShape(shape, page.objects, ctx);
    const el = await mount({ html, fonts });
    await expect(el).toMatchScreenshot('group-text-arrow');
  });

  it('vertical-only arrow path (degenerate width) still paints stroke + arrow tip', async () => {
    // Penpot stores a strictly vertical line as a path with selrect width = 0.01
    // (start.x === end.x). The svg ends up 0.01 CSS-px wide; without
    // overflow:visible in inline CSS the UA stylesheet's
    // svg:not(:root){overflow:hidden} clips the entire stroke and the
    // marker-end arrowhead, so the arrow vanishes from the render.
    const page = getPage('group-vertical-arrow');
    const shape = page.objects['00000000-0000-0000-0000-000000000000'];
    const { html, fonts } = await convertShape(shape, page.objects, ctx);
    expect(html).toMatch(/<svg[^>]*style="[^"]*overflow:\s*visible/);
    const el = await mount({ html, fonts });
    await expect(el).toMatchScreenshot('group-vertical-arrow');
  });

  it('flex column path line with null width/height and hSizing fill renders at selrect width', async () => {
    const page = getPage('flex-column-path-line');
    const shape = page.objects['00000000-0000-0000-0000-000000000000'];
    const { html, fonts } = await convertShape(shape, page.objects, ctx);
    const el = await mount({ html, fonts });
    await expect(el).toMatchScreenshot('flex-column-path-line');
  });

  it('FAB with shadow on frame and icon flex-child with padding+margin — shadow follows rounded bg, icon visible', async () => {
    const page = getPage('fab-shadow-and-icon');
    const shape = page.objects['fab-root'];
    const { html, fonts } = await convertShape(shape, page.objects, ctx);
    const el = await mount({ html, fonts });
    await expect(el).toMatchScreenshot('fab-shadow-and-icon');
  });

  it('fix-sized flex item ignores stale layoutItemMin* so the item keeps its declared size', async () => {
    const page = getPage('flex-item-stale-min-size');
    const shape = page.objects['toolbar'];
    const { html, fonts } = await convertShape(shape, page.objects, ctx);
    const el = await mount({ html, fonts });
    await expect(el).toMatchScreenshot('flex-item-stale-min-size');
  });

  it('group inside flex-col gets position: relative so its absolute children stay inside', async () => {
    const page = getPage('flex-group-absolute-children');
    const shape = page.objects['col-card'];
    const { html, fonts } = await convertShape(shape, page.objects, ctx);
    const el = await mount({ html, fonts });
    await expect(el).toMatchScreenshot('flex-group-absolute-children');
  });

  it('flex row flagged nowrap whose children are stored across rows wraps in CSS', async () => {
    // Penpot's data sometimes keeps layoutWrapType:"nowrap" while its canvas
    // laid the children across multiple rows; the converter should trust the
    // stored child positions and emit flex-wrap: wrap so the rendered output
    // matches the design.
    const page = getPage('flex-wrap-from-positions');
    const shape = page.objects['chip-bar'];
    const { html, fonts } = await convertShape(shape, page.objects, ctx);
    expect(html).toContain('flex-wrap: wrap;');
    // Children with vSizing: fill on a wrapping row must not get height: 100%
    // (which resolves to the parent's full inner height — 60px here — instead
    // of the wrapped row line, leaving each chip dramatically too tall).
    expect(html).toContain('height: 24px;');
    expect(html).not.toContain('height: 100%;');
    const el = await mount({ html, fonts });
    await expect(el).toMatchScreenshot('flex-wrap-from-positions');
  });

  it('text leaves with HTML special chars escape, so a code snippet renders as text on separate lines', async () => {
    // Repro: a code preview with literal `<section…>`, `&`, `</section>`. If
    // the renderer leaves the angle brackets unescaped, the browser parses
    // them as real tags, swallows the surrounding markup, and collapses the
    // sibling lines into a single line.
    const page = getPage('text-html-escape');
    const shape = page.objects['snippet-card'];
    const { html, fonts } = await convertShape(shape, page.objects, ctx);
    expect(html).toContain('&lt;section');
    expect(html).toContain('&amp;');
    expect(html).not.toMatch(/<section[^>]*data-tag/);
    const el = await mount({ html, fonts });
    await expect(el).toMatchScreenshot('text-html-escape');
  });

  it('rotated and flipped shapes render like Penpot (matrix only, no cancelling rotate)', async () => {
    // Real Penpot geometry: unrotated selrect + centre-relative `transform`.
    // The red rect is rotated 30deg clockwise, the orange ellipse 330deg, the
    // blue / green rects are flipX / flipY (their rounded corner moves).
    const page = getPage('rotation-flip');
    const shape = page.objects['7a1e0000-0000-4000-8000-000000000001'];
    const { html, fonts } = await convertShape(shape, page.objects, ctx);
    expect(html).toContain('transform: matrix(0.866, 0.5, -0.5, 0.866, 0, 0);');
    expect(html).not.toContain('rotate(');
    const el = await mount({ html, fonts });
    await expect(el).toMatchScreenshot('rotation-flip');
  });

  it('fillOpacity:0 overrides appliedTokens.fill and emits no background', async () => {
    const page = getPage('transparent-fill-token');
    const rootShape = page.objects['root-frame'];
    const tokens = extractTokens(page.objects);
    const { html, fonts } = await convertShape(rootShape, page.objects, { ...ctx, tokens });
    const el = await mount({ html, fonts, tokens });
    await expect(el).toMatchScreenshot('transparent-fill-token');
  });

  it('icon header with vector boards and groups (page-coordinate paths, hit-area rect)', async () => {
    // A flex header whose icons are a 16px board (transparent hit-area rect +
    // round-capped stroked chevron), a 24px board of three curve dots and a
    // nested group (evenodd path + circle). Its code-export twin below draws
    // each icon as one box-relative <svg>.
    const page = getPage('icon-header');
    const { html, fonts } = await convertShape(page.objects['header'], page.objects, ctx);
    const el = await mount({ html, fonts });
    await expect(el).toMatchScreenshot('icon-header');
  });
});

// A component-built sidebar (synthetic, nav-sidebar.json): nested flex
// boards with fill / hug sizing, component copies, library colours and
// typographies, a repeated icon.
describe('design-system sidebar', () => {
  it('nav sidebar', async () => {
    const page = getPage('nav-sidebar');
    const { html, fonts } = await convertShape(page.objects['sidebar'], page.objects, ctx);
    const el = await mount({ html, fonts });
    await expect(el).toMatchScreenshot('nav-sidebar');
  });
});

/**
 * A library for the colour / typography refs the fixture's layers carry,
 * built from the values they hold: the code-export passes then turn them
 * into CSS variables and typography classes, which must draw the same.
 */
function libraryFromRefs(objects: Record<string, Shape>): CodeLibrary {
  const colors: NonNullable<CodeLibrary['colors']> = {};
  const typographies: NonNullable<CodeLibrary['typographies']> = {};
  const visit = (n: unknown): void => {
    if (!n || typeof n !== 'object') return;
    const r = n as Record<string, unknown>;
    for (const key of ['fills', 'strokes']) {
      for (const f of (r[key] as Record<string, unknown>[] | undefined) ?? []) {
        const ref = (f['fillColorRefId'] ?? f['strokeColorRefId']) as string | undefined;
        const color = (f['fillColor'] ?? f['strokeColor']) as string | undefined;
        if (ref && color && !colors[ref])
          colors[ref] = {
            name: `ref ${ref.slice(0, 4)}`,
            color,
            opacity: (f['fillOpacity'] ?? f['strokeOpacity'] ?? 1) as number,
          };
      }
    }
    const typo = r['typographyRefId'] as string | undefined;
    if (typo && !typographies[typo] && r['fontSize'])
      typographies[typo] = {
        name: `typo ${typo.slice(0, 4)}`,
        fontFamily: r['fontFamily'] as string,
        fontSize: r['fontSize'] as string,
        fontWeight: (r['fontWeight'] as string) ?? '400',
        lineHeight: r['lineHeight'] as string,
        letterSpacing: (r['letterSpacing'] as string) ?? '0',
        textTransform: (r['textTransform'] as string) ?? 'none',
      };
    for (const v of Object.values(r)) if (v && typeof v === 'object') visit(v);
  };
  for (const s of Object.values(objects)) visit(s);
  return { colors, typographies };
}

// The code-export output (`shapeToCode` / MCP `get_html`) is the same tree
// with `compact: true` (box-relative rounded SVG, one <svg> per icon, lean
// spans) and no-op declarations pruned. It must draw
// exactly what read-mode HTML draws, so it is checked against the SAME
// baselines.
describe('code-export output matches the read-mode baselines', () => {
  const cases: [fixture: string, shapeId: string, baseline: string, withTokens?: boolean][] = [
    ['example1', '00000000-0000-0000-0000-000000000000', 'example1'],
    ['svg-group', '183a99e5-79eb-8075-8007-d6f23cf397ee', 'svg-group'],
    ['card', '5526cb94-722e-8010-8007-d712339272fd', 'card'],
    [
      'grid-stroke-shadow-overflow',
      '4300202f-9c79-80a5-8007-d842dc435658',
      'grid-stroke-shadow-overflow',
    ],
    ['tokens', '4300202f-9c79-80a5-8007-d85d33499c1b', 'tokens', true],
    ['image-fill-cover', 'a1b2c3d4-0000-0000-0000-000000000001', 'image-fill-cover'],
    ['image-fill', '0d3e2d55-6b68-8009-8007-d9885486fad8', 'image-fill'],
    ['icon-menu', 'eaa1384c-05db-801a-8007-d98e7c8afad3', 'icon-menu'],
    ['button-stroke', 'eaa1384c-05db-801a-8007-d98c8c7c6455', 'button-stroke'],
    ['flex-auto-sizing', 'col-container', 'flex-auto-sizing'],
    ['flex-absolute-item', 'flex-container', 'flex-absolute-item'],
    ['flex-column-order', 'col-container', 'flex-column-order'],
    ['text-grow-type', 'frame-a', 'text-grow-type'],
    [
      'text-stale-paragraph-font',
      '0bd8b953-af75-808e-8008-ad4bc037b969',
      'text-stale-paragraph-font',
    ],
    ['flex-reverse-direction', 'row-rev-panel', 'flex-reverse-direction-row'],
    ['flex-reverse-direction', 'col-rev-panel', 'flex-reverse-direction-col'],
    ['flex-fill-cross-overflow', 'outer-row', 'flex-fill-cross-overflow'],
    ['path-image-fill', 'eaa1384c-05db-801a-8007-d9937f4003e2', 'path-image-fill'],
    ['group-text-arrow', '00000000-0000-0000-0000-000000000000', 'group-text-arrow'],
    ['group-vertical-arrow', '00000000-0000-0000-0000-000000000000', 'group-vertical-arrow'],
    ['flex-column-path-line', '00000000-0000-0000-0000-000000000000', 'flex-column-path-line'],
    ['fab-shadow-and-icon', 'fab-root', 'fab-shadow-and-icon'],
    ['flex-item-stale-min-size', 'toolbar', 'flex-item-stale-min-size'],
    ['flex-group-absolute-children', 'col-card', 'flex-group-absolute-children'],
    ['flex-wrap-from-positions', 'chip-bar', 'flex-wrap-from-positions'],
    ['text-html-escape', 'snippet-card', 'text-html-escape'],
    ['rotation-flip', '7a1e0000-0000-4000-8000-000000000001', 'rotation-flip'],
    ['transparent-fill-token', 'root-frame', 'transparent-fill-token', true],
    // Own baseline: read mode gives every path its own <svg> at a fractional
    // offset (`left: 10.5px`), which Chrome snaps to a whole pixel; the
    // code export draws the path at 10.5 inside the icon's one svg, as
    // Penpot's single-svg render does. A ≤ 1px anti-aliasing difference.
    ['icon-header', 'header', 'icon-header-code'],
    // Every design-system pass fires here: vars for library colours,
    // typography classes, data-component copies, fill / hug, <symbol>/<use>.
    ['nav-sidebar', 'sidebar', 'nav-sidebar'],
  ];

  it.each(cases)('%s (%s)', async (fixture, shapeId, baseline, withTokens) => {
    const page = getPage(fixture);
    const tokens = withTokens ? extractTokens(page.objects) : undefined;
    const { html, css, fonts } = await codeExportInline(
      page.objects[shapeId],
      page.objects,
      { ...ctx, tokens, compact: true },
      libraryFromRefs(page.objects),
    );
    const el = await mount({ html, css, fonts, tokens });
    await expect(el).toMatchScreenshot(baseline);
  });
});

// `components: 'reference'`: each repeated component defined once, every copy
// a reference with its props. Expanded, it must draw the inline code exactly:
// the SAME baselines.
describe('component references expand to the same drawing', () => {
  const cases: [fixture: string, shapeId: string, baseline: string, withTokens?: boolean][] = [
    // NavItem ×4: a text prop, a style prop, a slot (the icon)
    ['nav-sidebar', 'sidebar', 'nav-sidebar'],
  ];

  it.each(cases)('%s (%s)', async (fixture, shapeId, baseline, withTokens) => {
    const page = getPage(fixture);
    const tokens = withTokens ? extractTokens(page.objects) : undefined;
    const { html, css, fonts } = await codeExportInline(
      page.objects[shapeId],
      page.objects,
      { ...ctx, tokens, compact: true },
      libraryFromRefs(page.objects),
      'reference',
    );
    expect(html).toMatch(/data-use="/);
    const el = await mount({ html: expandComponentRefs(html), css, fonts, tokens });
    await expect(el).toMatchScreenshot(baseline);
  });
});
