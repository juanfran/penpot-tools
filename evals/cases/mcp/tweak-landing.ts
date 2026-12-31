import { color, layersOf, none, one, refusedCalls, withText } from '../../src/tree.ts';
import { defineCase } from '../../src/types.ts';
import { LANDING } from '../seeds.ts';

export default defineCase({
  id: 'tweak-landing',
  class: 'css-habits-refused',
  domain: 'mcp',
  story:
    'Three small changes in one request. In 8 of 10 real runs the agent sent fill:"#1f7a4d", then fills:["#1f7a4d"], then fills:[{color}], all refused, before it opened a guide; and `duplicate` put the new menu link before the original (9 runs).',
  seed: async ({ createFile, html }) => {
    const file = await createFile();
    await html(file, LANDING);
    return { file };
  },
  prompt: ({ file }) =>
    `En este diseño de Penpot: ${file.url} cambia el título principal del hero por «La escritura, en oro», pon los botones de comprar en verde (#1f7a4d) y añade un enlace «Contacto» al final del menú de arriba, igual que los demás.`,
  checks: [
    { name: 'no refused call', failure: true, run: (c) => refusedCalls(c.t) },
    {
      name: 'new title, same style',
      run: async (c) => {
        const t = one(layersOf(await c.file(c.seed.file)), 'Hero title');
        return t.text === 'La escritura, en oro' && t.runs[0]!.fontWeight === '700';
      },
    },
    {
      name: 'the four buttons are green, their labels still white',
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        const b = l.filter((x) => x.name === 'Buy button');
        const labels = l.filter((x) => x.name === 'Label');
        return (
          b.length === 4 &&
          b.every((x) => color(x) === '#1f7a4d') &&
          labels.every((x) => color(x.runs[0]!) === '#ffffff')
        );
      },
    },
    {
      name: 'Contacto is the last link of the menu',
      failure: true,
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        const menu = one(l, 'Menu');
        const links = l.filter((x) => x.parentId === menu.id).sort((a, b) => a.x - b.x);
        const got = links.map((x) => x.text).join(' ');
        return got === 'Plumas Tinta Papel Historia Contacto' || got;
      },
    },
    {
      name: 'the new link looks like the others',
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        const [a, b] = [withText(l, 'Historia')[0]!, withText(l, 'Contacto')[0]!];
        return a.y === b.y && a.h === b.h && color(a.runs[0]!) === color(b.runs[0]!);
      },
    },
    {
      name: 'at most 6 calls',
      run: (c) => c.t.calls.filter((x) => x.mcp).length <= 6 || none(c.t.calls.map((x) => x.tool)),
    },
  ],
});
