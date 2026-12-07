/**
 * `renderIsolated`: a layer Penpot cannot render (it times its page load
 * out) costs only itself — its chunk is rendered again one layer at a time
 * with the shorter per-layer deadline — while a broken page still fails
 * the whole call, so the caller can fall back.
 */
import { describe, expect, it } from 'vitest';
import { renderIsolated, type RenderEachItem } from './penpot-render.ts';
import { PenpotRenderError } from './plan.ts';

/** A render that times out whenever its chunk holds one of `bad`. */
function fakeRender(bad: string[]) {
  const calls: Array<{ chunk: string[]; timeoutMs?: number }> = [];
  const render = async (chunk: string[], timeoutMs?: number): Promise<RenderEachItem[]> => {
    calls.push({ chunk, timeoutMs });
    if (chunk.some((id) => bad.includes(id))) throw new Error('render timed out after 45 s');
    return chunk.map((id) => ({ id, width: 10, height: 10, png: Buffer.from(id) }));
  };
  return { render, calls };
}

describe('renderIsolated', () => {
  it('one bad layer: its chunk goes again one by one, only that layer fails', async () => {
    const { render, calls } = fakeRender(['c']);
    const warnings: string[] = [];
    const items = await renderIsolated(['a', 'b', 'c', 'd', 'e'], 3, render, 15_000, warnings);
    expect(items.map((x) => [x.id, x.error ?? 'ok'])).toEqual([
      ['a', 'ok'],
      ['b', 'ok'],
      ['c', 'render timed out after 45 s'],
      ['d', 'ok'],
      ['e', 'ok'],
    ]);
    // chunk [a b c] failed, then a, b, c alone with the per-layer deadline; [d e] together
    expect(calls.map((c) => [c.chunk.join(''), c.timeoutMs])).toEqual([
      ['abc', undefined],
      ['a', 15_000],
      ['b', 15_000],
      ['c', 15_000],
      ['de', undefined],
    ]);
    expect(warnings[0]).toContain("Penpot's render of 3 layers together failed");
  });

  it('nothing renders even alone: the page is broken, the call fails (caller falls back)', async () => {
    const { render, calls } = fakeRender(['a', 'b', 'c', 'd']);
    await expect(renderIsolated(['a', 'b', 'c', 'd'], 4, render, 15_000, [])).rejects.toThrow(
      'timed out',
    );
    // gave up after two layers lost alone, without trying the rest
    expect(calls.map((c) => c.chunk.join(''))).toEqual(['abcd', 'a', 'b']);
  });

  it('a single layer that fails fails the call; invalid input is never retried', async () => {
    await expect(renderIsolated(['a'], 24, fakeRender(['a']).render, 15_000, [])).rejects.toThrow();
    let n = 0;
    const invalid = async () => {
      n++;
      throw new PenpotRenderError('invalid-input', 'bad ids');
    };
    await expect(renderIsolated(['a', 'b'], 24, invalid, 15_000, [])).rejects.toThrow('bad ids');
    expect(n).toBe(1);
  });
});
