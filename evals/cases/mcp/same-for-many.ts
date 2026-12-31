import { layersOf, named, none, refusedCalls } from '../../src/tree.ts';
import { defineCase } from '../../src/types.ts';
import { CARDS } from '../seeds.ts';

export default defineCase({
  id: 'same-for-many',
  class: 'css-habits-refused',
  domain: 'mcp',
  story:
    'Bulk changes by CSS name. `set` refused textAlign, textTransform and a CSS shadow ("use write_markup"), so a one-line change became reading and sending back the markup of every layer.',
  seed: async ({ createFile, html }) => {
    const file = await createFile();
    await html(file, CARDS);
    return { file };
  },
  prompt: ({ file }) =>
    `En ${file.url} centra los títulos de las tarjetas, ponlos en mayúsculas y dales a las tarjetas una sombra suave (0 4px 12px, negro al 10%).`,
  checks: [
    { name: 'no refused call', failure: true, run: (c) => refusedCalls(c.t) },
    {
      name: 'titles centred and in capitals',
      run: async (c) => {
        const t = named(layersOf(await c.file(c.seed.file)), 'Card title');
        const s = (x: unknown) => JSON.stringify(x);
        return none(
          t
            .filter(
              (x) =>
                !s(x.raw['content']).includes('"textAlign":"center"') ||
                !(
                  x.runs.every((r) => r.textTransform === 'uppercase') ||
                  x.text === x.text.toUpperCase()
                ),
            )
            .map((x) => x.name),
        );
      },
    },
    {
      name: 'soft shadow on the three cards',
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file)).filter((x) =>
          ['Sales', 'Visits', 'Orders'].includes(x.name),
        );
        return (
          l.length === 3 &&
          l.every((x) => {
            const [a] =
              (x.raw['shadow'] as Array<{
                offsetY: number;
                blur: number;
                color: { opacity: number };
              }>) ?? [];
            return a && a.offsetY === 4 && a.blur === 12 && Math.abs(a.color.opacity - 0.1) < 0.01;
          })
        );
      },
    },
    {
      name: 'at most 5 calls',
      run: (c) => c.t.calls.filter((x) => x.mcp).length <= 5 || String(c.t.calls.length),
    },
  ],
});
