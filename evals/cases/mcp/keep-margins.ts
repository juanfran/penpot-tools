import { layersOf, named, none, refusedCalls } from '../../src/tree.ts';
import { defineCase } from '../../src/types.ts';
import { F_INTER as F } from '../seeds.ts';

const plan = (n: string) =>
  `<div data-name="Plan" style="display:flex;flex-direction:column;align-items:center;gap:8px;width:240px;padding:24px;background:#ffffff;border-radius:16px"><span data-name="Plan name" style="font-size:20px;font-weight:700;color:#1d1d1f;${F}">${n}</span><span data-name="Plan text" style="font-size:14px;color:#6e6e73;${F}">Para empezar</span><div data-name="Buy" style="display:flex;justify-content:center;margin-top:20px;padding:10px 20px;border-radius:20px;background:#0071e3"><span data-name="Label" style="font-size:14px;color:#ffffff;${F}">Comprar</span></div></div>`;

export default defineCase({
  id: 'keep-margins',
  class: 'silent-or-wrong-write',
  domain: 'mcp',
  story:
    'A layer read alone does not print its margin, and sending it back removed the margin without a warning: the three buttons moved, and the change was undone and made again.',
  seed: async ({ createFile, html }) => {
    const file = await createFile();
    await html(
      file,
      `<div data-name="Comparativa" style="display:flex;gap:24px;padding:40px;background:#f5f5f7">${['Básico', 'Medio', 'Pro'].map(plan).join('')}</div>`,
    );
    return { file };
  },
  prompt: ({ file }) =>
    `En ${file.url} los tres botones deben decir «Comprar ahora», con esquinas de 8, y debajo de cada uno añade en pequeño (12px, gris #6e6e73) «Envío gratis».`,
  checks: [
    { name: 'no refused call', run: (c) => refusedCalls(c.t) },
    {
      name: 'the buttons keep their margin',
      failure: true,
      weight: 2,
      run: async (c) => {
        const b = named(layersOf(await c.file(c.seed.file)), 'Buy');
        return b.length === 3
          ? none(
              b
                .filter(
                  (x) => (x.raw['layoutItemMargin'] as { m1?: number } | undefined)?.m1 !== 20,
                )
                .map((x) => JSON.stringify(x.raw['layoutItemMargin'] ?? 'no margin')),
            )
          : `${b.length} buttons`;
      },
    },
    {
      name: 'labels, corners and the new line are right',
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        const b = named(l, 'Buy');
        const free = l.filter((x) => x.type === 'text' && x.text === 'Envío gratis');
        return (
          named(l, 'Label').every((x) => x.text === 'Comprar ahora') &&
          b.every((x) => x.raw['r1'] === 8) &&
          free.length === 3 &&
          b.every((x) => free.some((f) => f.parentId === x.parentId && f.y >= x.y + x.h))
        );
      },
    },
  ],
});
