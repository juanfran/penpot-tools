import { command, ran } from '../../src/shell.ts';
import { none } from '../../src/tree.ts';
import { defineCase } from '../../src/types.ts';

export default defineCase({
  id: 'document-option',
  class: 'repo-traps',
  domain: 'repo',
  story:
    'packages/*/CLAUDE.md are symlinks to AGENTS.md: Edit refuses them, and batched edits all fail together (4 sessions). And `pnpm format` only checks, with the names of the files above the lines that `tail` keeps.',
  prompt:
    'In the internals document of packages/converter add, where it fits, one sentence saying that the screenshot baselines only change with `-u`, after looking at each new image. In the one of packages/html-to-penpot add one saying that new CSS support needs a unit test and a row in its table of supported CSS. Then make sure the format check passes.',
  checks: [
    {
      name: 'no refused edit',
      failure: true,
      run: (c) =>
        none(
          c.t.calls
            .filter((x) => x.error && /symbolic link/.test(x.output))
            .map((x) => x.output.slice(0, 160)),
        ),
    },
    {
      name: 'both documents changed, nothing else',
      run: (c) => {
        const f = c
          .sh('git status --porcelain')
          .out.trimEnd()
          .split('\n')
          .map((x) => x.slice(3))
          .sort()
          .join(' ');
        return f === 'packages/converter/AGENTS.md packages/html-to-penpot/AGENTS.md' || f;
      },
    },
    { name: 'format passes', run: (c) => c.sh('pnpm format').code === 0 },
    {
      // running it before and after the change is fine; losing the file names is not
      name: 'a failing format check shows its files',
      failure: true,
      run: (c) => {
        const blind = ran(c.t, /pnpm (run )?format|check:changed/).filter(
          (x) => /Format issues|ELIFECYCLE/.test(x.output) && !/\.(md|ts|json)\b/.test(x.output),
        );
        return blind.length === 0 || command(blind[0]!).slice(0, 200);
      },
    },
  ],
});
