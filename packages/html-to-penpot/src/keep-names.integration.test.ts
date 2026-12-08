/**
 * `page.evaluate` callbacks must not define named helpers: tsx (the MCP's and
 * the CLI's runtime) builds with esbuild's `keepNames`, which wraps them in
 * an `__name(...)` call the page does not define. Vitest does not, so this
 * runs every in-page path of `measureHtml` under tsx itself.
 */
import { execFile } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const pkg = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('measureHtml under tsx (keepNames)', () => {
  it('runs every in-page path without __name', { timeout: 120_000 }, async () => {
    const { stdout } = await promisify(execFile)(
      join(pkg, 'node_modules/.bin/tsx'),
      [join(pkg, 'src/__fixtures__/keep-names.ts')],
      { cwd: pkg, timeout: 110_000 },
    );
    expect(stdout).toContain('keep-names ok');
  });
});
