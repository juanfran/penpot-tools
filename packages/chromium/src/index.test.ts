import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChromiumPool, type Browser } from './index.ts';

class FakeBrowser extends EventEmitter {
  closed = false;
  constructor(readonly args: string[]) {
    super();
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    this.emit('disconnected');
  }
  crash() {
    this.closed = true;
    this.emit('disconnected');
  }
}

function pool(idle = 1000) {
  const launched: FakeBrowser[] = [];
  const p = new ChromiumPool(async (args) => {
    const b = new FakeBrowser(args);
    launched.push(b);
    return b as unknown as Browser;
  }, idle);
  return { p, launched };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('ChromiumPool', () => {
  it('launches lazily, once per set of flags', async () => {
    const { p, launched } = pool();
    const a = p.user({ name: 'a' });
    const b = p.user({ name: 'b' });
    const r = p.user({ name: 'render', args: ['--font-render-hinting=none'] });
    expect(launched).toHaveLength(0);
    const [ba, bb] = await Promise.all([a.browser(), b.browser()]);
    expect(ba).toBe(bb);
    expect(launched).toHaveLength(1);
    expect(launched[0]!.args).toEqual([]);
    const br = await r.browser();
    expect(br).not.toBe(ba);
    expect(launched[1]!.args).toEqual(['--font-render-hinting=none']);
    expect(p.running).toBe(2);
  });

  it('closes after the idle period without holders, never while held', async () => {
    const { p, launched } = pool(1000);
    const a = p.user({ name: 'a' });
    const b = p.user({ name: 'b' });
    const closed = vi.fn();
    a.onClose(closed);
    a.retain();
    await a.browser();
    await b.use(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    // `a` still holds it.
    await vi.advanceTimersByTimeAsync(5000);
    expect(launched[0]!.closed).toBe(false);
    a.release();
    await vi.advanceTimersByTimeAsync(999);
    expect(launched[0]!.closed).toBe(false);
    // A use restarts the idle period.
    await b.use(async () => undefined);
    await vi.advanceTimersByTimeAsync(999);
    expect(launched[0]!.closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(launched[0]!.closed).toBe(true);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(a.running).toBe(false);
    // Next use relaunches.
    await a.use(async () => undefined);
    expect(launched).toHaveLength(2);
  });

  it("a user's close keeps a browser another user holds", async () => {
    const { p, launched } = pool();
    const a = p.user({ name: 'a' });
    const b = p.user({ name: 'b' });
    a.retain();
    a.retain();
    b.retain();
    await a.browser();
    await a.close();
    expect(launched[0]!.closed).toBe(false);
    b.release();
    await b.close();
    expect(launched[0]!.closed).toBe(true);
    // Releases after close are no-ops.
    a.release();
    await a.use(async () => undefined);
    expect(launched).toHaveLength(2);
  });

  it('a crash tells every user and the next use relaunches', async () => {
    const { p, launched } = pool();
    const a = p.user({ name: 'a' });
    const b = p.user({ name: 'b' });
    const seen: string[] = [];
    a.onClose(() => seen.push('a'));
    const off = b.onClose(() => seen.push('b'));
    await a.browser();
    launched[0]!.crash();
    expect(seen).toEqual(['a', 'b']);
    off();
    await b.browser();
    expect(launched).toHaveLength(2);
    await p.closeAll();
    expect(seen).toEqual(['a', 'b', 'a']);
  });

  it('a browser on the GPU is its own, and after a crash the next draws on the CPU', async () => {
    const launches: boolean[] = [];
    const launched: FakeBrowser[] = [];
    const p = new ChromiumPool(async (args, gpu) => {
      launches.push(gpu);
      launched.push(new FakeBrowser(args));
      return launched.at(-1) as unknown as Browser;
    });
    const measure = p.user({ name: 'measure' });
    const render = p.user({ name: 'render', gpu: true });
    expect(await measure.browser()).not.toBe(await render.browser());
    expect(launches).toEqual([false, true]);
    // Closing it is not a crash.
    await render.close();
    await render.browser();
    expect(launches).toEqual([false, true, true]);
    launched.at(-1)!.crash();
    await render.browser();
    expect(launches).toEqual([false, true, true, false]);
  });

  it('a failed launch is retried on the next use', async () => {
    let fail = true;
    const p = new ChromiumPool(async (args) => {
      if (fail) throw new Error('no chromium');
      return new FakeBrowser(args) as unknown as Browser;
    });
    const a = p.user({ name: 'a' });
    await expect(a.use(async () => undefined)).rejects.toThrow('no chromium');
    expect(a.running).toBe(false);
    fail = false;
    await expect(a.use(async () => 'ok')).resolves.toBe('ok');
  });
});
