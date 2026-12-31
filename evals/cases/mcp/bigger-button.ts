import { layersOf, named, none, refusedCalls } from '../../src/tree.ts';
import { defineCase } from '../../src/types.ts';
import { CARDS } from '../seeds.ts';

export default defineCase({
  id: 'bigger-button',
  class: 'css-habits-refused',
  domain: 'mcp',
  story:
    'width / height next to other properties in `set` refused the whole call (it needs resize), and `duplicate` with x / y was refused (only dx / dy).',
  seed: async ({ createFile, html }) => {
    const file = await createFile();
    await html(file, CARDS);
    return { file };
  },
  prompt: ({ file }) =>
    `En ${file.url} haz las tarjetas de 100 de alto con esquinas de 24 y añade una cuarta, «Returns», 24px por debajo de la última. Agranda el tablero para que quepa con el mismo margen abajo.`,
  checks: [
    { name: 'no refused call', failure: true, run: (c) => refusedCalls(c.t) },
    {
      name: 'four cards of 320×100 with radius 24',
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file)).filter((x) => x.w === 320);
        const bad = l.filter((x) => x.h !== 100 || x.raw['r1'] !== 24);
        return l.length === 4
          ? none(bad.map((x) => `${x.name} ${x.h} r${String(x.raw['r1'])}`))
          : `${l.length} cards`;
      },
    },
    {
      name: 'the fourth is 24 below the third, with its title',
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        const cards = l.filter((x) => x.w === 320).sort((a, b) => a.y - b.y);
        const [third, last] = cards.slice(-2);
        const title = named(l, 'Card title').find((x) => x.parentId === last?.id);
        return (
          (last!.y - third!.y - third!.h === 24 && title?.text === 'Returns') ||
          `${last!.y - third!.y - third!.h} ${title?.text}`
        );
      },
    },
    {
      name: 'the board leaves 40 below',
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        const board = named(l, 'Dashboard')[0]!;
        const end = Math.max(...l.filter((x) => x.w === 320).map((x) => x.y + x.h));
        return Math.abs(board.y + board.h - end - 40) <= 32 || String(board.y + board.h - end);
      },
    },
  ],
});
