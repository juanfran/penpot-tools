import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const spawned: Array<{ emit(event: string, arg?: unknown): void; say(text: string): void }> = [];
vi.mock('node:child_process', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    spawn: () => {
      const child = Object.assign(new EventEmitter(), { stderr: new EventEmitter() });
      spawned.push(
        Object.assign(child, { say: (t: string) => child.stderr.emit('data', Buffer.from(t)) }),
      );
      return child;
    },
  };
});
const { awaitChromium, installChromium } = await import('./install.ts');

let empty: string;
beforeEach(() => {
  empty = mkdtempSync(join(tmpdir(), 'no-browsers-'));
  vi.stubEnv('PLAYWRIGHT_BROWSERS_PATH', empty);
  spawned.length = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  rmSync(empty, { recursive: true, force: true });
});

it('downloads once for everyone waiting, and again after a failure', async () => {
  const all = [installChromium(), installChromium()];
  expect(spawned).toHaveLength(1);
  spawned[0]!.say('no network');
  spawned[0]!.emit('close', 1);
  for (const r of await Promise.allSettled(all))
    expect(String((r as PromiseRejectedResult).reason)).toContain('no network');
  const again = installChromium();
  expect(spawned).toHaveLength(2);
  spawned[1]!.emit('close', 0);
  await again;
});

it('a call waits for the download, but not longer than its client would', async () => {
  vi.useFakeTimers();
  const first = expect(awaitChromium()).rejects.toThrow(/still downloading/);
  await vi.advanceTimersByTimeAsync(40_000);
  await first;
  const second = expect(awaitChromium()).rejects.toThrow(/still downloading/);
  await vi.advanceTimersByTimeAsync(2_000);
  await second;
  const third = awaitChromium();
  spawned[0]!.emit('close', 0);
  await third;
  expect(spawned).toHaveLength(1);
});
