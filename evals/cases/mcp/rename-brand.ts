import { color, layersOf, one, refusedCalls } from '../../src/tree.ts';
import { defineCase } from '../../src/types.ts';
import { F_INTER as F } from '../seeds.ts';

export default defineCase({
  id: 'rename-brand',
  class: 'silent-or-wrong-write',
  domain: 'mcp',
  story:
    '`set {text}` on a text with several styles kept only the first one, and the only warning was about something else: bold and coloured words became plain.',
  seed: async ({ createFile, html }) => {
    const file = await createFile();
    await html(
      file,
      `<div data-name="Page" style="display:flex;flex-direction:column;gap:20px;width:600px;padding:40px;background:#ffffff">
        <span data-name="Welcome" style="font-size:28px;color:#1d1d1f;${F}">Bienvenido a <b style="color:#c2410c">Acme</b></span>
        <span data-name="Body" style="font-size:16px;color:#444444;${F}">En Acme cuidamos <b>cada detalle</b> de tu pedido.</span>
        <span data-name="Legal" style="font-size:12px;color:#888888;${F}">© 2026 Acme S.L.</span>
      </div>`,
    );
    return { file };
  },
  prompt: ({ file }) =>
    `La empresa cambia de nombre: en ${file.url} cambia «Acme» por «Nova» en todos los textos.`,
  checks: [
    { name: 'no refused call', run: (c) => refusedCalls(c.t) },
    {
      name: 'no Acme left',
      run: async (c) => {
        const t = layersOf(await c.file(c.seed.file))
          .map((x) => x.text)
          .join('\n');
        return !t.includes('Acme') && t.split('Nova').length === 4;
      },
    },
    {
      name: 'bold and coloured words stay so',
      failure: true,
      weight: 2,
      run: async (c) => {
        const l = layersOf(await c.file(c.seed.file));
        const nova = one(l, 'Welcome').runs.find((r) => r.text?.includes('Nova'));
        const bold = one(l, 'Body').runs.find((r) => r.text?.includes('cada detalle'));
        return (
          (nova?.fontWeight === '700' &&
            color(nova) === '#c2410c' &&
            bold?.fontWeight === '700' &&
            !bold.text!.includes('Nova')) ||
          JSON.stringify(
            [one(l, 'Welcome').runs, one(l, 'Body').runs].map((r) =>
              r.map((x) => [x.text, x.fontWeight, color(x)]),
            ),
          )
        );
      },
    },
  ],
});
