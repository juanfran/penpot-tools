import { spawn } from 'node:child_process';
import { mkdtempSync, promises as fs, readFileSync, statSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { acquireFileLock, LockTimeoutError, withFileLock } from './lock.ts';
import { KeyedQueue } from './queue.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const lockModule = join(here, 'lock.ts');
const dirs: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'penpot-lock-'));
  dirs.push(d);
  return d;
}
afterEach(async () => {
  for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true });
});

/**
 * A child node process that takes the lock, appends `<tag>-in` / `<tag>-out`
 * around a critical section of `holdMs`, and releases it. Node strips the
 * TypeScript types of the imported module natively.
 */
function child(dir: string, log: string, tag: string, holdMs: number, extra = ''): Promise<number> {
  const code = `
    import { acquireFileLock } from ${JSON.stringify(lockModule)};
    import { appendFileSync } from 'node:fs';
    const lock = await acquireFileLock('file-1', { dir: ${JSON.stringify(dir)}, timeoutMs: 20000, pollMs: 10 });
    appendFileSync(${JSON.stringify(log)}, '${tag}-in\\n');
    ${extra}
    await new Promise((r) => setTimeout(r, ${holdMs}));
    appendFileSync(${JSON.stringify(log)}, '${tag}-out\\n');
    await lock.release();
  `;
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', code], {
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    p.on('error', reject);
    p.on('exit', (c) => resolve(c ?? -1));
  });
}

describe('file lock across processes', () => {
  it('serialises critical sections of concurrent processes', async () => {
    const dir = tmp();
    const log = join(dir, 'log.txt');
    writeFileSync(log, '');
    const codes = await Promise.all([0, 1, 2, 3].map((i) => child(dir, log, `p${i}`, 60)));
    expect(codes).toEqual([0, 0, 0, 0]);
    const lines = readFileSync(log, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(8);
    for (let i = 0; i < lines.length; i += 2) {
      const tag = lines[i]!.replace('-in', '');
      expect(lines[i + 1]).toBe(`${tag}-out`);
    }
  }, 30_000);

  it('takes over the lock of a process that died without releasing', async () => {
    const dir = tmp();
    const log = join(dir, 'log.txt');
    writeFileSync(log, '');
    // The child exits inside the critical section: no release, no cleanup.
    const code = await child(dir, log, 'dead', 10, 'process.exit(7);');
    expect(code).toBe(7);
    expect(statSync(join(dir, 'file-1.lock')).isFile()).toBe(true);
    const lock = await acquireFileLock('file-1', { dir, timeoutMs: 2000 });
    expect(lock.info.pid).toBe(process.pid);
    await lock.release();
    await expect(fs.stat(join(dir, 'file-1.lock'))).rejects.toThrow();
  }, 30_000);

  it('takes over a lock whose heartbeat is too old, times out on a live one', async () => {
    const dir = tmp();
    const path = join(dir, 'f.lock');
    const old = Date.now() - 10 * 60_000;
    // A live pid (ours) on this host but an ancient heartbeat → stale by age.
    writeFileSync(
      path,
      JSON.stringify({
        pid: process.pid,
        host: hostname(),
        token: 't',
        createdAt: old,
        heartbeatAt: old,
      }),
    );
    const lock = await acquireFileLock('f', { dir, staleMs: 1000, timeoutMs: 1000 });
    await expect(
      acquireFileLock('f', { dir, staleMs: 60_000, timeoutMs: 150, pollMs: 10 }),
    ).rejects.toBeInstanceOf(LockTimeoutError);
    await lock.release();
  });

  it('withFileLock releases on error and the lock file is 0600', async () => {
    const dir = tmp();
    let mode = 0;
    await expect(
      withFileLock(
        'x',
        async () => {
          mode = statSync(join(dir, 'x.lock')).mode & 0o777;
          throw new Error('boom');
        },
        { dir },
      ),
    ).rejects.toThrow('boom');
    expect(mode).toBe(0o600);
    await expect(fs.stat(join(dir, 'x.lock'))).rejects.toThrow();
  });

  it('release only removes our own lock', async () => {
    const dir = tmp();
    const lock = await acquireFileLock('y', { dir });
    writeFileSync(
      join(dir, 'y.lock'),
      JSON.stringify({
        pid: 1,
        host: 'elsewhere',
        token: 'other',
        createdAt: Date.now(),
        heartbeatAt: Date.now(),
      }),
    );
    await lock.release();
    expect(JSON.parse(readFileSync(join(dir, 'y.lock'), 'utf8')).token).toBe('other');
  });
});

describe('KeyedQueue', () => {
  it('serialises per key, parallel across keys, survives failures', async () => {
    const q = new KeyedQueue();
    const events: string[] = [];
    const task =
      (name: string, ms: number, fail = false) =>
      async () => {
        events.push(`${name}+`);
        await new Promise((r) => setTimeout(r, ms));
        events.push(`${name}-`);
        if (fail) throw new Error(name);
        return name;
      };
    const results = await Promise.allSettled([
      q.run('a', task('a1', 30, true)),
      q.run('a', task('a2', 5)),
      q.run('b', task('b1', 10)),
    ]);
    expect(results.map((r) => r.status)).toEqual(['rejected', 'fulfilled', 'fulfilled']);
    // a2 starts only after a1 ends; b1 runs alongside a1
    expect(events.indexOf('a2+')).toBeGreaterThan(events.indexOf('a1-'));
    expect(events.indexOf('b1+')).toBeLessThan(events.indexOf('a1-'));
    expect(q.busyKeys).toEqual([]);
  });
});
