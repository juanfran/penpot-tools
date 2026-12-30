/**
 * Playwright's headless Chromium, downloaded when it is not there (once per
 * Playwright version, ~100 MB), so an MCP installed from npm needs no second
 * install step.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);

function browsersFolder(): string {
  const { env, platform } = process;
  if (env['PLAYWRIGHT_BROWSERS_PATH']) return env['PLAYWRIGHT_BROWSERS_PATH'];
  if (platform === 'darwin') return join(homedir(), 'Library', 'Caches', 'ms-playwright');
  if (platform === 'win32')
    return join(env['LOCALAPPDATA'] || join(homedir(), 'AppData', 'Local'), 'ms-playwright');
  return join(env['XDG_CACHE_HOME'] || join(homedir(), '.cache'), 'ms-playwright');
}

/**
 * Whether it is there, without loading Playwright. Where it is not where this
 * looks, Playwright's installer finds it and downloads nothing.
 */
function isInstalled(): boolean {
  try {
    const playwright = require.resolve('playwright/package.json');
    const core = dirname(createRequire(playwright).resolve('playwright-core/package.json'));
    const { browsers } = JSON.parse(readFileSync(join(core, 'browsers.json'), 'utf8')) as {
      browsers: Array<{ name: string; revision: string }>;
    };
    const shell = browsers.find((b) => b.name === 'chromium-headless-shell');
    return existsSync(
      join(browsersFolder(), `chromium_headless_shell-${shell?.revision}`, 'INSTALLATION_COMPLETE'),
    );
  } catch {
    return false;
  }
}

function runInstaller(): Promise<void> {
  return new Promise((resolve, reject) => {
    const cli = join(dirname(require.resolve('playwright/package.json')), 'cli.js');
    // stdout may be the MCP protocol: it is never the child's
    const child = spawn(process.execPath, [cli, 'install', '--only-shell', 'chromium'], {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });
    let tail = '';
    child.stderr.on('data', (d: Buffer) => (tail = (tail + d.toString()).slice(-600)));
    child.once('error', reject);
    child.once('close', (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`Chromium could not be downloaded: ${tail.trim() || `exit ${code}`}`)),
    );
  });
}

let installing: Promise<void> | null = null;

/** Download it unless it is there. Callers at once share one download. */
export async function installChromium(): Promise<void> {
  if (!installing) {
    if (isInstalled()) return;
    installing = runInstaller().finally(() => {
      installing = null;
    });
  }
  return installing;
}

/** Shorter than the minute many MCP clients give a call. */
const WAIT_MS = 40_000;
/** A call that already waited for it once may ask again (another way to draw the same picture). */
const NEXT_WAIT_MS = 2_000;
let waitedFor: Promise<void> | null = null;

/** {@link installChromium} for a call that needs it now: gives up waiting, not the download. */
export async function awaitChromium(): Promise<void> {
  const install = installChromium();
  const download = installing;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => {
        waitedFor = download;
        reject(
          new Error(
            'the browser used for screenshots and measuring is still downloading (first use only, ~100 MB). Try again in a minute.',
          ),
        );
      },
      download && waitedFor === download ? NEXT_WAIT_MS : WAIT_MS,
    );
  });
  try {
    await Promise.race([install, late]);
  } finally {
    clearTimeout(timer);
  }
}
