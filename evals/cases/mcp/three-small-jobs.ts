import { layersOf, one, refusedCalls } from '../../src/tree.ts';
import { defineCase } from '../../src/types.ts';

export default defineCase({
  id: 'three-small-jobs',
  class: 'wrong-field-names',
  domain: 'mcp',
  story:
    'Each tool names its fields differently and agents guess: page for pageId, parentId for parent, content for text. Each guess is a refused call.',
  seed: async ({ createFile, html, mcp }) => {
    const file = await createFile();
    await html(
      file,
      `<div data-name="Pantalla" style="position:relative;width:390px;height:700px;background:#ffffff"><div data-name="Botón" style="position:absolute;left:40px;top:600px;width:310px;height:56px;border-radius:12px;background:#16a34a"></div></div>`,
    );
    await html(
      file,
      `<div data-name="Aviso" style="width:200px;height:80px;background:#fde68a;border-radius:8px"><span style="font:14px Inter">Sin conexión</span></div>`,
      { position: { x: 60, y: 120 } },
    );
    const r = await mcp('pages', { fileId: file.id, ops: [{ op: 'create', name: 'Page 2' }] });
    if (r.error) throw new Error(r.text);
    return { file };
  },
  prompt: ({ file }) =>
    `En ${file.url}: renombra la página «Page 2» a «Pruebas», mete la capa «Aviso» dentro del tablero «Pantalla» sin que se mueva de sitio, y deja un comentario en el botón que diga «¿Este verde es el definitivo?».`,
  checks: [
    { name: 'no refused call', failure: true, run: (c) => refusedCalls(c.t) },
    {
      name: 'page renamed',
      run: async (c) =>
        Object.values((await c.file(c.seed.file)).data.pagesIndex).some(
          (p) => p.name === 'Pruebas',
        ),
    },
    {
      name: 'Aviso is in Pantalla, at the same place',
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        const a = one(l, 'Aviso');
        return (
          (a.parentId === one(l, 'Pantalla').id && a.x === 60 && a.y === 120) || `${a.x},${a.y}`
        );
      },
    },
    {
      name: 'the comment is on the button',
      run: async (c) => {
        const r = await c.mcp('get_comments', { fileId: c.seed.file.id });
        return r.text.includes('¿Este verde es el definitivo?') || r.text.slice(0, 200);
      },
    },
  ],
});
