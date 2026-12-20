# Design tokens

When an LLM writes a design with `var(--token, fallback)` values and asks for a
token set, the Penpot file ends up with real tokens: the sets and themes exist,
every styled property points at its token by its Penpot name, the shape holds
the token's value, and tokens or sets that were already in the file are still
there.

## Sub-features

- `tokens-create` creates the requested sets and tokens with the right type
  and value, including `border-radius`.
- `tokens-themes` creates the requested themes.
- `tokens-apply` links fills, strokes, radius, padding and gaps to tokens by
  their dotted Penpot name (`color.primary`, not `color-primary`).
- `tokens-resolve` stores the token's value on the shape, not only the link.
- `tokens-preserve` keeps every set, theme and token that existed before.

## How to get to it (user POV)

- Ask the agent to "create these tokens and build the card with them": the
  agent calls `tokens` (`create-set`), then `write_markup` (import) with
  `var(--…)` values.
- Ask the agent to "apply token X to this layer": the agent calls `tokens`
  with an `apply` op (or `var(--x, value)` in a `write_markup` patch).

## Driving it with ppv

Preconditions:

- `ppv doctor` prints `DOCTOR OK`.
- A fresh run: `R=$($P new-run tokens)`.

- **Seed an earlier set.** Run `$P play $R $F/pricing-card/seed.json`. Prints
  `PLAY OK`; set `legacy` with `legacy.accent` now exists.
- **Record the before state.** Run `$P snapshot $R before`. Prints
  `SNAPSHOT before`.
- **Create tokens and the design.** Run `$P play $R $F/pricing-card/steps.json`.
  Prints `TOOL-OK` for `tokens`, `library` and `write_markup`.
- **Record the after state.** Run `$P snapshot $R after`.
- **See it.** Run `$P render $R "Pricing card" card` and `$P editor $R`
  (after the snapshot). The card shows the token colours; `EDITOR PASS`.
- **Audit.** Run
  `$P audit $R $F/pricing-card/spec.json after tokens.,preserve.token`. Every
  line reads `PASS` and the command prints `AUDIT PASS`; `audit-after.md`
  holds the table.

## Gotchas

- Last proof run (2026-11-28, MCP `9882f0f`, run `20261128-090856-tokens-v3`):
  `AUDIT PASS 18/18`. The import links every `var(--x-y)` to the file's
  token `x.y` (`color.surface`, `radius.card`, `spacing.lg`), the `border`
  shorthand links `strokeColor`, and Penpot's render matches the reference
  (`COMPARE PASS` 2.50 %), `EDITOR PASS`. The import warns when it cannot
  link a token (the `/month` run of `Price` has its own colour, so
  `--color-on-surface` is not linked on that text).
- Same result at MCP `64d4c02`.
- Earlier run (2026-11-28, MCP `9b368f2`) failed every import link: dashed
  CSS names (`color-surface`) with no warning, and no link from the
  `border` shorthand.
- `tokens.theme.Dark` comes from the `create-theme` op in
  `pricing-card/steps.json`; `core` is created with `active: true`, because a
  second set is inactive by default (Penpot behaviour; the MCP warns).
- Active sets live in `data.tokensStatus` (set ids). `tokensLib.$metadata`
  `activeSets` in `get-file` is the legacy copy and can list fewer sets.
- `tokens.resolved.*` can pass while `tokens.applied.*` fails: the colour
  came from the CSS fallback, not from the token.
- `tokensLib` in `get-file` JSON is DTCG: set names at the top level, nested
  groups, `$value`/`$type` leaves (`borderRadius`, not `border-radius`; the
  audit compares both spellings as one), `$themes`, `$metadata`.

## `<style>` rule tokens and `data-tokens` on import (devenv probe)

Entry points: `write_markup` import with `var(--x)` in `<style>` rules;
`data-tokens="slot:token, …"` on imported elements; `tokens`
`activate-theme` / `update-token` afterwards. Driven over stdio against the
devenv (no ppv), with a probe client in the evidence directory:
`npx tsx tmp/verify/improvementes-december-05/b9a9eac/probe.mts` (then
`probe2.mts`, `probe3.mts`; `cleanup.mts` deletes leftover `verify-f*` files).
Preconditions: devenv `get-profile` 200 with a copied token; the probe creates
its sets (`core`, `light`, `dark`) and themes `mode/Light`, `mode/Dark`.
Proof: read `get-file` before/after the theme switch (`stored-*.json`).

Gotchas:

- Rules are linked; inline wins per property; `:hover`, `::before`, `:root`
  and `display:none` rules give one warning. A rule matching no element is
  silent (documented choice).
- `data-tokens` wins over the CSS: a wrong token name in `fill:` also drops the
  fill link the rule would have made (warned only about the bad name).
- An entry without a slot (`data-tokens="color.surface"`) was dropped without
  a warning at `b9a9eac`; at `b80606c` it is warned (import and patch:
  `data-tokens "color.surface" has no slot … not linked`).
- Last proof run (2026-12-08, `b9a9eac`, devenv): F1 pass, F2 fail on that
  silent entry.

## `data-tokens` in a patch, token-level undo, sets of inactive themes (devenv probe)

Entry points: `get_html({shapeId, editable:true})` → edit `data-tokens` →
`write_markup` (patch); `tokens` `update-token` on tokens applied inside
component mains, a later `activate-theme`, then `undo({writeId, dryRun})` and
`undo({writeId})`; `tokens` `create-set` + `create-theme` / `update-theme
addSets` in one call. Driven over stdio against the devenv with a daemon
client: `npx tsx tmp/verify/followups-dec/b80606c/mcpd.mts` (one MCP session
on 127.0.0.1:47811, `POST /quit` stops it), calls with
`tmp/verify/followups-dec/b80606c/c.sh <label> <tool> '<json>'`, stored file
with `npx tsx …/dump.mts <fileId> <label> [names]` (get-file → shapes'
fills, radii, gap, padding, appliedTokens). Preconditions: devenv
`get-profile` 200 with a copied token; files created with `pages`
`create-file` in the Drafts project, deleted with `delete-file` + `confirm`.

Gotchas:

- Patch: a changed or added slot writes the link and the token's value
  (radius, text colour in `content`, padding/gap re-lay out the board); only
  the slots that changed are re-resolved. `data-tokens` wins over the style
  (a `border-radius:var(--radius-s)` left in the style does not stop
  `r1:radius.m`).
- The editable markup shows most applied tokens as `var(--x, v)` in the style
  and only the rest in `data-tokens`, so an agent adding a slot to
  `data-tokens` usually adds a new key.
- Since `ef882a7` a patch warns and does not link an unknown slot
  (`background:`, `radius:`, `stroke:` — aliases are not slots, in import
  either), a missing token (with did-you-mean), a wrong type
  (`r1:color.accent`) or a slot the layer does not take (`p1` on a rect,
  `rowGap` on a text, `m1` on a board whose parent has no layout); new
  elements in a patch too. A token of an inactive set links (as import),
  warned "not in any active set". Removing an entry unlinks it. Import still
  drops `rowGap` on a `<p>` silently (patch warns). Recipe:
  `tmp/verify/followups-dec/8ca77ba/mkpatch.cjs <read.md> <out.json> <dry>
'<data-id>=<data-tokens>'…` adds or replaces `data-tokens` on a read.
- Any later `tokens` write re-resolves a radius-0 token on a layer imported
  without stored radii: the diff lists it (`Box none [r1, r2, r3, r4]`), no
  visual change.
- Token-level undo is chosen only when a later write changed the layers;
  undone right away, the same token edit undoes per layer (diff of every
  layer) and the report does not name the tokens.
- The inactive-theme note is still listed under `warnings`; it names the
  theme (`belongs to theme "Mode/Dark", not active now`). A set in no theme
  keeps `will not resolve until the set (or a theme with it) is active`.
- Last proof run (2026-12-08, `b80606c`, devenv): data-tokens patch pass,
  token-level undo pass (names `color.accent → #0d9488 in mode/light`),
  inactive-theme set pass.
- Last proof run (2026-12-08, `8ca77ba`, devenv): patch data-tokens
  validation pass (5 invalid entries warned, stored links unchanged; valid
  fill/radius/gap/padding/fontSize/margin relinks wrote link + value;
  unchanged round trip "nothing to write"); token-level undo and
  inactive-theme wording pass again. Daemon: `…/8ca77ba/mcpd.mts` on
  `PORT=47821`.

## `import-dtcg` activation with active themes (ppv probe)

Entry point: `tokens` `import-dtcg` with `activate: true` / unset, single
(`setName`) and multi-set (`format: "multi"`, or `$themes`/`$metadata`
present) documents, while a theme is active. Driven with `ppv mcp` (run
`20261214-195228-dtcg` in `tmp/verify/designer-report/2ef4bd4/C/`): create
`ptp/core|light|dark`, themes `PTP/Light|Dark`, `activate-theme PTP/Light`,
then each import; `node <evidence>/tok.cjs snapshot-*.json` prints
`tokensStatus`.

Gotchas:

- `activate: true` without `$metadata` stores `activeThemeIds: []` and the
  old active sets plus the imported one: the same as Penpot 2.19.5's
  `set-set-active` (read from `app.common.files.tokens` in the frontend
  container). Warned with the themes turned off. `undo` restores the theme.
- `activate` unset leaves the set off and says how to switch it on;
  `update-theme {addSets}` on the active theme then activates it.
- With `$metadata.activeThemes` the document's theme is activated alongside
  an active theme of another group.
- A multi-set document without `$themes`/`$metadata` is read as one set
  unless `format: "multi"`: the refusal is `invalid token name
"ptp/imported.color.accent"` with no hint about `format`.
- Last proof run (2026-12-14, `2ef4bd4`): pass, `EDITOR PASS`.
- Proof run (2026-12-15, `c1c8e65`, run `20261215-153127-dtcg` in
  `tmp/verify/designer-report/c1c8e65/C/`, seed `…/C/fx/dtcg-seed.json`):
  single set and `$themes` multi-set imports with `activate: true` under an
  active theme switch the sets on (theme off, its sets kept, warned); a
  token of the imported set applies with no "not in any active set" note
  and renders; re-importing into a set the active theme has keeps the theme.
  `dryRun` leaves `revn` and `tokensStatus` alone.
- `undo` of a write that created a theme (`create-theme`, or `import-dtcg`
  with `$themes`) is refused for that theme right away: `token-theme … changed
since it was read`, nothing else having changed; the theme stays, emptied
  of its deleted sets. Likely cause: the stored theme gets an id of the
  backend's (`get-file` `$themes[].id` ≠ the id in `tokensStatus`), probably
  its `externalId`, so the postcondition hash never matches.
- Proof run (2026-12-15, `8ca3e6f`, run `20261215-163906-tokens` in
  `tmp/verify/designer-report/8ca3e6f/C/`; ids by name with
  `npx tsx tmp/verify/designer-report/8ca3e6f/C/tok.mts <fileId>`, which
  decodes the Transit `get-file` so `tokensStatus` ids map to set / theme
  names — the JSON `get-file` gives theme external ids and no set ids):
  single-set `activate:true` under active `PTP/Light` switches the set on
  (theme off, warned), a token of it applies and renders; `$themes` +
  `$metadata.activeThemes` activates the document's theme next to the active
  one; a Tokens-Studio document (`value`/`type`, no `$metadata`) imports and
  activates. `undo` passes for `create-theme` alone (fixed by the
  `externalId` change), `import-dtcg` (theme restored, set removed),
  multi-set import with themes, `update-token` (layer re-resolved), and a
  mixed write (`activate-theme`, `rename-token`, `delete-set`,
  `update-theme` rename, `move-set`): status, names, order and tokens back.
  `dryRun` leaves `revn` and the journal's line count alone; `EDITOR PASS`.
- Undoing an `import-dtcg` whose tokens a layer linked afterwards removes the
  set silently; the layer keeps the dangling links and every later `tokens`
  write warns `token "brand.accent" is not in any active set` although the
  token no longer exists. `undo` with `dryRun` on a token write prints only
  `dry-run · revn N` (no list of what it would revert).
- Proof run (2026-12-15, `9044ad3`, run `20261215-200808-tokens` in
  `tmp/verify/designer-report/9044ad3/C/`; `npx tsx …/C/tok2.mts <fileId>`
  prints the token library, status by name and each layer's applied tokens
  as JSON, for diffing before / after an undo): single-set and Tokens-Studio
  `import-dtcg` with `activate:true` under active `PTP/Light` switch the set
  on (themes off, their sets kept, warned; Penpot 2.19.5's `set-set-active`
  in `app.common.files.tokens` does the same); `$themes` + `$metadata`
  activates the document's theme next to the active one. Undo of a mixed
  write (activate-theme, update-token on a linked layer, rename-token,
  delete-set, theme rename, move-set, create/delete-token, update-set,
  create-theme) restores the library byte-for-byte (`tok2` diff empty) and
  the layer's radius; the undo report omits the set order and description it
  reverted. Undo of an import a layer linked names the layer and the
  `unapply` call; `undo` `dryRun` lists what it would revert and leaves
  `revn` and the journal alone; redo (undo of the undo) works. CLI `tokens
sync` (default activate) leaves the set off under an active theme and its
  warning says `activate: true` / `update-theme {theme, addSets}`, which are
  MCP op fields, not CLI flags; CLI `undo` reverts it.
- Proof run (2026-12-15, `284a4b8`, run `20261215-211638-tokens` in
  `tmp/verify/designer-report/284a4b8/C/`; `npx tsx …/C/tok.mts <fileId> >
x.json` dumps the decoded library, status and applied tokens, `node
…/C/st.cjs x.json` prints active themes / sets by name). Single set,
  Tokens Studio and `$themes`+`$metadata` imports under active `PTP/Light`:
  pass (sets on, warned; a token of the import applies and renders). CLI
  `tokens sync` default (left off, warned with CLI remedies) and
  `--activate` (on), CLI `undo`: pass. Undo restores the library
  byte-identically for create/activate/delete/update-theme, rename-set,
  delete-set-group, deactivate-theme + activate-set, a multi-set import.
  Undo is refused ("would wipe 1 token(s) … set-token-set replaces the set")
  for one write that adds tokens to a set and then changes that set's
  description: `create-token` + `update-set`, `create-set {tokens}` +
  `update-set`, `import-dtcg` + `update-set` (the restore re-adds the token,
  the inverse create then deletes it, and `simulate`'s wipe guard counts it
  as lost). `update-set` first, or alone, undoes fine.
- Proof run (2026-12-15, `ff30c4f`, run `20261215-215817-tokens-import` in
  `tmp/verify/designer-report/ff30c4f/C/`; `npx tsx …/C/probes/tokstate.mts
<fileId>` prints sets / themes with `[ACTIVE]` from the decoded
  `tokensStatus`; `npx tsx …/C/probes/fulldump.mts <fileId> <out.json>`
  dumps library (ids), status and layers' token attrs for before / after-undo
  diffs; `node …/C/probes/editor-sets.mjs <fileId> <pageId>` reads the
  editor's set checkboxes). Single-set and `format:"multi"` imports with
  `activate:true` under `PTP/Light`: sets on, theme off (warned); the
  editor's Tokens panel shows "No theme active" and core / light / imported
  checked. Undo of a 16-op mixed write (create/update/rename/delete-token,
  create/update/move/rename-set, create/update/activate/delete-theme, apply,
  unapply, import-dtcg) and of `create-token` + `update-set` +
  `import-dtcg` into an existing set + `update-set` restores the dump
  byte-identically; redo works; undo over a later `update-token` refused
  (`revn` unchanged). A second mix (delete-theme, update-theme group/name,
  set toggles, link-matching, `$themes` import, rename-set-group,
  delete-set) restores everything but the theme order: the deleted
  `PTP/Light` comes back 3rd of its group instead of 1st (warned `undo of
  set-token-theme cannot restore token theme order exactly`). CLI `tokens
sync --activate` and CLI `undo`: pass.
- Proof run (2026-12-16, `df29ad4`, run `20261215-230004-tokens` in
  `tmp/verify/designer-report/df29ad4/C/`; `…/C/m.sh <run> <tool> '<json>'|<abs
file>` one MCP call with its answer, `npx tsx …/C/probes/tokstate.mts
<fileId>` sets / themes with `[ACTIVE]`, `npx tsx …/C/probes/fulldump.mts
<fileId> <out.json>` for before / after-undo diffs, `node
…/C/probes/editor-sets.mjs <fileId> <pageId> <png>` the editor's Tokens
  panel). Under active `PTP/Light`: single set, Tokens Studio
  (`value`/`type`) and `format:"multi"` with `activate:true` switch the sets
  on (themes off, warned); the editor shows "No theme active" with the set
  checked; a token of it applies with no inactive note and renders;
  `activate` unset leaves it off (warned with both remedies); `$themes` +
  `$metadata` activates `Brand/B` next to `PTP/Light`. Undo of a 21-op mix
  (`mix1.json`: update/create/rename/delete-token, apply, unapply,
  update-set, rename-set, move-set, delete-set, rename-set-group,
  create/update/delete/activate-theme, deactivate-set, activate-set,
  import-dtcg into an existing set, link-matching, update-set after the
  import) restores the dump except the order of the two `Brand` themes
  (deleted `Brand/A` comes back after `Brand/B`; warned); redo is
  byte-identical. Undo of an 11-op mix (`mix2.json`: typography and shadow
  tokens applied, create-set + update-set, delete-set-group, theme group
  change, `$themes` import, delete-token `unapply`) is byte-identical. A token
  write undone after a later `edit set opacity` keeps the opacity. `undo`
  `dryRun` lists the revert, `revn` and journal unchanged. CLI `tokens sync`
  default / `--activate` / CLI `undo`: pass.

## Tokens source: a linked library's tokens (ppv probe)

A consumer file uses its library's tokens (`tokens set-source`): its active
themes switch in the consumer, every layer of every page (library copies,
their texts) follows, the library is never written, and undo brings the
file's own tokens back exactly.

- **Library run.** `R1=$($P new-run tokens-source-lib)`, then play: `tokens`
  (`create-set` light / dark with `bg`, `ink`; `create-theme` Mode/Light,
  Mode/Dark; `activate-theme` Mode/Light), `write_markup` import of a `Card`
  with `background:var(--bg)` and two texts in `color:var(--ink)`,
  `components create` on it, `library publish`.
- **Consumer run.** `R2=$($P new-run tokens-source-app)`, then play: `library
link` R1's file id, `tokens create-set local` (own `bg` #7b2222, `ink`
  #00ff00), `write_markup` import of a `Screen` row with a `Panel` in
  `var(--bg)`, `components instantiate` `Card` (`libraryFileId` R1's file,
  `parent` Screen). The copy takes the consumer's own tokens (warning `3
layer(s) of copy "Card" <id> take this file's token values`). `$P snapshot $R2 own`.
- **Switch.** `$P mcp $R2 tokens '{"ops":[{"op":"set-source","library":"<R1 file name or id>"}]}'`
  → `set-tokens-source`, `set-tokens-status`, `set-own-tokens-status` +
  `mod-obj` on Panel, Card, its texts; `get_page_tokens` starts with `tokens
source: library "…"`. Snapshot `source`, `$P render $R2 Screen source`
  (white).
- **Dark in the consumer.** `tokens activate-theme Mode/Dark` → snapshot
  `dark`, render (dark), `$P editor $R2` (EDITOR PASS) and a snapshot after
  it: the same revn (the editor changed nothing). R1's revn does not move.
- **Undo** both writes (newest first): snapshot `undone` equals `own` in
  `tokensSource`, `tokensStatus`, `ownTokensStatus` and every layer's fills,
  content, applied tokens, geometry and touched.
- **Copy in a Dark consumer of a Light library.** Switch again + Dark in one
  call, then `components instantiate` Card: the new copy renders dark.

Last run (2026-12-16, Penpot 2.19.5, uncommitted tree on fb8a794):
`20261216-100829-tokens-source-lib` and `20261216-100908-tokens-source-app`
in `tmp/verify/`: every step above as described (renders
`render-source.png`, `render-dark.png`, `render-new-copy.png`; `editor.json`
pass, 0 errors). Not an independent verifier run (nothing committed).

Independent verifier run (2026-12-16, `150ed71`, evidence
`tmp/verify/juan-token-management-fix/150ed71/`, runs `20261216-111142-tslib`
and `20261216-111259-tsapp`; `node <evidence>/line.cjs <snapshot>` prints
every layer's fills, text fills, font sizes, padding, geometry and applied
tokens on every page; `node <evidence>/objdiff.cjs a.json b.json` lists the
objects a write added / changed; `node <evidence>/concurrent.mjs <runDir>
'<steps json>'` drives two MCP sessions A / B for concurrent-change probes;
`node <evidence>/editor-theme.mjs <runDir> <out.png> Dark` picks a theme in
the editor's Tokens panel, as a designer would):

- PASS: set-source by name and by id, dryRun (revn, journal unchanged),
  library status copied, own status kept aside and restored (by
  `set-source null`, the file's own id, and `library unlink`), every layer
  of both pages re-applied (padding re-flows the layouts, font-size the
  texts), Dark in the consumer leaves the library's revn alone, render and
  `EDITOR PASS`, undo of 9 writes newest first restores the stored file
  object for object (`snapshot-own` vs `snapshot-undone`: 0 diffs).
  Penpot's editor switching Light → Dark itself stores the same token
  values as the MCP (its headless text layout leaves the 28 px title 20 px
  high; the MCP's 35 px is the right one).
- PASS: create / update / delete / rename-token, create / delete / rename /
  move-set, create / update-theme and import-dtcg refused (`isError`, revn
  unchanged), also from the CLI `tokens sync`; refusals for a not linked,
  token-less or chained library; a status-only change by session B makes
  session A's set-source fail its precondition on the file.
- FAIL (medium): a library linked only through another linked library is
  refused as "not linked … library {op:"link"} links it first", and
  `library link` answers "already a library" without linking: the agent
  cannot get out (after unlinking the source while a second linked library
  links it).
- Low: undoing the token switch of `library unlink` makes the file's source
  a library it no longer links, without a warning; the missing-token warning
  ends with "or create the token again" when tokens cannot be created here.

Independent verifier run (2026-12-17, `0928159`, Penpot 2.19.5, evidence
`tmp/verify/juan-token-management-fix/0928159/`; fixtures `fx/lib-tokens.json`, `fx/lib-components.json`
(Badge, Card with a nested Badge, Card B, variant set Chip), `fx/app-seed.json`
(link, own set `local` + theme Brand/A, Screen, a Card copy, page Second);
`node <evidence>/dump.cjs <snapshot>` prints source, status, own status and
every layer's fills / text fills / font size / padding / geometry / tokens
on every page; `node <evidence>/objdiff.cjs a.json b.json` the objects a
write added / changed; `node <evidence>/concurrent.mjs <runDir> '<steps>'`
two MCP sessions; `node <evidence>/editor-tokens.mjs <runDir> <png>` the
editor's Tokens panel). Runs `20261217-105637-lib`, `20261217-105916-app`,
`…-110544-notok`, `…-110544-chain`, `…-110545-unlinked`,
`…-110545-transitive`, `…-111804-big`:

- PASS: set-source by name (dryRun first: revn and journal unchanged), the
  library's Light status copied, own status kept aside; both pages
  re-applied (padding re-flows Screen / Card / P2 panel, 16 px re-wraps the
  texts); `get_page_tokens` starts with `tokens source: library "…"`;
  css / tailwind / dtcg exports and `get_html` `var(--…)` show the
  source's values; lint `stale-token-value` compares with the source
  (library `color.bg` edited → 3 layers flagged). Dark in the consumer:
  render dark, `EDITOR PASS`, the editor's Tokens panel shows "Fuente:
  <library>" with Mode / Dark, the editor changed nothing (revn), library
  revn unchanged. 9 writes undone newest first: `objdiff own undone` empty.
- PASS: token / set / theme / group edits and import refused (revn
  unchanged), CLI `tokens sync` too; activate / deactivate set or theme
  allowed; refusals for an unlinked, token-less or chained library; a
  library linked only through another one names `library link`, which
  then links it; a status change by session B refuses session A's
  set-source (file precondition on `tokensStatus`); `library unlink` of
  the source switches back first; undoing that switch warns that the
  library is no longer linked; set-source to the current source writes
  nothing.
- 1000 token-bound layers: set-source in 16 s, answer 5 KB. Cells of a
  wrapping auto-height row collapse to 0.01 px on that relayout, the same
  as an own `update-token` does (not caused by the source).
- Low: the CLI `tokens sync` refusal names MCP calls (`tokens with
fileId`, `set-source {library: null}`), not CLI commands.

Independent verifier run (2026-12-17, `1331faa`, Penpot 2.19.5, evidence
`tmp/verify/juan-token-management-fix/1331faa/`; fixtures `fx/lib-tokens.json`,
`fx/lib-components.json` (Badge, Card with a nested Badge, Card B, variant set
Chip; Swatch with `color.libonly` added later), `fx/app-seed.json` (link, own
set `local` + theme Brand/A, Screen, a Card copy; page Second with a wrapping
text and a Badge copy added by `ppv mcp`), `fx/plain-seed.json` (own Mode/Light

- Mode/Dark with Dark active, no `color.libonly`); helpers copied from the
  `0928159` run (`dump.cjs`, `objdiff.cjs`, `concurrent.mjs`, `editor-tokens.mjs`,
  `editor-theme.mjs`, `rpc.mjs`, `corrupt.mts`) plus `revn.mjs <fileId>…` (stored
  revn). Runs `20261217-123830-lib`, `…-123854-app`, `…-124510-notok`,
  `…-124511-chain`, `…-124535-consumer2`, `…-124800-plain`, `…-125821-big`,
  `…-125907-bigmcp`, `…-125910-bigeditor`:

* PASS: the whole journey (dryRun → set-source by name → Dark in the consumer
  → stored file, render, `EDITOR PASS` with the Tokens panel on "Fuente: <lib>"
  / Mode / Dark, revn unchanged by the editor, library revn unchanged →
  copies → undo newest first: `objdiff own undone` empty). Set-source by id and
  by the file's own id; out-of-order undo of set-source re-flows texts too.
* PASS: every token / set / theme edit and import refused (revn unchanged),
  activation and `apply` of a source token allowed; refusals (unlinked, no own
  tokens, chained, only through another library, ambiguous name lists ids);
  CLI `tokens sync` refusal now names `--file`; session B's status change
  refuses session A's set-source; `library unlink` of the source switches
  back first; lint `stale-token-value` / `untokenized-value` and the css /
  tailwind / dtcg exports follow the source.
* Copies (instantiate, swap, switch-variant, `data-component`) take the file's
  values under a source and with own Dark themes; a token the file lacks keeps
  the main's value, warned; only new layers in `objdiff`.
* Low: after undoing an unlink, the source is a library the file no longer
  links; get_page_tokens notes it, but a later `activate-theme` re-applies the
  unlinked library's values with no warning, while Penpot's editor shows no
  themes or sets at all for that file (`editor-tokens-unlinked-source.png`).
* Wrapping flex grid: switching to Dark collapses fill-height cells to
  0.01 px; Penpot's own editor switching the same theme does the same
  (`20261217-125910-bigeditor/editor-dark.png` vs the MCP's snapshot): not
  caused by the source.

Independent verifier run (2026-12-17, `ae3adb2`, Penpot 2.19.5 and 2.20.0,
evidence `tmp/verify/juan-token-management-fix/ae3adb2/`; the `1331faa`
fixtures and helpers copied there, `fx/app-seed.local.json` /
`fx/plain-seed.local.json` with this run's library id; `latest-walk2.mjs
<outDir>` is the 2.20.0 walk plus a Playwright editor check on :9102). Runs
`20261217-172933-lib`, `…-172948-app` (page Second added with `pages
create` + `write_markup` / `components instantiate` by `ppv mcp`),
`…-173145-plain`, `…-173317-notok|chain|unlinked`, `…-173409-trans`:

- PASS: the journey (dryRun: revn and journal unchanged → set-source by name
  → status equals the library's ids → both pages re-applied, texts and
  layouts re-flow → Dark → render dark, `EDITOR PASS`, Tokens panel "Fuente:
  <lib>" / Mode / Dark, revn unchanged by the editor, library revn unchanged
  → undo newest first: `objdiff own undone` empty). On 2.20.0 the same walk:
  editor 0 errors, Tokens panel on the source / Mode / Dark, undo round trip
  equal.
- PASS: refusals (unlinked, by unknown name or id, no own tokens, chained,
  only through another library then `library link` + set-source), every
  token / set / theme edit and `import-dtcg` refused naming the library,
  CLI `tokens sync` refused with `--file <lib>`; activate / deactivate set
  allowed; session B's status change refuses session A's set-source.
- PASS (new at this head): after undoing the switch of a `library unlink`,
  the undo, a later `activate-theme` (and its dryRun) and `get_page_tokens`
  all say the source is no longer linked and that Penpot's editor shows no
  tokens for the file.
- Copies in a Dark file (own themes) of a Light library: instantiate, swap,
  switch-variant, `data-component` (nested Badge too) take the file's values;
  a token the file lacks keeps the main's value, warned; only new layers in
  `objdiff`. Two copies with the same layer count in one write (swap +
  switch-variant, two `data-component` copies) give one "2 layer(s) of the
  copy" warning: identical warnings are merged, so the total is understated
  (low).
- `set-source {library: ""}` is taken as `null` (back to own tokens).

Independent verifier run (2026-12-20, `0801e51`, Penpot 2.19.5 and 2.20.0,
evidence `tmp/verify/juan-token-management-fix/0801e51/`; fixtures from
`ae3adb2` copied to `fx/`, `*.now.json` carry this run's library id). Runs
`20261220-092200-lib`, `…-092231-app` (page Second added with `pages create`
and `write_markup` + `pageId`), `…-092638-notok|chain`, `…-092741-plain`,
`…-093903-big`, `…-094011-bigth`:

- PASS: dryRun set-source (revn 5, journal 5 lines unchanged) → set-source by
  name (status = the library's ids, own status kept aside, both pages
  re-applied, P2 text 2 → 3 lines) → get_page_tokens "tokens source: library
  …", css / tailwind / dtcg name the source, get_html `var(--x, <source
value>)` → Dark: `render-dark.png`, `EDITOR PASS`, Tokens panel "Fuente:
  <lib>" / Mode / Dark, library revn unchanged → undo every write newest
  first: `objdiff own undone` empty.
- PASS: token / set / theme edits and import-dtcg refused naming the library;
  apply and activate / deactivate set or theme written; CLI `tokens sync`
  exits 1 with `--file <lib>`. Refusals: unlinked (linked: none), no own
  tokens, a library on another source, one linked only through another
  (then `library link` + set-source works), unknown name with the linked
  list, missing `library`; set-source of the file's own id = nothing to
  write. Session B's deactivate-theme refuses session A's set-source
  (`concurrent-1.log`, precondition `tokensStatus`).
- PASS: `library unlink` of the source returns to the own tokens and status
  (`snapshot-unlinked` = `snapshot-undone`); undoing that switch, a later
  dryRun and get_page_tokens say the source is no longer linked. A library
  token edit makes lint report `stale-token-value`.
- 800-layer wrapping grid: set-source re-applies 801 layers in 5.8 s with a
  5.3 KB answer; fill-height cells collapse to 0.01 px and the answer warns;
  Penpot's own editor switching a theme on the same grid
  (`20261220-094011-bigth/snapshot-editor-dark.json`, `editor-theme2.mjs`)
  collapses them too: Penpot behaviour.

Independent verifier run (2026-12-20, `1c1349e`, runs `20261220-122805-lib`,
`20261220-122816-app` (`fx/app-seed.now.json`), `20261220-122818-plain`,
`20261220-123509-notok`, `20261220-123510-chain` in
`tmp/verify/juan-token-management-fix/1c1349e/`):

- PASS: the spec journey on 2.19.5: set-source by run name (dryRun leaves revn
  and journal), Light copied, own status kept aside; activate Mode/Dark
  re-applies Screen and the Card copy (pads 24, `#101828`, hug 62 → 202 px);
  render-dark.png matches; `EDITOR PASS`; undo Dark then set-source →
  `objdiff` with `snapshot-own.json` empty. css / tailwind / dtcg name the
  source; `get_html` var() values are the source's; a library token edit →
  `stale-token-value` in the consumer's lint.
- PASS: refusals (create/update/delete-token, create-set, import-dtcg; CLI
  `tokens sync` exit 1 naming `--file <library>`), activate/deactivate-set
  allowed; set-source refused for a file not linked, a library without
  tokens, a library on another source, one linked only through another
  library (says to link it); `library unlink` of the source returns to the
  own tokens (`objdiff` empty) and an undo of that switch is warned as not
  linked.
- PASS: two sessions: a status change by the other session refuses
  set-source and activate-theme (`concurrent-5.log`, `concurrent-6.log`: the
  file-level `tokensStatus` precondition). Its diff text is cut to
  `{"activeSetIds":["…"],"a… → …` on both sides (cosmetic).

Independent verifier run (2026-12-20, `e7c369b`, runs `20261220-140300-lib`,
`20261220-140750-app` (two pages), `20261220-140337-plain`,
`20261220-141209-notok`, `20261220-141209-chain` in
`tmp/verify/juan-token-management-fix/e7c369b/`): same results as `1c1349e`.
set-source dryRun (revn, journal unchanged) then by run name; Dark re-applies
both pages (Screen hug 62 → 202, P2 box 23 → 83, P2 text auto-width 233);
`EDITOR PASS`; exports and `get_html` use the source; a library token edit →
`stale-token-value`; edits refused (MCP and CLI), set toggles allowed;
refusals not linked / no tokens / other source / indirect (then `library
link` it directly and set-source works); unlink of the source → own tokens,
`objdiff` empty on both pages; undo warns not linked (get_page_tokens note);
two sessions refuse activate-theme and set-source; full undo → `objdiff`
empty with `snapshot-own2.json`.
