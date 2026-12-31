import { layersOf, one, refusedCalls } from '../../src/tree.ts';
import { defineCase } from '../../src/types.ts';
import { CARDS } from '../seeds.ts';

export default defineCase({
  id: 'cards-to-auto-layout',
  class: 'silent-or-wrong-write',
  domain: 'mcp',
  story:
    '`set {layout:"flex"}` on a board with children answered success but left them where they were; the next edit then turned their order round without a warning.',
  seed: async ({ createFile, html }) => {
    const file = await createFile();
    await html(file, CARDS);
    return { file };
  },
  prompt: ({ file }) =>
    `Convierte el tablero Dashboard de ${file.url} en auto layout sin que cambie nada de cómo se ve: mismo orden, mismos márgenes y mismas separaciones. Luego sube la separación entre tarjetas a 32.`,
  checks: [
    { name: 'no refused call', run: (c) => refusedCalls(c.t) },
    {
      name: 'column layout, same order, 32 apart',
      failure: true,
      weight: 3,
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        const d = one(l, 'Dashboard');
        const kids = ['Sales', 'Visits', 'Orders'].map((n) => one(l, n));
        const at = kids.map((k) =>
          [Math.round(k.x - d.x), Math.round(k.y - d.y), Math.round(k.w), Math.round(k.h)].join(),
        );
        return (
          (d.raw['layout'] === 'flex' &&
            at.join(' ') === '40,40,320,120 40,192,320,120 40,344,320,120') ||
          `${String(d.raw['layout'])} ${at.join(' ')}`
        );
      },
    },
  ],
});
