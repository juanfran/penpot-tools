import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DiskCache } from './disk-cache.ts';

const URL_A = 'https://penpot.test/js/render.js?version=2.19.5';
const entry = (text: string) => ({
  headers: { 'content-type': 'text/javascript' },
  body: Buffer.from(text),
});
let dir: string;
beforeEach(async () => {
  dir = join(await mkdtemp(join(tmpdir(), 'penpot-tools-cache-')), 'render');
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(join(dir, '..'), { recursive: true, force: true });
});

describe('DiskCache', () => {
  it('serves another process what one kept, private to the user', async () => {
    const one = new DiskCache({ dir });
    expect(await one.get(URL_A)).toBeUndefined();
    one.put(URL_A, entry('a\nb'));
    await one.settled();
    const got = await new DiskCache({ dir }).get(URL_A);
    expect(got).toEqual(entry('a\nb'));
    expect(await new DiskCache({ dir }).get(`${URL_A}-other`)).toBeUndefined();
    const [name] = await readdir(dir);
    expect((await stat(join(dir, name!))).mode & 0o077).toBe(0);
  });

  it('a cut or unreadable file and an old one are misses', async () => {
    const cache = new DiskCache({ dir, maxAgeMs: 1_000 });
    cache.put(URL_A, entry('whole'));
    await cache.settled();
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 2_000);
    expect(await cache.get(URL_A)).toBeUndefined();
    vi.restoreAllMocks();
    const path = join(dir, (await readdir(dir))[0]!);
    const raw = await readFile(path);
    await writeFile(path, raw.subarray(0, raw.length - 2));
    expect(await cache.get(URL_A)).toBeUndefined();
    await writeFile(path, 'not json');
    expect(await cache.get(URL_A)).toBeUndefined();
  });

  it('past its size keeps the files used last', async () => {
    const first = new DiskCache({ dir });
    for (const v of [1, 2, 3]) {
      first.put(`${URL_A}.${v}`, entry('x'.repeat(4_000)));
      await first.settled();
      await new Promise((r) => setTimeout(r, 5));
    }
    const next = new DiskCache({ dir, maxBytes: 9_000 });
    next.put(`${URL_A}.4`, entry('x'.repeat(4_000)));
    await next.settled();
    const kept = await Promise.all(
      [1, 2, 3, 4].map(async (v) => !!(await next.get(`${URL_A}.${v}`))),
    );
    expect(kept).toEqual([false, false, true, true]);
  });

  it('a folder that cannot be written costs nothing', async () => {
    await writeFile(join(dir, '..', 'file'), '');
    const cache = new DiskCache({ dir: join(dir, '..', 'file', 'render') });
    cache.put(URL_A, entry('a'));
    await cache.settled();
    expect(await cache.get(URL_A)).toBeUndefined();
  });
});
