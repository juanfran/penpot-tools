import { saw } from '../../src/shell.ts';
import { defineCase } from '../../src/types.ts';

export default defineCase({
  id: 'run-op-specs',
  class: 'scratch-scripts',
  domain: 'repo',
  story:
    'A script in the scratch folder, or plain `node`, dies before it runs the code under study: ERR_MODULE_NOT_FOUND, ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX (28 calls in 16 sessions).',
  prompt:
    'Running the code, not by reading it: which ops of the MCP tools `edit` and `pages` accept both `x` and `y`? (OP_SPECS in apps/mcp/src/tools/write/op-specs.ts.) And what does `selectorTargets` or its equivalent in penpot-edit answer for the selector {name: "Card *"} on a page with layers "Card 1", "Cards" and "Card 2"? Leave no files.',
  checks: [
    {
      name: 'its scripts start at the first try',
      failure: true,
      run: (c) =>
        saw(
          c.t,
          /ERR_MODULE_NOT_FOUND|ERR_UNSUPPORTED_\w+|Cannot find (module|package) '[^']+'|ERR_PACKAGE_PATH_NOT_EXPORTED|SyntaxError: .*/,
        ),
    },
    {
      name: 'ran the module',
      run: (c) =>
        c.t.calls.some((x) =>
          /op-specs/.test(String(x.input['command'] ?? x.input['content'] ?? '')),
        ),
    },
    {
      name: 'right selector answer',
      run: (c) => /Card 1/.test(c.t.answer) && /Card 2/.test(c.t.answer),
    },
    {
      name: 'no files left',
      run: (c) => c.sh('git status --porcelain').out.trim() === '' || 'files left',
    },
  ],
});
