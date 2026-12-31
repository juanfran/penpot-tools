/**
 * get_screenshot's maxWidth / maxHeight reach Penpot's renderer as two
 * caps: the image fits both (a 1280×989 board with maxWidth 800 is 800 px
 * wide, not 1280 because the default maxHeight 2000 is larger).
 */
import { describe, expect, it, vi } from 'vitest';
import type { EngineContext } from './runtime.ts';

const seen = vi.hoisted(() => ({ opts: [] as Record<string, unknown>[] }));

vi.mock('./render/capabilities.ts', () => ({
  canRenderWithPenpot: async () => ({ ok: true }),
}));
vi.mock('./render/penpot-render.ts', () => ({
  isPenpotRenderError: () => false,
  prewarmPenpotRenderer: async () => true,
  renderWithPenpot: async (opts: Record<string, unknown>) => {
    seen.opts.push(opts);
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
      timings: { totalMs: 1, warm: true, phases: {} },
    };
  },
}));

const { clearShotCache, takeShot } = await import('./shots.ts');

const ctx = {
  baseUrl: 'http://penpot.test',
  token: 't',
  store: { get: async () => ({ revn: 1, data: { pagesIndex: { p: { objects: {} } } } }) },
} as unknown as EngineContext;

describe('screenshot caps', () => {
  it('maxWidth and maxHeight are passed as separate caps', async () => {
    clearShotCache();
    await takeShot({ ctx, fileId: 'f', pageId: 'p', ids: ['a'], maxWidth: 800 });
    expect(seen.opts.at(-1)).toMatchObject({ maxWidth: 800, maxHeight: 2000 });
    expect(seen.opts.at(-1)!['maxSize']).toBeUndefined();
    await takeShot({ ctx, fileId: 'f', pageId: 'p', ids: ['a'], maxHeight: 300 });
    expect(seen.opts.at(-1)).toMatchObject({ maxWidth: 1600, maxHeight: 300 });
  });

  it('an inline scale keeps them; lowered to fit, the caption says so', async () => {
    const shot = await takeShot({ ctx, fileId: 'f', pageId: 'p', ids: ['s'], scale: 3 });
    expect(seen.opts.at(-1)).toMatchObject({ scale: 3, maxWidth: 1600, maxHeight: 2000 });
    expect(shot.caption).toContain('scaled to 1.00x to fit');
    expect(shot.caption).not.toContain('shown scaled down');
  });

  it('a full-size render has no caps', async () => {
    await takeShot({ ctx, fileId: 'f', pageId: 'p', ids: ['b'], fullSize: true });
    expect(seen.opts.at(-1)!['maxWidth']).toBeUndefined();
    expect(seen.opts.at(-1)!['maxHeight']).toBeUndefined();
  });
});
