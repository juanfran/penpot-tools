# Code from a design (`get_html`)

A developer or agent reads a board as code: HTML/JSX with CSS classes or
Tailwind utilities, the design-system block (tokens, library colours,
typographies) and, past `maxChars`, an outline of the parts with the exact
calls to fetch each one or everything at once. Tailwind output names the
design system's colours and radii as theme utilities defined in `@theme`.

## Sub-features

- `styling:"tailwind"` with the design system loaded (the MCP): a whole
  `var(--color-x)` / `var(--radius-x)` value is `bg-x`, `text-x`,
  `border-x`, `rounded-x`; the design block puts those vars in `@theme`,
  the rest in `:root`. Names match `get_page_tokens({format:"tailwind"})`.
- `styling:"css"` (default) and the viewer's export (no library): vars stay.
- Outline over `maxChars`: per-part sizes, part calls, and one
  "Everything at once" call with the components mode the size was measured
  in and a size close to what that call returns.

## How to get to it (user POV)

- MCP: `get_html({fileId, pageId, shapeId, styling?, format?, components?,
  maxChars?})`; `get_page_tokens({format:"tailwind"})` for the theme.
- Viewer: inspector → export dialog (CSS / Tailwind), which calls
  `shapeToCode` without `library`.

## Driving it with ppv

Driven on the devenv (no ppv) with the daemon client of
[tokens.md](./tokens.md):

- Tailwind: import a card with `data-tokens` (colour and radius tokens) and a
  library colour, then
  `c.sh r5-tw get_html '{"fileId":…,"shapeId":…,"styling":"tailwind"}'` and
  the same without `styling`. Compile and compare with real Tailwind 4.2.2,
  offline: `npx tsx tmp/verify/followups-dec/b80606c/tw.mts <tw-answer.md>
  <css-answer.md> <label>` (writes `tw/<label>.compiled.css`, both pages and
  screenshots, prints computed differences). Single classes:
  `npx tsx …/twcands.mts '<@theme body>' <class>…`.
- Viewer path: `npx tsx …/viewer-probe.mts <fileId> <pageId> <shapeId>`.
- Outline: `get_html` on file `51ce6761-c888-819e-8008-ffd595bdb6fc`, page
  `125029ac-fafc-80d1-8007-86f30ec4ad2f`, board
  `32694201-9fe2-544a-8c1b-c497c25c034b` (Dashboard Overview, ~1000 layers;
  read only), then the "Everything at once" call it prints; compare the
  stated size with the answer's length. Repeat with `components:"inline"`,
  `styling:"tailwind"`, `format:"jsx"`.

## Gotchas

- Names Tailwind already reads as another utility after the prefix keep the
  `var()` form and stay in `:root` (since `fbafee8`): radius `s`, `e`, `t`,
  `r`, `b`, `l`, `ss`…`bl`, `full`, `none` (`rounded-[var(--radius-s,6px)]`);
  colour `center`, `left`, `cover`, `solid`, `x`, … At `b80606c` `rounded-s`
  compiled to two rules (start corners 4 px). Find collisions with the real
  compiler: `npx tsx tmp/verify/followups-dec/8ca77ba/collide.mts` (prints
  every `<prefix>-<name>` that compiles to more than its one declaration);
  at `8ca77ba` only `inherit`, `current`, `transparent` remain untreated.
- `rounded-sm/md/lg/xl` and colours like `white`, `fg-primary`, `brandInk`
  are theme utilities: the `@theme` var overrides Tailwind's default, one rule
  each.
- A radius-0 token (`radius.none`) gives no class at all (0 is the default).
- A `border` shorthand stays an arbitrary property
  (`[border:1px_solid_var(--color-text,#111827)]`), not `border-text`.
- The page outline (no `shapeId`) still states a lower bound: "over 460k"
  for a 562k answer; a board's outline is within ~2 %.
- Last proof run (2026-12-08, `b80606c`, devenv): outline pass (150k stated
  / 147k returned; inline 163k / 160k; tailwind 163k / 161k; jsx 154k /
  152k), Tailwind fail on side-keyword radius names, viewer and CSS output
  unchanged.
- Last proof run (2026-12-08, `8ca77ba`, devenv): Tailwind pass. A card with
  radius s/m/l/sm/md/lg/xl/full/none/t/card and 9 colour tokens, compiled
  with Tailwind 4.2.2 (`…/8ca77ba/tw.mts`), draws the same radii and colours
  as the CSS answer (only 0-width border-style differs, preflight); the
  Dashboard Overview board in `components:"inline"` too (1116 elements, no
  rect/radius/colour difference). Viewer path keeps `var()` classes, no
  `@theme`. Outline 150k / 147,245 (+1.9 %), tailwind 163k / 160,936.
  The `components:"reference"` tailwind and css answers define different
  templates, so `tw.mts` cannot compare them element by element.
