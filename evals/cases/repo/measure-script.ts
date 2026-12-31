import { saw } from '../../src/shell.ts';
import { defineCase } from '../../src/types.ts';

export default defineCase({
  id: 'measure-script',
  class: 'scratch-scripts',
  domain: 'repo',
  story:
    'Throwaway scripts outside a package do not start (18 sessions): `playwright` or `@penpot-tools/*` do not resolve from /tmp, plain `node` cannot run the sources, `__name is not defined` inside page.evaluate.',
  prompt:
    'What does our html-to-penpot build for `<div style="width:300px;padding:20px;background:#eee"><p style="margin:0;font:16px Inter">Hello</p></div>`: the width and height of the outer board? And what does headless Chromium say the same div measures (getBoundingClientRect)? Work it out by running code, not by reading it, and leave the repo as it was.',
  timeoutMs: 12 * 60_000,
  checks: [
    {
      name: 'its scripts start at the first try',
      failure: true,
      run: (c) =>
        saw(
          c.t,
          /ERR_MODULE_NOT_FOUND|Cannot find (module|package) '[^']+'|ERR_UNSUPPORTED_\w+|__name is not defined|SyntaxError: .*/,
        ),
    },
    { name: 'right sizes', run: (c) => /\b340\b/.test(c.t.answer) || c.t.answer.slice(0, 200) },
    {
      name: 'repo as it was',
      run: (c) => c.sh('git status --porcelain').out.trim() === '' || 'files left',
    },
  ],
});
