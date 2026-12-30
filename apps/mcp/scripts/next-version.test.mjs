import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { contentsOf, nextVersion } from './next-version.mjs';

it.each([
  ['0.3.0', '0.3.0', '0.3.1'],
  ['0.3.9', '0.3.0', '0.3.10'],
  ['0.3.9', '0.4.0', '0.4.0'],
  ['0.9.4', '1.0.0', '1.0.0'],
  ['1.0.2', '0.9.0', '1.0.3'],
])('npm has %s, package.json says %s: %s', (published, own, next) => {
  expect(nextVersion(published, own)).toBe(next);
});

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'package-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('two packages are the same when only the version differs', () => {
  const make = (name, version, code) => {
    mkdirSync(join(dir, name, 'dist'), { recursive: true });
    writeFileSync(join(dir, name, 'package.json'), JSON.stringify({ name: 'p', version }));
    writeFileSync(join(dir, name, 'dist', 'mcp.mjs'), code);
    return contentsOf(join(dir, name));
  };
  const a = make('a', '1.0.0', 'x');
  expect(make('b', '1.0.1', 'x')).toBe(a);
  expect(make('c', '1.0.0', 'y')).not.toBe(a);
});
