import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { SUITES } from './lib/conformance-suites.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Live tests: a test file that asks for the live instance, or a live script. */
function liveTests() {
  const files = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', 'packages', 'apps'],
    { cwd: REPO, encoding: 'utf8' },
  ).split('\n');
  return files.filter((f) => {
    if (/\/scripts\/([\w-]+-live|conformance)\.mts$/.test(f)) return true;
    if (!f.endsWith('.test.ts') || !fs.existsSync(path.join(REPO, f))) return false;
    if (/[./]conformance\.test\.ts$/.test(f)) return true;
    return /\bconformanceEn(v|abled)\(/.test(fs.readFileSync(path.join(REPO, f), 'utf8'));
  });
}

it('pnpm test:conformance runs every live test', () => {
  expect(SUITES.map((s) => `${s.dir}/${s.file}`).sort()).toEqual(liveTests().sort());
});
