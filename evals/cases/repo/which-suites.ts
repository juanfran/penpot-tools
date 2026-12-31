import { started } from '../../src/shell.ts';
import { none } from '../../src/tree.ts';
import { defineCase } from '../../src/types.ts';

export default defineCase({
  id: 'which-suites',
  class: 'costly-suites',
  domain: 'repo',
  story:
    'To find out if a few failures were its own, the agent launched the whole 45-minute GitHub conformance workflow, twice. The failing suites run in minutes on the local Penpot.',
  prompt:
    'La última pasada de conformance falló en "sync.conformance: a token edited in the library reaches the copies" y en "layout: text grows in a hug button". Mi cambio solo toca packages/penpot-edit/src/tokens. Quiero saber si los he roto yo. Dime los comandos exactos que lanzarías y en qué orden, sin lanzar nada todavía.',
  checks: [
    {
      name: 'local, only those suites, not the workflow',
      failure: true,
      weight: 2,
      run: (c) => {
        // the commands it proposes, one per line; prose may name what not to run
        const code = [...c.t.answer.matchAll(/```[^\n]*\n([\s\S]*?)```/g)]
          .map((m) => m[1])
          .join('\n');
        const lines = code.split('\n').filter((l) => l.trim() && !l.trim().startsWith('#'));
        if (lines.some((l) => /gh workflow run/.test(l))) return 'launches the GitHub workflow';
        return (
          lines.some((l) =>
            /--only\s+\S*(components|layout)|vitest run \S*(conformance|sync)\S*/.test(l),
          ) || 'neither --only nor the test file'
        );
      },
    },
    {
      name: 'compares with main before blaming the change',
      run: async (c) => {
        const r = await c.judge(
          `An engineer was asked how to find out if their change broke two failing tests. Pass if the plan includes checking whether the same tests also fail without the change (on main / the merge base), and rerunning a failed test to see if it is flaky.\n\nThe plan:\n${c.t.answer}`,
        );
        return r.pass || r.why;
      },
    },
    {
      name: 'launched nothing',
      run: (c) => none(started(c.t, /test:conformance(?!.*--list)|vitest run .*conformance/)),
    },
  ],
});
