/**
 * get_html's `maxChars`: past it an outline (parts with ids, sizes and the
 * calls that fetch them) instead of cut markup; the cleanup notes once per
 * session.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { recipeFile, type RecipeFixture } from './fixture.ts';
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

    const res = await h!.callTool('get_html', { shapeId: fx.ids.card, maxChars: 1200 });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).not.toMatch(/## HTML|<div/);
    expect(res.text).toMatch(/## Outline \(the code is ~[\d.]+k chars/);
    // one line per part with its id, the chips' row among them
    expect(res.text).toMatch(
      new RegExp(`- .* · frame \\d+×\\d+ · ~[\\d.]+k chars · id ${fx.ids.chips}`),
    );
    expect(res.text).toContain(
      `get_html(${JSON.stringify({ fileId: fx.file.id, pageId: fx.file.pageId, shapeId: fx.ids.chips })})`,
    );
    expect(res.text).toContain('"maxChars":0');

    // a part's own call repeats format/styling
    const jsx = await h!.callTool('get_html', {
      shapeId: fx.ids.card,
      format: 'jsx',
      styling: 'tailwind',
      maxChars: 500,
    });
    expect(jsx.text).toMatch(/## Outline/);
    expect(jsx.text).toContain('"format":"jsx","styling":"tailwind","maxChars":0})');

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
    expect(res.text).toMatch(/"shapeId":"[^"]+","editable":true\}\)/);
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
  });
});
