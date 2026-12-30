/**
 * get_html's `maxChars`: past it an outline (parts with ids, sizes and the
 * calls that fetch them) instead of cut markup; the cleanup notes once per
 * session.
 */
import type { Page, Shape } from '@penpot-tools/converter/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { editableSizes, outline, SizeCache } from '../outline.ts';
import { dashboardFile, recipeFile, type RecipeFixture } from './fixture.ts';
import { createTestServer, type TestServer } from './test-server.ts';

let h: TestServer | undefined;
let fx: RecipeFixture;

afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function setup(): Promise<TestServer> {
  fx = recipeFile();
  h = await createTestServer({ files: [fx.file] });
  return h;
}

describe('get_html maxChars', () => {
  it('over the budget: an outline of the parts and the calls that fetch them, nothing cut', async () => {
    await setup();
    const full = await h!.callTool('get_html', { shapeId: fx.ids.card, maxChars: 0 });
    expect(full.isError, full.text).toBe(false);
    expect(full.text).toMatch(/## HTML/);

    const res = await h!.callTool('get_html', { shapeId: fx.ids.card, maxChars: 1500 });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).not.toMatch(/## HTML|<div/);
    expect(res.text).toMatch(/## Outline \(the code is ~[\d.]+k chars/);
    // one line per part with its id, the chips' row among them
    expect(res.text).toMatch(
      new RegExp(`- .* · frame \\d+×\\d+ · ~[\\d.]+k chars · id ${fx.ids.chips}`),
    );
    expect(res.text).toContain(
      // a budget other than the default goes with the part's call
      `get_html(${JSON.stringify({ fileId: fx.file.id, pageId: fx.file.pageId, shapeId: fx.ids.title, maxChars: 1500 })})`,
    );
    expect(res.text).toContain('"maxChars":0');
    // every part the outline calls fetchable comes back as code within the budget
    const example = JSON.parse(/^`get_html\((\{.*?\})\)` = /m.exec(res.text)![1]!) as object;
    const ids = [...res.text.matchAll(/^ *- .* · id (\S+)$/gm)].map((m) => m[1]!);
    expect(ids.length).toBeGreaterThan(1);
    for (const shapeId of ids) {
      const part = await h!.callTool('get_html', { ...example, shapeId });
      expect(part.text, shapeId).toMatch(/## HTML/);
      expect(part.text.length).toBeLessThanOrEqual(1500);
    }

    // a part's own call repeats format/styling
    const jsx = await h!.callTool('get_html', {
      shapeId: fx.ids.card,
      format: 'jsx',
      styling: 'tailwind',
      maxChars: 1000,
    });
    expect(jsx.text).not.toMatch(/## JSX/);
    // (in the components mode the size was measured in)
    expect(jsx.text).toMatch(
      /"format":"jsx","styling":"tailwind","maxChars":0(?:,"components":"reference")?\}\)/,
    );

    // within the default budget: the code
    const small = await h!.callTool('get_html', { shapeId: fx.ids.chips });
    expect(small.text).toMatch(/## HTML/);
  });

  it('editable markup over the budget: an outline whose calls stay editable', async () => {
    await setup();
    const res = await h!.callTool('get_html', {
      shapeId: fx.ids.card,
      editable: true,
      maxChars: 1300,
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).not.toMatch(/^<!-- penpot/);
    expect(res.text).toMatch(/## Outline/);
    expect(res.text).toMatch(/"shapeId":"[^"]+","editable":true,"maxChars":\d+\}\)/);
  });

  it('the cleanup notes come with the first code of the session only', async () => {
    await setup();
    const first = await h!.callTool('get_html', { shapeId: fx.ids.card });
    expect(first.text).toMatch(/## Notes/);
    const second = await h!.callTool('get_html', { shapeId: fx.ids.chips });
    expect(second.isError, second.text).toBe(false);
    expect(second.text).not.toMatch(/## Notes/);
  });
});

describe('get_page_overview compatibility', () => {
  it('still takes the deprecated maxNodes (and maxDepth 0), with a note', async () => {
    await setup();
    const res = await h!.callTool('get_page_overview', { maxNodes: 2, maxDepth: 0 });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/^note: maxNodes is deprecated/m);
    expect(res.text).toMatch(/## Layers: [12] of \d+/);
    // accepted, not listed
    const tool = (await h!.client.listTools()).tools.find((t) => t.name === 'get_page_overview')!;
    expect(Object.keys((tool.inputSchema as { properties: object }).properties)).not.toContain(
      'maxNodes',
    );
  });
});

describe('outline', () => {
  const shape = (id: string, parentId: string, type: string, shapes: string[] = []) =>
    ({
      id,
      parentId,
      frameId: parentId,
      type,
      name: id,
      shapes,
      selrect: { x: 0, y: 0, width: 100, height: 50 },
    }) as unknown as Shape;
  const ROOT = '00000000-0000-0000-0000-000000000000';
  const page = {
    id: 'p',
    name: 'Page',
    objects: {
      [ROOT]: shape(ROOT, ROOT, 'frame', ['board']),
      board: shape('board', ROOT, 'frame', ['small', 'text', 'deep']),
      small: shape('small', 'board', 'rect'),
      text: shape('text', 'board', 'text'),
      deep: shape('deep', 'board', 'frame', ['d1']),
      d1: shape('d1', 'deep', 'frame', ['d2']),
      d2: shape('d2', 'd1', 'frame', ['d3']),
      d3: shape('d3', 'd2', 'rect'),
    },
  } as unknown as Page;
  const base = { page, fileId: 'f', pageId: 'p', total: 20_000, maxChars: 3000, args: {} };
  const sizes = {
    board: 19_000,
    small: 1200,
    text: 9000,
    deep: 9000,
    d1: 9000,
    d2: 9000,
    d3: 9000,
  };

  it('lists a part to fetch only when its size bound fits; one in between is flagged', async () => {
    // small: 1200 + 400 around = 1.6k, ×1.25 = 2k ≤ 3000: fits unmeasured
    const lean = await outline({ ...base, sizeByShapeId: sizes });
    expect(lean).toMatch(/- small · rect 100×50 · ~1\.6k chars · id small\n/);
    expect(lean).toContain('"shapeId":"small"');
    expect(lean).toMatch(/Every part without a flag fits maxChars 3000/);
    // with 2000 around it: 3.2k, maybe over; nothing measures it
    const heavy = await outline({ ...base, sizeByShapeId: sizes, overhead: () => 2000 });
    expect(heavy).toMatch(/~3\.2k chars · id small · may be over budget \(estimate\), one piece/);
    expect(heavy).not.toContain('"shapeId":"small"');
    expect(heavy).toMatch(/"may be over budget" sizes are estimates/);
  });

  it('follows a chain of single parts; the depth limit counts only levels that split', async () => {
    const text = await outline({ ...base, sizeByShapeId: sizes });
    expect(text).toMatch(/- text · text .* · over budget, one piece/);
    // deep → d1 → d2 → d3: one part per level, none of them counts
    expect(text).toMatch(/- d3 · rect .* · over budget, one piece/);
    expect(text).toMatch(/\n2 part\(s\) over the budget in one piece \(an icon, a long text…\)/);
    // a tree that splits at every level is cut after 4 of them
    const objects: Record<string, Shape> = { [ROOT]: shape(ROOT, ROOT, 'frame', ['x0']) };
    const big: Record<string, number> = {};
    let parent = 'x0';
    objects['x0'] = shape('x0', ROOT, 'frame', []);
    big['x0'] = 50_000;
    for (let i = 1; i <= 6; i++) {
      const [x, y] = [`x${i}`, `y${i}`];
      (objects[parent] as { shapes: string[] }).shapes = [x, y];
      objects[x] = shape(x, parent, 'frame', []);
      objects[y] = shape(y, parent, 'rect');
      big[x] = big[y] = 9000;
      parent = x;
    }
    const split = await outline({
      ...base,
      page: { ...page, objects } as unknown as Page,
      sizeByShapeId: big,
    });
    expect(split).toMatch(/- x2 · frame .* · over budget, parts below/);
    expect(split).toMatch(/- x3 · frame .* · over budget, get_html it for its parts/);
    expect(split).not.toMatch(/id x4/);
    expect(split).toMatch(/1 part\(s\) over the budget with parts not listed: get_html one/);
  });

  it('a 25-deep chain of single parts is outlined to its end in one call', async () => {
    const objects: Record<string, Shape> = { [ROOT]: shape(ROOT, ROOT, 'frame', ['c0']) };
    const chain: Record<string, number> = {};
    for (let i = 0; i <= 25; i++) {
      objects[`c${i}`] = shape(
        `c${i}`,
        i ? `c${i - 1}` : ROOT,
        i < 25 ? 'frame' : 'text',
        i < 25 ? [`c${i + 1}`] : [],
      );
      chain[`c${i}`] = 9000;
    }
    const text = await outline({
      ...base,
      page: { ...page, objects } as unknown as Page,
      sizeByShapeId: chain,
      maxChars: 6000,
    });
    expect(text).toMatch(/- c25 · text .* · over budget, one piece/);
  });

  it('the outline itself fits maxChars: fewer lines, the shallowest first, and it says so', async () => {
    const objects: Record<string, Shape> = {};
    const many: Record<string, number> = {};
    const kids = Array.from({ length: 200 }, (_, i) => `part-${i}`);
    objects[ROOT] = shape(ROOT, ROOT, 'frame', kids);
    for (const id of kids) {
      objects[id] = shape(id, ROOT, 'frame', [`${id}-in`]);
      objects[`${id}-in`] = shape(`${id}-in`, id, 'rect');
      many[id] = 5000;
      many[`${id}-in`] = 4000;
    }
    for (const maxChars of [4000, 8000]) {
      const text = await outline({
        ...base,
        page: { ...page, objects } as unknown as Page,
        sizeByShapeId: many,
        maxChars,
        total: 1_000_000,
        reserved: 300,
      });
      expect(text.length + 300, `${maxChars}`).toBeLessThanOrEqual(maxChars);
      expect(text).toMatch(
        maxChars === 4000
          ? /more part\(s\) not listed \(to keep this answer within maxChars 4000\)/
          : /more part\(s\) not listed \(the outline shows at most 60 lines\)/,
      );
      // top-level parts come before what is inside them
      expect(text).toMatch(/- part-0 · /);
    }
  });

  it('a layer with no parts, over the budget, is one piece', async () => {
    const text = await outline({ ...base, targetId: 'd3', sizeByShapeId: sizes, total: 54_000 });
    expect(text).toMatch(/## One piece \(~54k chars/);
    expect(text).toContain('"shapeId":"d3","maxChars":0');
    expect(text).not.toMatch(/No visible parts|No part fits/);
  });

  it('measured sizes are kept: a repeat call measures nothing and lists the same', async () => {
    const cache = new SizeCache();
    const asked: string[] = [];
    const measure = async (id: string) => {
      asked.push(id);
      return 2900;
    };
    const open = { ...sizes, small: 2200 };
    const first = await outline({
      ...base,
      sizeByShapeId: open,
      measure,
      cache: cache.scoped('a'),
    });
    const again = await outline({
      ...base,
      sizeByShapeId: open,
      measure,
      cache: cache.scoped('a'),
    });
    expect(asked).toEqual(['small']);
    expect(again).toBe(first);
    // another scope (revn, options) measures again
    await outline({ ...base, sizeByShapeId: open, measure, cache: cache.scoped('b') });
    expect(asked).toEqual(['small', 'small']);
  });

  it('measures the parts the bounds leave open, closest to the budget first', async () => {
    // small: 2200 + 400 = 2.6k is open (×1.25 > 3000, ×0.75 ≤ 3000); text
    // (9.4k) is over for sure: never measured
    const asked: string[] = [];
    const measure = async (id: string) => {
      asked.push(id);
      return 3200;
    };
    const open = { ...sizes, small: 2200 };
    const text = await outline({ ...base, sizeByShapeId: open, measure });
    expect(asked).toEqual(['small']);
    expect(text).toMatch(/~3\.2k chars · id small · over budget, one piece/);
    expect(text).not.toContain('"shapeId":"small"');
    const fits = await outline({ ...base, sizeByShapeId: open, measure: async () => 2900 });
    expect(fits).toMatch(/~2\.9k chars · id small\n/);
    expect(fits).toContain('"shapeId":"small"');
    // a part that cannot be measured stays flagged
    const failed = await outline({
      ...base,
      sizeByShapeId: open,
      measure: () => Promise.reject(new Error('x')),
    });
    expect(failed).toMatch(/id small · may be over budget/);
  });

  it("measuring stops at the caller's deadline, after a short minimum", async () => {
    // twelve open parts (2.6k each at maxChars 3000), each measure 100 ms
    const ids = Array.from({ length: 12 }, (_, i) => `p${i}`);
    const wide = {
      ...page,
      objects: {
        [ROOT]: shape(ROOT, ROOT, 'frame', ['board']),
        board: shape('board', ROOT, 'frame', ids),
        ...Object.fromEntries(ids.map((id) => [id, shape(id, 'board', 'rect')])),
      },
    } as unknown as Page;
    const sizeByShapeId = { board: 40_000, ...Object.fromEntries(ids.map((id) => [id, 2200])) };
    let now = 1_000_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const measuredWith = async (deadline?: number) => {
        let n = 0;
        await outline({
          ...base,
          page: wide,
          sizeByShapeId,
          deadline,
          measure: async () => {
            n++;
            now += 100;
            return 2000;
          },
        });
        return n;
      };
      // no deadline: the outline's own 900 ms
      expect(await measuredWith()).toBe(10);
      // the builds before it took the time: 250 ms still
      expect(await measuredWith(now - 1)).toBe(3);
      // in between: up to the deadline
      expect(await measuredWith(now + 500)).toBe(6);
    } finally {
      clock.mockRestore();
    }
  });
});

describe('editableSizes', () => {
  it("counts a text's content lines (even at column 0) into its element", () => {
    const markup = [
      '<div data-id="a">',
      ' <p data-id="t">',
      'x'.repeat(5000),
      'second line',
      ' </p>',
      ' <div data-id="b">',
      '  <span data-id="c"></span>',
      ' </div>',
      '</div>',
    ].join('\n');
    const sizes = editableSizes(markup);
    expect(sizes['a']).toBe(markup.length + 1);
    expect(sizes['t']).toBeGreaterThan(5000);
    expect(sizes['t']).toBeLessThan(5100);
    expect(sizes['b']).toBeLessThan(100);
    expect(sizes['c']).toBeLessThan(60);
  });
});

describe('get_html outline contract (dashboard page)', () => {
  const LINE = /^\s*- (.*) · \w+ \d+×\d+ · ~([\d.]+)k chars · id ([0-9a-f-]+)(.*)$/gm;
  it.each([
    ['css', {}],
    ['tailwind', { styling: 'tailwind' }],
    ['jsx', { format: 'jsx' }],
    ['editable', { editable: true }],
  ] as const)(
    '%s: every part listed to fetch comes back as code at that maxChars; "over budget" is over',
    async (_, mode) => {
      const file = dashboardFile();
      h = await createTestServer({ files: [file] });
      const page = { fileId: file.id, pageId: file.pageId, ...mode };
      const whole = await h.callTool('get_html', { ...page, maxChars: 0 });
      expect(whole.text.length).toBeGreaterThan(40_000);
      for (const budget of [4000, 8000, 15000, 40000]) {
        const res = await h.callTool('get_html', { ...page, maxChars: budget });
        // components defined once fit where the inline code does not: that code, within budget
        if (
          res.text.startsWith('note: components: "reference"') &&
          !res.text.includes('## Outline')
        ) {
          expect(res.text.length, `${budget} reference`).toBeLessThanOrEqual(budget);
          continue;
        }
        expect(res.text, `${budget}`).toMatch(/## Outline/);
        // the outline itself stays within the budget
        expect(res.text.length, `${budget} outline`).toBeLessThanOrEqual(budget);
        const lines = [...res.text.matchAll(LINE)].map((m) => ({ id: m[3]!, flag: m[4]! }));
        const listed = lines.filter((l) => !l.flag);
        expect(listed.length, `${budget}: parts to fetch`).toBeGreaterThan(0);
        for (const l of listed) {
          const part = await h.callTool('get_html', { ...page, shapeId: l.id, maxChars: budget });
          expect(part.text, `${budget} ${l.id}`).not.toMatch(/## Outline/);
          expect(part.text.length).toBeLessThanOrEqual(budget);
        }
        for (const l of lines.filter((x) => / · over budget/.test(x.flag))) {
          const part = await h.callTool('get_html', { ...page, shapeId: l.id, maxChars: 0 });
          expect(part.text.length, `${budget} over ${l.id}`).toBeGreaterThan(budget);
        }
      }
    },
    60_000,
  );
});

describe('SizeCache', () => {
  it('keeps the most recently used entries and forgets old ones', () => {
    let now = 0;
    const cache = new SizeCache(2, 1000, () => now);
    const a = cache.scoped('a');
    a.set('x', 1);
    a.set('y', 2);
    expect(a.get('x')).toBe(1); // x is now the most recent
    a.set('z', 3); // y goes
    expect(a.get('y')).toBeUndefined();
    expect(a.get('x')).toBe(1);
    expect(cache.scoped('b').get('x')).toBeUndefined();
    expect(cache.size).toBe(2);
    now = 2000;
    expect(a.get('z')).toBeUndefined();
  });
});

describe('outline below the smallest readable size', () => {
  const shape = (id: string, parentId: string, type: string, shapes: string[] = []) =>
    ({
      id,
      parentId,
      frameId: parentId,
      type,
      name: `Layer ${id}`,
      shapes,
      selrect: { x: 0, y: 0, width: 100, height: 50 },
    }) as unknown as Shape;
  const ROOT = '00000000-0000-0000-0000-000000000000';
  const kids = Array.from({ length: 30 }, (_, i) => `p${i}`);
  const objects: Record<string, Shape> = { [ROOT]: shape(ROOT, ROOT, 'frame', kids) };
  const sizes: Record<string, number> = {};
  for (const id of kids) {
    objects[id] = shape(id, ROOT, 'rect');
    sizes[id] = 9000;
  }
  const base = {
    page: { id: 'p', name: 'Page', objects } as unknown as Page,
    fileId: 'f',
    pageId: 'p',
    total: 270_000,
    sizeByShapeId: sizes,
    args: {},
  };
  const long = `# Page "P"\n## Components used\n${'- Card ×3 · main 0000\n'.repeat(40)}`;
  const short = '# Page "P"\n## Components used: 40 (120 copies); list_assets lists them';

  it('takes the shorter head, then fewer lines, to fit', async () => {
    const text = await outline({ ...base, maxChars: 1500, head: [long, short] });
    expect(text.length).toBeLessThanOrEqual(1500);
    expect(text.startsWith(short)).toBe(true);
    expect(text).toMatch(/## Outline/);
    expect(text).toMatch(/more part\(s\) not listed \(to keep this answer within maxChars 1500\)/);
  });

  it('the fallback answers fit too: no head, then the shortest line', async () => {
    for (const maxChars of [100, 250]) {
      const text = await outline({ ...base, maxChars, head: [long, short] });
      expect(text.length, `${maxChars}`).toBeLessThanOrEqual(maxChars);
      expect(text).toMatch(/too small/);
    }
    // a one-piece layer
    const leaf = await outline({ ...base, targetId: 'p0', maxChars: 120, head: [long, short] });
    expect(leaf.length).toBeLessThanOrEqual(120);
    expect(leaf).toMatch(/## One piece \(~270k chars.*\): fetch it with maxChars: 0\./);
  });

  it('says so in one line when even that does not fit', async () => {
    const text = await outline({ ...base, maxChars: 400, head: [long, short] });
    expect(text.length).toBeLessThanOrEqual(400);
    expect(text).toMatch(/maxChars 400 is too small even for an outline/);
    expect(text).toContain('get_page_overview({"fileId":"f","pageId":"p"})');
  });
});
