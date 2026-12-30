/**
 * Penpot renders are cached by what they show: the same revision, page,
 * layers, window and size come back without a second render; another
 * revision (or anything else in the key) renders again.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EngineContext } from './runtime.ts';

const renders = vi.hoisted(() => ({
  count: 0,
  extra: {} as { fitNote?: string; warnings?: string[] },
}));

vi.mock('./render/capabilities.ts', () => ({
  canRenderWithPenpot: async () => ({ ok: true }),
}));
vi.mock('./render/penpot-render.ts', () => ({
  isPenpotRenderError: () => false,
  prewarmPenpotRenderer: async () => true,
  renderWithPenpot: async () => {
    renders.count++;
    // a 1×1 PNG with its IHDR size where shots.ts reads it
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
      timings: { totalMs: 1234, warm: true, phases: {} },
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
