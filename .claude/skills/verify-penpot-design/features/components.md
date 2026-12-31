# Components and variants

When a design repeats a UI element (buttons, badges, list rows), the Penpot
result has one main component, with variants where the design has states or
types, and the repeated elements are copies of it, not loose shapes. A designer
can then change the main and every copy follows.

## Sub-features

- `components-define` creates the main component with the intended name.
- `components-variants` groups the variants (`Type=Primary`,
  `Type=Secondary`) under one component.
- `components-instances` makes each repeated element a copy of that
  component, not a main and not a plain frame.
- `components-overrides` keeps per-copy text (`Choose plan`, `Details`) as
  overrides on the copy.

## How to get to it (user POV)

- Ask the agent to "build this card and make the buttons a Button component
  with Primary and Secondary variants". The design marks intent with
  `data-component="Button"` and `data-variant="Type=…"`.

## Driving it with ppv

Preconditions:

- `ppv doctor` prints `DOCTOR OK`.
- A fresh run: `R=$($P new-run components)`.

- **Seed and record the before state.** Run `$P play $R $F/pricing-card/seed.json`
  and `$P snapshot $R before`. Set `legacy` and board `Legacy note` exist; the
  `pricing-card` spec's `preserve` checks need this snapshot.
- **Build the design.** Run `$P play $R $F/pricing-card/steps.json`. Prints
  `PLAY OK`.
- **Make the buttons components.** Run
  `$P play $R $F/pricing-card/components.json`. It makes `Choose plan` and
  `Details` `Button` mains where they are, combines them as variants with a
  `Type` property (`Primary`, `Secondary`), moves the variant set out of the
  card (below it on the page) and sets `Actions` back to hug, then
  instantiates a copy of each variant straight into `Actions` (index 0 and 1)
  and names the copies `Choose plan` and `Details`. Prints `PLAY OK`.
- **Record the result.** Run `$P snapshot $R after`.
- **See it.** Run `$P render $R "Pricing card" card`; both buttons sit inside
  the card's `Actions` row.
- **Audit.** Run `$P audit $R $F/pricing-card/spec.json after components.`.
  `components.defined.Button`, `components.variants.Button`,
  `components.instance.Choose plan` (`Type=Primary`) and
  `components.instance.Details` (`Type=Secondary`) read `PASS`.
- **Open the editor.** Run `$P editor $R`; `editor.png` shows the layers.
  Copies show the component icon in the layer panel.

## Gotchas

- Last proof run (2026-11-28, MCP `9882f0f`, run
  `20261128-090941-components-v3`): the full pricing-card spec passes 53/53,
  including `visual.card` (2.50 %) and `editor.opens`. `$N` references hit
  the variant they name, the copies are laid out in the `Actions` row
  (Penpot's render and the editor agree), and the variant set moves with
  `edit` `reparent`.
- Moving the variant set out leaves `Actions` empty for a moment; Penpot then
  keeps the hugging row at its last size as fixed (97 px, the set's height).
  The MCP says so ("`Actions` is now empty … to hug again: edit set {
  layoutItemVSizing: 'auto' }"); the fixture's `set` op does that. Without it
  the row stays 97 px tall and overflows the card.
- Same component results at MCP `64d4c02`, where only `visual.card` failed.
- Earlier run (2026-11-28, MCP `9b368f2`) failed: `$1` resolved to the first
  variant, copies placed into a flex board were not laid out, and a variant
  set could not be moved.
- `write_markup` import makes a copy of a `data-component` only when that
  component exists; in this journey the `components` calls create them.
- `get-file` lists deleted components with `deleted: true`; the audit skips
  them.
- A main component placed inside the card would pass `defined` but fail
  `instance` for that layer: the audit requires a copy (`mainInstance` unset).
- The copies' children keep the mains' names (`Choose plan label`), so those
  names are no longer unique on the page after this journey: address them
  with a selector (`path`, `within`), not `${shape:…}`.
- Proof run 2026-12-16, `70a7281` (evidence
  `tmp/verify/designer-report/70a7281/final`, run
  `20261216-000600-undo-slice`; editor-side sync `editor-sync-probe.mjs
<teamId> <fileId> <pageId> <mainTextId> <copyTextId> <text> <out.png>`
  registers a write plugin, sets the main text through the plugin API and
  reads the copy): `override` with `fontFamily` (team font uploaded through
  `upload_media`), `fontSize`, `fontWeight`, `lineHeight`, `letterSpacing`
  stores `touched: [content-group, text-content-attribute]`; a later main
  text change (MCP `edit set text`, and Penpot's own editor sync) reaches the
  copy and keeps its style (PASS). `textAlign` is refused with a pointer to
  write_markup; `textDecoration`, `textTransform`, `typography` are refused
  with "did you mean text, x?" (MEDIUM); `color` on a text recolours
  nothing (warned). Undo of `components create` after a copy was
  instantiated removes the component and leaves the copy pointing at it
  (Penpot `debug.validate()`: `component-not-found`, HIGH); after a later
  rename of the main, or a child edit of a `data-main` import, main and
  component are both kept (PASS).

## Copy widths, variant-set duplicate, sync of longer copy texts (ppv probe)

Entry points: `write_markup` import with `data-component` + `style="width:260px"`;
`get_html({shapeId, editable:true})` → change the copy's `width:` → `write_markup`
patch; `edit` `resize`; `components` `override {props:{width}}`; `edit`
`duplicate` on a variant set container; a main edited with `edit set` while
copies carry longer text overrides. Driven with `ppv mcp` one call at a time
(run `20261214-195406-comp` in `tmp/verify/designer-report/2ef4bd4/C/`):
import a `data-variants="PTP Button"` set (Kind × Size) plus five copies in a
column, then each call above; `$P snapshot` after each, `$P render`,
`$P editor`. Editor oracle for the two cases:
`PENPOT_CONFORMANCE=1 … npx vitest run src/components/conformance/components.conformance.test.ts -t "overridden with a longer text|variants"`
from `packages/penpot-edit` with a throwaway project (`create-project`).

Gotchas:

- `ppv render` and `edit` default to the run's page: rename a copy on
  another page and `move-to-page` it to Page 1 to render it.
- A hugging copy fixed at 260 by import, patch (`data-sizing="auto auto"`
  kept, only `width:` changed) and `edit resize` (warned "sizing switched to
  fix") stores `layoutItemHSizing: fix`, width 260. `components override
{props:{width:260}}` writes only `touched: geometry-group` and the layout
  re-hugs it (no warning) at `2ef4bd4`.
- `edit set {width}` is refused with a pointer to `resize`.
- `edit duplicate` on a set makes a new container and one new component per
  variant (same name, properties; mains `variantId` = new set). Both sets are
  then named alike: by-name `instantiate` / `rename-variant-set` are
  ambiguous and `rename-variant-set` does not take the set id the duplicate
  warning prints; a variant's component id (from `list_assets`) works.
- Sync of a main padding / label font change keeps an overridden auto-width
  copy label at its own measured width (253 px at 16 px) and the copy re-hugs
  (301). Penpot 2.19.5's editor shrinks it instead (known diff `<2.20`).
- Last proof run (2026-12-14, `2ef4bd4`): import/patch/resize 260 pass,
  override width fail (silent), duplicate pass (+ conformance), sync pass
  (+ conformance), `EDITOR PASS`.
- Proof run (2026-12-15, `c1c8e65`, run `20261215-153323-comp` in
  `tmp/verify/designer-report/c1c8e65/C/`; markup in `…/C/fx/button-set.html`,
  `fx/import2.html`; `node …/C/dump.cjs <snapshot> '<name regex>'` prints
  each copy's width, sizing, touched and label): 260 by inline style,
  `<style>` class, patch, `components override` (now warned "sizing
  switched to fix"), `edit resize`, absolute and in a stretch column all
  store `fix` 260; they keep it through a main padding/font sync and the
  editor leaves them alone on open (`revn` unchanged). A Tailwind class
  (`w-[260px]`) is ignored with no warning (no stylesheet: documented).
  `switch-variant` on a 260 copy keeps 260 but warns `width … not kept`.
- Duplicate: `rename-variant-set` / `instantiate` / `data-component` take
  the set id the warning prints; by name, two same-named sets are refused
  with the 12 variant-component ids, not grouped by set. The duplicate lands
  at the original's width + 50 (as the editor), over any board there, and
  the answer gives no position. `add-variant`, `switch-variant` into the
  duplicate, a main edit syncing only the duplicate's copies, `undo` (removes
  its components) and `dryRun` (`revn`, journal unchanged) pass.
- Conformance at `c1c8e65` on ppv (throwaway `create-project`, deleted):
  `-t "variants|longer text"` 5 passed.
- Proof run (2026-12-15, `8ca3e6f`, runs `20261215-164125-comp` and
  `20261215-164312-sync` in `tmp/verify/designer-report/8ca3e6f/C/`; markup
  `…/C/fx/set.html`, `fx/copies.html`, `fx/sync-copies.html`; copies with
  `node …/C/dump.cjs <snapshot> '<name regex>'`): 260 by inline style,
  `<style>` class, patch (width only), `edit resize`, `components override`
  (warned), a new copy inside a patch and `data-component=<set id>` all store
  `fix` 260; a `w-[260px]` class is now warned (no `<style>` rule selects
  it); the unchanged round trip writes nothing; `EDITOR PASS`, `revn`
  unchanged on open. `min-width:260px` on a hugging copy stores
  `layoutItemMinW 260` but lays it out at its content width (145) with no
  warning: Penpot 2.19.5 ignores min/max on hug boards, Penpot develop
  (`033a5859db`, 2026-12-10) clamps them.
- Switch-variant parity with the editor (twin copies, the editor's
  `variants_switch` through `npx tsx …/C/editor-emit.mts <runDir> svg
'<event js>'`): between variants of different width both end `fix` at the
  new variant's width (134); between same-width variants the editor drops
  the 260 (103) and ours keeps it, the documented deviation
  (`docs/penpot-deviations.md` "Keep-touched: size").
- Sync with copies overridden by the editor (the official MCP's path):
  `npx tsx …/C/editor-override.mts <runDir> svg|wasm '<text>' <copy names>`
  sets the label as the plugin API's `text.characters` does
  (`update-shapes` + `change-text`; `INSTANTIATE=<componentId>,x,y` makes
  an editor copy first). SVG editor: label 283 px, `touched` content only;
  wasm editor: geometry touched too. A main fill, padding and label
  font-size change through `edit set` keeps each label at its own measured
  width (re-measured at 18 px: 364) and the copy re-hugs; render shows the
  whole text; `revn` unchanged when the editor opens. Each sync also
  rewrites the overridden label's `content` of copies whose main only moved
  (dropping the editor's leaf `lineHeight`/`textAlign`; no visual change).
- Duplicate: works, warns where it landed and how to rename; by-name
  `instantiate` refuses listing each set id; `data-component` by an
  ambiguous name makes plain layers, warned with the ids. `edit duplicate`
  with `name` on a variant set is refused `internal: the plan would break
the layer tree … variant main …: it and its component must carry the
set's name` (the container is renamed, its mains are not). Undo of a
  duplicate used by later writes is refused (50 precondition lines);
  undone right away it removes the set and its components.
- Proof run (2026-12-15, `9044ad3`, runs `20261215-201057-comp` and
  `20261215-201502-sync` in `tmp/verify/designer-report/9044ad3/C/`; markup
  `…/C/fx/set.html`, `copies.html`, `extra.html`, `basis.html`,
  `copystyle.html`, `sync-copies.html`; `…/C/id.sh <snapshot> <name>` prints
  ids, `…/C/lab.cjs <snapshot> <names>` the copies' label content, `…/C/m.sh
<run> <tool> '<json>'` one MCP call with its answer): 260 by inline style,
  `<style>` class, patch (width only), a new copy in a patch, `edit resize`
  (warned), `components override` (warned), a top-level copy and a copy in a
  row all store `fix` 260; `w-[260px]` and `min-width` are warned; `edit set
{width}` is refused with a pointer to `resize`. `flex:0 0 260px` /
  `flex-basis:260px` on a copy stays hugging with no warning (a plain board
  honours it), and `padding` on a copy root is dropped silently: the root's
  override call passes `warnRest: false` (`packages/markup/src/instances.ts`
  `authored` reads only `width`; `layerAttrs(…, false)` for the root).
- Duplicate with `name` renames the container, its mains and components
  (`{name} {index}` with `count`); `instantiate` / `add-variant` /
  `add-variant-property` / `switch-variant` into the duplicate /
  `rename-variant-set` (by name and by set id) / a duplicate main edit
  syncing only its own copies all pass; an unnamed duplicate makes by-name
  `instantiate` refuse (both set ids) and `data-component` warn ("created
  as plain layers"); undo right away removes the set and its components;
  `EDITOR PASS`, `revn` unchanged on open.
- Sync: copies overridden by our MCP, by the SVG editor and by the wasm
  editor (`editor-override.mts … wasm`, geometry touched on copy and label)
  keep each label's measured width through an icon recolour (patch of the
  main), padding + font-size, label colour and padding + fill changes; the
  copies re-hug and the render shows the whole text. A main `reorder` syncs
  nothing; label `content` of overridden copies is left byte-identical by a
  padding/fill sync. Conformance on ppv (throwaway `create-project`,
  deleted): `-t "variants|longer text"` 6 passed.
- Proof run (2026-12-15, `284a4b8`, runs `20261215-212100-comp` and
  `20261215-212818-consumer` in `tmp/verify/designer-report/284a4b8/C/`;
  markup `…/C/fx/set.html` (Kind × Size, nested icon), `copies.html`,
  `sync.html`, `edge.html`, `consumer.html`; `node …/C/mk.cjs <html> <out.json>
[import|patch]` wraps markup as args, `…/C/m.sh <run> <tool> '<json>|file'`
  one call with its answer, `node …/C/dump.cjs <snapshot> '<regex>'` each
  copy's width / sizing / touched / label). 260 by inline style, `<style>`
  class, `16.25rem`, `box-sizing:border-box`, `flex:0 0 260px`,
  `flex-basis:260px`, top-level absolute, patch (width only), a new copy in a
  patch, `edit resize` (warned), `components override {width:260}` (warned)
  all store `fix` 260; `w-[260px]` and `min-width` warned; a 260 copy with a
  too-long label warned (sticks out). `components override {width:"260px"}`
  is refused with ~85 `expected a number, got null` lines and no hint that
  the value must be a number (`"260"` works; `edit resize` names it).
- Editor-made overrides without a helper file: `npx tsx …/C/ed.mts <runDir>
'<js>'` opens the workspace (dev build exposes `app.*`, `cljs.core`) and
  evaluates, e.g. the plugin `characters` path
  `app.main.store.emit_BANG_(app.main.data.workspace.shapes.update_shapes(cljs.core.vector(cljs.core.uuid(id)), s=>cljs.core.update(s, cljs.core.keyword("content"), c=>app.common.types.text.change_text(c, "…"))))`
  or `…libraries.instantiate_component(fileUuid, compUuid, app.common.geom.point.point(x,y))`.
  Sync (main fill, padding + label font-size, patch of padding + label
  colour) and cross-file `library sync-consumers` keep editor- and
  MCP-overridden labels at their measured width; copies re-hug; renders show
  the whole text; `revn` unchanged on editor open. Right after many API
  writes the editor canvas can show stale board thumbnails for ~15 s+
  (Penpot's own render is the proof).
- Duplicate (unnamed and `name`), by-name `instantiate` refused listing both
  set ids, `rename-variant-set` by set id, `add-variant`,
  `add-variant-property`, `instantiate`, `swap` into the duplicate, a
  duplicate main edit syncing only its copies, markup copies of the named
  duplicate, `dryRun` (journal unchanged) and undo right away all pass.
- Proof run (2026-12-15, `ff30c4f`, runs `20261215-220215-comp-width`,
  `20261215-220419-comp-sync` (published as a library) and
  `20261215-220921-consumer` in `tmp/verify/designer-report/ff30c4f/C/`;
  markup `…/C/probes/comp-seed.html`, `comp-copies.html`,
  `sync-copies.html`; `python3 …/C/probes/shapes.py <snapshot> <names…>`
  prints width / sizing / touched, `python3 …/C/probes/fit.py <snapshot>`
  checks every copy's text fits its root, `python3 …/C/probes/comps.py
<snapshot>` lists components / sets). 260 stored `fix` by inline style,
  `<style>` class, a variant copy, top-level absolute, patch (`width:` only,
  `data-sizing="auto auto"` left), `edit resize` (warned), `components
override {width: 260 | "260px" | "260"}` (warned); `"16.25rem"`, `"50%"`,
  `"fill"` refused with `expected a number of px (e.g. 260)`; `min-width`
  and `w-[260px]` warned with the fix. Render and editor (`revn` unchanged)
  keep every 260.
- Editor-made copies through the Plugin API without UI clicks:
  `node …/C/probes/editor-eval.mjs <fileId> <pageId> <js file> [png]` opens
  the workspace and evaluates; the JS takes
  `app.plugins.api.create_context(app.plugins.register.mcp_plugin_id)` as
  `penpot` (the official MCP's own API: `comp.instance()`,
  `text.characters = …`, `penpot.library.connected.find(l => l.name === …)`
  — `connected[0]` is the file itself). Main padding + fill, font size, and a
  patch of padding + font size + main text re-hug every MCP- and
  editor-overridden copy (fit.py 0 bad), same file and `sync-consumers`; the
  render shows whole texts; editor open leaves `revn` and widths alone.
- Duplicate with `name` and without; by-name `instantiate` after an unnamed
  duplicate refused listing both set ids; `instantiate` + `switch-variant` +
  `override` text, `add-variant`, `add-variant-property`,
  `rename-variant-set` by set id, a markup copy of the renamed set, import of
  a new variant into it (`target` = set id): pass. The editor's Plugin API
  lists the duplicate as a variant set with its properties and instantiates
  it; `revn` stays put with the editor open. Undo of an unnamed duplicate
  removes the set and its 4 components.
- Proof run (2026-12-16, `df29ad4`, runs `20261215-230341-comp` and
  `20261215-230929-consumer` in `tmp/verify/designer-report/df29ad4/C/`;
  markup `…/C/fx/set.html` (Kind × Size, nested icon, tokens),
  `fx/copies.html`, `fx/rowset.html`; `python3 …/C/cp.py <snapshot>` prints
  each `c-*`/`d-*`/`e-*` copy's width, sizing, touched and label,
  `python3 …/C/fit.py <snapshot>` lists texts sticking out of their copy,
  `python3 …/C/dump.py <snapshot> '<root regex>'` a top-level tree,
  `node …/C/mkpatch.cjs <read.md> <out.json> real 'old=>new'` a patch from a
  read, `node …/C/probes/editor-eval.mjs <fileId> <pageId>
…/C/probes/js-ed-copies.js` makes editor copies with long text through the
  plugin API (variants: `comp.variants.variantComponents()`). Variants of
  an imported set hug at their own size (S 73×24, M 104×36 in a column set;
  a row set's S chip 36×18 next to an L 71×41; `width`, class
  `align-self:stretch`, inline `align-self:stretch`, `width:100%` stay fix /
  fill). 260 stored `fix` by inline style, `<style>` class, `16.25rem`,
  `width: 260px ;`, `flex:0 0 260px`, absolute top level, patch (width only,
  `data-sizing="auto auto"` left), `edit resize` (warned), `components
override {width: 260 | "260px" | "260"}` (warned); `w-[260px]` and
  `min-width` warned with the fix; `"16.25rem"` refused (`expected a number
of px`); `instantiate {width}` refused (unknown field); `edit resize
{width:"260px"}` refused (must be a number). Sync (`edit set` padding + font
  size, patch of the main's padding, `sync-consumers` to a linked file) keeps
  every 260 and re-hugs MCP-, markup- and editor-overridden long labels
  (`fit.py` 0 bad); renders show whole texts. Duplicate (`name`, unnamed,
  selector + `count`) then `instantiate`, `add-variant-property`,
  `add-variant`, `swap` into it, `set-variant-property`,
  `rename-variant-set` by set id, markup copies, import into it (`target`),
  a main edit syncing only its copies: pass; by-name ambiguity refused /
  warned with both set ids; `dryRun` leaves the journal alone; undo right
  away removes it. Conformance on ppv (throwaway project, deleted): `-t
"variants|longer text|own size"` 6 passed. `EDITOR PASS`, `revn` and
  widths unchanged on open.
- Proof run 2026-12-16, `6149260` (evidence
  `tmp/verify/designer-report/6149260/final2`, runs `*-s1-comp-undo`,
  `*-s1b-comp-undo`, `*-s4-override`, `*-s5-regress`, `*-s7-lib`; scenarios
  `probes/s1-components.mjs`, `s1b.mjs`, `s4-override.mjs`, `s4b-pointers.mjs`,
  `s4c.mjs`, `s5-regress.mjs`, `s7-lib.mjs`; editor check `probes/ev.mjs <run>`
  runs Penpot's `debug.validate()` per page, `ev-consumer.mjs` for a second
  file). PASS: undo of an import with `data-main` (or `components create`)
  after copies on the same page, on another page and via markup
  `data-component` keeps component + main ("3 copies still use it … kept,
  with its main"), revn unchanged, `debug.validate()` 0 errors; with no
  copies, or copies deleted / undone first, the undo removes it fully.
  `override` fontFamily / fontSize / fontWeight / lineHeight / letterSpacing
  stored on the copy's text (touched `text-content-attribute`), main text
  change still reaches it; textDecoration / textTransform / textAlign
  refused → write_markup (followed: patch on the copy works), typography →
  library apply-typography (works on the copy). FAIL (medium): a library
  component whose copy lives in another (linked) file is purged by undo of
  its creation; the consumer's `debug.validate()` reports
  `component-not-found` + `ref-shape-not-found`.
- Proof run 2026-12-16, `c95ec9d` (evidence
  `tmp/verify/designer-report/c95ec9d/final3`, runs `*-s2-comp`,
  `*-s2b-comp`; scenarios `probes/s2-comp.mjs` (shared library L, consumer
  C made with `pages create-file` + `library link` + `instantiate
libraryFileId`, unshared U, all in the run's project), `s2b-comp.mjs`,
  `s6-steer.mjs`; editor `probes/ev-file.mjs <run> <fileId> <label>`).
  PASS: in a shared library, undo of `components create` (no consumer, and
  with a linked consumer's copy) and of an import with `data-main` keeps
  component + main ("this file is a shared library: files linking it may
  use the component, so it is kept with its main (delete it with edit
  delete…)"); consumer revn unchanged, `debug.validate()` 0 errors in L and
  C. Unshared: no copies → undo removes the component and the main flags
  (board back to plain), a `data-main` import is removed whole; copy on the
  same page, on another page (instantiate or markup `data-component`) →
  kept with its main ("1 copy still uses it"); copy deleted first →
  removed fully. Undo of `instantiate` after renaming the copy keeps it
  whole. The steer "delete it with edit delete" is refused once ("Pass
  force: true") then soft-deletes (`deleted: true`, validate clean).

## Annotations, duplicates and library copies taking the file's tokens (ppv probe)

Entry points: `components annotate {component, variant?, annotation|null}`,
`components duplicate {component, variant?, name?}`, and the four ways a
library copy lands (`instantiate`, `swap`, `switch-variant`,
`write_markup` import `data-component`). Driven with `ppv mcp` (runs
`20261216-112543-p1` and `20261216-111259-tsapp` in
`tmp/verify/juan-token-management-fix/150ed71/`); stored file read with
`node <evidence>/line.cjs` / `objdiff.cjs`, annotations with a one-line
`node -e` over `snapshot-*.json` `data.components`.

Gotchas:

- Annotate: set / edit / remove (`null`) / unchanged (nothing to write);
  > 300 chars stored whole and warned; `list_assets {kind:"components"}`
  > shows it; a set name without variant annotates the default variant
  > (warned).
- Duplicate: a plain component becomes a new component with the same name
  and annotation, its main next to the original (re-laid out inside a flex
  parent); a variant becomes a new variant `Tone=Value 3` (Penpot's assets
  panel offers no duplicate for variants). `name` is dropped silently for a
  variant (low).
- Copies of a library component in a consumer take the consumer's token
  values (own tokens, or its tokens source in Dark), nested copies and
  texts too; tokens the file lacks keep the main's value and are warned with
  the layer. Only the new layers change (`objdiff`). Proof run 2026-12-16,
  `150ed71`: PASS.

Independent verifier run (2026-12-17, `0928159`, evidence `tmp/verify/juan-token-management-fix/0928159/`, runs
`20261217-110943-p1`, `20261217-111623-p1b` (fixtures `fx/p1-seed.json`,
`fx/p1b-seed.json`, `fx/p1b-steps.json`) and `20261217-105916-app`):

- PASS: annotate set / edit / remove (`null`) / unchanged, unicode kept,
  `list_assets` shows it, a variant annotated, unknown component refused.
- PASS: duplicate makes a new component (same name and annotation, main
  50 px right); a variant becomes `Tone=Value 3` with the name-ignored
  warning.
- PASS: update-main pushes fills, radius and text to the main, clears the
  copy's touched, the other copy follows; a copy renamed by `data-name`
  renames the main and the component too (Penpot's
  `generate-sync-shape-inverse` does, `rename?` on `:name-group`), so
  a later `${shape:<name>}` is ambiguous. A library copy is refused with
  where to edit; a non-copy is refused. `EDITOR PASS`.
- PASS: library copies in a Dark consumer (instantiate, swap to Card B,
  switch-variant Chip Info → Warn, write_markup `data-component` with a
  nested copy) take the consumer's values, texts and nested copies too;
  `objdiff` lists only the new layers; a token the file lacks keeps the
  main's value, warned. Renders `render-markup-row.png`.
- No editor-oracle conformance case pins update-main, duplicate or the copy
  token values of swap / switch-variant (only the tokens-source suite's
  instantiate).

Independent verifier run (2026-12-17, `1331faa`, runs `20261217-124926-p1`
(seed `fx/p1-seed.json`), `20261217-123854-app`, `20261217-124800-plain`, in
`tmp/verify/juan-token-management-fix/1331faa/`):

- PASS: annotate set / edit / unchanged / `null` / `""` (removed, warned),
  unicode kept, `list_assets` shows it; a set name without `variant` takes the
  default variant (warned). Duplicate: new component and main at +width+50
  (Penpot's delta), annotation copied; a variant becomes `Tone=Value N` with
  the name ignored (warned); a name shared by two components is refused with
  both ids.
- PASS: update-main (dryRun revn unchanged; fills, radius, name pushed; the
  component renamed after a `data-name` copy, as Penpot; other copy follows;
  undo restores everything but `modifiedAt`); library copy and non-copy
  refused. A copy missing a child (deleted by a second actor through the API):
  warned "not pushed", but the write re-creates the child in the copy and the
  diff says `0 created` (low).
- Low: duplicating a variant drops its annotation; Penpot's `add-new-variant`
  goes through `generate-duplicate-component`, which copies it.
- PASS: copies in a Dark consumer of a Light library (instantiate, swap Badge →
  Card B on page Second, switch-variant Chip, `data-component` Card + Chip)
  and in an own-Dark-theme file; `align-self:stretch` library copies inside
  `data-variants` fill (bug 2 not reproduced at this head either).

Independent verifier run (2026-12-17, `ae3adb2`, run `20261217-173539-p1`
(seed `fx/p1-seed.json`) in `tmp/verify/juan-token-management-fix/ae3adb2/`):

- PASS: annotate (unicode) on a component and a variant, `list_assets
{kind:"components"}` shows both; duplicating the annotated variant gives
  `Tone=Value 3` with the annotation (fixed at this head), duplicate of
  `Btn` a new main with the annotation.
- PASS: update-main dryRun / real: fill pushed, the other copy follows, the
  answer says the component is renamed to the copy's name (fixed at this
  head; Penpot renames on a touched `name-group`). A copy whose child a
  second actor deleted (`corrupt.mts` del-obj): warned "not pushed", the
  diff now says `1 created` for the child the sync puts back (fixed).
- Low: undoing that update-main does not bring back the childless copy: it
  deletes the re-created child and creates another one (new id).
- `annotate` with `libraryFileId` of a linked library answers `component
"Card" not found … pass fileId for another` (the field is in the op's
  schema).
- Editor-oracle conformance cases (instantiate / swap copy tokens,
  update-main, duplicate, annotate, align / distribute / fixedScroll) pass on
  2.19.5 and 2.20.0 with `--require-oracle`.

Independent verifier run (2026-12-20, `0801e51`, runs `20261220-092822-p1`
(seed `fx/p1-seed.json`), `20261220-092741-plain` (`fx/plain-seed.now.json`:
own Dark theme, Light library `20261220-092200-lib`) in
`tmp/verify/juan-token-management-fix/0801e51/`):

- PASS: annotate set (unicode, RTL) / edit / `null` / unchanged, a variant
  annotated, `list_assets {kind:"components"}` shows them; annotate / rename
  / delete with a linked library's `libraryFileId` now say where to edit it
  (fixed). Without `libraryFileId` they still answer `component "Card" not
found` although `instantiate {component:"Card"}` finds the same library
  component in that file (low).
- PASS: duplicate of a variant → `Tone=Value 3` with its annotation, name
  ignored (warned); of `Btn` → a new main with the annotation.
- PASS: update-main same file (rename said, other copy follows); a copy
  whose child a second actor deleted (`corrupt.mts` del-obj), override,
  update-main (1 created), undo → `objdiff` with the state before is empty,
  components differ only in `modifiedAt` (fixed).
- update-main on a library's main (new): dryRun leaves both revns and both
  journals alone; mixed with another op refused; real: the library's main
  takes opacity / text, its token-bound padding stays the library's 8 (the
  consumer's 12 not pushed), the library's own nested copy (Card / Card
  badge) syncs, then this file clears the copy's overrides and syncs the
  other copy; undo this file's then the library's write → both `objdiff`
  empty. A linked file shows "Hay actualizaciones en bibliotecas
  compartidas" in the editor (`20261220-092231-app/editor-notice.png`);
  `EDITOR PASS` on the library and the consumer.
- Medium: a fill set with `override {props:{fills}}` on a token-bound copy
  layer keeps `appliedTokens.fill` (Penpot, and `edit set`, unapply it), so
  update-main re-resolves it with the library's token: the orange override
  reaches neither the library nor the copy (both back to the token colour).
- Medium: update-main has no precondition on the copy values it pushes: a
  second session's `override {opacity}` between the agent's read and its
  update-main is pushed to the main without refusal (same file:
  `concurrent-4.log`; library: `concurrent-2.log`); when the second session
  changed what this file's write clears (`concurrent-5.log`), the library is
  written first and only this file's write is refused ("the library WAS
  written").
- PASS: copies (instantiate ×3, swap, switch-variant, `data-component` ×4)
  take the file's values, nested and text layers too; each copy has its own
  "N layer(s) of copy "<name>" <id>" warning (fixed); `color.libonly`
  missing in the file keeps `#ff00ff`, warned with the layer; `objdiff`
  lists only the new or swapped layers. `align-self:stretch` library copies
  in `data-variants` fill (bug 2 not reproduced).
- 2.20.0 (penpot-latest, `pnpm penpot:docker exec -- node
tmp/verify/juan-token-management-fix/0801e51/latest-walk3.mjs <outDir>`):
  update-main on a library copy sets the library main's opacity 0.5; undo
  this file's then the library's write restores it.

Independent verifier run (2026-12-20, `1c1349e`, runs `20261220-122805-lib`
(`fx/lib-tokens.json` + `fx/lib-components.json` + a `Swatch` main on
`color.libonly`), `20261220-122818-plain` (`fx/plain-seed.now.json`, own Dark),
`20261220-123137-p1` (`fx/p1-seed.json`) in
`tmp/verify/juan-token-management-fix/1c1349e/`):

- PASS (fixed): `override {props:{fills}}` on a token-bound copy board
  unapplies `appliedTokens.fill` (warned "token on fill unapplied"); update-main
  then puts `#ff8800` (no token) on the library's main, its nested copy in
  Card's main and the consumer's other copy; undo this file's then the
  library's write → both `objdiff` empty.
- PASS (fixed): update-main guards the copy layers it reads. Two sessions
  (`node concurrent.mjs conc '<steps>'`): a second override after the read
  (opacity; a second fills change that leaves `touched` as it was; a text
  change in a child) refuses it, same file (`concurrent-1.log`,
  `concurrent-2.log`) and library (`concurrent-3.log`: "nothing written
  (neither file)", library revn unchanged); an unrelated change by the other
  session does not (`concurrent-4.log`).
- PASS (fixed): annotate / rename / delete of a linked library's component by
  name or id without `libraryFileId` say where to edit it; the mixed-op
  refusal names the component and the copy, no internal function.
- Medium (new): `override {layer:"<text>", props:{fills:[…]}}` on a copy's
  text writes only the shape-level `fills` (the text content keeps its
  colour, so nothing visible changes) and now also unapplies the text's fill
  token; `edit set {fills}` on a text writes the content. A later update-main
  pushes the consumer's resolved colour (`#000033`) into the Light library's
  main label. Probe: run `20261220-122818-plain`, steps in the verdict.
- Low: a `data-component` copy's warning names the component ("Badge"), not
  the layer name given with `data-name` ("DC b1"); the id is right.
- 2.20.0 (`latest-walk4.mjs`, through `pnpm penpot:docker exec` with the
  penpot-latest env): fill override → update-main puts `#ff8800` on the
  library main; a second session's opacity override after the read refuses
  update-main, both revns unchanged.

Independent verifier run (2026-12-20, `e7c369b`, runs `20261220-140300-lib`,
`20261220-140337-plain` (own Dark, Light library), `20261220-141324-p1` in
`tmp/verify/juan-token-management-fix/e7c369b/`; drive with `. env.sh` then
`m <run> <tool> '<json>'`):

- PASS (fixed): `override {id:<DC b2>, layer:"Badge label", props:{fills}}`
  writes the text's content runs and positionData (`#123123`), unapplies the
  fill token, touched `content-group, text-content-attribute, fill-group`
  (Penpot `get-token-groups`); `get_html` shows it. update-main (dryRun, then
  real) puts `#123123` (no token) on the library main label and its nested
  copy in Card's main; the main root keeps the library's `#111111` / pad 8
  (contrast warning "#123123 on #111111"). Undo this file's then the
  library's → both `objdiff` empty (components differ only in `modifiedAt`).
  A multi-run text copy (`Multi`: "A red word" with a red run): override fills
  recolours every run, same-file update-main pushes it, exact undo.
  `text` + `fills` in one override: new text in the new colour.
- PASS (fixed): data-component warnings name each copy by its data-name
  ("DC card", "DC b1", "DC b2"; `&quot;`, emoji and RTL in data-name kept).
- PASS: instantiate / swap / switch-variant / data-component copies take the
  file's Dark values (#000033 / #ffff00 / pad 12 / 20 px), nested Card badge
  too; `Swatch` keeps `#ff00ff` for `color.libonly`, warned; `objdiff` shows
  only new / swapped layers.
- PASS: annotate (unicode + RTL + emoji, again = nothing to write, null
  removes the key, a variant by `component` + `variant`), duplicate (main →
  new component; variant → `Tone=Value 3` with its annotation, `name`
  ignored, warned); library component annotate / rename / delete say where to
  edit it. A second session's override (opacity; a copy text's fills) after
  the read refuses update-main, same file and library ("nothing written
  (neither file)", both revns unchanged; `concurrent-3.log`, `-4.log`).
- Gotcha: `component:"Tag/Tone=Info"` or `"Tone=Warn"` does not name a variant
  in this file; use `component:"Tag", variant:"Tone=Info"` or its id.
- 2.20.0 (`latest-walk4.mjs`, `pnpm penpot:docker exec` with the
  penpot-latest env): text fills override on a copy's title → content
  `#123123`; update-main → library main title `#123123`, colour token
  unapplied, main root keeps `#ffffff` and `color.bg`; undo both.
