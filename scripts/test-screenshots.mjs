#!/usr/bin/env node
// Converter visual-regression tests, run inside the pinned Playwright image so
// baselines match on every machine and in CI (text renders with the image's
// fonts, not the host's). Extra args go to vitest, e.g. `-u` to update.
//
//   pnpm test:screenshots          # check
//   pnpm test:screenshots -u       # rewrite baselines
//
// Inside that image already (CI's container job) it runs vitest directly.
// Keep the tag in step with the `playwright` version in pnpm-lock.yaml and
// with `.github/workflows/ci.yml`.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const IMAGE = 'mcr.microsoft.com/playwright:v1.59.1-noble';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = resolve(root, 'packages/converter');
const args = process.argv.slice(2);
const vitest = ['vitest', 'run', '--project', 'integration', ...args];
const inImage = existsSync('/ms-playwright');

const cmd = inImage
  ? { bin: resolve(pkg, 'node_modules/.bin/vitest'), argv: vitest.slice(1), cwd: pkg }
  : {
      bin: 'docker',
      argv: [
        'run',
        '--rm',
        '--init',
        ...(process.getuid ? ['-u', `${process.getuid()}:${process.getgid()}`] : []),
        '-e',
        'HOME=/tmp',
        '-e',
        'CONVERTER_SCREENSHOTS=1',
        '-v',
        `${root}:${root}`,
        '-w',
        pkg,
        IMAGE,
        'node_modules/.bin/vitest',
        ...vitest.slice(1),
      ],
      cwd: root,
    };

const r = spawnSync(cmd.bin, cmd.argv, {
  cwd: cmd.cwd,
  stdio: 'inherit',
  env: { ...process.env, CONVERTER_SCREENSHOTS: '1' },
});
if (r.error) {
  console.error(`test:screenshots: ${r.error.message}`);
  process.exit(1);
}
process.exit(r.status ?? 1);
