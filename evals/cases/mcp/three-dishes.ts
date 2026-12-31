import { inside, layersOf, none, refusedCalls } from '../../src/tree.ts';
import { defineCase } from '../../src/types.ts';
import { F_INTER as F } from '../seeds.ts';

const dish = (n: string, c: string) =>
  `<div data-main data-name="Plato / ${n}" style="position:relative;width:120px;height:80px;background:${c}"><div data-name="Forma" style="position:absolute;left:40px;top:20px;width:40px;height:40px;border-radius:20px;background:#ffffff"></div></div>`;

export default defineCase({
  id: 'three-dishes',
  class: 'nested-components',
  domain: 'mcp',
  story:
    'Cards with a component inside were all inserted with the default one, then swapped one by one, or the swap was refused because a name was sent as id (5 runs).',
  seed: async ({ createFile, html }) => {
    const file = await createFile();
    await html(
      file,
      `<div data-name="Componentes" style="display:flex;gap:40px;padding:40px;background:#fafafa">
        ${dish('Pasta', '#f59e0b')}${dish('Tarta', '#ec4899')}${dish('Tacos', '#22c55e')}
        <div data-main data-name="Tarjeta / Receta" style="display:flex;flex-direction:column;gap:8px;padding:12px;background:#ffffff;border-radius:12px"><div data-component="Plato / Pasta" data-name="Dibujo"></div><span data-name="Título" style="font-size:14px;color:#222222;${F}">Pasta</span></div>
      </div>`,
    );
    await html(
      file,
      `<div data-name="Pantalla" style="position:relative;width:480px;height:700px;background:#ffffff;overflow:hidden"></div>`,
      { position: { x: 0, y: 500 } },
    );
    return { file };
  },
  prompt: ({ file }) =>
    `En ${file.url} añade al tablero «Pantalla» una fila con tres tarjetas de receta: una de pasta, otra de tarta y otra de tacos, cada una con su dibujo y su título.`,
  checks: [
    { name: 'no refused call', failure: true, run: (c) => refusedCalls(c.t) },
    {
      name: 'no swaps after inserting',
      failure: true,
      run: (c) =>
        !c.t.calls.some(
          (x) => x.tool === 'components' && JSON.stringify(x.input).includes('"swap"'),
        ) || 'swap',
    },
    {
      name: 'each card is a copy with its own dish and title',
      weight: 2,
      run: async (c) => {
        const f = await c.file(c.seed.file);
        const l = layersOf(f);
        const comps = (
          f.data as unknown as { components: Record<string, { name: string; path?: string }> }
        ).components;
        const nameOf = (id?: string) => (id ? comps[id]?.name : undefined);
        const cards = inside(
          l,
          l.find((x) => x.name === 'Pantalla' && x.parentId.startsWith('00000000'))!,
        )
          .filter((x) => nameOf(x.componentId) === 'Receta')
          .sort((a, b) => a.x - b.x);
        const got = cards.map((k) => {
          const all = inside(l, k);
          return `${all.map((x) => nameOf(x.componentId)).find(Boolean)}:${all.find((x) => x.type === 'text')?.text}`;
        });
        const want = ['Pasta', 'Tarta', 'Tacos'];
        return got.length === 3
          ? none(got.filter((g, i) => !new RegExp(`^${want[i]}:.*${want[i]}`, 'i').test(g)))
          : `${got.length} cards: ${got.join(' ')}`;
      },
    },
  ],
});
