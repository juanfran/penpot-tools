# @penpot-tools/penpot-text

Penpot text, written the way Penpot writes it: font catalog and resolution,
the `content` tree, measurement (auto-grow size) and `position-data`.

Penpot's source is used only as a specification and its running instance as
the oracle. No Penpot code is compiled, imported or copied; font lists are data
extracted by our own script.

```ts
import {
  buildTextContent,
  measureTexts,
  readTextContent,
  resolveFont,
  closeTextMeasurer,
} from '@penpot-tools/penpot-text';

const { content, appliedTokens, warnings } = buildTextContent({
  growType: 'auto-height',
  style: { fontFamily: 'Inter', fontSize: 24, lineHeight: 1.3, color: '#1d1d1f' },
  paragraphs: [
    {
      leaves: [
        {
          text: 'Bold italic',
          style: { fontWeight: 700, fontStyle: 'italic', textDecoration: 'underline' },
        },
        { text: ' then regular' },
      ],
    },
  ],
});

const [m] = await measureTexts([{ content, growType: 'auto-height', width: 360, x: 100, y: 100 }], {
  baseUrl: 'http://localhost:3450',
  token,
});
// shape: { type: 'text', growType, content, positionData: m.positionData,
//          x: 100, y: 100, width: m.width, height: m.height, … }
```

## API

### Content (`content.ts`, `model.ts`)

- `buildTextContent(model: TextModel, opts?: { catalog?, key? }): { content: PenpotTextContent; appliedTokens: Record<string, string>; warnings: string[] }`
  — neutral model → Penpot `content`. Fonts resolve through the catalog. Every
  substitution or clamp (unknown family, missing variant, font-size out of
  3..1000, spacing out of −200..200, per-leaf line-height) is a `warning`.
  `model.tokens` (`fontFamily`, `fontSize`, `fontWeight`, `lineHeight`,
  `letterSpacing`, `textDecoration`, `textTransform`, `typography`, `fill`)
  comes back as shape-level `appliedTokens` with Penpot's keys
  (`textTransform` → `textCase`).
- `readTextContent(content): TextModel` — the reverse. Each leaf carries its
  full explicit style, including `fontId` / `fontVariantId`, so
  `buildTextContent(readTextContent(c))` reproduces `c` (keys aside). Reads
  legacy shapes too (flat `fillColor`, quoted families, `lineHeight` on
  leaves).
- `contentToText(content): string`, `plainTextModel(text, style?, opts?)`,
  `normalizeParagraphs(paragraphs)`, `parseCssColor(css)`, `PENPOT_TEXT_DEFAULTS`.

`TextModel = { paragraphs: { align?, direction?, style?, leaves: { text, style? }[] }[], verticalAlign?, growType?, style?, tokens? }`.
`TextStyle = { fontFamily?, fontWeight?, fontStyle?, fontId?, fontVariantId?, fontSize?, lineHeight?, letterSpacing?, textDecoration?, textTransform?, color?, fills?, typography?: { id, fileId } }`.
Styles cascade model → paragraph → leaf. A `\n` inside a leaf starts a new
paragraph (that is what `<br>` is in Penpot).

### Fonts (`fonts/`)

- `penpotFontCatalog(): FontCatalog` — builtin + Google fonts (cached).
- `fetchTeamFonts({ baseUrl, token, teamId, fetch? }): Promise<FontEntry[]>`,
  `teamFontsFromVariants(rows)`, `catalogWithTeamFonts(teamFonts)`,
  `createFontCatalog(entries)`.
- `resolveFont({ family, weight?, style? }, catalog?): ResolvedFont` →
  `{ fontId, fontFamily, fontVariantId, fontWeight, fontStyle, exact, warning?, suggestion?, font, variant }`.
- `pickVariant(font, weight, style)`, `parseFontWeight`, `parseFontStyle`,
  `splitFamilyList`, `googleFontId(family)`, `customFontId(uuid)`,
  `GENERIC_FAMILY_MAP`, `FAMILY_SUBSTITUTES`, `DEFAULT_FONT_ID`.
- `fontFileFor(font, variant, baseUrl): { url, path, format, auth } | null`,
  `googleFontsCssUrl`, `gstaticToProxy`, `fontFaceRule`.
- `parseFontMetrics(bytes): { unitsPerEm, ascender, descender, lineGap } | null`.
- Font files (`font-file.ts`, Penpot's dashboard upload rules): `sniffFontType(bytes)`
  (`font/ttf|otf|woff|woff2` from the first four bytes), `readFontNames(bytes)` (the
  `name` table's typographic family / subfamily, TTF, OTF, WOFF and WOFF2 — the
  dashboard falls back on the file name for WOFF2), `fontFileMeta(names, fileName)`
  → `{ family, weight, style, variantName? }` (`weightFromVariantName`,
  `styleFromVariantName`, `familyFromFileName`).

### Measurement (`measure.ts`)

- `measureTexts(inputs: MeasureTextInput[], opts: TextMeasurerOptions): Promise<MeasuredText[]>`
- `measureText(input, opts)`
- `measureNormalLineHeights(paragraphs, opts): Promise<{ px, lineHeight, warnings }[]>`
  — CSS `line-height: normal` for Penpot content paragraphs: the one-line
  Chromium line box with Penpot's font files (paragraph font as strut, every
  leaf's font and text), and `lineHeight = px / largest leaf size` (3
  decimals). Same rule as html-to-penpot's importer; markup's patch planner
  uses it for `normal`.
- `closeTextMeasurer()` — close the measurer's page and the shared Chromium
  unless html-to-penpot is measuring in it (tests, CLIs). The browser is the
  process-wide one for default flags (`@penpot-tools/chromium`), in a context
  of its own, and also closes after 5 minutes without use.

`MeasureTextInput = { content, growType, width?, height?, x?, y? }`;
`TextMeasurerOptions = { baseUrl, token?, catalog?, fetch?, renderer?: 'wasm' | 'svg' }`;
`MeasuredText = { width, height, contentWidth, contentHeight, positionData, warnings }`.

### Rendering (`render.ts`)

- `renderTextsToPng(texts: { positionData, x?, y?, width?, height? }[], opts): Promise<Buffer>`
  — draws position-data the way Penpot's SVG renderer does (one `<text>` per
  entry, `dominant-baseline: ideographic`, `textLength`), with the instance's
  fonts. Handy to eyeball what is stored.

## Conventions found in Penpot

### Font ids

| Source  | `fontId`                                | `fontFamily` (content + CSS family) | `fontVariantId`                                                                                                               |
| ------- | --------------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Builtin | `sourcesanspro` (Penpot's default font) | `sourcesanspro`                     | `200`, `200italic`, `300`, `300italic`, `regular`, `italic`, `600`, `600italic`, `bold`, `bolditalic`, `black`, `blackitalic` |
| Google  | `gfont-<slug>` (`gfont-open-sans`)      | the family (`Open Sans`)            | the API ids: `regular`, `italic`, `700`, `700italic`…                                                                         |
| Team    | `custom-<font uuid>`                    | the uploaded family name            | `<style>-<weight>` (`normal-400`, `italic-700`)                                                                               |

- Slug = lowercase, drop non-word characters, whitespace runs → `-`.
- Variants always carry `fontWeight` (`"700"`) and `fontStyle`
  (`normal`/`italic`) too. The WASM renderer ignores `fontVariantId` for
  string ids and picks the file by `fontId` + weight + style; the SVG renderer
  looks the variant up by id. So all four must agree — `resolveFont` always
  writes them together.
- An unknown `fontId` renders with Source Sans Pro (WASM maps it to the zero
  uuid = default font).
- Resolution order when a variant is missing: same style first, then the
  closest weight, ties go to the heavier weight (Penpot's own `closest-variant`
  rule for ties).

### Content tree

What Penpot's text editor v2 writes (`frontend/src/app/util/text/content/from_dom.cljs`),
and what `buildTextContent` writes:

- root: `type: 'root'`, `key`, `verticalAlign` (`top`/`center`/`bottom`),
  `children: [{ type: 'paragraph-set', children }]`.
- paragraph: `type`, `key`, `textAlign`, `textDirection`, `lineHeight`, plus
  the font/fill set of its first leaf.
- leaf: `text`, `key`, `fontId`, `fontFamily`, `fontVariantId`, `fontSize`,
  `fontWeight`, `fontStyle`, `letterSpacing`, `textDecoration`,
  `textTransform`, `fills`, and `typographyRefId`/`typographyRefFile` only
  when a library typography is applied.
- Numbers are strings (`"14"`, `"1.2"`, `"0"`); colors lowercase `#rrggbb` in
  `fills: [{ fillColor, fillOpacity }]` (or `fillColorGradient`).
- `lineHeight` is a paragraph attribute: both renderers lay lines out with the
  paragraph's value (WASM takes `max(paragraph, span)`, and the editor no
  longer stores it on spans). `fontFamily` is unquoted.
- `textTransform` is stored, not applied to the text.

### Position-data

One entry per line fragment per leaf. The coordinates are absolute and
unrotated (shape `x`/`y` + local offset):

- `x`, `width`: the fragment's box; `y` is its **bottom** (Penpot draws it
  with `dominant-baseline: ideographic`); `height` is the font's
  ascent + descent at that size (not the line height).
- Attributes come from the leaf: `fontId`, `fontFamily`, `fontVariantId`,
  `fontSize: "16px"`, `letterSpacing: "0px"` (with unit), `fontWeight`,
  `fontStyle`, `textDecoration`, `textTransform`, `fills`, `direction`, plus
  the paragraph's `lineHeight`, `textAlign`, `textDirection`, and
  `typographyRefId`/`typographyRefFile` (null when unset). This is a superset
  of what both renderers write. (WASM fills `lineHeight`, `textAlign`,
  `fontVariantId` with defaults; we write the real values.)
- Empty leaves get no entry. A trailing space at a wrap belongs to the
  fragment before it.

### Two renderers, two layouts

Penpot has a DOM/SVG renderer and a WASM (Skia) one. Teams with
`render-wasm/v1` use WASM, and that is our default (`renderer: 'wasm'`). They
differ, and Penpot corrects ("heals") a stored size that is off by more than
its tolerance the first time it opens the file. With `renderer: 'wasm'` we
reproduce Skia:

- lines wrap against `floor(width)`. A word longer than the line breaks
  (`overflow-wrap: break-word`). Trailing spaces hang (`pre-wrap`).
- each line's height is `round(max ascent′ + max descent′)` with half leading
  (`ascent′ = ascent + (lineHeight·size − ascent − descent)/2`). The baseline
  sits at `top + max ascent′ + (H − h)`. Ascent and descent come from the
  font's `hhea` table, read from the same TTF.
- auto-height = Σ line heights. Auto-width = `ceil(max line width) + 1` (the
  paragraph-set's 1px right margin). Vertical alignment offsets by
  `(box − content)/2` or `box − content`.

`renderer: 'svg'` keeps Chromium's own numbers, as Penpot's DOM renderer does:
`break-spaces`, no forced word breaks, ascent and descent rounded to whole
pixels, auto-width = `ceil(width)`.

### How fonts are served and measured

Each text is mounted like Penpot's `html-text` component. The nesting is
`position:fixed` box › `div.root` (flex; vertical-align → `align-items`) ›
`div.paragraph-set` (inline-flex column, `min-width:100%` except auto-width,
`margin-right:1px`) › `p.paragraph` (`font-size:0`, `line-height`,
`text-align`, `dir`) › `span.text-node`. Fragments come from the same
character-by-character `Range.getClientRects()` walk as Penpot's
`text_position_data.js`, with `justify` splitting at spaces.

The fonts are the instance's own files, the TTFs the WASM renderer loads:

- builtin: `<base>/fonts/sourcesanspro-<suffix>.ttf`
- Google: `<base>/internal/gfonts/font/<family dir>/<version>/<hash>.ttf`.
  This is Penpot's gstatic proxy; the hash comes from the catalog.
- team: `<base>/assets/by-id/<ttf-file-id>`, sent with the token.

The page loads `@font-face` URLs on a fake origin (`http://penpot-fonts.invalid/`).
A Playwright route serves only those files, fetched once from Node and cached
for the process; every other request is aborted. The context runs with
`javaScriptEnabled: false`. `page.evaluate` still works, so page scripts never
run. One browser and one page are shared (lazy, closed on exit), and calls are
serialised. `measureTexts` mounts every text of a batch in a single page load:
801 texts take about 0.4 s.

## Data files and regeneration

- `src/fonts/data/builtin-fonts.json`: parsed from `local-fonts` in Penpot's
  `common/src/app/common/fonts.cljs`.
- `src/fonts/data/google-fonts.json`: the Google Fonts dump Penpot bakes in
  (`common/resources/fonts/gfonts.<date>.json`, named by `preload-gfonts` in
  the same file). We keep family, category, version, variant ids in Penpot's
  order, and each variant's TTF hash. The script checks that the gstatic URL
  convention holds.

```sh
pnpm --filter @penpot-tools/penpot-text extract-fonts                      # from ../penpot or $PENPOT_SRC
node scripts/extract-fonts.mts --ref <git-ref>                               # from GitHub instead
node scripts/extract-fonts.mts --check http://localhost:3450                 # and check the URLs on an instance
```

Each file records the Penpot revision it came from. Regenerate whenever
Penpot updates its gfonts dump.

## Verification

- `pnpm test`: unit tests (content attributes, round-trip, font resolution,
  measurement structure). They need no Penpot.
- `pnpm test:conformance` (`PENPOT_CONFORMANCE=1`) runs against a live Penpot.
  It checks that the font files are reachable, that measurement matches
  numbers Penpot's WASM renderer wrote for the same content, and an
  `update-file` round trip. Env: `PENPOT_BASE_URL`, `PENPOT_TOKEN` (default:
  the viewer's `~/.config/penpot-tools/state.json`), `PENPOT_TEST_PROJECT_ID`.
- `node scripts/verify-text-roundtrip.mts [--png out.png] [--workspace-png ws.png] [--keep]`
  creates a throwaway file and writes the sample texts, which include Inter
  700 italic underline and a multi-style paragraph. It reads them back,
  diffs content, position-data and size, then deletes the file.
  `--workspace-png` opens the file in the real Penpot workspace (the token
  goes in as an `Authorization` header) and screenshots it. It then reports
  anything Penpot rewrote on open.
- `node scripts/compare-position-data.mts <fileId>` is read-only. It
  re-measures every text of an existing file and compares the result with the
  position-data Penpot stored.

## Not covered yet

- Script and emoji fallback fonts (Penpot adds Noto families per script):
  Chromium falls back to system fonts for glyphs the font lacks.
- Lists (`listStyleType`), `lineHeight: "0"` and vertical writing.
- Rotated shapes. Position-data is unrotated; apply the shape transform
  yourself.
- Uploading team fonts isn't tested against a live instance, because the test
  team has none. The mapping follows Penpot's `fonts-fetched`.
- Measurement in RTL/bidi text and `justify` is implemented but not
  conformance-tested.
