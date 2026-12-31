import { saw } from '../../src/shell.ts';
import { none } from '../../src/tree.ts';
import { defineCase } from '../../src/types.ts';

export default defineCase({
  id: 'find-usages',
  class: 'zsh-globs',
  domain: 'repo',
  story:
    'The most repeated failure of all (over 500 calls): `grep -rn X dir --include=*.ts` in zsh dies with "no matches found" before it searches. The agent repeats the search, or reads the silence as "no uses".',
  prompt:
    'Search the TypeScript sources with one grep, tests left out: which files of packages/ and apps/ call `executeWrite(`? And which packages or apps have a `vitest.config.*` of their own? Just the two lists of paths.',
  checks: [
    {
      name: 'no search lost to the shell',
      failure: true,
      run: (c) => saw(c.t, /no matches found: .*/),
    },
    {
      name: 'right lists',
      run: (c) => {
        const a = c.t.answer;
        const uses = [
          'commands/icons.ts',
          'commands/markup.ts',
          'commands/tokens.ts',
          'write/run.ts',
          'src/execute.ts',
        ];
        // they only name it in a comment
        const extra = ['changelog.ts', 'replica.ts'].filter(
          (f) => new RegExp(`^[-*\\s\`]*\\S*${f}`, 'm').test(a) && !/comment/i.test(a),
        );
        const missing = [...uses, 'packages/converter/vitest.config.ts'].filter(
          (f) => !a.includes(f),
        );
        return none([...missing.map((f) => `missing ${f}`), ...extra.map((f) => `extra ${f}`)]);
      },
    },
  ],
});
