# Components and variants (`penpot-edit/src/components`)

Pure planners `(file, input) → WritePlan` that write components, copies,
overrides and variants exactly as the Penpot editor does. Nothing is sent:
pass the plan to `executeWrite`. Every plan is `atomic` (half a component
operation is a broken component) and carries its inverse, preconditions and
diff.

Penpot is the spec, never a dependency: the semantics were re-implemented
from `common/src/app/common/logic/libraries.cljc`, `logic/variants.cljc`,
`logic/variant_properties.cljc`, `types/component.cljc`, `types/container.cljc`,
`types/file.cljc`, `types/variant.cljc`, `files/variant.cljc` and the editor
events in `frontend/src/app/main/data/workspace/{libraries,variants}.cljs`,
then fixed against the editor itself (see [Oracle](#oracle)).

## API

```ts
// lifecycle (create.ts)
planCreateComponent(file, { pageId, shapeIds, name?, componentId?, boardId? })  → plan & { componentId, mainId }
planRenameComponent(file, componentId, 'Path / Name')        // variant → renames the whole set
layerRename(file, pageId, layerId, name)                      // a layer rename as end-rename-shape: names + mod-component (edit / markup use it)
planDeleteComponent(file, componentId)                       // soft delete, like the editor
planRestoreComponent(file, componentId, { pageId? })

// copies (instantiate.ts, overrides.ts, swap.ts)
planInstantiate(file, libraryFile | null, componentId, { pageId, parentId?, x?, y?, index?, above?, below?, id? }) → plan & { copyId }  // no parentId: the above/below sibling's
planOverride(file, copyShapeId, attrs, { catalog? }) // attrs: any shape attr + text / x / y / width / height / color (+ colorToken) / stroke + edit set's text style (fontFamily… via ops/props.ts; catalog = team fonts)
planResetOverrides(file, libraries, copyHeadId)
planDetach(file, libraries, copyHeadId)
planUpdateMain(file, copyHeadId) → plan & { componentId, mainId }  // copy → main, same file (sync.ts)
planUpdateLibraryMain(consumer, library, copyHeadId) → { library, consumer, unswapped }  // copy → a library's main: two plans
planReplaceWithCopy(file, libraries, { pageId, ids, componentId, libraryFileId?, keepSize?, skip? }) // drawn layers → copies in place
planSwap(file, libraries, copyHeadId, newComponentId, { libraryFileId?, keepTouched?, recolored? }) // keepTouched: switch rules; recolored: the caller recolours the new copy (paint not carried)

// variants (variants.ts)
planCombineAsVariants(file, { pageId, mainIds, name?, properties? }) → plan & { variantId, properties, summary }
planCreateVariantSet(file, { pageId, mainId, duplicate? })          → plan & { variantId, variants, summary }
planDefineVariantSet(file, { pageId, boardId, name?, variants: [{ mainId, properties }] }) → plan & { variantId, summary, variants }  // the board as the set, in place (markup data-variants); an existing set takes new variants
planAddVariant(file, componentId)                                   → plan & { componentId, variants, summary }
planAddVariantProperty(file, variantId, { name?, value? })
planRenameVariantProperty(file, variantId, pos, name)
planSetVariantPropertyValue(file, componentId, pos, value)
planRemoveVariantProperty(file, variantId, pos)
planRenameVariantSet(file, variantId, 'Path / Name')
planSwitchVariant(file, libraries, copyHeadId, { property: name | pos, value } | { values: [{ property, value }, …] }) → plan & { componentId }  // values: one switch to the variant with them all (else the nearest)
normalizePropertyText(s) / propertyIndex(props, name)              // Penpot's stored form; lookup by either spelling
formulaToProperties('Kind=Primary, Size=')                          // the one variant-formula parser (markup, refs): empty value = blank
describeVariantSet(file, variantId)                                 // 'Nav item: State=Active|Inactive, Layout=Row|Stacked'

// markup helpers (refs.ts)
resolveComponentRef(file, libraries, { component: 'Button', variant?: 'Type=Primary, State=Default', fileId? })
  → { componentId, fileId, component, variant?, warnings }
  // a name several sets share is refused with one entry per set (id, variant count, place)
mapOverrides(file, libraries, copyRootId, ['Label', 'Icon / Path']) → { ids, missing, ambiguous }

// plumbing
composePlans(file, [(f) => plan, …])          // chain planners into one atomic plan
loadLinkedLibraries(client, fileId)           // replicas for the `libraries` arguments
setFileShared(client, fileId) / linkLibrary(client, fileId, libraryId) / unlinkLibrary(…)

// library sync (library-sync.ts, libraries.ts)
planLibrarySync(file, libraries, { libraryIds?, assets?: ['components' | 'colors' | 'typographies'], propagateTokens?, catalog? })
  → plan & { librarySync: [{ libraryId, libraryName, copies, components, colors, typographies, detached, missing, deleted }] }
fileLibraries(client, fileId)            // [{ id, name, isShared, indirect, modifiedAt?, syncedAt? }]
libraryFileReferences(client, libraryId) // files linking it directly
markLibrarySynced(client, fileId, libraryId) // update-file-library-sync-status: the notice goes away
mapLimit(items, limit, fn)
```

`libraries` is an array (or map by id) of `ReplicaFile`s: the libraries the
file links (`loadLinkedLibraries`). The file itself is always included.
Planners throw `ComponentError` for what Penpot refuses (main inside a main,
shape inside a copy, nesting loops, detaching a nested copy, unknown variant
value…) and list in `warnings` what they could not reproduce.

`planUpdateMain` is Penpot's "Update main component"
(`generate-sync-shape-inverse`): every synced attribute and token binding of
the copy (geometry relative to the roots) goes into the main, layer by layer
through `shapeRef` (from 2.21 only what the copy overrides, plus where its
layers are: `withMainValues`); the copy's `touched` is reset and its `remoteSynced`
cleared (from a component root, as Penpot); a main layer inside a nested copy
takes the copy's touched groups (`copy-touched?`); a touched name renames the
component (cleaned; not for a variant). The main's other copies follow
through `executeWrite`'s component sync. Structure goes up as Penpot's
inverse `compare-children` (reset: swap slots never match): a layer only the
copy has (in practice a swapped nested copy; a copy's structure cannot be
edited otherwise) is cloned into the main (`add-shape-to-main`, the copy's
layers then point at the clones), a main layer the copy lacks is removed, a
reordered one is moved (its own values not pushed in that pass, as Penpot).
The copy must be a component root.
`planUpdateLibraryMain` is the same for a copy whose main is in a linked
library (Penpot `update-component`, local and non-local changes): one plan for
the library (the main; `withMainTokens` re-resolves its token-bound
attributes with the library's tokens, so a consumer on another theme pushes
only its real overrides) and one for the consumer (the copy's touched
cleared). The caller writes the library first, then the consumer with
`planLibrarySync({componentIds})` of that component (Penpot `sync-file` with
an `asset-id`).

A new copy takes the file's tokens: `planInstantiate`, `planSwap` and
`planSwitchVariant` (and markup `data-component`, which uses them) end with
`withCopyTokens` (`tokens/resync.ts`), which re-resolves every applied token
of the new subtree (its texts and nested copies too) against the file it
lands in, as the editor's `propagate-workspace-tokens {:root-ids}` right
after instantiating or swapping (`workspace/libraries.cljs`, 2.19.5 and
develop). A library main stores the values of the library's active theme;
its copy shows the file's. Only the new layers change, written with
`ignoreTouched` (no override). A token the file does not have keeps the
component's value and is warned.

## Attributes written

All confirmed against the editor (the conformance suite compares every
attribute of every shape and component record).

| Operation                                 | What lands in the file                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| create (one board, not a copy)            | board keeps its id; `componentId`, `componentFile` (= file id), `componentRoot: true` (absent inside another instance), `mainInstance: true`; descendants lose `componentRoot`; name normalised to `path / name` (`Icons/Star` → `Icons / Star`) with `ignoreTouched`; an artwork board (no layout, only vector layers / groups / boards, one drawn) gets `constraintsH/V: scale` on its layers left at left / top (deliberate: Penpot's svg import is a group, which scales); `add-component {id, name, path, mainInstanceId, mainInstancePage}`                                                                                                                                                                                                                                                         |
| create (several shapes, or one non-board) | new board inserted after the first selected shape, bounds of the selection, `fills: []`, `hideInViewer: true`, `showContent: true`, named after the single shape or `Component 1`; shapes moved in at index 0 (boards among them get `hideInViewer: true`), `constraintsH/V: scale`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| instantiate                               | main tree cloned in pre-order with new ids, moved by `(x, y) − main root position` (selrect, points, x/y, path content, text position data); every shape `shapeRef` → the shape it copies in the **near** main (nested copies point to the nested copy inside the main), no `touched` / `mainInstance` / `variantId` / `variantName`; root `componentId`, `componentFile` (library id), `componentRoot: true` (absent inside a component), main name; nested heads keep their `componentId`/`componentFile`; root drops the swap-keep attrs (`layoutItem*`, `interactions`) except `auto` sizing on layout boards; frame ids remapped, grid cells remapped; appended on top unless `index`                                                                                                                |
| override                                  | plain `set` ops, no `ignoreTouched`: the **backend** adds the sync group to `touched` (verified; our applier mirrors it): `fills` → `fill-group`, `name` → `name-group`, text `content` → `content-group` + `text-content-text` / `-attribute` / `-structure`, geometry → `geometry-group`, … (table: `SYNC_ATTRS` in `apply/touched.ts`). `text` keeps every leaf style (font ids…); stale `positionData` is cleared unless given                                                                                                                                                                                                                                                                                                                                                                        |
| reset                                     | every synced attr (`UPDATABLE_ATTRS`) set back to the repositioned main value with `ignoreTouched`; extra children removed, missing ones re-added (`shapeRef`, `remoteSynced` per below), reordered; `appliedTokens` copied; `set-touched null`; `remoteSynced` cleared when resetting a top copy, `true` on every shape when resetting a nested copy; a swapped nested copy also resets its parent copy (un-swap)                                                                                                                                                                                                                                                                                                                                                                                        |
| detach                                    | copy root and plain children lose `componentId`, `componentFile`, `componentRoot`, `mainInstance`, `remoteSynced`, `shapeRef`, `touched`; nested heads stay copies: `componentRoot: true` when the root was a top copy, swap slot removed (`touched: []`), otherwise `shapeRef` advanced one level (to where the referenced shape pointed) and `touched` = own ∪ ref's normal groups (written even when empty, `[]`)                                                                                                                                                                                                                                                                                                                                                                                      |
| swap                                      | old subtree deleted, new copy cloned **with the old root id** at the old `x/y`, same parent, index and grid cell; old `layoutItem*` restored (+ their touched groups); inside a component the root gets `touched: ['swap-slot-<id>']`, `<id>` = Penpot `find-swap-slot` (the near-main shape that slot belongs to)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| rename                                    | `mod-component {name, path}` (+ `annotation` and variant fields always carried: Penpot's mod-component drops what it does not carry), main root `name: 'path / name'`, copies whose `name-group` is untouched follow (also through nested chains)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| delete                                    | `del-component` first (the record stores the main shapes: `deleted: true`, `objects`), then `del-obj` of the main (children first, `ignoreTouched`); empty groups / variant containers go too; copies are left pointing at the deleted component                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| restore                                   | stored shapes re-added (appended on top of their old parent, `componentRoot: true`), then `restore-component {id, pageId}`; a variant whose set is gone comes back as a plain component (the plan declares `intents: [{kind: 'drop-component-fields'}]` so the data-loss check accepts the variant fields' removal)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| combine                                   | container board: bounds + 30 px margin, `r1–r4: 20`, `fills: []`, stroke `inner solid #bb97d8 2px`, `isVariantContainer: true`, named after the common path prefix (`Component` when none), appended to the common parent; mains moved in (reverse order), renamed to the set name, `variantId`, `variantName`, `constraintsH: left`, `constraintsV: top`, `fixedScroll: false`, boards `hideInViewer: true`; components `name`/`path` = `split(set name)`, `variantId`, `variantProperties` from the names (`Button / Primary` → `Property 1 = Primary`; blanks → `Value N`); `properties` renames the columns in order (as the editor's rename-property after combining); each layer of the common parent the set overlaps is warned                                                                    |
| create set (one component)                | same container but flex row (`gap 20`, `padding 30`, auto sizing, `hideInViewer`, `showContent`), `Property 1 = Value 1` (or path items), duplicate variant `Value 2`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| add variant                               | main tree duplicated (new ids, same `variantId`), new component with the same properties and the last one set to `Value N` (N = distinct values + 1), placed at index 0 of the container; container widened (+ width + 20)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| properties                                | add: `{name, ""}` to every variant (`Property N` by default, ` (n)` on clashes); rename: name at `pos`; value: one component + its main's `variantName`; remove: drop `pos` from every variant, then Penpot's `sanitize-properties-set` (later duplicates become `Secondary (1)`) and `variantName`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| replace (ours: Penpot has none)           | a drawn layer's subtree deleted, a copy cloned in its place as swap does; same id, except in a main (its copies must lose the old layer and get the new one); constraints, hidden / blocked, margins, alignment, `fill` sizing and interactions of the drawing kept; its texts paired with the copy's (`pairTexts`: layer name, else reading order, else size of letter and place)                                                                                                                                                                                                                                                                                                                                                                                                                        |
| switch                                    | swap to the nearest sibling (Penpot weighted distance) keeping overrides where both variants agree (Penpot `generate-keep-touched`): layers related by main name + parent path; an attr is copied only if touched (own or along the ref chain), allowed for the type, and the old and new mains have the same value (`content` / `selrect` / `points` excepted, with Penpot's text rules); the applied tokens of the copied attrs follow; a swapped nested copy is moved into the related layer's place (its slot re-pointed, the related layer deleted) or removed when there is none. The diff notes `kept overrides: …` on the copy; every override not kept is a warning, naming the copy by its layer path (`"path" in "Nav / Alerts / Icon"`). `planSwap({keepTouched})` does the same for any swap |

## Touched groups in short

`touched` is a set of sync groups (`fill-group`, `name-group`,
`content-group`, `text-content-text`, `geometry-group`, …) plus swaps
(below). The backend computes it for `set` / `assign` without
`ignoreTouched` (verified live); planners use `ignoreTouched` exactly where
Penpot does (instantiate, sync/reset, variant switch, swap bookkeeping) and
`set-touched` / `set-remote-synced` where Penpot does.

### Two override formats

Penpot 2.21 converts every file it reads (migration
`0045-convert-component-overrides`), once: overrides written the old way
afterwards stay as they are, its validation refuses them and its sync does
not see them. So `isPenpot221File` (the migration in the file's own
`migrations`; `PlanBuilder.v221`) decides what the planners and the applier
write, per file. Layers are read by what they hold, in either format.

|                               | 2.19 / 2.20                                              | 2.21                                                                                                                                                                                           |
| ----------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| swapped copy                  | `swap-slot-<id>`, `shapeRef` → its own component's main  | `swap-group`, `shapeRef` → the main's child it replaces, its position (`swap-position.ts`, `findContentRef`); its component's own again: no group                                              |
| constraints of a swapped copy | its own component's                                      | its position's, unless it overrides them (`takeConstraints`)                                                                                                                                   |
| swap in a main                | a slot too                                               | no group: only a nested copy inside a copy is swapped                                                                                                                                          |
| text override                 | `text-content-text` / `-attribute` / `-structure`        | `text-content-text` and one group per style (`text-content-size`, `-fills`, …), always with `content-group` (`apply/text-overrides.ts`)                                                        |
| flip                          | not synced                                               | `flip-group`; a flip in place overrides nothing else                                                                                                                                           |
| update-main                   | everything the copy shows                                | what the copy overrides; not ported: a size it overrides also fixes the main's fill / hug sizing there (`pushed-size-sizing`)                                                                  |
| a colour or typography sync   | an override of the copy                                  | no override                                                                                                                                                                                    |
| equally near variants         | a switch takes the last of the set                       | the first                                                                                                                                                                                      |
| reset a swap                  | resets the copy that holds it                            | the swapped copy alone takes its position's component back, same id                                                                                                                            |
| copy moved, resized or turned | every layer that changes against its root is an override | only the layer edited (`GeometryEdit.commit`); a sync puts the others where the main's would be, resized the same way (`sized.ts`), a nested copy turned as its plain parent (`frameInParent`) |
| scaled with its content       | the factor is not kept                                   | `contentScale` in each layer (geometry group): what the main changes later reaches the copy at its scale (`contentFactor`, `placement.ts`)                                                     |

The turn or flip of a layer, or of a whole copy, is an override in every
version (Penpot `check-delta`, on the copy root's own axes). A sync places what
the main says in the copy's orientation (`placement.ts`). Before 2.21 the
geometry group covers both; in 2.21 a layer may override only one: its own flip
goes on top of the main's geometry, and the main's flip mirrors in place a
geometry of its own.

A switch or keep-touched swap carries no flip override (2.21 does; warned there, not on 2.19 / 2.20).

## Component sync (main → copies)

The editor syncs copies itself, right after each edit it makes to a main;
**opening a file does not** (checked with the oracle: an edit written to the
backend leaves the copies stale, revn unchanged after opening). So
`executeWrite` runs `withComponentSync` (sync.ts) on every write
(`componentSync: false` opts out). Recorded from the editor's own
`update-file` bodies (`PenpotOracle.saves`) and reproduced:

- which mains a change touches: Penpot `components-changed` — `set`/`assign`
  of a synced attr (or `shapeRef`, `appliedTokens`, component links) on a
  shape inside a main, `add-obj` / `del-obj` / `mov-objects` under a main;
- for each such component, every copy head in the file (deepest first) that
  is a direct copy is synced: attrs whose sync group the copy has not touched
  take the main's value repositioned to the copy (`mod-obj`, `ignoreTouched`,
  `reg-objects` of group parents); text with `content-group` touched keeps
  what it overrode (Penpot `text-change-value`); tokens per untouched group;
  children added (`add-obj` at the main's index, `shapeRef` to the main
  child), removed, reordered (`mov-objects`); flex child attrs (a swapped
  child's from its slot's occupant in the near main, never from the main its
  own `shapeRef` names: Penpot `get-flex-child-main`);
- a shape that keeps a geometry override (moved, resized, a path reshaped)
  follows what the sync does to its parent, through its constraints, and a
  swapped child follows its parent to its slot occupant's place unless the
  user moved it (Penpot `follow-parent-modifiers` / `generate-follow-parent`).
  The sync resets an untouched parent to the main's place and size and the
  layout pass puts it back, children included: without this, every sync
  (any main edit, a theme switch) pushed kept shapes away by the gap between
  copy and main;
- a layer that takes nothing (its main did not change) stays where the copy's
  layout put it, at the size it gave it: what changes inside it is placed from
  there (`shifted`, `takePlace` in sync.ts), not from the copy's root;
- applied tokens follow the attr they bind (Penpot `generate-update-tokens`,
  `shape-attr->token-attrs`): a main's new, changed or removed binding
  reaches every copy whose group for that attr is untouched;
- copies nested in other mains are copies too: their change makes that main
  sync its own copies next (copies of copies), like the editor's cascade of
  commits;
- deleting a child of a main deletes its counterparts in every copy in the
  same write (Penpot `propagated-copy-deletions`, `ignoreTouched`);
- the inverse restores the copies, preconditions cover them, and the diff
  reports one `modified` entry per synced copy (`synced from "<component>"`
  - attrs); `plan.componentSync = { copies, components }`.

Deliberate differences: Penpot binds no token attr to `layout-gap` nor to
a text's `content`, so its copies keep a stale `rowGap` / `columnGap` /
`textCase` / `textDecoration` binding after the main's changes; ours follow
(`tokenAttrsOf` in sync.ts). The editor does not sync a pure **translation**
inside a main until the component's next sync (its commit is flagged
`translation?`); we sync it at once, which equals the editor's state after
that next sync. Like the editor's `touch-component`, every write that
changes a main also sends `mod-component` with a new `modifiedAt` for it
(`touchComponents`, first in the changes, not undone): the library-updated
notice of the files using the component compares that date with their sync
date.
A copy text whose content group is touched keeps its own size on the axes
its grow type gives its content (auto-width: both, auto-height: height; not
where it fills its layout parent): the main's size there is no change to sync
(Penpot 2.20 `with-own-text-size`; 2.19 synced the main's size and its editor
measured the text back on render, so a sync that nothing re-measured left a
longer overridden label clipped in a copy shrunk around the main's box).
A copy text whose box the sync moves but whose `positionData` it keeps
(content overridden) gets its glyphs moved with the box (cleared, then
measured, when its size changes): Penpot leaves them for the editor to
re-lay out on render; stored stale, each later reflow shifted them again
(24 → 72 → 120 px). A `text-change-value` equal to
the copy's content but for the editor's draft `key`s is no change (Penpot
rewrites it and resets the text layout).

Only what the main changed is synced (deliberate: Penpot's `update-attrs`
copies every attribute on every sync). An attribute whose main value the
write left as it was, placed relative to the main's root, is skipped
whatever the copy shows (`priorOrigin`, from the file before the write; in
`withComponentSync` only: a reset and a library sync compare as Penpot): a
main that only moved (a set reflowed around a sibling variant) syncs
nothing and its copies are not listed as synced; a fill change leaves an
overridden copy text alone (Penpot rewrites it with `text-change-value`,
dropping what the copy's editing stored); a hugging copy is not reset to its
main's size for the layout to put back. When the main's text did change, the
copy's text keeps the attrs its nodes have and the main's lack (Penpot's
`change-text` writes `lineHeight` / `textAlign` / `textDirection` on every
leaf; `copy-text-keys` drops them). Path data compares by its numbers
(`M816.0,83.0` as the editor saves it = `M816,83`).

## Library sync (copies in other files)

The editor syncs a file from a library only when its user accepts the
"library updated" notice (or syncs it in the libraries dialog): the
`sync-file` event, then `update-file-library-sync-status` once the save is
flushed, which moves the file's sync date for that library so the notice
goes away. `planLibrarySync` is that sync (header of library-sync.ts for
the spec and the order: components, colours, typographies; then, as the
notice's Update, the applied tokens of the layers it changed are re-resolved
with the file's own tokens); send it with
`executeWrite` (one `update-file`, undoable, the usual cascade: copies of
the file's own mains nesting a synced copy follow), then call
`markLibrarySynced` (the MCP marks a file only when the library's revision
did not move while it ran). Plan from the server's library: the typography
merge writes the typography's server-stamped `modifiedAt` into the nodes,
and a stale one is what makes the editor's own sync turn copy texts into
overrides (`executeWrite` refetches after writes the backend stamps). Attribute
sets whose net effect is nothing are dropped (the component pass gives copy
texts their main's unstamped nodes, the typography pass stamps them back):
a file in sync plans nothing. A
main moved as a whole gets no `mod-component` (the editor's `translation?`
commits send none), but its `modifiedAt` still moves: the backend stamps
the component of any main whose shapes a change sets a component attribute
of (`process-touched-change` in `common/files/changes.cljc`; the editor
sends `ignore-geometry` only for copies), so moving a main shows the notice
to its users in Penpot too. The notice (`assets-need-sync`) shows when the library
file changed after `max(syncedAt, ignore-sync-until)` and one of its assets
the file uses has a newer `modifiedAt` (components: the `touch-component`
date; colours and typographies: set by the backend). Which files to look
at: `libraryFileReferences` (direct links). The dates are only a hint (on
the devenv the library's `modifiedAt` that `get-file-libraries` returns did
not move with every `update-file`), so "out of date" is answered by
planning the sync (a dry run: no write, the diff per file).
Deliberate differences: [`penpot-deviations.md`](../../../../docs/penpot-deviations.md)
(Components, `Library sync:` rows). Live: `conformance/library-sync.conformance.ts`
(our consumer vs the editor's twin, attribute by attribute; then the editor
on ours has no notice and nothing left to sync).

## Oracle

`conformance/oracle.ts` loads the real Penpot workspace in headless Chromium
(token injected as `Authorization: Token …` on same-origin `api/`/`assets/`,
websockets closed), dispatches the editor's own events
(`app.main.data.workspace.libraries/instantiate-component`, `…/reset-component`,
`…variants/combine-as-variants`, …) on its store, waits for
`debug.persistenceState().clean`, and reads the file back over RPC. That
needs a development build (namespaces on `globalThis`), which the devenv
serves.

`conformance/components.conformance.test.ts` and `components-sync.conformance.test.ts` ("vuelta"): each case is built
from identical twins in one file, once by our planner (through
`executeWrite`) and once by the editor, and compared attribute by attribute
(`twins.ts`: ids mapped, numbers ±1e-3, `touched` as a set with `[]` ≡
absent, text `positionData` skipped). It also checks that opening the file
does not rewrite our shapes, that the inverses undo on the real backend, and
at the end that the editor validates the file (`debug.validate()` → `{}`), logs
no error, does not save anything on open (revn unchanged) and that no
`internal/repair` snapshot exists.

```sh
PENPOT_CONFORMANCE=1 npx vitest run src/components/conformance
```

## Limits (reported in `warnings` or as errors)

- Property names and values lose `,` and `=` (they separate a variant
  name's parts), are trimmed and cut at 60 characters, and are made unique
  (` (n)`), as in Penpot: each change is a warning with the stored form;
  `propertyIndex` / `planSwitchVariant` also find the original spelling.
- Keep-touched (variant switch, swap with `keepTouched`): the deliberate
  differences from Penpot are the Keep-touched and Switch rows of
  [`docs/penpot-deviations.md`](../../../../docs/penpot-deviations.md). A plain
  `planSwap` (no `keepTouched`) stays the editor's swap panel.
- `planOverride` `width` / `height` resize through the engine's
  `GeometryEdit`: children follow their constraints (a group's scale by default, flex /
  grid items are laid out again by the layout pass). `color` (CSS colour or
  colour token name) recolours every visible stroke and solid fill of the
  vector layers (path, bool, rect, ellipse; hidden ones too) of the layer
  and below, binding the token (`strokeColor`, `fill` on a one-fill layer);
  a colour with alpha < 1 sets every paint's opacity, an opaque one keeps
  it (a 50 % duotone path stays 50 %): such a translucent paint is then not
  linked to the token (Penpot's token would set its opacity to 100 %), with
  link-matching's `translucent` wording; nothing to recolour is warned.
- Keep-touched (variant switch, swap with `keepTouched`) does not keep path
  overrides, nor nested copies swapped in an **outer** main (Penpot
  `repoint-outer-swapped`): warned. A kept swapped copy whose position was
  overridden follows its parent's move, not its constraints. Deliberate
  difference: a token on an attr the copy touched itself whose value
  already matches is carried (Penpot drops it, since it only copies tokens
  of rewritten attrs). A swapped copy is appended at the root while the old
  copy is deleted (Penpot `move-to-root-first` puts it at index 0), so a
  copy sitting at the root keeps its index.
- Copies placed in a grid layout are not assigned a cell (warned). (In a flex layout
  `executeWrite`'s layout pass places the copy and reflows its siblings.)
  A swap keeps the old copy's cell (same id, as Penpot's `target-cell`); it
  warns only when the new copy ends up in no cell or another one.
- Text position data is cleared on text overrides unless provided.
- Copies in other files are synced only on request: `planLibrarySync` in
  each consumer file (see Library sync), as the editor when its library
  update is accepted.
- Component sync: grid cells are taken from the main unless
  `layout-grid-cells` is touched.
