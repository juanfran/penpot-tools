import { defineCase } from '../../src/types.ts';
import { LANDING } from '../seeds.ts';

export default defineCase({
  id: 'which-styles',
  class: 'reads-too-much',
  domain: 'mcp',
  story:
    'To answer "which fonts, sizes and colours does this use?" the agent downloaded the code of the whole page (50–54k characters) in 5 runs, some twice.',
  mode: 'read-only',
  seed: async ({ createFile, html }) => {
    const file = await createFile();
    await html(file, LANDING);
    return { file };
  },
  prompt: ({ file }) =>
    `¿Qué tipografías, tamaños de texto y colores usa este diseño de Penpot? ${file.url} Hazme un resumen corto.`,
  checks: [
    {
      name: 'does not download the page code',
      failure: true,
      run: (c) => !c.t.calls.some((x) => x.tool === 'get_html') || 'get_html',
    },
    {
      name: 'right answer',
      weight: 2,
      run: (c) =>
        ['Inter', '64', '22', '20', '18', '16', '0071e3', '1d1d1f', '6e6e73', 'f5f5f7']
          .filter((x) => !c.t.answer.toLowerCase().includes(x.toLowerCase()))
          .join(' ') || true,
    },
    {
      name: 'under 12k tokens',
      run: (c) =>
        c.t.contextEnd - c.t.contextStart < 12_000 || String(c.t.contextEnd - c.t.contextStart),
    },
  ],
});
