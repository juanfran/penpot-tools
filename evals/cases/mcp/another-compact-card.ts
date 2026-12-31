import { inside, layersOf, one, refusedCalls } from '../../src/tree.ts';
import { defineCase } from '../../src/types.ts';
import { F_INTER as F } from '../seeds.ts';

export default defineCase({
  id: 'another-compact-card',
  class: 'names-and-ids',
  domain: 'mcp',
  story:
    'Answers call a component "Compacta" when its layer is "Receta / Compacta": searches by that name found nothing, or the wrong copy was changed (4 runs).',
  seed: async ({ createFile, html }) => {
    const file = await createFile();
    const copy = (t: string) =>
      `<div data-component="Receta / Compacta"><span data-name="Título">${t}</span></div>`;
    await html(
      file,
      `<div data-main="Receta / Compacta" style="display:flex;flex-direction:column;gap:8px;width:150px;padding:10px;box-sizing:border-box;background:#fff7ed;border-radius:12px"><div data-name="Foto" style="width:130px;height:80px;background:#fdba74;border-radius:8px"></div><span data-name="Título" style="font-size:14px;color:#222222;${F}">Título</span></div>`,
    );
    await html(
      file,
      `<div data-name="Más recetas" style="display:flex;gap:16px;width:600px;padding:20px;background:#ffffff">${copy('Lentejas')}${copy('Paella')}</div>`,
      { position: { x: 0, y: 300 } },
    );
    return { file };
  },
  prompt: ({ file }) =>
    `En ${file.url} añade otra tarjeta compacta al final de la fila «Más recetas», con el título «Tarta de queso», y hazla un poco más ancha que las otras: 180 px.`,
  checks: [
    { name: 'no refused call', failure: true, run: (c) => refusedCalls(c.t) },
    {
      name: 'third copy, last in the row, 180 wide, with its title',
      weight: 2,
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        const row = one(l, 'Más recetas');
        const cards = l.filter((x) => x.parentId === row.id).sort((a, b) => a.x - b.x);
        const last = cards.at(-1)!;
        const title = inside(l, last).find((x) => x.type === 'text')?.text;
        return (
          (cards.length === 3 &&
            Boolean(last.componentId) &&
            last.w === 180 &&
            title === 'Tarta de queso') ||
          `${cards.length} cards, last ${last.w} "${title}"`
        );
      },
    },
    {
      name: 'the others and the component are as they were',
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        return l.filter((x) => x.componentId && x.w === 150).length === 3;
      },
    },
  ],
});
