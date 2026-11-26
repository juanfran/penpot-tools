/**
 * Cross-process lock per file: `<dir>/<fileId>.lock`, created with O_EXCL,
 * holding `{pid, host, token, createdAt, heartbeatAt}`. Several MCP / CLI
 * processes on one machine writing the same file take turns.
 *
 * A lock is stale when its holder process is gone (same host, pid not
 * alive) or its heartbeat is older than `staleMs`. Taking over a stale lock
 * renames it away first (atomic: only one contender wins the rename) and
 * re-checks that what was renamed is the stale lock that was judged.
 */
import { randomUUID } from 'node:crypto';
import { promises as fs, constants as fsc } from 'node:fs';
import { hostname, homedir } from 'node:os';
import { join } from 'node:path';

export interface LockOptions {
  /** Directory for lock files. Default `~/.config/penpot-tools/locks`. */
  dir?: string;
  /** Give up after this long. Default 30 s. */
  timeoutMs?: number;
  /** Consider a lock abandoned when its heartbeat is older than this. Default 60 s. */
  staleMs?: number;
  /** Poll interval while waiting. Default 50 ms (with jitter). */
  pollMs?: number;
  /** Heartbeat period while held. Default staleMs / 3. 0 disables. */
  heartbeatMs?: number;
}

export interface LockInfo {
  pid: number;
  host: string;
  token: string;
  createdAt: number;
  heartbeatAt: number;
}

export class LockTimeoutError extends Error {
  readonly path: string;
  readonly holder: LockInfo | null;

  // No parameter properties: this module also runs under Node's type stripping.
  constructor(path: string, holder: LockInfo | null) {
    super(
      `timed out waiting for lock ${path}` +
        (holder
          ? ` (held by pid ${holder.pid} on ${holder.host} since ${new Date(holder.createdAt).toISOString()})`
          : ''),
    );
    this.name = 'LockTimeoutError';
    this.path = path;
    this.holder = holder;
  }
}

export function defaultLockDir(): string {
  return join(homedir(), '.config', 'penpot-tools', 'locks');
}

function safeName(fileId: string): string {
  return fileId.replace(/[^A-Za-z0-9._-]/g, '_');
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function readLock(path: string): Promise<LockInfo | null> {
  try {
    const raw = await fs.readFile(path, 'utf8');
    const info = JSON.parse(raw) as LockInfo;
    return typeof info.pid === 'number' ? info : null;
  } catch {
    return null;
  }
}

function isStale(info: LockInfo | null, staleMs: number, mtimeMs: number | null): boolean {
  if (!info) {
    // Unreadable / half-written: only stale after the grace period.
    return mtimeMs !== null && Date.now() - mtimeMs > staleMs;
  }
  if (info.host === hostname() && !pidAlive(info.pid)) return true;
  return Date.now() - Math.max(info.heartbeatAt ?? 0, info.createdAt ?? 0) > staleMs;
}

export interface FileLock {
  readonly path: string;
  readonly info: LockInfo;
  /** Release (idempotent). Only removes the file if it is still ours. */
  release(): Promise<void>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function acquireFileLock(fileId: string, opts: LockOptions = {}): Promise<FileLock> {
  const dir = opts.dir ?? defaultLockDir();
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const staleMs = opts.staleMs ?? 60_000;
  const pollMs = opts.pollMs ?? 50;
  const heartbeatMs = opts.heartbeatMs ?? Math.floor(staleMs / 3);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, `${safeName(fileId)}.lock`);
  const deadline = Date.now() + timeoutMs;
  const now = Date.now();
  const info: LockInfo = {
    pid: process.pid,
    host: hostname(),
    token: randomUUID(),
    createdAt: now,
    heartbeatAt: now,
  };

  for (;;) {
    try {
      const fh = await fs.open(path, fsc.O_CREAT | fsc.O_EXCL | fsc.O_WRONLY, 0o600);
      try {
        await fh.writeFile(JSON.stringify(info));
      } finally {
        await fh.close();
      }
      return makeHandle(path, info, heartbeatMs);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    // Held by someone: take it over if stale, else wait.
    const holder = await readLock(path);
    const mtime = await fs
      .stat(path)
      .then((s) => s.mtimeMs)
      .catch(() => null);
    if (mtime !== null && isStale(holder, staleMs, mtime)) {
      await takeOver(path, holder);
      continue;
    }
    if (Date.now() > deadline) throw new LockTimeoutError(path, holder);
    await sleep(pollMs + Math.floor(Math.random() * pollMs));
  }
}

async function takeOver(path: string, judged: LockInfo | null): Promise<void> {
  const aside = `${path}.stale-${process.pid}-${randomUUID()}`;
  try {
    await fs.rename(path, aside);
  } catch {
    return; // someone else moved it first
  }
  const moved = await readLock(aside);
  const same = judged === null ? moved === null : moved?.token === judged.token;
  if (!same) {
    // We renamed a fresh lock that replaced the stale one: put it back.
    try {
      await fs.link(aside, path);
    } catch {
      /* a third process holds the path now; the moved holder lost its lock */
    }
  }
  await fs.rm(aside, { force: true });
}

function makeHandle(path: string, info: LockInfo, heartbeatMs: number): FileLock {
  let released = false;
  let timer: NodeJS.Timeout | undefined;
  if (heartbeatMs > 0) {
    timer = setInterval(() => {
      void (async () => {
        const cur = await readLock(path);
        if (released || cur?.token !== info.token) return;
        info.heartbeatAt = Date.now();
        const tmp = `${path}.hb-${info.token}`;
        await fs.writeFile(tmp, JSON.stringify(info), { mode: 0o600 });
        await fs.rename(tmp, path).catch(() => fs.rm(tmp, { force: true }));
      })().catch(() => undefined);
    }, heartbeatMs);
    timer.unref();
  }
  return {
    path,
    info,
    async release() {
      if (released) return;
      released = true;
      if (timer) clearInterval(timer);
      const cur = await readLock(path);
      if (cur?.token === info.token) await fs.rm(path, { force: true });
    },
  };
}

/** Run `fn` holding the lock for `fileId`; always released. */
export async function withFileLock<T>(
  fileId: string,
  fn: () => Promise<T>,
  opts: LockOptions = {},
): Promise<T> {
  const lock = await acquireFileLock(fileId, opts);
  try {
    return await fn();
  } finally {
    await lock.release();
  }
}
