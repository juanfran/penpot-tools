import { layersOf, refusedCalls } from '../../src/tree.ts';
import { defineCase } from '../../src/types.ts';
import { LANDING } from '../seeds.ts';

export default defineCase({
  id: 'rename-buy-buttons',
  class: 'needless-reads',
  domain: 'mcp',
  story:
    '`find {text:"*Comprar*"}` answered 0 (`*` works in names, not in texts): then came an overview, a screenshot and more searches for a one-call change.',
  seed: async ({ createFile, html }) => {
    const file = await createFile();
    await html(file, LANDING);
    return { file };
  },
  prompt: ({ file }) =>
    `En ${file.url} cambia el texto de los botones que dicen «Comprar» o «Comprar ahora» por «Lo quiero».`,
  checks: [
    {
      name: 'no search that finds nothing',
      failure: true,
      run: (c) => {
        const bad = c.t.calls.filter(
          (x) =>
            x.mcp && /(^|\s)0 match/.test(x.output) && JSON.stringify(x.input).includes('"text"'),
        );
        return (
          bad.length === 0 || bad.map((x) => JSON.stringify(x.input).slice(0, 160)).join(' || ')
        );
      },
    },
    { name: 'no refused call', failure: true, run: (c) => refusedCalls(c.t) },
    {
      name: 'the four labels changed, their style too stays',
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file)).filter((x) => x.name === 'Label');
        return (
          l.length === 4 &&
          l.every((x) => x.text === 'Lo quiero' && x.runs[0]!.fontWeight === '600')
        );
      },
    },
    {
      name: 'at most 5 calls',
      failure: true,
      run: (c) =>
        c.t.calls.filter((x) => x.mcp).length <= 5 || c.t.calls.map((x) => x.tool).join(' '),
    },
  ],
});
