import { defineConfig } from 'astro/config';

// Served from GitHub Pages as a project site: https://juanfran.github.io/penpot-tools/
export default defineConfig({
  site: 'https://juanfran.github.io',
  base: '/penpot-tools',
  trailingSlash: 'ignore',
});
