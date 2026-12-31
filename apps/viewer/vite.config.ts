import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { devtools } from '@tanstack/devtools-vite';

import { tanstackStart } from '@tanstack/react-start/plugin/vite';

import { reactCompilerPreset } from '@vitejs/plugin-react';
import babel from '@rolldown/plugin-babel';
import tailwindcss from '@tailwindcss/vite';
import { nitro } from 'nitro/vite';

const converter = fileURLToPath(new URL('../../packages/converter/src/', import.meta.url));
const src = fileURLToPath(new URL('./src/', import.meta.url));

const config = defineConfig({
  // oxfmt imports these plugins only when an option asks for them; they are not installed.
  build: { rolldownOptions: { external: [/^(@prettier\/|(@[\w-]+\/)?prettier-)plugin-/] } },
  resolve: {
    tsconfigPaths: true,
    // Vitest's own Vite does not read tsconfig paths (the app's plugins did): the same map
    ...(process.env['VITEST']
      ? {
          alias: [
            { find: /^#\/(.*)$/, replacement: `${src}$1` },
            { find: /^@penpot-tools\/penpot-types$/, replacement: `${converter}penpot.types.ts` },
            {
              find: /^@penpot-tools\/converter$/,
              replacement: `${converter}converter/index.ts`,
            },
            {
              find: /^@penpot-tools\/converter\/(.*)$/,
              replacement: `${converter}converter/$1.ts`,
            },
          ],
        }
      : {}),
  },
  // Unit tests run without the app's plugins (TanStack Start, Nitro, the React
  // compiler): with them a component rendered in jsdom sees a second React
  // with no hooks dispatcher.
  plugins: process.env['VITEST']
    ? []
    : [
        devtools(),
        tailwindcss(),
        tanstackStart(),
        nitro(),
        babel({
          presets: [reactCompilerPreset()],
        }),
      ],
});

export default config;
