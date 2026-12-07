/**
 * `renderIsolated`: a layer Penpot cannot render (it times its page load
 * out) costs only itself — its chunk is rendered again one layer at a time
 * with the shorter per-layer deadline — within one time budget for the
 * whole call; two layers in a row failing alone stop the retries. A broken
 * page still fails the whole call, so the caller can fall back. Time is a
 * fake clock: a try that times out costs its whole deadline.
 */
import { describe, expect, it } from 'vitest';
import { renderIsolated, type RenderEachItem } from './penpot-render.ts';
import { PenpotRenderError } from './plan.ts';

const CHUNK_MS = 45_000;

/** A render that times out whenever its chunk holds one of `bad`; a success costs `okMs`. */
function fakeRender(bad: string[], okMs = 1_000) {
  let t = 0;
  const calls: Array<{ chunk: string[]; timeoutMs?: number }> = [];
  const render = async (chunk: string[], timeoutMs?: number): Promise<RenderEachItem[]> => {
    calls.push({ chunk, timeoutMs });
    if (chunk.some((id) => bad.includes(id))) {
      const limit = timeoutMs ?? CHUNK_MS;
      t += limit;
      throw new Error(`render timed out after ${limit / 1000} s`);
    }
    t += okMs;
    return chunk.map((id) => ({ id, width: 10, height: 10, png: Buffer.from(id) }));
  };
  const now = () => t;
  const opts = (budgetMs = 1e9) => ({ layerMs: 15_000, chunkMs: CHUNK_MS, endAt: budgetMs, now });
  return { render, calls, now, opts };
}

const outcome = (items: RenderEachItem[]) => items.map((x) => [x.id, x.error ?? 'ok']);

describe('renderIsolated', () => {
  it('one bad layer: its chunk goes again one by one, only that layer fails', async () => {
    const { render, calls, opts } = fakeRender(['c']);
    const warnings: string[] = [];
    const items = await renderIsolated(['a', 'b', 'c', 'd', 'e'], 3, render, opts(), warnings);
    expect(outcome(items)).toEqual([
      ['a', 'ok'],
      ['b', 'ok'],
      ['c', 'render timed out after 15 s'],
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

  it('two layers in a row failing alone stop the retries: the rest is "not tried"', async () => {
    const { render, calls, opts } = fakeRender(['b', 'c']);
    const warnings: string[] = [];
    const items = await renderIsolated(['a', 'b', 'c', 'd', 'e', 'f'], 4, render, opts(), warnings);
    expect(outcome(items)).toEqual([
      ['a', 'ok'],
      ['b', 'render timed out after 15 s'],
      ['c', 'render timed out after 15 s'],
      ['d', 'not tried: 2 layers in a row failed alone before it'],
      ['e', 'not tried: 2 layers in a row failed alone before it'],
      ['f', 'not tried: 2 layers in a row failed alone before it'],
    ]);
    expect(calls.map((c) => c.chunk.join(''))).toEqual(['abcd', 'a', 'b', 'c']);
    expect(warnings.at(-1)).toBe(
      '3 layer(s) 2 layers in a row failed alone before it: not rendered by Penpot.',
    );
  });

  it('every try fits the 60 s budget: retries get the time left, the rest is "not tried"', async () => {
    const { render, calls, now, opts } = fakeRender(['c']);
    const items = await renderIsolated(['a', 'b', 'c', 'd', 'e', 'f'], 6, render, opts(60_000), []);
    // chunk 45 s, a 1 s, b 1 s, then c gets the 13 s left and times out
    expect(calls.map((c) => [c.chunk.join(''), c.timeoutMs])).toEqual([
      ['abcdef', undefined],
      ['a', 15_000],
      ['b', 14_000],
      ['c', 13_000],
    ]);
    expect(now()).toBeLessThanOrEqual(60_000);
    expect(outcome(items).slice(3)).toEqual([
      ['d', "not tried: the render's time budget (60 s) was used up"],
      ['e', "not tried: the render's time budget (60 s) was used up"],
      ['f', "not tried: the render's time budget (60 s) was used up"],
    ]);
  });

  it('later chunks get only the time left, none once it is gone', async () => {
    const { render, calls, now, opts } = fakeRender([], 25_000);
    const items = await renderIsolated(
      ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
      2,
      render,
      opts(60_000),
      [],
    );
    expect(calls.map((c) => [c.chunk.join(''), c.timeoutMs])).toEqual([
      ['ab', undefined],
      ['cd', 35_000],
      ['ef', 10_000],
    ]);
    expect(now()).toBe(75_000); // the fake's successes ignore their deadline
    expect(
      outcome(items)
        .slice(6)
        .map((x) => x[1]),
    ).toEqual([
      "not tried: the render's time budget (60 s) was used up",
      "not tried: the render's time budget (60 s) was used up",
    ]);
  });

  it('nothing renders even alone: the page is broken, the call fails (caller falls back)', async () => {
    const { render, calls, opts } = fakeRender(['a', 'b', 'c', 'd']);
    await expect(renderIsolated(['a', 'b', 'c', 'd'], 4, render, opts(), [])).rejects.toThrow(
      'timed out',
    );
    // gave up after two layers lost alone, without trying the rest
    expect(calls.map((c) => c.chunk.join(''))).toEqual(['abcd', 'a', 'b']);
  });

  it('a single layer that fails fails the call; invalid input is never retried', async () => {
    const { render, opts } = fakeRender(['a']);
    await expect(renderIsolated(['a'], 24, render, opts(), [])).rejects.toThrow();
    let n = 0;
    const invalid = async () => {
      n++;
      throw new PenpotRenderError('invalid-input', 'bad ids');
    };
    await expect(renderIsolated(['a', 'b'], 24, invalid, opts(), [])).rejects.toThrow('bad ids');
    expect(n).toBe(1);
  });
});
