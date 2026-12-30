import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { bundledServer } from './bundle.mjs';

let dist;
beforeEach(() => {
  dist = mkdtempSync(join(tmpdir(), 'penpot-mcp-bundle-'));
});
afterEach(() => rmSync(dist, { recursive: true, force: true }));

const manifest = () => JSON.parse(readFileSync(join(dist, 'inputs.json'), 'utf8'));

it('bundles once and reuses it while no source changes', async () => {
  const first = await bundledServer({ dist });
  expect(first).toEqual({ file: join(dist, 'mcp.mjs'), built: true });
  expect(readdirSync(join(dist, 'data')).length).toBeGreaterThan(0);
  expect(Object.keys(manifest().inputs)).toEqual(
    expect.arrayContaining([
      'apps/mcp/src/index.ts',
      'packages/penpot-edit/src/execute.ts',
      'pnpm-lock.yaml',
    ]),
  );
  expect(await bundledServer({ dist })).toEqual({ ...first, built: false });
  expect(readdirSync(dist).filter((f) => f.endsWith('.tmp'))).toEqual([]);
});

it('bundles again when a source changed, is gone, or the manifest is unreadable', async () => {
  await bundledServer({ dist });
  const good = manifest();
  for (const text of [
    JSON.stringify({ inputs: { ...good.inputs, 'apps/mcp/src/index.ts': '1:1' } }),
    JSON.stringify({ inputs: { ...good.inputs, 'apps/mcp/src/gone.ts': '1:1' } }),
    '{"inputs":',
  ]) {
    writeFileSync(join(dist, 'inputs.json'), text);
    expect((await bundledServer({ dist })).built).toBe(true);
    expect(manifest()).toEqual(good);
  }
});

it('two starts at once leave one whole bundle', async () => {
  const [a, b] = await Promise.all([bundledServer({ dist }), bundledServer({ dist })]);
  expect(a.file).toBe(b.file);
  expect((await bundledServer({ dist })).built).toBe(false);
});
