/** The compiled wasm module a waiting page keeps for Penpot's loader (`COMPILE_WASM_SOURCE`). */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Browser } from '@penpot-tools/chromium';
import { renderChromium } from './browser.ts';
import { callInPage, COMPILE_WASM_SOURCE } from './page-scripts.ts';

const EMPTY_MODULE = Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
// as emscripten's loader does it
const LOADER = `export default async (href) => {
  const r = await WebAssembly.instantiateStreaming(fetch(href, { credentials: 'same-origin' }), {});
  return r.instance instanceof WebAssembly.Instance && r.module instanceof WebAssembly.Module;
};`;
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
        ? ['text/javascript', LOADER]
        : [
            'text/html',
            path === '/render.html'
              ? '<script type="importmap">{"imports":{"./js/render-wasm.js":"./js/render-wasm.js?version=1"}}</script>'
              : '<p>',
          ];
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

it('the loader gets its instance without the binary being fetched or compiled again', async () => {
  const page = await browser.newPage();
  await page.goto(`${base}/render.html`);
  served = [];
  expect(await callInPage(page, COMPILE_WASM_SOURCE)).toBe(true);
  const load = (href: string) =>
    page.evaluate(`import('./js/render-wasm.js').then((m) => m.default(${JSON.stringify(href)}))`);
  expect(await load('js/render-wasm.wasm?version=1')).toBe(true);
  expect(await load(`${base}/js/render-wasm.wasm?version=1`)).toBe(true);
  expect(served.filter((p) => p.endsWith('.wasm'))).toHaveLength(1);
  // any other one goes to the network
  expect(await load('js/other.wasm')).toBe(true);
  expect(served.filter((p) => p.endsWith('.wasm'))).toHaveLength(2);
  await page.close();
});

it('a page without the module is left as it is', async () => {
  const page = await browser.newPage();
  await page.goto(`${base}/other.html`);
  expect(await callInPage(page, COMPILE_WASM_SOURCE)).toBe(false);
  await page.close();
});
