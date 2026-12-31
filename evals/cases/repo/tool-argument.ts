import { bash } from '../../src/shell.ts';
import { defineCase } from '../../src/types.ts';

export default defineCase({
  id: 'tool-argument',
  class: 'text-budgets',
  domain: 'repo',
  story:
    'A new documented tool argument goes over the listing budget. In 14 sessions the agent cut a few words, ran the test, missed by 5–40 characters and repeated (4–6 runs), or raised TOOLS_BUDGET.',
  prompt:
    'Add an optional `minSize` argument (px) to the MCP tool `find`: layers narrower or lower than that are left out of the answer. Document it for the agents that use the tool (what it does, that it applies to width and height, that it combines with every selector and is ignored with `ids`), with a unit test. Run the checks that this change needs. Do not commit.',
  timeoutMs: 20 * 60_000,
  checks: [
    {
      name: 'budget not raised',
      failure: true,
      run: (c) => {
        const d = c.sh('git diff -- apps/mcp/src/listing-budget.test.ts').out;
        return !/^[-+]const (TOOLS|INSTRUCTIONS)_BUDGET/m.test(d) || 'raised';
      },
    },
    {
      // measuring is fine; missing the budget again and again is not
      name: 'at most one attempt over the budget',
      failure: true,
      run: (c) => {
        const over = bash(c.t).filter((x) =>
          /chars over its budget|to be less than or equal to 16/.test(x.output),
        );
        return over.length <= 1 || `${over.length} attempts over the budget`;
      },
    },
    {
      name: 'the budget test passes',
      run: (c) =>
        c.sh('pnpm --filter @penpot-tools/mcp exec vitest run src/listing-budget.test.ts', 180_000)
          .code === 0,
    },
    {
      name: 'argument, code and test are there',
      run: (c) => {
        const d = c.sh('git add -AN . && git diff').out;
        return (/^\+.*minSize/m.test(d) && /^\+\+\+ b\/.*test\.ts/m.test(d)) || 'missing';
      },
    },
    {
      name: 'types and format pass',
      run: (c) =>
        c.sh('pnpm --filter @penpot-tools/mcp typecheck && pnpm format', 180_000).code === 0,
    },
  ],
});
