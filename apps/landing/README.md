# landing

The project website, https://juanfran.github.io/penpot-tools/. Astro, one
static page.

It is left out of the pnpm workspace and has its own lockfile, so Astro's
dependencies never move the versions the tools resolve.

```bash
cd apps/landing
pnpm install --ignore-workspace
pnpm dev      # http://localhost:4321/penpot-tools/
pnpm build    # → apps/landing/dist
```

- The setup prompt visitors paste into their agent is built in
  [`src/setup-prompt.ts`](src/setup-prompt.ts): one shared text, plus how to
  register the server for each client. Keep its install steps in step with the
  Quick start in the root README.
- `.github/workflows/pages.yml` builds it on every PR that touches it and
  deploys to GitHub Pages on push to `main` (Settings → Pages → Source:
  GitHub Actions).
