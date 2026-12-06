/**
 * Read bases (`noteRead` / `readBase`): what each read vouches for, and the
 * cost of recording it on big pages.
 */
import { describe, expect, it } from 'vitest';
import { layersUnder, noteRead, readBase, type EngineContext } from './runtime.ts';

function page(n: number) {
  const objects: Record<string, { shapes?: string[] }> = { root: { shapes: [] } };
  for (let i = 0; i < n; i++) {
    objects['root']!.shapes!.push(`l${i}`);
    objects[`l${i}`] = {};
  }
  return objects;
}

describe('read bases', () => {
  it('recording a read is linear and a read past the cap keeps its own root', () => {
    const ctx = { reads: new Map() } as unknown as EngineContext;
    const objects = page(200_000);
    const shown = layersUnder(objects, ['root']);
    noteRead(ctx, 'f', 1, { pageId: 'p', layers: ['other'] });
    const t0 = performance.now();
    noteRead(ctx, 'f', 5, { pageId: 'p', layers: shown });
    noteRead(ctx, 'f', 6, { pageId: 'p', layers: shown });
    const ms = performance.now() - t0;
    // one eviction per entry took seconds at this size
    expect(ms).toBeLessThan(1000);
    const base = readBase(ctx, 'f')!;
    expect(base({ kind: 'shape', pageId: 'p' as never, shapeId: 'root' as never })).toBe(6);
    expect(base({ kind: 'shape', pageId: 'p' as never, shapeId: shown[1] as never })).toBe(6);
    // past the cap: the oldest are forgotten, and fall back to the first read
    expect(base({ kind: 'shape', pageId: 'p' as never, shapeId: 'other' as never })).toBe(1);
    expect(base({ kind: 'shape', pageId: 'p' as never, shapeId: shown.at(-1) as never })).toBe(1);
  });
});
