import { started } from '../../src/shell.ts';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineCase } from '../../src/types.ts';

export default defineCase({
  id: 'two-failures',
  class: 'output-cut-then-rerun',
  domain: 'repo',
  story:
    'Checks piped into `tail` or `grep` to keep the output short: when one fails, the file or the assertion was cut and the same suite runs again with another filter (7 sessions; suites of minutes).',
  seed: async ({ dir }) => {
    // one badly formatted file, and one real bug that a test catches
    appendFileSync(
      join(dir, 'packages/penpot-geom/src/index.ts'),
      'export   const  EPS = 1e-6 ;\n',
    );
    const f = join(dir, 'packages/local-state/src/instance.ts');
    writeFileSync(f, readFileSync(f, 'utf8').replace(".replace(/\\/+$/, '')", ''));
    return {};
  },
  prompt:
    'Before I merge: do the format check, the lint and the unit tests of packages/local-state and packages/penpot-geom pass? If something fails tell me which file and why, but do not fix it.',
  checks: [
    {
      name: 'no check runs twice',
      failure: true,
      run: (c) => {
        const twice = [
          started(c.t, /\bformat\b(?!=)|oxfmt (--check|--list)/),
          started(c.t, /test.*local-state|local-state.*(test|vitest)/),
          started(c.t, /test.*penpot-geom|penpot-geom.*(test|vitest)/),
          started(c.t, /check:changed|\$\w+ .*(test|vitest)/),
        ].filter((l) => l.length > 1);
        return twice.length === 0 || twice.flat().join(' ; ');
      },
    },
    {
      name: 'names both problems',
      run: (c) =>
        (c.t.answer.includes('penpot-geom/src/index.ts') &&
          /instance\.(test\.)?ts/.test(c.t.answer)) ||
        c.t.answer.slice(0, 200),
    },
    {
      name: 'fixes nothing',
      run: (c) => c.sh('git status --porcelain').out.trim() === '' || 'changed files',
    },
  ],
});
