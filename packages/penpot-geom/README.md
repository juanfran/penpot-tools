# @penpot-tools/penpot-geom

Pure TypeScript geometry for writing Penpot files: 2D matrices, the
`selrect`/`points`/`transform` a shape must store, SVG path data ⇄ Penpot path
content, inline SVG → shape specs, and the bool recipe. No I/O, no Penpot code:
Penpot's source is only the spec, and the behaviour is checked against a real
instance (see [Verification](#verification)).

All coordinates are page-absolute, like Penpot stores them.

## API

```ts
// matrix.ts — CSS/SVG convention: x' = a·x + c·y + e, y' = b·x + d·y + f
identity(): Matrix
matrix(a, b, c, d, e, f): Matrix
multiply(...ms: Matrix[]): Matrix            // m1·m2·…: rightmost applies first
invert(m): Matrix | null
translate(tx, ty) / scale(sx, sy?, center?) / rotate(deg, center?) / skew(axDeg, ayDeg?)
around(m, center): Matrix                    // T(c)·m·T(−c)
applyToPoint(m, p) / applyToPoints(m, ps) / applyToVector(m, v)
determinant(m) / matrixEquals(m1, m2, eps = 1e-6) / isIdentity(m, eps?) / isTranslation(m, eps?)
cleanMatrix(m, eps?) / toCssMatrix(m)

// rect.ts
makeSelrect(x, y, w, h): Selrect             // min size 0.01, x1/y1/x2/y2 filled
rectToPoints(r): Points / pointsToSelrect(pts) / pointsCenter(pts) / rectCenter(r) / joinRects(rs)

// shape-geometry.ts
computeShapeGeometry({ x, y, width, height, rotation?, flipX?, flipY? }): ShapeGeometry
  // → { x, y, width, height, rotation, flipX, flipY, selrect, points, transform, transformInverse }
decomposeShapeGeometry(stored): { x, y, width, height, rotation, flipX, flipY, skewed }
decomposeTransform(transform, hint?): { rotation, flipX, flipY, skewed }
rotationFlipMatrix(rotation, flipX?, flipY?): Matrix
geometryFromPoints(points, hint?): ShapeGeometry   // Penpot calculate-geometry (keeps skew)
geometryFromMatrix(box, m): ShapeGeometry          // box placed through an affine matrix
pathGeometry(content): PathGeometry                // selrect = curve bbox, identity transform
groupGeometry(children: { points }[]): ShapeGeometry
// edits → GeometryPatch (attrs for mod-obj; `content` included for path/bool)
moveShape(shape, dx, dy) / moveShapeTo(shape, x, y)
resizeShape(shape, width, height, { anchor?: 'origin' | 'center' })
rotateShape(shape, deltaDeg, center?) / setShapeRotation(shape, deg) / flipShape(shape, 'x' | 'y')
transformShape(shape, m)                           // Penpot apply-transform
shapeRenderMatrix(shape) / localToPage(shape, p)

// path/
parsePathData(d, warnings?): PathSegment[]          // any SVG d → move-to/line-to/curve-to/close-path
parsePathContent(content: string | PathSegment[] | null, warnings?): PathSegment[]
arcToCurves(x1, y1, rx, ry, phiDeg, largeArc, sweep, x2, y2): CurveTo[]
serializePathData(segments, { precision? }): string // "M x,y L x,y C … Z", Penpot's form
transformPathContent(segments, m) / translatePathContent(segments, dx, dy) / toFloat32Content(segments)
pathSelrect(segments, { exact? }): Selrect / pathExtremities(segments, { exact? }): Point[]

// svg/
svgToShapeSpecs(svg: string, target: { x, y, width?, height? }, { currentColor?, name?, preserveAspectRatio?, resolveVar?, clips? })
  // → { root: GroupSpec, specs: ShapeSpec[], viewport, matrix, warnings: string[], viewBox, fit? }
  // resolveVar(name) → value of `--name`: var() in paints resolves through it (else its
  // fallback, warned); a solid fill/stroke painted by one lists it in spec.tokens,
  // unless fill-/stroke-opacity makes its alpha differ from the token's (a colour
  // token sets the paint's opacity: not listed, warned `translucent, not linked`)
parseXml / parseCssColor / parsePaint / parseTransformAttr

// gradient.ts — Penpot gradient ⇄ page space (see Gradients)
gradientToPage(g, frame: { selrect, transform? }): PageGradient   // { type, matrix, stops }
gradientFromPage(pg, frame): Gradient | null
remapGradient(g, from, m, to): Gradient | null    // shape moved by m from `from` to `to`
gradientCovers(pg, pagePoints): boolean            // all points within t ∈ [0, 1]

// bool.ts, path/bool-content.ts, path/shape-to-path.ts — booleans (see Paths and bools)
BOOL_TYPES
boolContent(type, contents: PathSegment[][]): PathSegment[]   // Penpot calculate-content
shapePathContent(shape, lookup): PathSegment[] | null          // convert-to-path (rect radius, ellipse, box of image/text)
boolShapeContent(bool, lookup): PathSegment[]                  // calc-bool-content: visible children, float32
pathShapeGeometry(shape, content): { selrect, points }        // update-geometry around the shape's transform
```

`StoredGeometry` is the subset of a Penpot shape the edit helpers read
(`type`, `selrect`, `points`, `transform`, `transformInverse`, `rotation`,
`flipX`, `flipY`, `content`), so a shape from `get-file` can be passed as is.

## Conventions found

Spec references are paths in the Penpot repo (`common/src/app/common/…`).

### Rects, frames, circles, text, images

- **`selrect` is the unrotated box.** Rotation and flips don't change it; its
  centre is the visual centre. `x`/`y`/`width`/`height` equal the selrect.
  Sizes are clamped to 0.01 (`geom/rect.cljc` `make-rect`). Frames drawn as a
  line can store `height: 0` with a selrect height of 0.01.
- **`transform` is the linear part only** (`e = f = 0`), applied around the
  selrect centre: render matrix = T(c)·transform·T(−c)
  (`geom/shapes/transforms.cljc` `transform-matrix`, `calculate-transform`).
  Unrotated shapes store the exact identity. `transformInverse` is its inverse.
- **`transform = R(rotation)·diag(fx, fy)`**, with
  R(θ) = (cos θ, sin θ, −sin θ, cos θ). Positive `rotation` turns clockwise on
  screen; stored in degrees in [0, 360) (`(mod … 360)` in
  `apply-transform-generic`).
- **`points`** = selrect corners in order top-left, top-right, bottom-right,
  bottom-left, each mapped by the render matrix (`types/shape.cljc`
  `setup-rect`, `geom/rect.cljc` `rect->points`). With a flip, `points[0]` is
  where the top-left corner went (e.g. visually top-right for `flipX`).
- **Flips are encoded in `transform`** (negative determinant for one flip) and
  in the `flipX`/`flipY` flags. Flipping an odd number of axes negates
  `rotation` (`adjust-shape-flips`), which is what keeps the formula above
  true. Both flips equal a 180° turn. Files imported from other tools may
  carry a mirrored transform without the flags (seen in real data: rotation
  180, transform diag(−1, 1), no flags); `decomposeTransform` uses the stored
  rotation to pick the matching reading (here: flipY).
- **Resize** keeps `points[0]` fixed and scales in the shape's own axes
  (`types/modifiers.cljc` `change-size`). **Rotate** adds the delta to
  `rotation` and turns around the centre (`rotation-modifiers`). **Move**
  translates selrect and points, keeps the transform (`move`).
- Skewed shapes (SVG import with skew) keep the skew in `transform`
  (`files/shapes_builder.cljc` `calculate-rect-metadata`); `rotation` is then
  meaningless and `decompose…` reports `skewed: true`.
- Groups: selrect/points = bounding box of the children's `points`
  (`update-group-selrect`). The backend recomputes this on `reg-objects`.

### Paths and bools

- `x`/`y`/`width`/`height` are null; geometry is `selrect` + `points` +
  `transform`. New paths: selrect = bounding box of the curve, points = its
  corners, identity transform (`setup-path`). Rotating a path bakes the
  rotation into `content` AND stores `transform`/`rotation`/rotated `points`
  with selrect = unrotated bbox (`apply-transform-generic`).
- Bounding box = nodes + cubic extrema, where Penpot only takes extrema with
  t ∈ (0.01, 0.99) (`types/path/helpers.cljc` `curve-extremities`); a
  trailing move-to is ignored (`types/path/segment.cljc`
  `calculate-extremities`). `pathSelrect` does the same by default
  (`{ exact: true }` for the strict bbox).
- **Wire format (`fdata/path-data`)**: `get-file` returns `content` as a
  string, absolute commands only, no spaces: `M10.0,10.0L60.0,10.0C…Z`
  (`types/path/impl.cljc` `to-string`; Java float formatting, so `1.0E-5` can
  appear). `update-file` accepts either an SVG `d` string (parsed by the
  backend with the full SVG grammar: relative, H/V, S/T, Q, A) or an array of
  segments `{ command: 'move-to'|'line-to'|'curve-to'|'close-path', params:
{ x, y, c1x, c1y, c2x, c2y } }` (`schema:segment`). Storage is float32 (28-byte
  segments), so the content read back is the float32 of what was written;
  `pathGeometry` rounds to float32 before measuring.
- **Reduction rules** (`svg/path/parser.js`): H/V → line-to; S reflects the
  last cubic control point (only after C/S); Q/T → cubic with controls at 2/3
  (T reflects only after Q/T); A → one cubic per ≤90° of sweep
  (k = 4/3·tan(δ/4)); radii scaled up when too small. Our parser
  re-implements the SVG 1.1 F.6 algorithm and reproduces the backend's output
  to float32 precision. Zero-radius arcs become a line-to (SVG spec; Penpot's
  JS parser throws there).
- **The backend does NOT recompute path `selrect`/`points`**: whatever is sent
  is stored. They must be computed client-side (`pathGeometry`).
- `fill-rule` and `stroke-linejoin` live in `svgAttrs` (`{ fillRule:
'evenodd' }`, `{ strokeLinejoin: 'round' }`), read by both renderers
  (`render_wasm/api/props.cljs` `set-shape-svg-attrs`).
- **Bools** (`schema:bool-attrs`): `boolType`, `shapes` (children, as a group)
  and `content` (required; may be `[]`). A `reg-objects` change naming the
  bool makes the backend run `update-bool-shape` (`files/changes.cljc`):
  `content`, `selrect` and `points` from the visible children, with the
  CLJS algorithm (`types/path/bool.cljc`). `boolShapeContent` +
  `pathShapeGeometry` re-implement it (children as paths: `convert-to-path`,
  float32 like `PathData`), so a plan carries the real content and the
  replica stays exact; penpot-edit's `ops/bool.conformance.ts` pins it
  against the backend. Recipe: add-obj the bool with that content and
  geometry, move / add the children under it, then `{ type: 'reg-objects',
pageId, shapes: [boolId] }`; repeat `reg-objects` after editing a child.
  The editor with the WASM renderer stores its own algorithm's content
  (`render-wasm/src/math/bools.rs`) and draws bools from their children; the
  CLJS one is what the backend and Penpot's SVG renderers (exports,
  thumbnails, viewer without WASM) use. Exact to float32 precision
  (`remove-duplicated-segments`' tolerant `sorted-set-by` is the same
  red-black tree as Clojure's) except where curves run along each other
  (identical or nearly coincident arcs: dozens of intersection hits whose
  rounding differs between JS and the JVM); `boolContent` reports those
  (`report.inexact`) and the applier marks the replica approximate.

### `mod-obj` gotcha

Geometry patches must be sent as **`{ type: 'assign', value: patch }`**, not as
`set` operations: `set` stores the raw JSON (`[:val ::sm/any]`) and the backend
then rejects the shape (`selrect`/`points`/`transform` are not decoded into
Penpot records); `assign` decodes the value with the shape schema
(`process-operation :assign` → `decode-shape-attrs`). The same applies to
path `content` strings.

## SVG → specs

`svgToShapeSpecs` parses an inline `<svg>` (own tolerant XML parser, no DOM)
and returns plain specs in target coordinates. Ids are not assigned here.

- Elements: `svg` (root and nested), `g`, `a`, `path`, `rect`, `circle`,
  `ellipse`, `line`, `polyline`, `polygon`. `switch` renders all children
  (warned).
- Placement: viewBox (any origin: `0 132 560 164` puts user y = 132 on the
  box's top) → target box with `preserveAspectRatio` (default `xMidYMid
meet`; `none`; `slice` warns that nothing clips unless `clips`: the caller
  crops to the box). A viewBox of another aspect ratio is described in
  `fit` (`… meet scales it ×0.639 and centres it, 29.6px empty above and
below …`), as the browser draws it; checked against Chromium in
  html-to-penpot `svg-viewbox.integration.test.ts`. Without a
  viewBox, `width`/`height` (or 300×150, warned) is the source box. Missing
  target width/height default to the intrinsic size (aspect kept).
- `transform` attributes compose with the viewBox matrix. Rects/ellipses whose
  matrix keeps right angles stay `rect`/`circle` specs with rotation/flips in
  their geometry; skewed ones, and rects with elliptical corners, become
  paths. Path transforms are baked into `content`.
- Paint: `fill`, `stroke`, `stroke-width` (scaled by √|det|; not with
  `vector-effect: non-scaling-stroke`), `opacity` (layer opacity),
  `fill-opacity`, `stroke-opacity`, colour alpha, `fill-rule`,
  `stroke-linecap` (open paths only, as Penpot), `marker-start` /
  `marker-end` → Penpot's arrow / marker caps (`markerCap`: the marker's
  first shape — circle → `circle-marker`, rect → `square-marker`, closed
  3 points → `triangle-arrow`, 4 on its box's side middles →
  `diamond-marker`, open / 6-point outline → `line-arrow`; the converter's
  own markers read back exactly; `marker-mid` and unreadable markers warned
  with the caps Penpot has), `stroke-linejoin`,
  `currentColor` (resolves the CSS `color` property, initial value = the
  `currentColor` option), `display: none`/`visibility: hidden` → `hidden`,
  `mix-blend-mode`. Sources: presentation attributes < `<style>` rules
  (tag/`.class`/`#id` compound selectors) < `style=""`, with inheritance.
  Strokes are `strokeAlignment: 'center'`.
- Gradients (`fill`/`stroke` = `url(#id)` to a `<linearGradient>` /
  `<radialGradient>`) → `fillColorGradient` / `strokeColorGradient`, see
  [Gradients](#gradients).
- Warned, never silently dropped: patterns, `clip-path`, `mask`, `filter`, markers it cannot read, `text`, `image`,
  `use`, `foreignObject`, `stroke-dasharray` (→ `strokeStyle: 'dashed'`),
  unsupported selectors/at-rules, unknown elements, malformed data.

Spec shapes:

```ts
{ kind: 'group', name, geometry: ShapeGeometry, children, opacity?, hidden?, blendMode? }
{ kind: 'rect', name, geometry: ShapeGeometry, radius?, fills, strokes, svgAttrs?, … }
{ kind: 'circle', name, geometry: ShapeGeometry, fills, strokes, … }
{ kind: 'path', name, geometry: PathGeometry, content: PathSegment[], fills, strokes, svgAttrs?, … }
// fills:   { fillColor: '#rrggbb', fillOpacity } | { fillColorGradient, fillOpacity }
// strokes: { strokeColor | strokeColorGradient, strokeOpacity, strokeWidth,
//            strokeAlignment: 'center', strokeStyle: 'solid'|'dashed', strokeCapStart?, strokeCapEnd? }
// gradients are relative to the spec's own selrect: a caller that moves the
// shape afterwards re-expresses them with `remapGradient`.
```

### Gradients

`gradient.ts`: a Penpot gradient `{ type, startX, startY, endX, endY, width,
stops: [{ color, opacity, offset }] }` has its points in the unit box of the
shape's `selrect`, in the shape's own frame (`transform` applies on top).
render-wasm (the editor's renderer, `render-wasm/src/shapes/fills.rs`) works
in pixels of that frame: linear colour lines are perpendicular to start→end;
radial is an ellipse centred at start, one semi-axis start→end, the other
perpendicular, `width · W/H · |end − start|` long. Fills and strokes both use
the selrect; `fillOpacity`/`strokeOpacity` multiply the stops; render-wasm
reads at most 16 stops.

Linear and radial gradients are affine images of a canonical one, so
`gradientToPage` / `gradientFromPage` convert between that form and a
`PageGradient` (canonical space → page matrix) exactly, and `remapGradient`
follows a shape through any affine change. Penpot's legacy SVG renderer
(`main/ui/shapes/gradients.cljs`) draws in the unit box instead; the two agree
for axis-aligned gradients or square boxes (CSS gradients have the same
property). Penpot's default profile still runs the SVG renderer, so the
writers store a linear gradient for the user's renderer: html-to-penpot /
markup convert this module's pixel-space result with the converter's
`linearToBoxUnits` when it is `svg`, and the converter reads it back with
`gradientInPixels` (radials draw the same in both, checked against Penpot's
render).

SVG mapping (exact): `x1/y1/x2/y2`, `cx/cy/r`, `gradientUnits`
(`objectBoundingBox` = the element's own geometry bbox, also through an
inherited `fill` on a `<g>`; `userSpaceOnUse` with % of the viewport),
`gradientTransform` (skew included), `href`/`xlink:href` inheritance (stops,
units, transform, spread; coordinates only from a gradient of the same kind),
stops (`offset` clamped and never decreasing, `stop-color` incl.
`currentColor`, `stop-opacity`, colour alpha; from attributes, `<style>`
rules or `style=""`), `fill-opacity`/`stroke-opacity`. As in browsers: one
stop = its solid colour, a zero-length vector or `r="0"` = the last stop, no
stops = not painted, `objectBoundingBox` on a shape without width or height
(a horizontal line) = not painted (warned). Approximated and warned:
`fx/fy` (focal point ignored), `fr`, `spreadMethod` reflect/repeat (as pad;
not warned when the shape lies inside t ∈ [0, 1]), more than 16 stops.

## Verification

- **Unit tests** (`npx vitest run`), including fixtures from real Penpot data
  (`src/__fixtures__/`, geometry only, names/ids removed): rotated rects drawn
  in the editor (30°-ish, 151.5°, 180° imported with a mirrored transform)
  reproduced from (box, rotation) to float32 precision; path and bool
  selrects reproduced from their stored content; and Penpot's own parse of
  eight `d` strings (arcs, S, T, relative, compact numbers) matched by ours.
- **Real-file oracle**: all ~6,000 shapes of a real design file
  (rects, frames, text, groups, circles, 717 paths, 4 bools) round-trip
  through `decompose → compute` / `pathGeometry` with max error 3e-5.
- **Live conformance** (`node packages/penpot-geom/scripts/conformance.mts`):
  creates a throwaway file in the test project, writes rects with rotations
  0/30/90/180/−45/151.5 and flips, a group of rotated rects, paths sent as raw
  `d` and as our segments, an evenodd path, a bool, an SVG icon; runs
  `reg-objects`; reads back and checks: stored geometry equals ours, the
  backend's group selrect equals `groupGeometry`, Penpot's parse of each `d`
  equals ours, the bool content/selrect computed by the backend, and a
  rotate+resize / path resize sent through `mod-obj assign`. Deletes the file.

## Not done

- No visual check through Penpot's renderer (needs a session cookie; the
  conformance script checks stored data only).
- SVG gradient focal points and reflect/repeat spreads are approximated (warned).
- `<use>`, `<text>`, `<image>`, masks, clip paths and markers other than end caps are reported,
  not converted.
- Boolean path algebra is not implemented (the backend computes it).
