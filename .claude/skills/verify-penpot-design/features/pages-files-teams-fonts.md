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
- Fixed at `4cfbe54` (proof run 2026-12-15, evidence
  `tmp/verify/designer-report/4cfbe54/D`, runs `20261215-152316-plugin`,
  `20261215-152511-teams`): texts the layout pass re-measures use team fonts
  (same position-data width as a solo text, no "not in the catalog"
  warning; `img-*.png` render); `upload_media` `dryRun` uploads nothing and
  says new family / new variant / already there; `pages` `delete-font`
  (confirm = exact family, `weight` / `style` for one variant, alone in its
  call, counts the current file's texts by font id); after copy / move the
  session stays on the source page and file (the result says so, the
  not-found error names `pageId`); `undo({writeId})` alone finds a
  `copy-to-file`'s target; `delete-team` counts the trash it destroys.
- Pick test fonts with Latin glyphs or give them a `font.family` override:
  Noto Serif Yezidi has no Latin, so its Latin text falls back in every
  renderer, and Noto Serif Yezidi / Source Code Pro are also Google fonts
  (markup resolves them to `gfont-…` until the team has its own).
- `copy-to-file` into another team maps the source team's custom fonts to
  the Google font of the same name, with a warning.
- `ppv mcp` puts the run journal at `<PPV_DIR>/<run>/journal` relative to
  `apps/mcp` (the MCP's cwd) when `PPV_DIR` is relative: export an absolute
  `PPV_DIR`.
- Public redirectors (httpbin, httpbingo) answer 403 from this network: the
  redirect-to-private hop is proven by `markup-images.test.ts` only.
- Proof run 2026-12-15, `8ca3e6f` (evidence
  `tmp/verify/designer-report/8ca3e6f/D`, run `20261215-163831-slice-d`,
  target `20261215-164108-ref-editor`, scenarios `probes/s3-…` to
  `probes/s13-…`): copy-to-page / move-to-page / copy-to-file (cloned image,
  main → local component as Penpot's `generate-duplicate-shape-change`),
  their dry runs (revn, media rows, journal unchanged) and undos PASS; teams
  / projects create, rename, delete with exact-name confirm, Drafts and the
  default team refused, one team op per call PASS; font upload (dry run,
  real, again = no-op), `custom-<id>` in markup, render with the team font,
  delete-font PASS; 13 loopback / private / link-local / `file:` URLs refused
  in dry and real runs with zero listener hits; 601-layer copy-to-page in
  0.4 s.
- `ppv editor` on a file `new-run` did not make (a `fonts-run/run.json` by
  hand) reports FAIL because the header shows the file's name, not the run
  id: look at `editor.png`.
- `pkill -f "<pattern>"` also kills the shell that runs it: stop the
  listener by PID.
- Proof run 2026-12-15, `9044ad3` (evidence
  `tmp/verify/designer-report/9044ad3/D`, runs `20261215-200751-slice-d`,
  `20261215-201338-slice-d-target`, `fonts-run`; scenarios
  `probes/c5-copy-file.mjs` … `c11-cleanup.mjs`): copy-to-page /
  move-to-page (same ids, x/y, plugin data and flip kept) and undo;
  copy-to-file dry run (target revn, media rows, journal unchanged), real
  (image cloned, render shows it), alone-in-call, bad file id, undo by
  writeId alone; main → local component in the target; 601-layer
  copy-to-page in 0.36 s; create / rename team and project, create-file in
  the project, delete with exact-name confirm (no / wrong confirm refused,
  dry run says what goes), Drafts and the default team refused; font upload
  dry / real / again, `custom-<id>` in markup, Penpot render in the font,
  public https URL, delete-font confirm; 14 local / private / link-local /
  `file:` / `ftp:` URLs refused dry and real, listener log empty. Read-only
  mode lists no write tool. All PASS.
- Proof run 2026-12-15, `284a4b8` (evidence
  `tmp/verify/designer-report/284a4b8/D`, runs `20261215-211640-slice-d`,
  `20261215-211640-slice-d-target`, `fonts-run`; scenarios
  `probes/s5-pages.mjs`, `s6-file.mjs`, `s7-undo-copyfile.mjs`,
  `s13-teams.mjs`, `s14-fonts.mjs`, `s15-fonts2.mjs`, `s16-main-large.mjs`):
  copy-to-page / move-to-page (same ids, restored index on undo, main stays
  main with `mainInstancePage` following, a copied main lands as a copy),
  copy-to-file by link (dry run: target revn, media rows, journal unchanged;
  image cloned into the target's media; main → local component; board guide
  carried; render shows image and flip), 300-layer copies in < 0.4 s; teams /
  projects create, rename, create-file, move-file across teams and back,
  delete with exact-name confirm, Drafts / default team refused; fonts OTF,
  TTF (`font` override), public WOFF2 URL (stored ttf/otf/woff1/woff2 ids),
  Penpot render in each; 14 local / private / `file:` / `ftp:` URLs and a
  public 302 to `127.0.0.1` (`postman-echo.com/redirect-to`) refused dry and
  real, listener log empty. All PASS.
- `postman-echo.com/redirect-to?url=…` answers the redirect from this
  network (httpbin / httpbingo answer 403): use it for the
  redirect-to-private hop.
- Undo from a session with another journal dir sees a `ppv mcp` write as
  someone else's (ppv journals per run): a later rename of a copy-to-file
  root makes the undo "partly undone" (children removed, the renamed root
  kept), as the README documents.
- `get-projects` still lists a deleted project (Penpot stamps `deleted_at`
  with the purge date): check `deleted_at` in Postgres, not the list.
- Proof run 2026-12-15, `ff30c4f` (evidence
  `tmp/verify/designer-report/ff30c4f/D`, run `20261215-215813-slice-d`,
  single `ppv mcp` calls; `rpc.sh <method> <json>` for Penpot checks):
  copy-to-page (new ids, flip and plugin data kept), move-to-page of a main
  (same ids, `mainInstancePage` follows) and its undo; copy-to-file across
  teams (dry run: target revn, media rows, journal unchanged; real: image
  cloned into a `file_media_object` of the target, main → local component,
  Penpot render shows both boards; undo by writeId alone); team / project
  create, rename, create-file, delete with exact-name confirm (missing /
  wrong confirm refused, dry run says what goes, default team refused,
  project soft-deleted with `deleted_at`); font upload (TTF path, public
  WOFF2 URL with `font.family`, again = not re-uploaded), `custom-<id>` +
  `normal-700` in import, patch and typographies, Penpot render and editor
  in the font; copy-to-file of a custom-font text maps to the target team's
  same-family font, else `sourcesanspro` with a warning; delete-font
  confirm; 9 local / private / encoded-IP / `file:` URLs refused. Read-only
  mode lists no write tool. FAIL (medium): `edit` `set {fontFamily}` with a
  team font answers "not available in Penpot" and writes nothing (`edit`
  passes no team catalog; `tokens` apply does), though the copy-to-file
  warning tells the agent to do exactly that.
- Proof run 2026-12-16, `df29ad4` (evidence
  `tmp/verify/designer-report/df29ad4/D`, runs `20261215-225947-slice-d`
  and a hand-made `target-run` for a file in a created team; `m.sh`,
  `rpc.sh`, `listener.py`, `validate-probe.mjs`): copy-to-page /
  move-to-page (same ids, main stays main, board guide follows, undo
  restores order and `mainInstancePage`), copy-to-file across teams (dry run:
  target revn, media rows, journal unchanged; real: image cloned into a
  `file_media_object` of the target, main → local component, board guide
  carried, render shows image and flip; by Penpot link), teams / projects
  (create, rename, create-file, exact-name confirm, Drafts / default team
  refused, one op per call), fonts (OTF + TTF paths, public WOFF2 URL with
  `font.family`; `custom-<id>` + `normal-400` through import, patch, `edit
set`, library typography, font-family token, typography token, markup
  copy override and `edit set` inside a copy; Penpot render in the font),
  delete-font confirm, 15 local / private / encoded / `file:` / `ftp:` /
  redirect-to-loopback URLs refused dry and real with an empty listener log,
  `@font-face` to loopback blocked in the measure sandbox. Read-only mode
  lists no write tool.
  FAIL (high): undo of a write that made a component main (copy-to-file,
  or an import with `data-main`) after a layer inside it changed deletes the
  component but keeps the main: Penpot's `debug.validate()` reports
  `component-not-found` (`repro-copy.txt`, `repro-general.txt`).
  FAIL (medium): `components override` takes no font prop (`fontFamily` →
  "unknown key … did you mean y?", `fontSize` → "unknown shape attribute"),
  though its docs say props take the names `edit set` reads.
  Low: a `copy-to-file` to an unknown file id says it looked in the source
  file and suggests `fileId`.
- Proof run 2026-12-16, `6149260` (evidence
  `tmp/verify/designer-report/6149260/final2`, runs `*-s3-pages`,
  `*-s6-probes`; `probes/s3-pages.mjs`, `s6-probes.mjs`). PASS: undo of a page
  `duplicate` (default index or `index`) after a layer of it was edited
  writes nothing and keeps the page order (also after another page moved
  meanwhile); untouched duplicate → removed, order back; page `create` with
  later layers kept. FAIL (medium): after a page-level change on the
  duplicate (free guide, background), undo deletes its layers but keeps the
  page (an empty "Dup" page, "partly undone").

## Pinned projects and the trash (ppv probe)

Entry points: `pages` `pin-project` / `unpin-project` / `restore-project
{projectId}`, `list_files {trashOf: teamId}`. Driven with `ppv mcp` (run
`20261216-112543-p1` in `tmp/verify/juan-token-management-fix/150ed71/`);
pin state read with `node <evidence>/rpc.mjs get-projects '{"teamId":…}'`
(`isPinned`; `get-project` does not return it).

Gotchas:

- FAIL (high) at `150ed71`: `unpin-project` answers "already unpinned;
  nothing changed" while `get-projects` says `isPinned: true`, and
  `pin-project` / its dryRun on a pinned project say "pinned" / "would pin":
  the MCP reads the state from `get-project`, which has no `isPinned`.
- `list_files trashOf` lists a deleted project with its files and the
  `restore-project` call; `restore-project` brings back the project and both
  files (dryRun lists them); a second call says nothing to restore.
  `delete-project`'s answer still points at `restore-file` (low).
- Independent verifier run (2026-12-17, `0928159`, run
  `tmp/verify/juan-token-management-fix/0928159/20261217-110943-p1`): pin / pin again / unpin / unpin again / dryRun
  all agree with `get-projects` `isPinned`: PASS (fixed). Trash listing,
  restore-project (dryRun, real, again) and `delete-project` naming
  `restore-project`: PASS. `list_files {trashOf}` has no size limit: 17.7 KB
  for ~110 trashed files (low).
- Independent verifier run (2026-12-17, `1331faa`, run
  `tmp/verify/juan-token-management-fix/1331faa/20261217-125451-pages`): pin /
  pin again / unpin agree with `get-projects` `isPinned`; delete-project →
  `list_files {trashOf}` (20 files a project, "… N more", 15 KB) →
  restore-project (project and file back) → again "nothing restored"; an
  unknown project id explained: PASS. A non-uuid project id answers
  `Penpot refused get-project (HTTP 400 params-validation)` (low).
- Independent verifier run (2026-12-17, `ae3adb2`, run
  `tmp/verify/juan-token-management-fix/ae3adb2/20261217-173732-pages`): a
  name as `projectId` is refused before Penpot for pin / unpin / restore /
  rename / delete-project and move-file (fixed); `create-file {projectId:
"My project"}` still answers `Penpot refused create-file (HTTP 400
params-validation)` and its dryRun says "would create" (low), as does
  `list_files {projectId:"My project"}`. Pin / pin again / unpin agree with
  `get-projects` `isPinned`; delete-project → `list_files {trashOf}` → dryRun
  and real restore-project (project and file back): PASS. A deleted project
  with no file is not in the trash listing and restore-project explains it
  cannot be restored.
- Independent verifier run (2026-12-20, `0801e51`, run
  `tmp/verify/juan-token-management-fix/0801e51/20261220-093435-pages`): a
  name as `projectId` is now refused before Penpot by `create-file` (dryRun
  too, no "would create"), `list_files {projectId}` and pin-project (fixed);
  pin / pin again / unpin agree with `get-projects` `isPinned`;
  delete-project (confirm) → `list_files {trashOf}` → dryRun and real
  restore-project → `list_files {projectId}` shows the file again: PASS. The
  trash listing caps files (20 a project, 200 in all) but not deleted
  projects: 58 deleted projects of earlier runs already give 24.7 KB, and
  every project past the cap still adds two lines (low).

Independent verifier run (2026-12-20, `1c1349e`, run `20261220-123845-pages`):
pin / already pinned / unpin (`get-projects isPinned` true / false); a name as
projectId refused in pin-project, create-file (dryRun) and list_files;
delete-project (confirm name + force) → `list_files {trashOf}` lists it with
its file, restore-project dryRun then real brings both back. `trashOf` on a
team with 72 deleted projects: 25 projects listed, 7.5 KB, then "… 47 more
project(s) … list_files({projectId}) or restore-project by id once you know
it" (fixed cap); those 47 ids cannot be reached from the MCP (low).

Independent verifier run (2026-12-20, `e7c369b`, runs `20261220-140337-plain`,
`20261220-141539-pages`): `trashOf` with 82 projects → 25 in detail then one
line with the other 57 by name, id, (deleted) and file count (12.2 KB);
`restore-project` dryRun on one of those ids names it and its file (fixed).
pin / already pinned / unpin (`get-projects isPinned` true / false), names as
projectId refused (pin-project, create-file dryRun, list_files),
delete-project (confirm + force) → listed in the trash → restore-project.
