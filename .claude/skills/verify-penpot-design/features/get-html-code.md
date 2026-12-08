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

- Radius token names that are Tailwind side keywords (`s`, `e`, `t`, `r`,
  `b`, `l`, `ss`, `se`, `es`, `ee`, `tl`, `tr`, `br`, `bl`) compile to two
  rules: `rounded-s` is `border-radius: var(--radius-s)` and then
  `border-start-start/end-start-radius: 0.25rem`, so the start corners are
  4 px whatever the token says (`rounded-l`: the left corners). Proof
  2026-12-08 at `b80606c`: radius.s = 6 drew `4px 6px 6px 4px`, radius.l =
  20 drew `4px 20px 20px 4px`; the pre-change `rounded-[var(--radius-s,6px)]`
  drew 6 px on every corner.
- Colour names do not collide in the cases tried (`text-base`, `text-xs`
  give the colour once `--color-base` / `--color-xs` exist).
- A `border` shorthand stays an arbitrary property
  (`[border:1px_solid_var(--color-text,#111827)]`), not `border-text`.
- The page outline (no `shapeId`) still states a lower bound: "over 460k"
  for a 562k answer; a board's outline is within ~2 %.
- Last proof run (2026-12-08, `b80606c`, devenv): outline pass (150k stated
  / 147k returned; inline 163k / 160k; tailwind 163k / 161k; jsx 154k /
  152k), Tailwind fail on side-keyword radius names, viewer and CSS output
  unchanged.
