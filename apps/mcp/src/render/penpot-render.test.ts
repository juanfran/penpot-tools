import { describe, expect, it } from 'vitest';
import { parseRenderHtml } from './capabilities.ts';
import { solidPng } from './conformance-fixture.ts';
import {
  buildRenderQuery,
  cachePolicyFor,
  chooseRenderer,
  clampRegion,
  pageRegionIn,
  classifyRequest,
  errorCodeForStatus,
  fitToMaxSize,
  isMeaningfulFailure,
  layoutObjects,
  limitText,
  renderLimit,
  paintOrder,
  parsePenpotLocation,
  parseViewBox,
  PenpotRenderError,
  readPngSize,
  ROOT_ID,
  rootChildren,
  wasmRenderScale,
  type PlanShape,
} from './plan.ts';
import { decodePng, pixelAt } from './png.ts';

const local = parsePenpotLocation('http://localhost:3450');
const sub = parsePenpotLocation('https://example.com/penpot');

describe('parsePenpotLocation', () => {
  it('splits origin, base path and render URL', () => {
    expect(local).toEqual({
      origin: 'http://localhost:3450',
      basePath: '/',
      renderUrl: 'http://localhost:3450/render.html',
    });
    expect(sub).toEqual({
      origin: 'https://example.com',
      basePath: '/penpot/',
      renderUrl: 'https://example.com/penpot/render.html',
    });
  });

  it('rejects non-http URLs with a typed error', () => {
    expect(() => parsePenpotLocation('file:///etc/passwd')).toThrow(PenpotRenderError);
    expect(() => parsePenpotLocation('not a url')).toThrow(/Invalid Penpot base URL/);
  });
});

describe('classifyRequest', () => {
  it('adds auth only to same-origin API and asset requests', () => {
    expect(classifyRequest('http://localhost:3450/api/main/methods/get-page', local)).toBe('auth');
    expect(classifyRequest('http://localhost:3450/assets/by-file-media-id/x', local)).toBe('auth');
    expect(classifyRequest('http://localhost:3450/js/render.js?version=1', local)).toBe('pass');
    expect(classifyRequest('http://localhost:3450/internal/gfonts/css?family=x', local)).toBe(
      'pass',
    );
  });

  it('blocks other origins, other ports and paths outside the base path', () => {
    expect(classifyRequest('https://fonts.googleapis.com/css', local)).toBe('block');
    expect(classifyRequest('http://localhost:3449/api/x', local)).toBe('block');
    expect(classifyRequest('https://example.com/other/api/x', sub)).toBe('block');
    expect(classifyRequest('https://example.com/penpot/api/x', sub)).toBe('auth');
    expect(classifyRequest('garbage', local)).toBe('block');
  });
});

describe('cachePolicyFor', () => {
  it('reuses content-addressed responses', () => {
    expect(
      cachePolicyFor('http://localhost:3450/internal/gfonts/font/inter/v1/a.woff2', local),
    ).toBe('immutable');
    expect(
      cachePolicyFor(
        'http://localhost:3450/assets/by-file-media-id/08e7d139-a774-812a-8009-01c2528f1cdb',
        local,
      ),
    ).toBe('immutable');
    expect(cachePolicyFor('http://localhost:3450/js/render.js?version=2.12.0-abc', local)).toBe(
      'immutable',
    );
  });

  it('a version in the path (Penpot 2.21) is one in the query; a folder of a dev build is not', () => {
    const policy = (path: string) => cachePolicyFor(`http://localhost:3450/${path}`, local);
    expect(policy('js/2.21.0-1766620800/render.js')).toBe('immutable');
    expect(policy('js/2.21.0-RC1-1766620800/render-wasm.wasm')).toBe('immutable');
    expect(policy('js/worker/main.js')).toBe('none');
    expect(policy('js/cljs-runtime/cljs.core.js')).toBe('none');
  });

  it('revalidates dev wasm and never caches the API or the page', () => {
    expect(cachePolicyFor('http://localhost:3450/js/render-wasm.wasm?version=develop', local)).toBe(
      'revalidate',
    );
    expect(cachePolicyFor('http://localhost:3450/js/render.js?version=develop', local)).toBe(
      'none',
    );
    expect(cachePolicyFor('http://localhost:3450/api/main/methods/get-page', local)).toBe('none');
    expect(cachePolicyFor('http://localhost:3450/render.html?x=1', local)).toBe('none');
    expect(cachePolicyFor('https://cdn.example.com/a.woff2', local)).toBe('none');
  });
});

describe('buildRenderQuery', () => {
  it('builds the objects route for svg', () => {
    const q = new URLSearchParams(
      buildRenderQuery({
        fileId: 'f',
        pageId: 'p',
        objectIds: ['a', 'b'],
        renderer: 'svg',
        scale: 2,
      }),
    );
    expect(q.get('route')).toBe('objects');
    expect(q.getAll('object-id')).toEqual(['a', 'b']);
    expect(q.has('wasm')).toBe(false);
    expect(q.has('scale')).toBe(false);
  });

  it('passes wasm and scale for the wasm renderer', () => {
    const q = new URLSearchParams(
      buildRenderQuery({
        fileId: 'f',
        pageId: 'p',
        objectIds: ['a'],
        renderer: 'wasm',
        scale: 1.5,
      }),
    );
    expect(q.get('wasm')).toBe('true');
    expect(q.get('scale')).toBe('1.5');
  });

  it('rounds the wasm scale up for several objects (Penpot parses it as an integer)', () => {
    expect(wasmRenderScale(1.5, 1)).toBe(1.5);
    expect(wasmRenderScale(1.5, 2)).toBe(2);
    expect(wasmRenderScale(0.5, 3)).toBe(1);
  });
});

describe('chooseRenderer', () => {
  it('follows the team in auto mode', () => {
    expect(chooseRenderer('auto', ['render-wasm/v1'])).toBe('wasm');
    expect(chooseRenderer(undefined, ['components/v2'])).toBe('svg');
    expect(chooseRenderer(undefined, undefined)).toBe('svg');
    expect(chooseRenderer('svg', ['render-wasm/v1'])).toBe('svg');
    expect(chooseRenderer('wasm', [])).toBe('wasm');
  });
});

describe('errorCodeForStatus', () => {
  it('maps HTTP statuses', () => {
    expect(errorCodeForStatus(401)).toBe('unauthorized');
    expect(errorCodeForStatus(403)).toBe('unauthorized');
    expect(errorCodeForStatus(404)).toBe('not-found');
    expect(errorCodeForStatus(502)).toBe('unavailable');
  });
});

describe('page structure', () => {
  const objects: Record<string, PlanShape> = {
    [ROOT_ID]: { id: ROOT_ID, shapes: ['a', 'h', 'b'] },
    a: { id: 'a', shapes: ['a1', 'a2'] },
    a1: { id: 'a1' },
    a2: { id: 'a2' },
    h: { id: 'h', hidden: true },
    b: { id: 'b' },
  };

  it('lists visible top-level shapes in paint order', () => {
    expect(rootChildren(objects)).toEqual(['a', 'b']);
    expect(rootChildren({})).toEqual([]);
  });

  it('sorts arbitrary ids into paint order', () => {
    expect(paintOrder(['b', 'a2', 'a'], objects)).toEqual(['a', 'a2', 'b']);
  });
});

describe('layoutObjects', () => {
  it('places objects at canvas positions, viewBox offsets included', () => {
    const layout = layoutObjects([
      { id: 'board', x: 100, y: 80, vbX: 0, vbY: 0, width: 400, height: 300 },
      // A shadow made Penpot's box start 20px up-left of the selrect.
      { id: 'side', x: 560, y: 80, vbX: -20, vbY: -20, width: 180, height: 140 },
    ]);
    expect(layout.bounds).toEqual({ x: 100, y: 60, width: 620, height: 320 });
    expect(layout.placements).toEqual([
      { id: 'board', left: 0, top: 20, width: 400, height: 300 },
      { id: 'side', left: 440, top: 0, width: 180, height: 140 },
    ]);
  });

  it('refuses an empty list', () => {
    expect(() => layoutObjects([])).toThrow(PenpotRenderError);
  });
});

describe('parseViewBox', () => {
  it('parses Penpot viewBoxes', () => {
    expect(parseViewBox('0 0 400 300')).toEqual({ x: 0, y: 0, width: 400, height: 300 });
    expect(parseViewBox('-20,-20 180 140')).toEqual({ x: -20, y: -20, width: 180, height: 140 });
    expect(parseViewBox(null)).toBeNull();
    expect(parseViewBox('0 0 x 1')).toBeNull();
  });
});

describe('clampRegion', () => {
  it('fills missing sides to the edge and clamps to the content', () => {
    expect(clampRegion({}, 400, 300)).toEqual({ x: 0, y: 0, width: 400, height: 300 });
    expect(clampRegion({ y: 100 }, 400, 300)).toEqual({ x: 0, y: 100, width: 400, height: 200 });
    expect(clampRegion({ x: 350, width: 100, height: 50 }, 400, 300)).toEqual({
      x: 350,
      y: 0,
      width: 50,
      height: 50,
    });
  });

  it('refuses a window past the edge or a negative side', () => {
    expect(() => clampRegion({ y: 300 }, 400, 300)).toThrow(/outside the content \(400×300/);
    expect(() => clampRegion({ x: -1 }, 400, 300)).toThrow(/region.x must be/);
  });
});

describe('pageRegionIn', () => {
  const bounds = { x: -10, y: 0, width: 2410, height: 844 };
  it('a page box as a window of the content, clipped to it', () => {
    expect(pageRegionIn({ x: 84, y: -16, width: 422, height: 876 }, bounds)).toEqual({
      x: 94,
      y: 0,
      width: 422,
      height: 844,
    });
  });
  it('nothing to cut (covers it) or nothing left (misses it): undefined', () => {
    expect(pageRegionIn({ x: -20, y: -20, width: 3000, height: 900 }, bounds)).toBeUndefined();
    expect(pageRegionIn({ x: 5000, y: 0, width: 10, height: 10 }, bounds)).toBeUndefined();
  });
});

describe('fitToMaxSize', () => {
  it('keeps the size when it fits', () => {
    expect(fitToMaxSize(400, 300, 2)).toEqual({
      fit: 1,
      effectiveScale: 2,
      pixelWidth: 800,
      pixelHeight: 600,
    });
  });

  it('shrinks to the largest side', () => {
    const r = fitToMaxSize(400, 300, 1, 200);
    expect(r.pixelWidth).toBe(200);
    expect(r.pixelHeight).toBe(150);
    expect(r.effectiveScale).toBeCloseTo(0.5);
  });

  it('fits each axis on its own: a width cap is not lost to a larger height cap', () => {
    // get_screenshot({maxWidth: 800}) of a 1280×989 board (default maxHeight 2000)
    const r = fitToMaxSize(1280, 989, 1, { width: 800, height: 2000 });
    expect([r.pixelWidth, r.pixelHeight]).toEqual([800, 618]);
    expect(r.effectiveScale).toBeCloseTo(0.625);
    const tall = fitToMaxSize(400, 3000, 1, { width: 1600, height: 2000 });
    expect([tall.pixelWidth, tall.pixelHeight]).toEqual([267, 2000]);
  });

  it('caps from the options: maxSize bounds both axes, the smaller cap wins per axis', () => {
    expect(renderLimit({})).toBeUndefined();
    expect(renderLimit({ maxSize: 200 })).toEqual({ width: 200, height: 200 });
    expect(renderLimit({ maxWidth: 800, maxHeight: 2000 })).toEqual({ width: 800, height: 2000 });
    expect(renderLimit({ maxSize: 500, maxWidth: 800 })).toEqual({ width: 500, height: 500 });
    expect(renderLimit({ maxHeight: 300 })).toEqual({ height: 300 });
  });

  it('the shrink note names the options the caller set', () => {
    expect(limitText({ maxSize: 200 })).toBe('maxSize 200');
    expect(limitText({ maxWidth: 800, maxHeight: 2000 })).toBe('maxWidth 800 × maxHeight 2000');
    expect(limitText({ maxSize: 500, maxHeight: 300 })).toBe('maxSize 500 × maxHeight 300');
    expect(limitText({})).toBe('the size caps');
  });

  it('throws too-large past the PNG limits', () => {
    const err = (() => {
      try {
        fitToMaxSize(20000, 20000, 2);
      } catch (e) {
        return e;
      }
    })();
    expect(err).toBeInstanceOf(PenpotRenderError);
    expect((err as PenpotRenderError).code).toBe('too-large');
  });
});

describe('isMeaningfulFailure', () => {
  it('flags data, assets, fonts and wasm, not build noise', () => {
    expect(isMeaningfulFailure('http://localhost:3450/api/main/methods/get-page', local)).toBe(
      true,
    );
    expect(isMeaningfulFailure('http://localhost:3450/internal/gfonts/font/a.woff2', local)).toBe(
      true,
    );
    expect(isMeaningfulFailure('http://localhost:3450/js/config-render.js', local)).toBe(false);
  });

  it('a font request the page aborted is not a failure (complete renders carried the note)', () => {
    const css = 'http://localhost:3450/internal/gfonts/css?family=Fraunces:600';
    expect(isMeaningfulFailure(css, local, 'net::ERR_ABORTED')).toBe(false);
    expect(isMeaningfulFailure(css, local, 'net::ERR_CONNECTION_REFUSED')).toBe(true);
    expect(
      isMeaningfulFailure(
        'http://localhost:3450/api/main/methods/get-file',
        local,
        'net::ERR_ABORTED',
      ),
    ).toBe(true);
  });
});

describe('PNG helpers', () => {
  it('reads the size and pixels of a PNG', () => {
    const png = solidPng(3, 2, [255, 0, 255]);
    expect(readPngSize(png)).toEqual({ width: 3, height: 2 });
    const img = decodePng(png);
    expect([img.width, img.height]).toEqual([3, 2]);
    expect(pixelAt(img, 2, 1)).toEqual([255, 0, 255, 255]);
  });

  it('rejects non-PNG data', () => {
    expect(() => readPngSize(Buffer.from('hello world, not a png at all'))).toThrow('Not a PNG');
  });
});

describe('parseRenderHtml', () => {
  it('recognises Penpot render.html and its version', () => {
    const html = `<script>globalThis.penpotVersion = "2.12.0";</script>
      <script type="module">import { init } from "./js/render.js"; init();</script>`;
    expect(parseRenderHtml(html)).toEqual({ isRenderPage: true, version: '2.12.0' });
    expect(parseRenderHtml(html.replace('./js/', './js/2.12.0-1/')).isRenderPage).toBe(true);
    expect(parseRenderHtml('<html>login</html>').isRenderPage).toBe(false);
  });
});
