/**
 * Run by `keep-names.integration.test.ts` under tsx, whose esbuild
 * `keepNames` wraps every named function in an `__name(...)` call: a named
 * helper inside a `page.evaluate` callback then throws in the page
 * (`__name is not defined`). Every in-page path of `measureHtml` runs here.
 */
import { measureHtml } from '../measure/headless.ts';

const html = `<div data-name="Set" data-main style="display:flex;gap:4px"><span>a</span></div><header style="height:10px;background:#000"></header><main style="height:10px"><p>Hi</p></main><ul><li>one</li></ul>`;
const base = { html, autoLoadFonts: false } as const;

await measureHtml({
  ...base,
  tops: { mode: 'page', at: { x: 0, y: 0 }, gap: 100, page: 1440, docName: 'Page' },
});
await measureHtml({
  ...base,
  tops: { mode: 'hug', width: 400, stretch: true },
  container: { width: 400, height: 300, layout: true },
});
await measureHtml({
  ...base,
  html: `<div style="position:absolute;left:10px;top:10px;width:5px;height:5px"></div>${html}`,
  container: { width: 400, height: 300 },
});
await measureHtml({ ...base, sizeOverrides: [{ path: [0], width: 50, noShrink: true }] });
process.stdout.write('keep-names ok\n');
process.exit(0);
