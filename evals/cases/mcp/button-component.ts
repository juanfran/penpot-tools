import { layersOf, none, refusedCalls } from '../../src/tree.ts';
import { defineCase } from '../../src/types.ts';

export default defineCase({
  id: 'button-component',
  class: 'wrong-field-names',
  domain: 'mcp',
  story:
    'Building a small design system, agents guessed op fields (html for markup, a plain name as selector, dryRun inside an op), created a token that was also a group (color.text and color.text.primary: the whole set refused), and checked the token links again after the import (7 runs).',
  seed: async ({ createFile }) => ({ file: await createFile() }),
  prompt: ({ file }) =>
    `En este archivo vacío de Penpot: ${file.url} crea un componente Botón con variantes (Primario y Secundario, tamaños Pequeño y Grande) con sus tokens de color, y debajo una tarjeta de producto que use el botón primario grande.`,
  timeoutMs: 15 * 60_000,
  checks: [
    { name: 'no refused call', failure: true, run: (c) => refusedCalls(c.t) },
    {
      name: 'four variants in one set',
      run: async (c) => {
        const f = await c.file(c.seed.file);
        const comps = Object.values(
          (f.data as { components?: Record<string, { variantId?: string; deleted?: boolean }> })
            .components ?? {},
        );
        const sets = new Map<string, number>();
        for (const k of comps)
          if (k.variantId && !k.deleted) sets.set(k.variantId, (sets.get(k.variantId) ?? 0) + 1);
        return [...sets.values()].includes(4) || JSON.stringify([...sets.values()]);
      },
    },
    {
      name: 'the variants use colour tokens',
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        const loose = l.filter(
          (x) => x.isMain && x.raw['variantId'] && x.fills.length && !x.tokens['fill'],
        );
        return none(loose.map((x) => x.name));
      },
    },
    {
      name: 'the card holds a copy of the button',
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        const mains = new Set(l.filter((x) => x.isMain).map((x) => x.componentId));
        return l.some(
          (x) =>
            !x.isMain && x.componentId && mains.has(x.componentId) && /bot|button/i.test(x.name),
        );
      },
    },
    {
      name: 'no token work left after the import',
      failure: true,
      run: (c) => {
        const mcp = c.t.calls.filter((x) => x.mcp).map((x) => x.tool);
        const after = mcp
          .slice(mcp.lastIndexOf('write_markup') + 1)
          .filter((x) => ['get_page_tokens', 'tokens'].includes(x));
        return after.length === 0 || after.join(', ');
      },
    },
  ],
});
