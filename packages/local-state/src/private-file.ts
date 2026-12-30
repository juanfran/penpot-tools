import { randomUUID } from 'node:crypto';
import { chmod, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

/** Directory every penpot-tools file lives in by default. */
export function getConfigDir(): string {
  return join(homedir(), '.config', 'penpot-tools');
}

const FILE_MODE = 0o600;
const DIR_MODE = 0o700;

/**
 * The config dir is ours, so it is tightened on every write. A directory
 * picked through an env override (`PENPOT_RANDOM_STATE_FILE=/tmp/x.json`) may
 * be shared, so it is only created private, never chmod'ed afterwards.
 */
async function ensurePrivateDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: DIR_MODE });
  if (process.platform !== 'win32' && resolve(dir) === resolve(getConfigDir())) {
    await chmod(dir, DIR_MODE);
  }
}

/**
 * Write a file only its owner can read (it holds a Penpot access token):
 * mode 0600 inside a 0700 directory, written to a 0600 temp file in the same
 * directory and renamed over the target, so a reader never sees a partial
 * file and the token is never readable by others, not even for an instant.
 * A target that already exists with looser permissions ends up 0600.
 */
export async function writePrivateFile(path: string, contents: string): Promise<void> {
  const dir = dirname(path);
  await ensurePrivateDir(dir);
  const tmp = join(dir, `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`);
  try {
    // `wx`: never follow or reuse something already at the temp path.
    await writeFile(tmp, contents, { encoding: 'utf8', mode: FILE_MODE, flag: 'wx' });
    // The umask can only remove bits from `mode`; chmod makes it exactly 0600.
    await chmod(tmp, FILE_MODE);
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
  await chmod(path, FILE_MODE);
}

/**
 * Tighten an existing file to 0600 if group or others can access it. Returns
 * true when it changed something. Missing files are ignored.
 */
export async function restrictFileMode(path: string): Promise<boolean> {
  if (process.platform === 'win32') return false;
  try {
    const info = await stat(path);
    if ((info.mode & 0o077) === 0) return false;
    await chmod(path, FILE_MODE);
    return true;
  } catch {
    return false;
  }
}
