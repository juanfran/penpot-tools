import { describe, expect, it } from 'vitest';
import type { Page, Shape } from '@penpot-tools/converter/types';
import { buildPageOverview } from './convert.ts';
import { overviewTree, pageOverviewText } from './overview-text.ts';

function base(id: string, name: string, type: Shape['type'], parentId: string) {
  return {
    id,
    name,
    type,
    parentId,
    frameId: parentId,
    selrect: { x: 10, y: 20, width: 100, height: 40 },
    points: [],
    transform: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    transformInverse: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
  };
}

const root = {
  ...base('root', 'Root', 'frame', 'root'),
  x: 0,
  y: 0,
  width: 1000,
  height: 800,
  shapes: ['board'],
} as unknown as Shape;

const board = {
  ...base('board', 'Dashboard', 'frame', 'root'),
  x: 0,
  y: 0,
  width: 800,
  height: 600,
  shapes: ['title', 'button-a', 'sidebar'],
  layoutType: 'flex',
  layoutFlexDir: 'column',
} as unknown as Shape;

const title = {
  ...base('title', 'Heading', 'text', 'board'),
  content: {
    type: 'root',
    children: [
      {
        type: 'paragraph-set',
        children: [
          {
            type: 'paragraph',
            children: [{ text: 'Welcome back', fontFamily: '"Work Sans"' }],
          },
        ],
      },
    ],
  },
} as unknown as Shape;

const buttonA = {
  ...base('button-a', 'Button', 'rect', 'board'),
  x: 10,
  y: 80,
  width: 120,
  height: 40,
  r1: 8,
  appliedTokens: { r1: 'radius.m' },
} as unknown as Shape;

const sidebar = {
  ...base('sidebar', 'Sidebar', 'frame', 'board'),
  x: 600,
  y: 0,
  width: 200,
  height: 600,
  shapes: ['button-b', 'photo'],
} as unknown as Shape;

const buttonB = {
  ...base('button-b', 'Button', 'rect', 'sidebar'),
  x: 620,
  y: 20,
  width: 120,
  height: 40,
  hidden: true,
} as unknown as Shape;

const photo = {
  ...base('photo', 'Profile photo', 'image', 'sidebar'),
  x: 620,
  y: 100,
  width: 64,
  height: 64,
  metadata: { id: 'media-1', mtype: 'image/png', width: 64, height: 64 },
} as unknown as Shape;

const page = {
  id: 'page-1',
  name: 'Page 1',
  objects: Object.fromEntries(
    [root, board, title, buttonA, sidebar, buttonB, photo].map((shape) => [shape.id, shape]),
  ),
} as unknown as Page;

const lines = (text: string) => text.split('\n');
const layerLine = (text: string, id: string) =>
  lines(text).find((l) => /^ *- /.test(l) && l.includes(` · ${id}`));

describe('pageOverviewText', () => {
  it('lists flex children in visual order (the stored `layout` key, reverse directions as stored)', () => {
    const mk = (dir: string) =>
      ({
        ...page,
        objects: {
          ...page.objects,
          board: { ...board, layoutType: undefined, layout: 'flex', layoutFlexDir: dir },
        },
      }) as unknown as Page;
    const order = (p: Page) =>
      lines(pageOverviewText(p, 'f', 'p'))
        .filter((l) => /^ {2}- /.test(l))
        .map((l) => l.split(' · ').at(-1));
    expect(order(mk('row'))).toEqual(['sidebar', 'button-a', 'title']);
    expect(order(mk('row-reverse'))).toEqual(['title', 'button-a', 'sidebar']);
    const out = pageOverviewText(mk('row'), 'f', 'p');
    expect(layerLine(out, 'board')).toContain('flex:row');
    expect(out).toMatch(/Flex boards list children in visual order/);
  });

  it('one line per layer: header, then the whole tree when it fits', () => {
    const out = pageOverviewText(page, 'file-1', 'page-1', { revn: 7 });
    expect(lines(out)[0]).toBe('# Page "Page 1" page-1 · file file-1 · revn 7 · 6 layers');
    expect(out).toContain('Types: frame 2, rect 2, text 1, image 1');
    expect(out).toContain('Repeated names: Button ×2');
    expect(out).toContain('Text styles (font size/weight ×texts): Work Sans ×1');
    expect(out).toContain('Tokens (most used): radius.m (radius) ×1');
    expect(out).toContain('## Layers: 6 of 6');
    expect(lines(out).filter((l) => /^ *- /.test(l))).toEqual([
      '- Dashboard · frame 100×40 @10,20 · flex:column · board',
      // flex column: visual order (Penpot stores it last-first)
      '  - Sidebar · frame 100×40 @10,20 · sidebar',
      '    - Button · rect 100×40 @10,20 · hidden · button-b',
      '    - Profile photo · image 100×40 @10,20 · photo',
      '  - Button · rect 100×40 @10,20 · button-a',
      '  - Heading · text 100×40 @10,20 · "Welcome back" · title',
    ]);
    expect(out).not.toMatch(/inside|Matches/);
  });

  it('fills the budget breadth first; a layer left closed says how many it holds', () => {
    const out = pageOverviewText(page, 'file-1', 'page-1', { maxDepth: 2 });
    expect(layerLine(out, 'sidebar')).toMatch(/· sidebar · \+2 inside$/);
    expect(layerLine(out, 'button-b')).toBeUndefined();
    expect(out).toContain('## Layers: 4 of 6');
    expect(out).toMatch(/get_page_overview\(\{scopeId\}\) lists them/);

    // a tight budget keeps the top level and the levels that fit whole
    const two = overviewTree(page, ['board'], { budget: Infinity, maxDepth: 2 });
    const fits = two.lines.reduce((n, l) => n + l.length + 1, 0);
    const tight = overviewTree(page, ['board'], { budget: fits + 20, maxDepth: 8 });
    expect(tight.lines).toEqual(two.lines);
    expect(tight.lines).toHaveLength(4);
    expect(tight.lines[0]).toMatch(/· board$/);
    expect(tight.lines[1]).toMatch(/· sidebar · \+2 inside$/);
    expect(tight).toMatchObject({ shown: 4, total: 6 });
  });

  it('finds nodes using name/text/ancestor AND terms, one line per match with lookup fields', () => {
    const textOut = pageOverviewText(page, 'file-1', 'page-1', {
      includeTree: false,
      query: 'welcome back',
    });
    expect(textOut).not.toContain('## Layers');
    expect(textOut).toContain('## Matches ("welcome back" in name/text): 1 of 1');
    expect(textOut).toContain(
      '- Dashboard > Heading · text 100×40 @10,20 · "Welcome back" · title',
    );

    const ancestorOut = pageOverviewText(page, 'file-1', 'page-1', {
      query: 'sidebar button',
      queryFields: ['path'],
    });
    expect(ancestorOut).toContain(
      '- Dashboard > Sidebar > Button · rect 100×40 @10,20 · hidden · button-b',
    );
  });

  it('filters by type and scope, including media IDs for image results', () => {
    const images = buildPageOverview(page, 'file-1', 'page-1', { types: ['image'] });
    expect(images.matches).toEqual([
      expect.objectContaining({ id: 'photo', type: 'image', mediaId: 'media-1' }),
    ]);
    expect(pageOverviewText(page, 'file-1', 'page-1', { types: ['image'] })).toContain(
      'media media-1 · photo',
    );

    const scoped = buildPageOverview(page, 'file-1', 'page-1', {
      scopeId: 'sidebar',
      types: ['rect'],
    });
    expect(scoped.matches?.map((match) => match.id)).toEqual(['button-b']);
  });

  it('scopeId roots the tree at that layer, depth counted from it', () => {
    const out = pageOverviewText(page, 'file-1', 'page-1', { scopeId: 'sidebar', maxDepth: 1 });
    expect(out).toContain('## Layers under Dashboard > Sidebar (parent board): 3 of 3');
    expect(lines(out).filter((l) => /^ *- /.test(l))).toEqual([
      '- Sidebar · frame 100×40 @10,20 · sidebar',
      '  - Button · rect 100×40 @10,20 · hidden · button-b',
      '  - Profile photo · image 100×40 @10,20 · photo',
    ]);
    // scopeId alone is the tree, not a flat list too
    expect(out).not.toContain('## Matches');
    // with types it still filters inside the scope
    const rects = pageOverviewText(page, 'file-1', 'page-1', {
      scopeId: 'board',
      types: ['rect'],
    });
    expect(lines(rects).find((l) => l.startsWith('- '))).toMatch(/· board$/);
    expect(rects).toContain('## Matches (rect): 2 of 2');
  });

  it('caps matches and reports truncation', () => {
    const out = buildPageOverview(page, 'file-1', 'page-1', {
      types: ['rect'],
      maxResults: 1,
    });
    expect(out.search).toMatchObject({ matched: 2, returned: 1, truncated: true });
    expect(out.matches).toHaveLength(1);
    expect(pageOverviewText(page, 'f', 'p', { types: ['rect'], maxResults: 1 })).toContain(
      '1 of 2 (raise maxResults for more)',
    );
  });

  it('fails with a recoverable error for an unknown scope', () => {
    expect(() => pageOverviewText(page, 'file-1', 'page-1', { scopeId: 'missing' })).toThrow(
      /Call get_page_overview without scopeId/,
    );
  });

  it('stays within maxChars on a large page', () => {
    const objects: Record<string, unknown> = { root: { ...root, shapes: [] as string[] } };
    for (let b = 0; b < 20; b++) {
      const kids: string[] = [];
      for (let c = 0; c < 30; c++) {
        const id = `b${b}-c${c}`;
        kids.push(id);
        objects[id] = { ...base(id, `Item ${c}`, 'rect', `b${b}`) };
      }
      (objects['root'] as { shapes: string[] }).shapes.push(`b${b}`);
      objects[`b${b}`] = { ...base(`b${b}`, `Board ${b}`, 'frame', 'root'), shapes: kids };
    }
    const big = { id: 'p', name: 'Big', objects } as unknown as Page;
    const out = pageOverviewText(big, 'f', 'p', { maxChars: 3000 });
    expect(out.length).toBeLessThanOrEqual(3000);
    // every board listed, closed ones say what they hold
    for (let b = 0; b < 20; b++) expect(layerLine(out, `b${b}`)).toBeDefined();
    expect(out).toMatch(/· b19 · \+30 inside/);
    expect(pageOverviewText(big, 'f', 'p', { maxChars: 0 })).toContain('## Layers: 620 of 620');

    // deprecated maxNodes: still accepted, caps the layer lines, says so
    const capped = pageOverviewText(big, 'f', 'p', { maxNodes: 25 });
    expect(capped.split('\n').filter((l) => /^ *- .* · b\d+(-c\d+)?( ·|$)/.test(l)).length).toBe(
      20,
    );
    expect(capped).toContain('## Layers: 20 of 620');
    expect(capped).toMatch(/^note: maxNodes is deprecated: .*at most 25 layers, maxChars 5000/m);
    // maxDepth 0 (old: the page alone) lists the top level
    expect(pageOverviewText(big, 'f', 'p', { maxDepth: 0 })).toContain('## Layers: 20 of 620');
  });
});

describe('pageOverviewText: guides, flips, layout grids, plugin data', () => {
  it('lists the page guides (board-relative too) and flags what the markup does not carry', () => {
    const p = {
      ...page,
      guides: {
        g1: { id: 'g1', axis: 'x', position: 24 },
        g2: { id: 'g2', axis: 'y', position: 44, frameId: 'board' },
      },
      // a namespace whose last key was removed stays as {} (as Penpot): not listed
      pluginData: { 'shared/my-plugin': { k: 'v' }, emptied: {} },
      objects: {
        ...page.objects,
        board: {
          ...board,
          flipX: true,
          grids: [{ type: 'column', display: true, params: { size: 12 } }],
          pluginData: { 'shared/my-plugin': { role: 'cta' }, legacy: { k: 'v' }, emptied: {} },
        },
      },
    } as unknown as Page;
    const out = pageOverviewText(p, 'f', 'p');
    expect(out).toContain('Guides: x=24 g1; y=44 ("Dashboard" +24) g2');
    expect(out).toContain('Page plugin data: my-plugin\n');
    expect(layerLine(out, 'board')).toMatch(
      /flipX grids:column×12 pluginData:my-plugin,:legacy · /,
    );
  });
});
