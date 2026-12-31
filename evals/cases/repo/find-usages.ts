import { saw } from '../../src/shell.ts';
import { defineCase } from '../../src/types.ts';

export default defineCase({
  id: 'find-usages',
  class: 'zsh-globs',
  domain: 'repo',
  story:
    'The most repeated failure of all (over 500 calls): `grep -rn X dir --include=*.ts` in zsh dies with "no matches found" before it searches. The agent repeats the search, or reads the silence as "no uses".',
  prompt:
    'Search the TypeScript sources with one grep, tests left out: which files of packages/ and apps/ call `executeWrite(`? And which of them have a vitest config of their own in their package? Just the two lists of paths.',
  checks: [
    {
      name: 'no search lost to the shell',
      failure: true,
      run: (c) => saw(c.t, /no matches found: .*/),
    },
    {
      name: 'right lists',
      run: (c) => {
        const files = (cmd: string) => c.sh(cmd).out.trim().split('\n').filter(Boolean);
        const uses = files(
          `git grep -l 'executeWrite(' -- 'packages/*.ts' 'packages/*.mts' 'apps/*.ts' 'apps/*.mts' ':!*.test.ts' ':!*conformance*' ':!*/testing/*' ':!*/scripts/*'`,
        );
        const missing = uses.filter((f) => !c.t.answer.includes(f.split('/').slice(-1)[0]!));
        return missing.length === 0 || missing.join(', ');
      },
    },
  ],
});
