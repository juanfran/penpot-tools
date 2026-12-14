# Layers across pages and files, teams, projects and fonts

A designer moves or copies layers to another page or another file, creates
and renames teams and projects, deletes them with an explicit confirmation,
and uploads a custom font for the team. Copies behave as Penpot's cut / copy

- paste, file data writes are undoable, team / project ops are dry-runnable
  and say how to take them back, and fetched fonts never reach private
  addresses.

## Sub-features

- `move-to-page` (same ids; a component main stays main, `mainInstancePage`
  follows), `copy-to-page` (new ids; a main lands as a copy).
- `copy-to-file` (alone in its call; images cloned into the target when the
  write goes; mains become local components when the target does not link
  the source; undo with the target's `fileId`).
- `pages` create-team / rename-team / delete-team, create-project /
  rename-project / delete-project (each alone in its call; `confirm` = exact
  name on deletes; default team and Drafts refused).
- `upload_media` fonts (TTF, OTF, WOFF, WOFF2; paths or public http(s) URLs)
  → team font variants as Penpot's dashboard stores them.

## How to get to it (user POV)

- "Copy the card to the Mobile page": `edit` `copy-to-page {page:"Mobile"}`.
- "Paste this hero into the marketing file": `edit` `copy-to-file {file}`.
- "Make a team Brand with a project Web": `pages` create-team, then
  create-project `{teamId}`.
- "Use our brand font": `upload_media {paths:["/…/Brand.ttf"]}`, then
  `font-family:"Brand"` in markup.

## Driving it with ppv

Preconditions: `ppv doctor` prints `DOCTOR OK`; a run with content
(`write_markup` import) and a second run as the target file.

- Drive multi-step journeys in one MCP session:
  `node <evidence>/probes/session.mjs <runDir> <scenario.mjs>` (stdio client
  like ppv's, `PENPOT_JOURNAL_DIR=<evidence>/journal`; the scenario gets
  `call`, `rpc`, `run`, `log`). `ppv mcp` forgets the session between calls.
- Dry runs: compare `revn` (get-file), the team / project lists (`get-teams`,
  `get-projects`) and the target's media rows
  (`docker exec penpot-verify-penpot-postgres-1 psql -U penpot -d penpot -c
"select id from file_media_object where file_id='<id>'"`) before and after.
- Fonts: `get-font-variants {teamId}` after the upload; create a throwaway
  team for it (delete-team removes its fonts).
- Network: run a local listener (`python3 -I probes/listener.py 18765
listener.log`) and send loopback, `localhost`, `[::1]`, hex / decimal
  IPv4, LAN IP, `*.nip.io`, `[::ffff:127.0.0.1]`, link-local URLs; the log
  must stay empty.
- `ppv render` the copied board in the target file (rename it first: render
  takes a unique layer name).

## Gotchas

- Proof run 2026-12-14, `2ef4bd4` (evidence
  `tmp/verify/designer-report/2ef4bd4/D`): every op above PASS; dry runs left
  revn, media rows, journal and team / project lists unchanged; copy-to-file
  rendered with its cloned image; undo of copy / move restored the source.
- FAIL at `2ef4bd4`: texts the layout pass re-measures (sibling `<p>`s merged
  into one flex child, reflow) ignore the team's fonts: "font custom-… is not
  in the catalog; measured with sourcesanspro" and squeezed glyphs in
  Penpot's render (`apps/mcp/src/tools/write/run.ts` builds
  `penpotTextMeasurer` without `catalog`).
- After `copy-to-page`, calls without `pageId` work on the target page (the
  session follows the last write's page); pass `pageId` to keep editing the
  source.
- `undo` of a `copy-to-file` write needs the target file's `fileId`.
- `upload_media` has no `dryRun`, and no MCP op removes a team font.
- Public redirectors (httpbin, httpbingo) answer 403 from this network: the
  redirect-to-private hop is proven by `markup-images.test.ts` only.
