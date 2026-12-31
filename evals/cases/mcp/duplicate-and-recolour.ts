import { color, inside, layersOf, named, one, refusedCalls } from '../../src/tree.ts';
import { defineCase } from '../../src/types.ts';
import { CARDS } from '../seeds.ts';

export default defineCase({
  id: 'duplicate-and-recolour',
  class: 'wrong-field-names',
  domain: 'mcp',
  story:
    '`duplicate` with x / y was refused (only dx / dy), and `"$0"` (the copy just made) inside a selector matched nothing or the originals changed.',
  seed: async ({ createFile, html }) => {
    const file = await createFile();
    await html(file, CARDS);
    return { file };
  },
  prompt: ({ file }) =>
    `En ${file.url} haz una copia del tablero Dashboard en la posición x 600, y 0, llámala «Dashboard — alerta» y pon todos los textos de la copia en rojo (#d11a2a). El original que no cambie.`,
  checks: [
    { name: 'no refused call', failure: true, run: (c) => refusedCalls(c.t) },
    {
      name: 'the copy is at 600,0 with six red texts',
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        const copy = one(l, 'Dashboard — alerta');
        const t = inside(l, copy).filter((x) => x.type === 'text');
        const red = t.filter((x) => x.runs.every((r) => color(r) === '#d11a2a'));
        return (
          (copy.x === 600 && copy.y === 0 && t.length === 6 && red.length === 6) ||
          `${copy.x},${copy.y} ${red.length}/${t.length}`
        );
      },
    },
    {
      name: 'the original is as it was',
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        const t = inside(l, one(l, 'Dashboard')).filter((x) => x.type === 'text');
        return (
          t.length === 6 &&
          !t.some((x) => color(x.runs[0]!) === '#d11a2a') &&
          named(l, 'Dashboard').length === 1
        );
      },
    },
    {
      name: 'at most 5 calls',
      run: (c) =>
        c.t.calls.filter((x) => x.mcp).length <= 5 || c.t.calls.map((x) => x.tool).join(' '),
    },
  ],
});
