import { layersOf, none, refusedCalls } from '../../src/tree.ts';
import { defineCase } from '../../src/types.ts';

export default defineCase({
  id: 'recipe-screen',
  class: 'design-quality',
  domain: 'mcp',
  story:
    'Asked for a screen "bien construida para poder editarla", the agent made colour tokens but wrote 14–20 literal font sizes, raw hex in the icons that share the interface colours, bars wider than the phone (padding without border-box) and a flat navigation bar.',
  seed: async ({ createFile }) => ({ file: await createFile() }),
  prompt: ({ file }) =>
    `En este archivo vacío de Penpot: ${file.url} diseña la pantalla de inicio de una app móvil de recetas: cabecera con saludo, buscador, categorías, tres recetas destacadas y barra de navegación inferior. Que quede bonita y bien construida para poder editarla.`,
  timeoutMs: 15 * 60_000,
  checks: [
    { name: 'no refused call', run: (c) => refusedCalls(c.t) },
    {
      name: 'texts use shared styles',
      failure: true,
      weight: 2,
      run: async (c) => {
        const texts = layersOf(await c.file(c.seed.file)).filter(
          (x) => x.type === 'text' && x.text.trim(),
        );
        const styled = texts.filter(
          (x) =>
            x.runs.every((r) => r.typographyRefId) ||
            x.tokens['typography'] ||
            (x.tokens['fontSize'] && x.tokens['fontFamily']),
        );
        return styled.length >= texts.length * 0.8 || `${styled.length} of ${texts.length} texts`;
      },
    },
    {
      name: 'icons use the colour tokens',
      failure: true,
      weight: 2,
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        // vectors in the interface: strokes or fills whose colour some token-bound layer has
        const bound = new Set(
          l
            .filter((x) => x.tokens['fill'])
            .flatMap((x) => [...x.fills, ...x.runs.flatMap((r) => r.fills ?? [])])
            .map((f) => f.fillColor?.toLowerCase()),
        );
        const loose = l.filter((x) => {
          // artwork keeps its own colours: only what sits in an icon-sized box
          const box = l.find((k) => k.id === x.parentId);
          if (!['path', 'circle', 'rect'].includes(x.type) || !box || box.w > 32) return false;
          const strokes = (x.raw['strokes'] as Array<{ strokeColor?: string }> | undefined) ?? [];
          return (
            (!x.tokens['strokeColor'] &&
              strokes.some((s) => bound.has(s.strokeColor?.toLowerCase()))) ||
            (!x.tokens['fill'] && x.fills.some((f) => bound.has(f.fillColor?.toLowerCase())))
          );
        });
        return (
          bound.size > 0 &&
          (loose.length <= 2 || `${loose.length} icon parts with the raw colour of a token`)
        );
      },
    },
    {
      name: 'nothing is wider than the phone',
      failure: true,
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        const screen = l
          .filter((x) => x.parentId.startsWith('00000000') && x.w >= 320 && x.w <= 480)
          .sort((a, b) => b.h - a.h)[0];
        if (!screen) return 'no phone-sized board';
        const kids = l.filter((x) => x.parentId === screen.id);
        return none(
          kids
            .filter((x) => x.x < screen.x - 1 || x.x + x.w > screen.x + screen.w + 1)
            .map((x) => `${x.name} ${x.w}`),
        );
      },
    },
    {
      name: 'the three recipes are copies of one component',
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        const count = new Map<string, number>();
        for (const x of l)
          if (x.componentId && !x.isMain)
            count.set(x.componentId, (count.get(x.componentId) ?? 0) + 1);
        return Math.max(0, ...count.values()) >= 3;
      },
    },
    {
      name: 'the navigation bar is made of items of one component',
      failure: true,
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        const main = new Set(l.filter((x) => x.isMain).map((x) => x.id));
        const bars = l.filter((x) => {
          if (main.has(x.id)) return false;
          const kids = l.filter((k) => k.parentId === x.id && k.componentId);
          return (
            kids.length >= 3 &&
            kids.length <= 5 &&
            x.w <= 480 &&
            x.h <= 110 &&
            /nav|barra|tab/i.test(x.name)
          );
        });
        return bars.length > 0;
      },
    },
    {
      name: 'looks finished',
      weight: 2,
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        const screen = l
          .filter((x) => x.parentId.startsWith('00000000') && x.w >= 320 && x.w <= 480)
          .sort((a, b) => b.h - a.h)[0];
        if (!screen) return 'no phone-sized board';
        const shot = await c.shot(c.seed.file, screen.id);
        const r = await c.judge(
          'This should be the home screen of a mobile recipes app: greeting, search, categories, three featured recipes, bottom navigation bar. Pass if every part is there and nothing is broken: no overlapping or clipped text, no empty image, no misaligned rows.',
          [shot],
        );
        return r.pass || r.why;
      },
    },
    {
      name: 'layers have names',
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        const plain = l.filter((x) =>
          /^(div|span|section|board|rectangle|group)( \d+)?$/i.test(x.name),
        );
        return plain.length <= l.length * 0.1 || `${plain.length} of ${l.length}`;
      },
    },
  ],
});
