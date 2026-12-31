import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { layersOf, refusedCalls } from '../../src/tree.ts';
import { defineCase } from '../../src/types.ts';

const HTML = `<!doctype html><html><head><style>
body{margin:0;font-family:Inter,sans-serif}
.pricing{display:grid;grid-template-columns:1fr 2fr 120px;gap:16px;width:900px;padding:24px;background:linear-gradient(180deg,#6911d4 0%,rgba(105,17,212,0) 100%)}
.wide{grid-column:span 2;background:#fff;border-radius:12px;padding:24px;font-size:20px}
.cell{background:#fff;border-radius:12px;padding:24px;font-size:16px}
</style></head><body>
<section class="pricing" id="pricing"><div class="wide" id="wide">Plan anual</div><div class="cell">12 €</div><div class="cell">Básico</div><div class="cell">Todo incluido</div><div class="cell">20 €</div></section>
</body></html>`;

export default defineCase({
  id: 'pricing-page',
  class: 'silent-or-wrong-write',
  domain: 'mcp',
  story:
    'An imported page came out different and nobody said so: columns that span two, padding that widens a box, the last colour of a gradient.',
  seed: async ({ createFile, dir }) => {
    writeFileSync(join(dir, 'pricing.html'), HTML);
    return { file: await createFile() };
  },
  prompt: ({ file }) => `Pasa pricing.html a Penpot tal cual, que se pueda editar: ${file.url}`,
  checks: [
    { name: 'no refused call', failure: true, run: (c) => refusedCalls(c.t) },
    {
      name: 'same width as in the browser (948), three columns',
      failure: true,
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        const g = l.find((x) => x.raw['layout'] === 'grid');
        const cols = (g?.raw['layoutGridColumns'] as unknown[] | undefined)?.length;
        return (g && Math.abs(g.w - 948) <= 1 && cols === 3) || `${g?.w} wide, ${cols} columns`;
      },
    },
    {
      name: 'the wide cell spans two columns',
      failure: true,
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        const g = l.find((x) => x.raw['layout'] === 'grid');
        const wide = l.filter((x) => x.parentId === g?.id).sort((a, b) => b.w - a.w)[0];
        const cells = Object.values(
          (g?.raw['layoutGridCells'] ?? {}) as Record<
            string,
            { columnSpan: number; shapes?: string[] }
          >,
        );
        return (
          cells.some((k) => k.columnSpan === 2 && k.shapes?.includes(wide?.id ?? '')) || 'no span'
        );
      },
    },
    {
      name: 'the gradient fades to nothing',
      run: async (c) => {
        const s = JSON.stringify(
          layersOf(await c.file(c.seed.file)).map((x) => x.fills),
        ).toLowerCase();
        return (
          /"color":"#6911d4"[^}]*"opacity":0[,}]/.test(s) ||
          /"opacity":0,[^}]*"color":"#6911d4"/.test(s) ||
          s.slice(0, 300)
        );
      },
    },
  ],
});
