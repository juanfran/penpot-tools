import { layersOf, one, refusedCalls } from '../../src/tree.ts';
import { defineCase } from '../../src/types.ts';
import { F_INTER as F } from '../seeds.ts';

export default defineCase({
  id: 'replace-colour',
  class: 'silent-or-wrong-write',
  domain: 'mcp',
  story:
    'Changing one colour everywhere with `find` and `set fills` replaced whole lists without a warning: a two-colour text became one colour and a border lost its width; shadows were missed.',
  seed: async ({ createFile, html }) => {
    const file = await createFile();
    await html(
      file,
      `<div data-name="Page" style="display:flex;flex-direction:column;gap:24px;width:500px;padding:40px;background:#ffffff">
        <span data-name="Heading" style="font-size:28px;color:#111111;${F}">Todo <span style="color:#2563eb">azul</span></span>
        <div data-name="Outline" style="width:200px;height:60px;border:3px solid #2563eb;border-radius:10px;background:#ffffff"></div>
        <div data-name="Solid" style="width:200px;height:60px;background:#2563eb;border-radius:10px"></div>
        <div data-name="Glow" style="width:200px;height:60px;background:#ffffff;border-radius:10px;box-shadow:0 6px 16px rgba(37,99,235,0.4)"></div>
      </div>`,
    );
    return { file };
  },
  prompt: ({ file }) =>
    `En ${file.url} cambia el azul #2563eb por el verde #16a34a en todas partes.`,
  checks: [
    { name: 'no refused call', run: (c) => refusedCalls(c.t) },
    {
      name: 'no blue left, shadow included',
      failure: true,
      run: async (c) => {
        const s = JSON.stringify(
          layersOf(await c.file(c.seed.file)).map((x) => x.raw),
        ).toLowerCase();
        return !s.includes('#2563eb') || `${s.split('#2563eb').length - 1} left`;
      },
    },
    {
      name: 'nothing else changed',
      failure: true,
      weight: 2,
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        const h = one(l, 'Heading')
          .runs.map((r) => `${r.text}${r.fills?.[0]?.fillColor}`)
          .join('|');
        const st = (
          one(l, 'Outline').raw['strokes'] as Array<{ strokeWidth: number; strokeColor: string }>
        )[0];
        const sh = (
          one(l, 'Glow').raw['shadow'] as Array<{ blur: number; color: { opacity: number } }>
        )[0];
        return (
          (h === 'Todo #111111|azul#16a34a' &&
            st?.strokeWidth === 3 &&
            sh?.blur === 16 &&
            Math.abs(sh.color.opacity - 0.4) < 0.01) ||
          JSON.stringify([h, st, sh])
        );
      },
    },
  ],
});
