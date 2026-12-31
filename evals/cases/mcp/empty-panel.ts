import { color, layersOf, none, one, refusedCalls } from '../../src/tree.ts';
import { defineCase } from '../../src/types.ts';
import { F_INTER as F } from '../seeds.ts';

const NAMES = ['Nombre', 'Correo', 'Idioma', 'Avisos', 'Tema', 'Salir'];

export default defineCase({
  id: 'empty-panel',
  class: 'css-habits-refused',
  domain: 'mcp',
  story:
    'An empty sized <div> becomes a rectangle, not a board. Moving layers into it was refused without saying how to get a board (3 runs).',
  seed: async ({ createFile, html }) => {
    const file = await createFile();
    await html(
      file,
      `<div data-name="Ajustes" style="position:relative;width:390px;height:700px;background:#ffffff">${NAMES.map(
        (n, i) =>
          `<span data-name="${n}" style="position:absolute;left:60px;top:${130 + i * 56}px;font-size:16px;color:#222222;${F}">${n}</span>`,
      ).join('')}</div>`,
    );
    const before = Object.fromEntries(layersOfNames(await fileLayers(file)));
    return { file, before };

    async function fileLayers(f: typeof file) {
      const { readFile } = await import('../../src/penpot.ts');
      return layersOf(await readFile(f));
    }
    function layersOfNames(l: ReturnType<typeof layersOf>) {
      return NAMES.map((n) => [n, `${one(l, n).x},${one(l, n).y}`] as const);
    }
  },
  prompt: ({ file }) =>
    `En ${file.url} crea dentro del tablero Ajustes un panel gris claro (#f2f2f2) de 320x400 con esquinas de 12, en x 35 y 100 del tablero, y mete dentro las seis capas sueltas que hay, sin que se muevan de sitio.`,
  checks: [
    { name: 'no refused call', failure: true, run: (c) => refusedCalls(c.t) },
    {
      name: 'a grey board of 320×400, radius 12, holds the six',
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        const p = l.find((x) => x.w === 320 && x.h === 400);
        if (!p) return 'no panel';
        return p.type === 'frame' && color(p) === '#f2f2f2' && p.raw['r1'] === 12
          ? none(NAMES.filter((n) => one(l, n).parentId !== p.id))
          : `${p.type} ${color(p)} r${String(p.raw['r1'])}`;
      },
    },
    {
      name: 'nothing moved',
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        return none(NAMES.filter((n) => `${one(l, n).x},${one(l, n).y}` !== c.seed.before[n]));
      },
    },
  ],
});
