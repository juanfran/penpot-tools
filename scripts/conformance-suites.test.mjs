import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { SUITES } from './lib/conformance-suites.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const files = execFileSync(
  'git',
  ['ls-files', '--cached', '--others', '--exclude-standard', 'packages', 'apps'],
  { cwd: REPO, encoding: 'utf8' },
).split('\n');

/** Live tests: a test file that asks for the live instance, or a live script. */
function liveTests() {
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

it('a listed suite imports every part of a suite (*.conformance.ts)', () => {
  const imported = SUITES.flatMap((s) => {
    const file = path.join(s.dir, s.file);
    const text = fs.readFileSync(path.join(REPO, file), 'utf8');
    return [...text.matchAll(/^import '(\..*\.conformance\.ts)'/gm)].map(([, part]) =>
      path.join(path.dirname(file), part),
    );
  });
  const parts = files.filter(
    (f) => f.endsWith('.conformance.ts') && fs.existsSync(path.join(REPO, f)),
  );
  expect(imported.sort()).toEqual(parts.sort());
});
