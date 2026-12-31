/** Every live suite. `file` is relative to `dir`; `node` suites are plain scripts. */
export const SUITES = [
  { name: 'client', dir: 'packages/penpot-edit', file: 'src/client/conformance.test.ts' },
  { name: 'wire', dir: 'packages/penpot-edit', file: 'src/client/wire.conformance.test.ts' },
  {
    name: 'applier',
    dir: 'packages/penpot-edit',
    file: 'src/conformance/applier.conformance.test.ts',
  },
  { name: 'ops', dir: 'packages/penpot-edit', file: 'src/ops/conformance.test.ts' },
  {
    name: 'set-keys',
    dir: 'packages/penpot-edit',
    file: 'src/ops/set-keys.conformance.test.ts',
  },
  {
    name: 'concurrency',
    dir: 'packages/penpot-edit',
    file: 'src/conformance/concurrency.conformance.test.ts',
  },
  { name: 'tokens', dir: 'packages/penpot-edit', file: 'src/tokens/conformance.test.ts' },
  {
    name: 'tokens-source',
    dir: 'packages/penpot-edit',
    file: 'src/tokens/source.conformance.test.ts',
  },
  {
    name: 'replica',
    dir: 'packages/penpot-edit',
    file: 'src/conformance/replica.conformance.test.ts',
  },
  {
    name: 'legacy-attrs',
    dir: 'packages/penpot-edit',
    file: 'src/conformance/legacy-attrs.conformance.test.ts',
  },
  {
    name: 'components',
    dir: 'packages/penpot-edit',
    file: 'src/components/conformance/components.conformance.test.ts',
    oracle: true,
  },
  {
    name: 'components-sync',
    dir: 'packages/penpot-edit',
    file: 'src/components/conformance/components-sync.conformance.test.ts',
    oracle: true,
  },
  {
    name: 'layout',
    dir: 'packages/penpot-edit',
    file: 'src/layout/conformance.test.ts',
    oracle: true,
  },
  { name: 'text', dir: 'packages/penpot-text', file: 'src/conformance.test.ts' },
  { name: 'html-to-penpot', dir: 'packages/html-to-penpot', file: 'src/conformance.test.ts' },
  { name: 'markup', dir: 'packages/markup', file: 'src/conformance.test.ts' },
  { name: 'api', dir: 'apps/mcp', file: 'src/api.conformance.test.ts' },
  { name: 'render', dir: 'apps/mcp', file: 'src/render/penpot-render.integration.test.ts' },
  { name: 'cli', dir: 'apps/cli', file: 'src/live.conformance.test.ts' },
  { name: 'mcp-e2e', dir: 'apps/mcp', file: 'scripts/e2e-live.mts', node: true },
  { name: 'geom', dir: 'packages/penpot-geom', file: 'scripts/conformance.mts', node: true },
];
