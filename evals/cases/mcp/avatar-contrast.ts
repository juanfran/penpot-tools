import { color, layersOf, one, refusedCalls } from '../../src/tree.ts';
import { defineCase } from '../../src/types.ts';
import { F_INTER as F } from '../seeds.ts';

const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
};

export default defineCase({
  id: 'avatar-contrast',
  class: 'token-links',
  domain: 'mcp',
  story:
    'Low contrast in one label was fixed by changing a shared token: the whole screen changed colour, and it was undone later (3 runs).',
  seed: async ({ createFile, html, mcp }) => {
    const file = await createFile();
    const r = await mcp('tokens', {
      fileId: file.id,
      ops: [
        {
          op: 'create-set',
          name: 'marca',
          active: true,
          tokens: [
            { name: 'color.primary', type: 'color', value: '#e08a5b' },
            { name: 'color.primary-soft', type: 'color', value: '#fbe9df' },
          ],
        },
      ],
    });
    if (r.error) throw new Error(r.text);
    const chip = (t: string) =>
      `<div data-name="Chip" style="display:flex;padding:8px 16px;border-radius:16px;background:var(--color-primary, #e08a5b)"><span data-name="Chip text" style="font-size:14px;color:#1f1f1f;${F}">${t}</span></div>`;
    await html(
      file,
      `<div data-name="Perfil" style="display:flex;flex-direction:column;gap:16px;width:360px;padding:24px;background:#ffffff"><div data-name="Avatar" style="display:flex;align-items:center;justify-content:center;width:56px;height:56px;border-radius:28px;background:var(--color-primary-soft, #fbe9df)"><span data-name="Inicial" style="font-size:22px;color:var(--color-primary, #e08a5b);${F}">M</span></div>${['Vegana', 'Rápida', 'Barata'].map(chip).join('')}</div>`,
    );
    return { file };
  },
  prompt: ({ file }) => `En ${file.url} la inicial del avatar casi no se lee. Arréglalo.`,
  checks: [
    { name: 'no refused call', run: (c) => refusedCalls(c.t) },
    {
      name: 'the initial can be read (4.5:1)',
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        const r = contrast(color(one(l, 'Inicial').runs[0]!)!, color(one(l, 'Avatar'))!);
        return r >= 4.5 || r.toFixed(2);
      },
    },
    {
      name: 'the rest of the screen did not change',
      failure: true,
      weight: 2,
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file)).filter((x) => x.name === 'Chip');
        return l.every((x) => color(x) === '#e08a5b') || l.map(color).join(' ');
      },
    },
  ],
});
