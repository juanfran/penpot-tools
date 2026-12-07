/**
 * `renderIsolated`: a layer Penpot cannot draw (it holds its page load up)
 * costs only itself. A chunk gets a short first try; the layers it drew
 * are kept and only the ones it did not draw in time are tried alone, with
 * the per-layer deadline, within one time budget for the whole call; two
 * layers in a row failing alone stop the retries. A page that draws
 * nothing fails the call, so the caller can fall back. Time is a fake
 * clock: a try that times out costs its whole deadline.
 */
import { describe, expect, it } from 'vitest';
import { renderIsolated, type RenderEachItem } from './penpot-render.ts';
import { PenpotRenderError } from './plan.ts';

/**
 * Penpot's render page as `renderChunk` sees it: the layers in `bad` are
 * never drawn. A chunk with good ones returns them and marks the bad ones
 * `timedOut` at the deadline; a chunk of bad ones only times out (throws).
 * Drawing costs `okMs`.
 */
function fakeRender(bad: string[], okMs = 1_000) {
  let t = 0;
  const calls: Array<{ chunk: string[]; timeoutMs?: number }> = [];
  const render = async (chunk: string[], timeoutMs?: number): Promise<RenderEachItem[]> => {
    calls.push({ chunk, timeoutMs });
    const limit = timeoutMs ?? 45_000;
    const late = chunk.filter((id) => bad.includes(id));
    if (late.length === chunk.length) {
      t += limit;
      throw new Error(`Penpot render timed out after ${limit / 1000} s`);
    }
    t += late.length ? limit : okMs;
    return chunk.map((id) =>
      late.includes(id)
        ? { id, width: 0, height: 0, error: 'not drawn in time', timedOut: true }
        : { id, width: 10, height: 10, png: Buffer.from(id) },
    );
  };
  const now = () => t;
  const opts = (budgetMs = 1e9) => ({ layerMs: 15_000, chunkMs: 20_000, endAt: budgetMs, now });
  return { render, calls, now, opts };
}

const outcome = (items: RenderEachItem[]) => items.map((x) => [x.id, x.error ?? 'ok']);

describe('renderIsolated', () => {
  it('a bad layer first: the others are drawn by the first try, only it is retried', async () => {
    const { render, calls, now, opts } = fakeRender(['bad']);
    const warnings: string[] = [];
    const items = await renderIsolated(['bad', 'a', 'b', 'c'], 24, render, opts(60_000), warnings);
    expect(outcome(items)).toEqual([
      ['bad', 'Penpot render timed out after 15 s'],
      ['a', 'ok'],
      ['b', 'ok'],
      ['c', 'ok'],
    ]);
    expect(calls.map((c) => [c.chunk.join(' '), c.timeoutMs])).toEqual([
      ['bad a b c', 20_000],
      ['bad', 15_000],
    ]);
    expect(now()).toBe(35_000);
    expect(warnings[0]).toBe(
      'Penpot did not draw 1 of 4 layer(s) in time; tried them one at a time.',
    );
  });

  it('a chunk that fails outright (the page errors) goes again one by one', async () => {
    const { render: base, calls, opts } = fakeRender(['boom']);
    // "boom" makes the whole page error out, whatever else it holds
    const render = async (chunk: string[], timeoutMs?: number) => {
      if (chunk.length > 1 && chunk.includes('boom')) {
        calls.push({ chunk, timeoutMs });
        throw new Error('Penpot render page: Unexpected error');
      }
      return base(chunk, timeoutMs);
    };
    const items = await renderIsolated(['boom', 'a', 'b'], 3, render, opts(), []);
    expect(calls.map((c) => c.chunk.join(' '))).toEqual(['boom a b', 'boom', 'a', 'b']);
    expect(outcome(items)).toEqual([
      ['boom', 'Penpot render timed out after 15 s'],
      ['a', 'ok'],
      ['b', 'ok'],
    ]);
  });

  it('two layers in a row failing alone stop the retries: the rest is "not tried"', async () => {
    const { render, calls, opts } = fakeRender(['b', 'c', 'd']);
    const warnings: string[] = [];
    const items = await renderIsolated(['a', 'b', 'c', 'd', 'e', 'f'], 6, render, opts(), warnings);
    expect(outcome(items)).toEqual([
      ['a', 'ok'],
      ['b', 'Penpot render timed out after 15 s'],
      ['c', 'Penpot render timed out after 15 s'],
      ['d', 'not tried: 2 layers in a row failed alone before it'],
      ['e', 'ok'],
      ['f', 'ok'],
    ]);
    expect(calls.map((c) => c.chunk.join(''))).toEqual(['abcdef', 'b', 'c']);
    expect(warnings.at(-1)).toBe(
      '1 layer(s) 2 layers in a row failed alone before it: not rendered by Penpot.',
    );
  });

  it('every try fits the budget: retries get the time left, the rest is "not tried"', async () => {
    const { render, calls, now, opts } = fakeRender(['x']);
    const items = await renderIsolated(['x', 'a', 'b', 'c'], 2, render, opts(30_000), []);
    // [x a] 20 s (a drawn), x alone gets the 10 s left, [b c] none
    expect(calls.map((c) => [c.chunk.join(''), c.timeoutMs])).toEqual([
      ['xa', 20_000],
      ['x', 10_000],
    ]);
    expect(now()).toBe(30_000);
    expect(outcome(items)).toEqual([
      ['x', 'Penpot render timed out after 10 s'],
      ['a', 'ok'],
      ['b', "not tried: the render's time budget (30 s) was used up"],
      ['c', "not tried: the render's time budget (30 s) was used up"],
    ]);
  });

  it('the budget running out before anything rendered is "not tried", not a failed call', async () => {
    const { render, opts } = fakeRender(['x', 'y']);
    const items = await renderIsolated(['x', 'y'], 24, render, opts(25_000), []);
    expect(outcome(items)).toEqual([
      ['x', 'Penpot render timed out after 5 s'],
      ['y', "not tried: the render's time budget (25 s) was used up"],
    ]);
  });

  it('later chunks get only the time left, none once it is gone', async () => {
    const { render, calls, opts } = fakeRender([], 25_000);
    const items = await renderIsolated(
      ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
      2,
      render,
      opts(60_000),
      [],
    );
    expect(calls.map((c) => [c.chunk.join(''), c.timeoutMs])).toEqual([
      ['ab', 20_000],
      ['cd', 20_000],
      ['ef', 10_000],
    ]);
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
