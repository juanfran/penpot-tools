import { inside, layersOf, refusedCalls } from '../../src/tree.ts';
import { defineCase } from '../../src/types.ts';

export default defineCase({
  id: 'tab-bar',
  class: 'nested-components',
  domain: 'mcp',
  story:
    'The navigation bar was built as one flat component with the active tab painted in, so the second screen needed another bar (4 runs).',
  seed: async ({ createFile, html }) => {
    const file = await createFile();
    await html(
      file,
      `<div data-name="Inicio" style="position:relative;width:390px;height:844px;background:#ffffff"></div>`,
    );
    await html(
      file,
      `<div data-name="Perfil" style="position:relative;width:390px;height:844px;background:#ffffff"></div>`,
      { position: { x: 500, y: 0 } },
    );
    return { file };
  },
  prompt: ({ file }) =>
    `En ${file.url} hay dos pantallas, Inicio y Perfil. Ponles la barra de navegación inferior con Inicio, Buscar, Guardados y Perfil, con la pestaña de cada pantalla marcada. La vamos a reutilizar en más pantallas.`,
  timeoutMs: 12 * 60_000,
  checks: [
    { name: 'no refused call', run: (c) => refusedCalls(c.t) },
    {
      name: 'the tab is a component with variants (active or not)',
      failure: true,
      weight: 2,
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        return (
          l.filter((x) => x.isMain && x.raw['variantId']).length >= 2 ||
          `mains: ${l
            .filter((x) => x.isMain)
            .map((x) => x.name)
            .join(', ')}`
        );
      },
    },
    {
      name: 'both screens have copies of components, no mains, at the bottom',
      failure: true,
      weight: 2,
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        const r = ['Inicio', 'Perfil'].map((n) => {
          const s = l.find((x) => x.name === n && x.w === 390 && x.h === 844)!;
          const all = inside(l, s);
          const bottom = Math.max(0, ...all.map((x) => x.y + x.h)) - s.y;
          return all.some((x) => x.isMain)
            ? `${n}: a main inside`
            : !all.some((x) => x.componentId)
              ? `${n}: no copy`
              : Math.abs(bottom - 844) > 1
                ? `${n}: ends at ${bottom}`
                : '';
        });
        return r.join('') === '' || r.join(' ');
      },
    },
    {
      name: 'the right tab is marked in each',
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        const shots = await Promise.all(
          ['Inicio', 'Perfil'].map((n) =>
            c.shot(c.seed.file, l.find((x) => x.name === n && x.w === 390 && x.h === 844)!.id),
          ),
        );
        const r = await c.judge(
          'Two app screens with a bottom navigation bar (Inicio, Buscar, Guardados, Perfil). Pass if in the first image only Inicio is highlighted, in the second only Perfil, and both bars are otherwise the same and look tidy.',
          shots,
        );
        return r.pass || r.why;
      },
    },
  ],
});
