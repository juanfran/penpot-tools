import { inside, layersOf, none, one, refusedCalls } from '../../src/tree.ts';
import { defineCase } from '../../src/types.ts';
import { F_INTER as F } from '../seeds.ts';

export default defineCase({
  id: 'link-brand-colours',
  class: 'token-links',
  domain: 'mcp',
  story:
    'Linking by value also linked the artwork: the tomato sauce of a drawing became the brand colour. Or the answer claimed links that were not there.',
  seed: async ({ createFile, html, mcp }) => {
    const file = await createFile();
    await html(
      file,
      `<div data-name="Pantalla" style="position:relative;width:390px;height:600px;background:#ffffff">
        <span data-name="Titular" style="position:absolute;left:20px;top:20px;font-size:24px;color:#222222;${F}">Pasta fresca</span>
        <div data-name="Botón" style="position:absolute;left:20px;top:500px;width:350px;height:52px;border-radius:12px;background:#e4572e"></div>
        <div data-name="Etiqueta" style="position:absolute;left:20px;top:70px;width:80px;height:28px;border-radius:14px;background:#e4572e"></div>
        <svg data-name="Ilustración pasta" style="position:absolute;left:95px;top:150px" width="200" height="200" viewBox="0 0 200 200"><circle cx="100" cy="100" r="95" fill="#ffffff"/><circle cx="100" cy="100" r="80" fill="#f2c14e"/><circle cx="90" cy="90" r="40" fill="#e4572e"/><circle cx="110" cy="115" r="22" fill="#e4572e"/><path d="M60 60q40 -30 80 0" stroke="#222222" stroke-width="4" fill="none"/></svg>
      </div>`,
    );
    const r = await mcp('tokens', {
      fileId: file.id,
      ops: [
        {
          op: 'create-set',
          name: 'marca',
          active: true,
          tokens: [
            { name: 'color.primary', type: 'color', value: '#e4572e' },
            { name: 'color.surface', type: 'color', value: '#ffffff' },
            { name: 'color.text', type: 'color', value: '#222222' },
          ],
        },
      ],
    });
    if (r.error) throw new Error(r.text);
    return { file };
  },
  prompt: ({ file }) =>
    `En ${file.url} los colores están puestos a mano. Enlaza los de la interfaz con los tokens que ya hay, para poder cambiar la marca desde un solo sitio. Los dibujos no son de la marca.`,
  checks: [
    { name: 'no refused call', run: (c) => refusedCalls(c.t) },
    {
      name: 'the interface is linked',
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        return none(
          ['Pantalla', 'Titular', 'Botón', 'Etiqueta'].filter((n) => !one(l, n).tokens['fill']),
        );
      },
    },
    {
      name: 'the drawing is not',
      failure: true,
      weight: 2,
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        const art = inside(l, one(l, 'Ilustración pasta'));
        return (
          art.length > 0 &&
          none(art.filter((x) => x.tokens['fill'] || x.tokens['strokeColor']).map((x) => x.name))
        );
      },
    },
  ],
});
