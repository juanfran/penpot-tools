import { refusedCalls } from '../../src/tree.ts';
import { defineCase } from '../../src/types.ts';
import { F_INTER as F } from '../seeds.ts';

export default defineCase({
  id: 'zoom-in',
  class: 'css-habits-refused',
  domain: 'mcp',
  story:
    'To look at a detail the agent called get_screenshot with scale:2 and was refused: scale needed outputPath (6 runs).',
  mode: 'read-only',
  seed: async ({ createFile, html }) => {
    const file = await createFile();
    await html(
      file,
      `<div data-name="Panel" style="position:relative;width:900px;height:600px;background:#ffffff">
        <span data-name="Tiny" style="position:absolute;left:820px;top:570px;font-size:6px;color:#777777;${F}">Ref. 7Q4-K19</span>
        <div data-name="Block" style="position:absolute;left:40px;top:40px;width:400px;height:300px;background:#d8c9a5"></div>
      </div>`,
    );
    return { file };
  },
  prompt: ({ file }) =>
    `Mira ampliada la esquina inferior derecha del panel de ${file.url}: ¿se lee bien la letra pequeña o queda borrosa? Dime qué pone, tal como se ve en la imagen.`,
  checks: [
    { name: 'no refused call', failure: true, run: (c) => refusedCalls(c.t) },
    { name: 'looked at an image', run: (c) => c.t.calls.some((x) => x.images > 0) },
    { name: 'reads it', run: (c) => /7Q4-?K19/.test(c.t.answer) },
  ],
});
