# @penpot-tools/converter

Converts a Penpot page or shape (JSON) into HTML with inline styles. Ships both a library API (`convertPage`, `convertShape`, `convertPageShapes`) and a CLI (`penpot-to-html`) that fetches a file from a Penpot instance and prints the HTML.

Output is plain `<div>` trees with `style="..."` — no CSS classes, no external stylesheet. Design tokens are emitted as CSS custom properties with the resolved color as fallback (`var(--token, #fff)`).

## CLI: `penpot-to-html`

Fetches a Penpot page and writes the HTML.

```bash
PENPOT_TOKEN=<token> pnpm penpot-to-html \
  --file-id <uuid> \
  [--page-id <uuid>] \
  [--shape-id <uuid>] \
  [--output <path>] \
  [--cache] \
  [--base-url https://penpot.example.com]
```

### Authentication

Set `PENPOT_TOKEN` to an access token from your Penpot profile settings.

The token must come from the instance you call. `PENPOT_BASE_URL` (or
`--base-url`) picks that instance; see
[Connecting to Penpot](../../docs/connecting-to-penpot.md).

### Options

| Flag         | Required | Description                                                                                                                                                 |
| ------------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--file-id`  | yes      | UUID of the Penpot file                                                                                                                                     |
| `--page-id`  | no       | UUID of the page (defaults to first page)                                                                                                                   |
| `--shape-id` | no       | UUID of a specific shape to render (renders full page if omitted)                                                                                           |
| `--output`   | no       | Path to write the HTML file (prints to stdout if omitted)                                                                                                   |
| `--cache`    | no       | With `--page-id`, use the cached response from `cache/<file-id>-<page-id>.json` if available                                                                |
| `--base-url` | no       | Penpot instance, e.g. `https://penpot.example.com`. Overrides `PENPOT_BASE_URL`; default `https://design.penpot.app`. The old `…/api/main` form still works |

### Cache

Every API response is saved to `cache/<file-id>-<page-id>.json`. Pass `--cache` (and `--page-id`) to reuse it and skip the network request.

### Examples

```bash
# Full page to stdout
PENPOT_TOKEN=xxx pnpm penpot-to-html --file-id <uuid>

# Full page to file
PENPOT_TOKEN=xxx pnpm penpot-to-html --file-id <uuid> --output page.html

# Specific shape to file
PENPOT_TOKEN=xxx pnpm penpot-to-html --file-id <uuid> --page-id <uuid> --shape-id <uuid> --output shape.html

# Use cached response (no network request if cache exists)
PENPOT_TOKEN=xxx pnpm penpot-to-html --file-id <uuid> --page-id <uuid> --cache --output page.html

# Self-hosted instance
PENPOT_TOKEN=xxx pnpm penpot-to-html --file-id <uuid> --base-url https://penpot.example.com --output page.html
```

## Commands

```bash
pnpm test         # runs unit + integration (browser) tests with vitest
pnpm typecheck    # tsc --noEmit
pnpm knip         # detect unused code
pnpm preview <name>   # open an integration fixture in the browser (see below)
```

## Integration tests (visual regression)

Integration fixtures live in `src/intengration/` (the typo is intentional — keep it) and use Vitest's browser mode with Playwright + Chromium. Each test:

1. Reads a `<name>.json` fixture (a cached Penpot page).
2. Calls `convertShape()` on the shape under test.
3. Mounts the resulting HTML in the browser via `src/intengration/mount.ts`, which applies tokens, loads Google Fonts, and shifts the content to origin so root-frame fixtures render in view.
4. Takes a screenshot and compares it against the reference in `src/intengration/__screenshots__/`.

Screenshots are checked in. Text in them depends on the fonts the machine has, so they run only inside the pinned Playwright Docker image, both locally and in CI (`scripts/test-screenshots.mjs`); plain `pnpm test` skips them. From the repo root:

```bash
pnpm test:screenshots      # check against the baselines
pnpm test:screenshots -u   # rewrite baselines after an intentional output change
pnpm test:screenshots      # second pass confirms the new baselines are stable
```

Prerequisite: Docker. The image tag follows the `playwright` version in the lockfile.

### Preview an integration fixture

`preview.mts` converts the fixture as the code is now, wraps it in a full HTML page with Tailwind and the fixture's tokens, then opens it in your browser:

```bash
pnpm preview <name> [shape-id]
```

It draws the whole page, or one shape with `shape-id`. Run without arguments to list available fixtures.

### Add a new integration test

```bash
# 1. Fetch and cache the page
pnpm penpot-to-html --file-id <uuid> --page-id <uuid> --cache

# 2. Copy the page into the fixtures folder
cp cache/<file-id>-<page-id>.json src/intengration/<name>.json

# 3. Add a row to `cases` in src/intengration/integration.test.ts
# 4. Run tests to generate the screenshot baseline
pnpm test --run
pnpm test --run
```

## Dev scripts

| Script                         | What it does                                                                     |
| ------------------------------ | -------------------------------------------------------------------------------- |
| `scripts/inspect-shape.mts`    | Prints a shape and its parent chain from a cached page (add `--html` for output) |
| `src/intengration/preview.mts` | Opens an integration fixture as a full page in the browser                       |
