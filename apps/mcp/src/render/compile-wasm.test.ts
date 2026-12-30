/**
 * The scripts run on a waiting `render.html`, on both layouts of Penpot's
 * build: `js/*.js?version=` and `js/<version>/*.js` (≥ 2.21, as
 * `frontend/scripts/asset-paths.js` writes them). Among them the compiled wasm
 * module kept for Penpot's loader (`COMPILE_WASM_SOURCE`).
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from '@penpot-tools/chromium';
import { renderChromium } from './browser.ts';
import {
  callInPage,
  COMPILE_WASM_SOURCE,
  MODULE_READY_SOURCE,
  TRIGGER_SOURCE,
} from './page-scripts.ts';

const EMPTY_MODULE = Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
// as emscripten's loader does it
const LOADER = `export default async (href) => {
  const r = await WebAssembly.instantiateStreaming(fetch(href, { credentials: 'same-origin' }), {});
  return r.instance instanceof WebAssembly.Instance && r.module instanceof WebAssembly.Module;
};`;
const RENDER = `export const init = () => { globalThis.inits = (globalThis.inits || 0) + 1; };`;
const page = (dir: string, imports: string) =>
  `<script type="importmap">{"imports":{${imports}}}</script>
   <script type="module">
      import { init } from "${dir}render.js";
      init();
   </script>`;
const PAGES: Record<string, string> = {
  '/render.html': page(
    './js/',
    '"./js/render.js":"./js/render.js?version=1","./js/render-wasm.js":"./js/render-wasm.js?version=1"',
  ),
  '/v/render.html': page('./js/2.21.0-1/', ''),
};
const chromium = renderChromium('compile wasm test');
let browser: Browser;
let server: Server;
let base = '';
let served: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = new URL(req.url!, 'http://x').pathname;
    served.push(path);
    const [type, body] = path.endsWith('.wasm')
      ? ['application/wasm', EMPTY_MODULE]
      : path.endsWith('.js')
        ? ['text/javascript', path.endsWith('/render.js') ? RENDER : LOADER]
        : ['text/html', PAGES[path] ?? '<p>'];
    res.writeHead(200, { 'content-type': type as string }).end(body);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.browser();
}, 60_000);
afterAll(async () => {
  await chromium.close();
  server.close();
});

describe.each([
  ['js/*.js?version=', '/render.html', 'js/', '?version=1'],
  ['js/<version>/*.js', '/v/render.html', 'js/2.21.0-1/', ''],
])('%s', (_layout, path, dir, query) => {
  it('the loader gets its instance without the binary being fetched or compiled again', async () => {
    const page = await browser.newPage();
    await page.goto(base + path);
    served = [];
    expect(await callInPage(page, COMPILE_WASM_SOURCE)).toBe(true);
    const load = (href: string) =>
      page.evaluate(
        `import('./${dir}render-wasm.js').then((m) => m.default(${JSON.stringify(href)}))`,
      );
    const wasm = `${dir}render-wasm.wasm${query}`;
    expect(await load(wasm)).toBe(true);
    expect(await load(new URL(wasm, base + path).href)).toBe(true);
    expect(served.filter((p) => p.endsWith('.wasm'))).toHaveLength(1);
    // any other one goes to the network
    expect(await load('js/other.wasm')).toBe(true);
    expect(served.filter((p) => p.endsWith('.wasm'))).toHaveLength(2);
    await page.close();
  });

  it("a render is started through the page's own module", async () => {
    const page = await browser.newPage();
    await page.goto(base + path);
    expect(await callInPage(page, MODULE_READY_SOURCE)).toBe(true);
    await callInPage(page, TRIGGER_SOURCE, 'route=objects');
    expect(await page.evaluate('[globalThis.inits, location.search]')).toEqual([
      2,
      '?route=objects',
    ]);
    await page.close();
  });
});

it('a page without the module is left as it is', async () => {
  const page = await browser.newPage();
  await page.goto(`${base}/other.html`);
  expect(await callInPage(page, COMPILE_WASM_SOURCE)).toBe(false);
  await page.close();
});
