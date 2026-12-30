/**
 * The files of Penpot's render page (its scripts, the wasm renderer, Google
 * fonts through its proxy) kept between sessions, so the first screenshot of
 * a session does not download them again: several MB from a remote Penpot.
 *
 * Only what the instance serves to anyone at a URL that names its version
 * (`cachePolicyFor`: `immutable`, and never `assets/`), in
 * `~/.cache/penpot-tools/render`, one file per URL. A file that cannot be
 * read or written is a miss; nothing waits for a write.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const DAY_MS = 24 * 60 * 60_000;

export interface DiskEntry {
  headers: Record<string, string>;
  body: Buffer;
}

export interface DiskCacheOptions {
  dir?: string;
  /** Files older than this are downloaded again. Default 7 days. */
  maxAgeMs?: number;
  /** Past this the files used longest ago go. Default 200 MB (a few Penpot versions). */
  maxBytes?: number;
}

/** `PENPOT_CACHE_DIR`, else `$XDG_CACHE_HOME/penpot-tools`, else `~/.cache/penpot-tools`. */
export function cacheDir(): string {
  const own = process.env['PENPOT_CACHE_DIR'];
  if (own) return own;
  return join(process.env['XDG_CACHE_HOME'] || join(homedir(), '.cache'), 'penpot-tools');
}

export class DiskCache {
  private readonly dir: string;
  private readonly maxAgeMs: number;
  private readonly maxBytes: number;
  private writes: Promise<void> = Promise.resolve();
  private pruned = false;

  constructor(opts: DiskCacheOptions = {}) {
    this.dir = opts.dir ?? join(cacheDir(), 'render');
    this.maxAgeMs = opts.maxAgeMs ?? 7 * DAY_MS;
    this.maxBytes = opts.maxBytes ?? 200 * 1024 * 1024;
  }

  private file(url: string): string {
    return join(this.dir, createHash('sha256').update(url).digest('hex'));
  }

  async get(url: string): Promise<DiskEntry | undefined> {
    const path = this.file(url);
    try {
      const raw = await readFile(path);
      const end = raw.indexOf(10);
      const head = JSON.parse(raw.toString('utf8', 0, end)) as {
        url: string;
        at: number;
        size: number;
        headers: Record<string, string>;
      };
      const body = raw.subarray(end + 1);
      if (head.url !== url || head.size !== body.length || Date.now() - head.at > this.maxAgeMs)
        return undefined;
      const now = new Date();
      void utimes(path, now, now).catch(() => undefined); // last used, for `prune`
      return { headers: head.headers, body };
    } catch {
      return undefined;
    }
  }

  /** Keep it, in the background: written aside and renamed, so no reader sees half a file. */
  put(url: string, { headers, body }: DiskEntry): void {
    if (body.length > this.maxBytes / 2) return;
    this.writes = this.writes.then(async () => {
      const tmp = join(this.dir, `${randomUUID()}.tmp`);
      try {
        await mkdir(this.dir, { recursive: true, mode: 0o700 });
        const head = JSON.stringify({ url, at: Date.now(), size: body.length, headers });
        await writeFile(tmp, Buffer.concat([Buffer.from(`${head}\n`), body]), { mode: 0o600 });
        await rename(tmp, this.file(url));
        if (!this.pruned) await this.prune();
      } catch {
        await rm(tmp, { force: true }).catch(() => undefined);
      }
    });
  }

  /** When everything put so far is written. */
  settled(): Promise<void> {
    return this.writes;
  }

  /** Drop what is too old and, past the size, what was used longest ago. Once per process, on its first write. */
  private async prune(): Promise<void> {
    this.pruned = true;
    const files = await Promise.all(
      (await readdir(this.dir)).map(async (name) => {
        const path = join(this.dir, name);
        const s = await stat(path).catch(() => undefined);
        return { path, bytes: s?.size ?? 0, used: s?.mtimeMs ?? 0 };
      }),
    );
    let bytes = 0;
    for (const f of files.sort((a, b) => b.used - a.used)) {
      bytes += f.bytes;
      const old = Date.now() - f.used > this.maxAgeMs;
      if (old || bytes > this.maxBytes) await rm(f.path, { force: true });
    }
  }
}
