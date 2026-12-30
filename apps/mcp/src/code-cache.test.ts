import { describe, expect, it } from 'vitest';
import { CodeCache, stateOf } from './code-cache.ts';

const text = (code: string) => ({ code, css: '', designCss: '' });

describe('CodeCache', () => {
  it('reuses a build for the same state and key, and shares one in progress', async () => {
    const cache = new CodeCache();
    let builds = 0;
    const get = (state: string, key: string) =>
      cache.get({ scope: 'f|p', state }, key, async () => text(`${key} ${++builds}`));
    const [a, b] = await Promise.all([get('1@0', 'x'), get('1@0', 'x')]);
    expect(b).toBe(a);
    expect(await get('1@0', 'x')).toBe(a);
    expect((await get('1@0', 'y')).code).toBe('y 2');
    // another state of the page: built again, and the old state is let go
    expect((await get('1@1', 'x')).code).toBe('x 3');
    expect(cache.size).toBe(1);
  });

  it('does not keep a failed build', async () => {
    const cache = new CodeCache();
    const at = { scope: 's', state: '1' };
    await expect(cache.get(at, 'k', () => Promise.reject(new Error('no')))).rejects.toThrow('no');
    expect((await cache.get(at, 'k', async () => text('ok'))).code).toBe('ok');
  });

  it('is bounded by entries and by characters, least recently used first out', async () => {
    const cache = new CodeCache(3, 100);
    const built: string[] = [];
    const get = (key: string, chars = 10) =>
      cache.get({ scope: 's', state: '1' }, key, async () => {
        built.push(key);
        return text('x'.repeat(chars));
      });
    for (const k of ['a', 'b', 'c', 'a', 'd']) await get(k);
    expect(cache.size).toBe(3);
    await get('a'); // used again before `d` came: kept
    expect(built).toEqual(['a', 'b', 'c', 'd']);
    await get('big', 95);
    expect(cache.size).toBe(1);
  });
});

describe('stateOf', () => {
  it('tells objects and revisions apart', () => {
    const page = {};
    expect(stateOf(page, 3)).toBe(stateOf(page, 3));
    expect(stateOf(page, 4)).not.toBe(stateOf(page, 3));
    // a refetch at the same revision is another object
    expect(stateOf({}, 3)).not.toBe(stateOf(page, 3));
  });
});
