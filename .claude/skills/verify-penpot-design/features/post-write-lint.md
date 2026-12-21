# Checks after every write

Every write (and dry run) answers with `layout:` / `contrast:` lines for the
problems it introduced: a layer spilling out of a board that clips it,
unintended overlaps, low contrast, collapsed boards. Problems that were
there before the write are not repeated, even when the write renamed the
layers or changed their size by a few pixels.

## Sub-features

- `post-lint-new` reports a new spill, clip, contrast error and text
  collision.
- `post-lint-old` stays silent about issues the file already had after a
  rename, a small resize, a small move or an unrelated write.
- `post-lint-overlap` reports overlaps the write created (sibling texts,
  a text moved onto a neighbouring card's text).
- `post-lint-large` stays aggregated and fast on large writes.

## How to get to it (user POV)

- Any write tool call: read the `warnings` block of its answer. The full
  picture is `lint`.

## Driving it with ppv

Preconditions: `ppv doctor` prints `DOCTOR OK`; `R=$($P new-run lint)`.

- **New problems.** Import a clipping card (`overflow:hidden`) with a text
  absolutely placed past its right edge, a `#ddd` text on white and two
  overlapping sibling texts. Expect a `layout: … text cut by board` line and
  a `contrast:` line; compare with `$P mcp $R lint '{}'`.
- **Old problems.** In one `ppv play`: `edit` rename the card and the
  offending layers, resize the spilling text by 3 px, resize the card by
  3 px, move the faint text by 2 px, move another board. Each answer must
  have no warning. Then import another faint text: only that one is
  reported.
- **Overlaps.** `edit move` a sibling text onto another; `edit move` a text
  in one child board onto a text in a neighbouring child board (x / y of
  `move` are relative to the parent). Compare each answer with `lint`.
- **Large.** Import 700 clipping cards with faint texts: answer in ~3 s,
  `contrast: 700 layers …` on one line.
- **On the devenv** (when the brief forbids a second Penpot): the stdio
  driver `tmp/verify/improvementes-december-05/485066a/drv.mts` (copy it into
  your evidence directory) creates files in the test team's Drafts and runs
  the MCP with a copied state file and its own journal:
  `npx tsx drv.mts new <label>`, `mcp <run> <tool> <json|file>`,
  `play <run> <steps.json>`, `snapshot <run> <label>`, `media <run>`
  (`file_media_object` rows from `penpotdev-infra-postgres-1`), `del <run>`.
  Render with `get_screenshot` (Penpot's render page, wasm renderer there);
  the editor cannot be opened (no session cookie for the token).

## Gotchas

- Proof run 2026-12-08, head `485066a`, devenv, run `20261208-105505-lint`
  (`steps2/lint-play.json`, `steps2/big-play.json`): new, old (renames,
  ±3 px, moves, unrelated move), overlaps and large (700 cards, 2 folded
  lines, 4.6 s) pass.
- Proof run 2026-12-08, head `c60d8ee`, devenv, run `20261208-100714-lint`:
  new (import: spill, contrast, sibling overlap; patch: contrast), old
  (rename, ±3 px resize, 2 px move, unrelated move, a patch on a layer that
  already overlaps), overlaps by `edit move` (sibling, neighbouring child
  board) and large (700 cards, 2 folded lines, 4.7 s) pass. Shrinking the
  card 203 → 90 turns "cut by board" into "outside board: invisible" and
  reports it once (a new kind).
- Proof run 2026-12-08, head `9369d72`, devenv, run `20261208-091525-lint`:
  new, old (rename, resize, move, unrelated move), overlaps (sibling moved
  onto a sibling, text moved onto a neighbouring child board's text) and
  large (700 cards: 2 folded lines, 4.7 s) all pass.
- Proof run 2026-12-07, head `175180d`, run `20261207-181551-lint`:
  new / old pass; overlaps fail: a sibling text overlap made by `edit move`
  and a text moved onto a neighbouring board's text are not reported after
  the write (`lint` reports both as `unintended-overlap`); a cross-board
  collision is reported only when the import creates both boards (fixed at
  `9369d72`).
- 700 identical clips fold into one line naming the first board
  (`text cut by board "BC699" (+699 more)`).

## File integrity (`lint checks:["integrity"]`, ppv probe)

Read-only. Driven with `ppv mcp` (run `20261216-112543-p1`); a broken
parent reference stored by a second actor with
`npx tsx <evidence>/corrupt.mts <fileId> <pageId> <shapeId> [parentId]`
(PenpotClient `updateFile`; the last argument puts it back).

Gotchas:

- Sound files: 0 issues and the note of what is not checked; revn unchanged.
- FAIL (medium) at `150ed71`: the check covers one page only (the default
  or `pageId`). With the broken shape on page `P2`, `lint
{checks:["integrity"]}` says `0 issue(s) … page "Page 1"` and its note
  does not say other pages were not checked; with `pageId` of `P2` it
  reports `parent-not-found`.
- Independent verifier run (2026-12-17, `0928159`, run
  `tmp/verify/juan-token-management-fix/0928159/20261217-110943-p1`, seed `npx tsx <evidence>/corrupt.mts <fileId>
'<changes json>'`): a missing parent on page P2, a missing shapeRef and a
  missing componentId on Page 1 are all reported by `checks:["integrity"]`
  without `pageId`; with `pageId` it says "this page only": PASS. The
  header still says `page "Page 1"` (low). A variant main whose own
  `variantId` points nowhere is not reported (Penpot's
  `main-instance-invalid-variant-id` checks the shape's `variantId`; ours
  checks the component's) and the "not checked" note does not say so (low).
- Independent verifier run (2026-12-17, `1331faa`, run
  `tmp/verify/juan-token-management-fix/1331faa/20261217-124926-p1`): a parent
  missing on page P2, a variant main's own `variantId` pointing nowhere
  (`main-instance-invalid-variant-id`) and a copy of an unknown component
  (`component-not-found`), stored by a second actor with `corrupt.mts`: all
  three reported; header `2 pages (integrity; the other checks: page …)`;
  with `pageId` "this page only"; revn unchanged: PASS.
- Independent verifier run (2026-12-17, `ae3adb2`, run
  `tmp/verify/juan-token-management-fix/ae3adb2/20261217-173922-align`): a
  clean file `0 issue(s)` with the "not checked" note; a missing shapeRef and
  a missing parent stored by `corrupt.mts` are reported
  (`ref-shape-not-found`, `parent-not-found`); default lint leaves them out;
  read-only mode serves it: PASS.
- Independent verifier run (2026-12-20, `0801e51`, run
  `tmp/verify/juan-token-management-fix/0801e51/20261220-092822-p1`): clean
  file `0 issue(s)` with the "not checked" note; a copy's shapeRef and a
  main's `variantId` pointing nowhere, stored by a second actor
  (`corrupt.mts`), reported as `ref-shape-not-found` and
  `main-instance-invalid-variant-id` with layer paths; default lint leaves
  them out: PASS. Under a library tokens source (run `…-092231-app`), a
  library token edit makes lint report `stale-token-value` on the layers
  that use it.

Independent verifier run (2026-12-20, `1c1349e`): `lint {checks:["integrity"]}`
on a clean file → 0 issues + the "not checked" note; after `corrupt.mts`
(second actor: a copy's shapeRef and a variant main's variantId set to
unknown ids) → `ref-shape-not-found` and `main-instance-invalid-variant-id`
with layer paths; the default lint leaves them out (run `20261220-123137-p1`).
