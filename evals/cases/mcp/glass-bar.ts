import { layersOf, one, refusedCalls } from '../../src/tree.ts';
import { defineCase } from '../../src/types.ts';
import { LANDING } from '../seeds.ts';

export default defineCase({
  id: 'glass-bar',
  class: 'silent-or-wrong-write',
  domain: 'mcp',
  story:
    'The background blur of a layer was dropped on read, and a backdrop-filter in a patch was refused by our own validator although the guide lists it as supported.',
  seed: async ({ createFile, html }) => {
    const file = await createFile();
    await html(file, LANDING);
    return { file };
  },
  prompt: ({ file }) =>
    `Dale a la cabecera de ${file.url} un efecto de cristal esmerilado: fondo blanco al 70% y desenfoque de fondo de 12px.`,
  checks: [
    { name: 'no refused call', failure: true, run: (c) => refusedCalls(c.t) },
    {
      name: 'background blur of 12, background at 70%',
      failure: true,
      weight: 2,
      run: async (c) => {
        const h = one(layersOf(await c.file(c.seed.file)), 'Header');
        const b = (h.raw['backgroundBlur'] ?? h.raw['blur']) as
          | { type?: string; value?: number }
          | undefined;
        return (
          (b?.type === 'background-blur' && b.value === 12 && h.fills[0]?.fillOpacity === 0.7) ||
          JSON.stringify([b, h.fills])
        );
      },
    },
  ],
});
