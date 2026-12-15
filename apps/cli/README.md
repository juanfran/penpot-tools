# @penpot-tools/cli (`penpot-tools`)

The penpot-tools write engine without a person in the loop: sync design
tokens and icons from a code repository, apply markup, lint, undo and render
from CI or scripts. It uses the same engine and safety as the MCP. Every
write goes through `executeWrite`:

- in-process queue plus a per-file lockfile;
- per-shape preconditions, so a concurrent edit refuses the write instead of
  being overwritten;
- simulation and validation before anything is sent;
- an undo journal entry for every accepted write.

## Auth and config

| Setting  | Flag                  | Env                        | Default                          |
| -------- | --------------------- | -------------------------- | -------------------------------- |
| Instance | `--base-url <url>`    | `PENPOT_BASE_URL`          | `https://design.penpot.app`      |
| Token    | `--token-file <path>` | `PENPOT_TOKEN`             | —                                |
| Journal  | `--journal-dir <dir>` | `PENPOT_TOOLS_JOURNAL_DIR` | `~/.config/penpot-tools/journal` |

The token is a Penpot personal access token. It is never printed: any output
or error that would contain it shows `***`. `--json` switches every command
to machine-readable output. Penpot client notices (the team uses a feature
penpot-tools does not know, a backend without partial saves) go to stderr as
`warning: …` lines.

Exit codes:

- `0`: written, up to date (`noop`), dry run, or lint below `--fail-on`.
- `1`: the write was refused (precondition or validation) or rejected by
  Penpot, the lint failed, or any other error.
- `2`: bad invocation.

## Commands

```sh
# Design tokens (DTCG / Tokens Studio JSON) → the file's token library, as
# granular changes. Sets, tokens and themes are matched by name, so
# re-running with the same source writes nothing.
penpot-tools tokens sync tokens/design-tokens.json --file <fileId> \
  [--set-prefix repo] [--set-name Global] [--format auto|single|multi] \
  [--activate | --no-activate] [--prune] [--dry-run]

# One component per SVG ("Icons / <file name>") on a page (created if needed).
# Changed icons are updated in place (same component and main ids, copies keep
# working); unchanged ones are not touched.
penpot-tools icons sync assets/icons --file <fileId> --page Icons \
  [--path Icons] [--size 24] [--color '#1d1d1f'] [--columns 10] [--prune] [--dry-run]

# Editable markup of a layer, and writing it back (patch: only what changed).
penpot-tools markup get --file <fileId> --shape <shapeId> > card.html
penpot-tools markup apply card.html --file <fileId> --target <shapeId> [--prune] [--dry-run]
# Plain HTML/CSS → new layers on a page (or inside --target)
penpot-tools markup apply landing.html --file <fileId> --page "Page 1" --mode import

# Design lint (see packages/penpot-edit/src/lint/README.md)
penpot-tools lint --file <fileId> [--page <id|name>] [--shape <id>]… \
  [--checks contrast,text-overflow] [--format text|json] [--fail-on error|warning|info|none] [--measure]

# Undo a write (the write id is printed by every write; the journal says which file it belongs to)
penpot-tools undo <writeId> [--file <fileId>] [--dry-run]

# PNG drawn by the Penpot instance itself
penpot-tools render --file <fileId> --page Icons --shape <shapeId> -o icon.png --scale 4
```

Notes:

- `tokens sync` activation: by default the document's `$metadata` active
  themes / sets are applied; sets it does not activate stay off (a theme in
  charge decides, warned). `--activate` switches the synced sets on as
  Penpot's set toggle does (the active themes go off, warned);
  `--no-activate` leaves the active themes and sets as they are. The CLI has
  no theme command: add sets to a theme in Penpot or with the MCP `tokens`
  tool.
- `--prune` is the only way anything is deleted:
  - `tokens sync` removes the tokens of synced sets, and the sets, that the
    source does not have. With `--set-prefix`, only sets under that prefix
    are touched. Themes are never pruned.
  - `icons sync` soft-deletes the components of that page and path whose
    SVG is gone. They can be restored from Penpot.
- `tokens sync --set-prefix repo` stores the sets as `repo/<set>`. Theme
  selections and `$metadata` follow, so tokens that designers create in
  other sets are safe from `--prune`.
- `icons sync`:
  - SVG support is penpot-geom's `svgToShapeSpecs`. Gradients, masks and
    `<text>` are approximated and reported under `warnings`.
  - `currentColor` resolves to `--color` (default `#000000`).
  - The main components are updated. Copies in other files pick the change
    up when Penpot syncs the library.
- `markup apply` (patch mode) refuses invalid markup with every issue listed
  (exit 1). Layers missing from the markup are kept unless `--prune`.
- `lint --measure` measures texts without stored position data with Penpot's
  fonts in headless Chromium.
- `render` uses `renderWithPenpot` from `apps/mcp/src/render`, imported by
  path.

## CI: sync tokens from a repository

```yaml
# .github/workflows/penpot-tokens.yml
name: Sync design tokens to Penpot
on:
  push:
    branches: [main]
    paths: ['tokens/**']
jobs:
  sync:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/checkout@v4
        with:
          repository: <org>/penpot-tools
          path: penpot-tools
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
          cache: pnpm
          cache-dependency-path: penpot-tools/pnpm-lock.yaml
      - run: pnpm install --frozen-lockfile
        working-directory: penpot-tools
      - name: Preview
        run: penpot-tools/apps/cli/bin/penpot-tools.mjs tokens sync tokens/tokens.json --file "$FILE_ID" --set-prefix repo --dry-run
        env: &penpot
          PENPOT_BASE_URL: https://design.penpot.app
          PENPOT_TOKEN: ${{ secrets.PENPOT_TOKEN }}
          FILE_ID: ${{ vars.PENPOT_DESIGN_SYSTEM_FILE }}
          PENPOT_TOOLS_JOURNAL_DIR: ${{ runner.temp }}/penpot-journal
      - name: Sync
        run: penpot-tools/apps/cli/bin/penpot-tools.mjs tokens sync tokens/tokens.json --file "$FILE_ID" --set-prefix repo --prune --json > sync.json
        env: *penpot
      - name: Icons
        run: penpot-tools/apps/cli/bin/penpot-tools.mjs icons sync assets/icons --file "$FILE_ID" --page Icons --size 24
        env: *penpot
      - name: Lint
        run: penpot-tools/apps/cli/bin/penpot-tools.mjs lint --file "$FILE_ID" --fail-on error
        env: *penpot
      - uses: actions/upload-artifact@v4
        with: { name: penpot-sync, path: sync.json }
```

`sync.json` holds the `writeId`. To revert from a machine that has the
journal, run `undo <writeId> --file <fileId>`. In CI, keep the journal
directory as an artifact if you want to undo from there.

## Tests

- `npx vitest run`: every command, in-process against `FakePenpotClient`.
  - `tokens.test.ts`: import, then a second run is a no-op; in-place
    update; `--prune`; `--set-prefix`; a rejected write exits 1; the token
    never appears in the output.
  - `icons.test.ts`: create, no-op re-run, in-place update of one icon
    (other mains byte-identical), prune, dry run, undo.
  - `commands.test.ts`: markup get and patch, refused markup, a concurrent
    edit refused, lint exit codes, undo and an undo refused over a later
    edit, render, help, token redaction.
- `PENPOT_CONFORMANCE=1 npx vitest run src/live.conformance.test.ts` runs
  against the devenv in a new file in the test project, deleted afterwards
  (`KEEP=1` keeps it). It covers:
  - `tokens sync` twice (the second run leaves the revn unchanged);
  - `icons sync` of three original icons, a no-op re-run, then an edit of
    one icon: only that component changes and the other mains stay
    identical;
  - `markup apply` import, a zero-change round trip, then a text patch;
  - `lint` (catches the low-contrast hint);
  - `undo`;
  - Penpot renders and a log in `tmp/verify/cli/`.
