/**
 * Penpot renders are cached by what they show: the same revision, page,
 * layers, window and size come back without a second render; another
 * revision (or anything else in the key) renders again.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EngineContext } from './runtime.ts';

const renders = vi.hoisted(() => ({
  count: 0,
  opts: [] as Record<string, unknown>[],
  extra: {} as { fitNote?: string; warnings?: string[] },
}));

vi.mock('./render/capabilities.ts', () => ({
  canRenderWithPenpot: async () => ({ ok: true }),
}));
vi.mock('./render/penpot-render.ts', () => ({
  prewarmPenpotRenderer: async () => true,
  renderWithPenpot: async (opts: Record<string, unknown>) => {
    renders.count++;
    renders.opts.push(opts);
    // a 1×1 PNG
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    );
    return {
      png,
      width: 1,
      height: 1,
      scale: 1,
      content: { width: 1, height: 1 },
      renderer: 'wasm',
      objectIds: [],
      warnings: [],
      timings: { totalMs: 1234, warm: true },
      ...renders.extra,
    };
  },
}));

const { clearShotCache, takeShot } = await import('./shots.ts');

function ctx(revn: { n: number }): EngineContext {
  const file = () => ({
    revn: revn.n,
    data: { pagesIndex: { p: { objects: {} } } },
  });
  return {
    baseUrl: 'http://penpot.test',
    token: 't',
    store: { get: async () => file() },
  } as unknown as EngineContext;
}

beforeEach(() => {
  clearShotCache();
  renders.count = 0;
  renders.opts = [];
  renders.extra = {};
});

describe('render cache', () => {
  it('an identical call at the same revision is served from the cache', async () => {
    const revn = { n: 3 };
    const c = ctx(revn);
    const req = { ctx: c, fileId: 'f', pageId: 'p', ids: ['a'] };
    const first = await takeShot(req);
    expect(first.caption).toContain('Rendered by Penpot (wasm renderer, 1234 ms)');
    const again = await takeShot(req);
    expect(renders.count).toBe(1);
    expect(again.caption).toContain('same render as before (revn 3)');
    expect(again.output.base64).toBe(first.output.base64);
    // another window, size or layer set renders again
    await takeShot({ ...req, region: { x: 0, y: 0, width: 1, height: 1 } });
    await takeShot({ ...req, maxWidth: 800 });
    await takeShot({ ...req, ids: ['a', 'b'] });
    expect(renders.count).toBe(4);
    // a new revision renders again
    revn.n = 4;
    await takeShot(req);
    expect(renders.count).toBe(5);
    // and is cached at that revision in turn
    await takeShot(req);
    expect(renders.count).toBe(5);
  });

  it('keeps a render shrunk to fit, not one with warnings', async () => {
    const req = { ctx: ctx({ n: 1 }), fileId: 'f', pageId: 'p', ids: ['a'] };
    renders.extra = { fitNote: 'Shrunk to 1×1 px (0.500x) to fit maxWidth 1.' };
    const first = await takeShot(req);
    expect(first.caption).toContain('Shrunk to 1×1 px');
    expect((await takeShot(req)).caption).toContain('same render as before');
    expect(renders.count).toBe(1);

    renders.extra = { warnings: ['Font "X" failed to load in the Penpot render.'] };
    const other = { ...req, ids: ['b'] };
    expect((await takeShot(other)).caption).toContain('Font "X" failed');
    await takeShot(other);
    expect(renders.count).toBe(3);
  });
});

/**
 * maxWidth / maxHeight reach Penpot's renderer as two caps: the image fits
 * both (a 1280×989 board with maxWidth 800 is 800 px wide, not 1280 because
 * the default maxHeight 2000 is larger).
 */
describe('screenshot caps', () => {
  const c = ctx({ n: 1 });

  it('maxWidth and maxHeight are passed as separate caps', async () => {
    await takeShot({ ctx: c, fileId: 'f', pageId: 'p', ids: ['a'], maxWidth: 800 });
    expect(renders.opts.at(-1)).toMatchObject({ maxWidth: 800, maxHeight: 2000 });
    await takeShot({ ctx: c, fileId: 'f', pageId: 'p', ids: ['a'], maxHeight: 300 });
    expect(renders.opts.at(-1)).toMatchObject({ maxWidth: 1600, maxHeight: 300 });
  });

  it('an inline scale keeps them; lowered to fit, the caption says so', async () => {
    const shot = await takeShot({ ctx: c, fileId: 'f', pageId: 'p', ids: ['s'], scale: 3 });
    expect(renders.opts.at(-1)).toMatchObject({ scale: 3, maxWidth: 1600, maxHeight: 2000 });
    expect(shot.caption).toContain('scaled to 1.00x to fit');
    expect(shot.caption).not.toContain('shown scaled down');
  });

  it('a full-size render has no caps', async () => {
    await takeShot({ ctx: c, fileId: 'f', pageId: 'p', ids: ['b'], fullSize: true });
    expect(renders.opts.at(-1)!['maxWidth']).toBeUndefined();
    expect(renders.opts.at(-1)!['maxHeight']).toBeUndefined();
  });
});
