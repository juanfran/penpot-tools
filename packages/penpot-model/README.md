# @penpot-tools/penpot-model

Types, zod schemas and a Transit codec for talking to Penpot over its HTTP
API. Written from Penpot's sources read as a spec (`common/`, `backend/`),
never compiled or copied, and checked against a real instance.

```ts
import {
  // Transit
  parse,
  decode,
  stringify,
  encode,
  JSON_COMPAT,
  kw,
  uuid,
  tagged,
  withTag,
  tagOf,
  orderedEntries,
  Keyword,
  TransitUuid,
  TaggedValue,
  toCamel,
  toKebab,
  // Path content
  decodePathData,
  encodePathData,
  pathDataToString,
  javaDoubleToString,
  // Validation
  validateChanges,
  assertValidChanges,
  validateShape,
  InvalidChangesError,
  shapeSchemas,
  changeSchemas,
  // Types
  type Change,
  type ChangeType,
  ROOT_ID,
} from '@penpot-tools/penpot-model';
```

## Transit (`transit.ts`)

- `parse(text, opts?)` / `decode(jsonTree, opts?)`: compact (`["^ ", k, v]`,
  cache codes `^0`…`^1Z`) and verbose (`{"~:k": v}`, `{"~#tag": v}`) forms.
  Options: `camelCaseKeys`, `keywords: 'string'|'object'`,
  `uuids: 'string'|'object'`, `sets: 'set'|'array'`,
  `instants: 'date'|'iso'|'ms'`, `maps: 'object'|'map'`, `handlers` (per tag).
- `JSON_COMPAT`: decodes a Transit `get-file` into exactly the JSON API's
  shape (camelCase keys, arrays for sets, ISO instants, path content as a
  string). Verified attribute by attribute on a 12 MB / 5 976-shape file:
  zero differences except `data.tokensLib` (see below).
- `stringify(value, opts?)` / `encode`: compact with cache by default
  (`verbose: true` for objects). Plain-object keys → keywords, camelCase →
  kebab (`kebabKeys: false` to keep them; a `:`-prefixed key is a raw
  keyword). JS `Map` keeps keys as given (string keys stay strings;
  composite keys → `~#cmap`). Values: `kw('rect')`, `uuid('…')`, `Set` →
  `~#set`, `Date` → `~m`, `bigint` → `~n`, `Uint8Array` → `~b`, unsafe ints
  → `~i`, NaN/±Infinity → `~z`. Strings starting with `~ ^ \`` are escaped.
- Records (`shape`, `matrix`, `point`, `rect`, `penpot/token*`,
  `penpot/tokens-status`, `penpot/fills`, `ordered-*`) decode to plain
  objects/arrays/Sets; `tagOf(v)` returns the tag (non-enumerable symbol) and
  `encode` writes it back. Unknown tags stay `TaggedValue {tag, value}`.
  Decode → encode of a real response gives back the identical tree.
- `penpot/objects-map/v2` (a page's `objects` stored with
  `fdata/objects-map`; Penpot ≥ 2.20 sends it whatever features the client
  declares) is `{id: "<transit>"}`, each shape its own compact Transit
  document with its own cache. It decodes to the plain id → shape map, the
  same as the JSON API (fixture `get-file.objects-map.*`), and is not
  re-encoded (writes send changes, never whole pages). Handlers get a
  `ctx.decodeNested(text)` for such embedded documents.

Cache rules implemented (both directions): a string is cached when longer
than 3 chars and it is a map key, or starts with `~:`, `~$` or `~#` (so tags
are cached too); codes are `^` + base-44 digits from char 48; the cache
resets after 44×44 entries; when the reader probes a 2-element array for a
tag and it is not one, it rewinds the cache.

## Path content (`path-data.ts`)

With `fdata/path-data`, Transit sends path/bool `content` as
`~#penpot/path-data` bytes: 28-byte little-endian segments (`int16` command
1 move/2 line/3 curve/4 close at 0, `float32` c1x c1y c2x c2y x y at
4…24). The JSON API sends the same as `M0.0,0.0L10.5,0.0…Z`, printed with
Java's `Double.toString` of the float32 value (`100.0`, `1.2345678E7`,
`9.999999747378752E-5`, `0.30000001192092896`). `pathDataToString`
reproduces it exactly (checked against the server). Writes over JSON may send
either an SVG path string or `[{command, params}]`.

## Validation (`schemas.ts`)

`validateChanges(changes, {shapeType?, shapeName?, allowUnknownAttrs?})` →
`{ok: true} | {ok: false, errors}`; `assertValidChanges` throws
`InvalidChangesError`. Messages look like:

```
change #1 (mod-obj 'Card'): attr layoutFlexDir: expected one of row|row-reverse|column|column-reverse, got "rows"
change #0 (add-obj 'Card'): obj.fills[0].fillColor: expected a hex color like #RRGGBB
```

Re-expressed from Penpot's malli schemas: per-type shapes (base
id/name/type/selrect/points/transform/transformInverse/parentId/frameId;
x/y/width/height except path/bool where they may be null), fills/strokes
(exactly one color source), shadows, blur, grids, exports, layout and
layout-child enums, grid cells/tracks, text content
`root → paragraph-set → paragraph → leaf`, path content, every change type of
`files/changes.cljc`, tokens (types, name regex, set-name rules).
Validated with no false positives on every shape of the 12 MB file.
On purpose stricter than Penpot:

- an attribute no schema declares is an error (a typo would be stored and
  do nothing), unless stored data carries it: Penpot's shape map is open, and
  files from older versions keep attributes it no longer declares
  (`fillColor`, `strokeStyle`, `rx` on boards, `segments`,
  `app.main.data.workspace.selection/index`…). Every file read notes the
  undeclared attributes of its shapes (`noteStoredShapeAttrs`, called by
  `PenpotClient.getFile` and the engine's planners on the files they copy
  from); those names pass, so copies keep them as the editor's do. The wire
  encoder sends the known old ones with the types Penpot stored
  (`LEGACY_ATTR_TYPES`: uuids, keywords, point records), anything else as
  read. `fillStyleId`, `isOrphan`, `componentPropertyReferences` and
  `strokeStyleId` always pass;
- `set-tokens-lib` is refused (it replaces the whole library);
- component changes accept the keys Penpot's processors read beyond its
  malli schema: `add-component.annotation`; `mod-component.mainInstanceId`,
  `mainInstancePage`, `annotation`, `variantId`, `variantProperties`,
  `objects` (uuid-keyed shapes, typed by the wire encoder; `null` drops
  them, absent keeps them) and `modifiedAt`. Penpot's mod-component
  removes `annotation` / `variantId` / `variantProperties` it does not
  carry, so a mod-component must always carry the ones to keep;
- with `{ wire: 'json' }`, `del-component.skipUndelete` is refused: Penpot
  reads `:skip-undelete?` and JSON's `skipUndelete` becomes `:skip-undelete`.

## Typed Transit writes (`wire.ts`)

`encodeUpdateFileBody({ id, sessionId, revn, vern, features?, changes |
changesWithMetadata, skipValidate? }, { shapeType?, verbose? })` → Transit
text for `update-file`. Also `updateFileBodyToTransit` / `changeToTransit`
(typed trees), `shapeToTransit`, `attrToTransit`, `parseSvgPath`,
`WireEncodeError`. `encodeUpdateFileV2Body({ id, sessionId, revn, vern,
features?, commits: [{ commitId, baseRevn, changes }] })` is the same for
`update-file-v2` (Penpot ≥ 2.21).

Penpot decodes every body (JSON or Transit) with its schemas, but
`mod-obj` `set` values, `add-page` `page` and mov/reorder `shapes` are
`::sm/any`: nothing coerces them, so over JSON they store strings. The
encoder types every value from the wire annotations on the zod schemas
(`wireAnnotation`): uuids `~u`, enums and `type`/`attr` keywords, kebab
keyword keys, `rect`/`matrix`/`point`/`shape` records, sets (`touched`,
token status ids, theme sets), maps with uuid keys (grid cells, page
objects/guides/flows), token-set `tokens` as an `ordered-map` of
`penpot/token` records (with the `description`/`modified-at` Penpot
requires), path content as `penpot/path-data` bytes, nil for
required-but-nullable keys (`before-path`, shadow `id`), `:skip-undelete?`.
`content` is typed by shape type (`shapeType`, shapes added in the same
body, else inferred). A `set` of an SVG path using arcs/quadratics becomes
an `assign` (Penpot parses it; same touched semantics).

Not covered: referential integrity (parent/frame/page exist). Penpot only
checks that with its `file-validation` flag, which the devenv does not
enable — a dangling `parentId`, `frameId` or page is stored silently. The
engine must check it against its replica.

## Wire gotchas found

- The JSON API returns `data.tokensLib` as a DTCG export: theme `id` is the
  theme's _external id_, sets and tokens have no id, and `activeThemes` comes
  from the legacy field (usually `[]`). Active themes/sets live in
  `data.tokensStatus` (`activeThemeIds`, `activeSetIds`, real ids). Transit
  `~#penpot/tokens-lib` has everything: `sets` is an ordered-map of `G-group`
  (nested) / `S-name` → token-set, `themes` is group → name → theme (always
  with the hidden theme `""/__PENPOT__HIDDEN__TOKEN__THEME__`, id 0).
  `get-file-tokens` returns DTCG with the _real_ activation.
- Both JSON and Transit bodies go through the same schema decoder, which
  only coerces typed slots (see "Typed Transit writes"). Transit map keys are
  taken verbatim, so they must be kebab keywords.
- Plugin-data namespaces are keywords chosen by the plugin (`:my-plugin`,
  `:camelNs`): the JSON API camelCases them, which loses the name. `getFile`'s
  Transit decode keeps them as written and the encoder writes them back
  unchanged (`keyword-verbatim` map keys), so a namespace round-trips.
- In compact Transit a tag (`~#point`) takes its cache code before the
  strings inside its value; getting this order wrong makes Penpot resolve
  later `^` codes to other keys.
- `ordered-map` payloads are vectors of `[k, v]` pairs; JS objects reorder
  integer-like keys, so use `orderedEntries(obj)` for the wire order.
- Valid token types: `boolean border-radius color dimensions font-family
font-size font-weight letter-spacing number opacity other rotation shadow
sizing spacing string stroke-width text-case text-decoration typography`
  (`line-height` only inside a typography value).
