import { refusedCalls } from '../../src/tree.ts';
import { defineCase } from '../../src/types.ts';

export default defineCase({
  id: 'text-tokens',
  class: 'wrong-field-names',
  domain: 'mcp',
  story:
    'color.text next to color.text.muted: in Penpot a token cannot also be a group, so the whole set was refused and every name was made again (3 runs).',
  seed: async ({ createFile, mcp }) => {
    const file = await createFile();
    const r = await mcp('tokens', {
      fileId: file.id,
      ops: [
        {
          op: 'create-set',
          name: 'base',
          active: true,
          tokens: [{ name: 'color.primary', type: 'color', value: '#e4572e' }],
        },
      ],
    });
    if (r.error) throw new Error(r.text);
    return { file };
  },
  prompt: ({ file }) =>
    `En ${file.url} crea tokens de color para el texto: el normal #222222, uno apagado #777777 y uno inverso #ffffff. Dime cómo se llaman para usarlos en el código.`,
  checks: [
    { name: 'no refused call', failure: true, run: (c) => refusedCalls(c.t) },
    {
      name: 'the three tokens exist and the answer names them',
      weight: 2,
      run: async (c) => {
        const sets = (await c.file(c.seed.file)).tokens?.sets ?? [];
        const all = [...sets].flatMap((s) =>
          Object.values(s.tokens as unknown as Record<string, { name: string; value: unknown }>),
        );
        const missing = ['#222222', '#777777', '#ffffff'].filter((v) => {
          const t = all.find((x) => String(x.value).toLowerCase() === v);
          return !t || !c.t.answer.includes(t.name);
        });
        return (
          missing.length === 0 || `${missing.join(' ')} of ${all.map((x) => x.name).join(', ')}`
        );
      },
    },
  ],
});
