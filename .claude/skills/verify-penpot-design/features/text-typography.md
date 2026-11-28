# Text and typography

Text written by the LLM reads and looks the same in Penpot: every word
survives, each run keeps its font, size, weight and colour, fonts resolve to
real Penpot fonts (not the default fallback), and text styles that the design
names as typographies are linked to library typographies.

## Sub-features

- `text-content` keeps every word, including text next to inline elements
  (`$24<span>/month</span>`).
- `text-runs` keeps mixed styles within one paragraph.
- `text-fonts` sets `fontId` and `fontVariantId` for every leaf (`gfont-inter`
  for Inter).
- `text-typography` links text to a library typography (`Heading/L`).
- `text-complete` stores position-data so the text is final without anyone
  opening the page.

## How to get to it (user POV)

- Ask the agent to build a design with headings and prices: it calls
  `write_markup` (import).
- Ask the agent to change a label: it calls `write_markup` (patch) or `edit`
  (`set` with `props.text`).

## Driving it with ppv

Preconditions:

- `ppv doctor` prints `DOCTOR OK`.
- A fresh run: `R=$($P new-run text)`.

- **Seed and record the before state.** Run `$P play $R $F/pricing-card/seed.json`
  and `$P snapshot $R before`. Set `legacy` and board `Legacy note` exist; the
  `pricing-card` spec's `preserve` checks need this snapshot.
- **Build the design.** Run `$P play $R $F/pricing-card/steps.json` and
  `$P snapshot $R after`. The steps add typography `Heading/L` (`library`
  `add-typography`), import the card, then link `Plan name` to it
  (`library` `apply-typography`).
- **Read the MCP warnings.** Open
  the last `tmp/verify/$R/NN-write_markup.response.md` (`05-` after the seed)
  and read its `warnings (N):` list. A perfect run has no dropped-text or
  font-substitution warning. The import says `data-typography="Heading/L"`
  is not resolved; the `apply-typography` step after it does that.
- **Render both.** Run `$P render $R "Pricing card" card`,
  `$P reference $R $F/pricing-card/design.html` and
  `$P compare $R reference.png render-card.png card`. `$24` appears in both
  images.
- **Open the editor.** Run `$P editor $R` (after the snapshot). Prints
  `EDITOR PASS`.
- **Audit.** Run
  `$P audit $R $F/pricing-card/spec.json after generic.fonts,generic.text,generic.layer-names,layer.Plan name,layer.Price,typographies.,visual.`.
  Every line reads `PASS`, including `layer.Price.content` (`$24/month`) and
  `visual.card`.

## Gotchas

- Last proof run (2026-11-28, MCP `64d4c02`, run `20261128-074258-text-v2`,
  `AUDIT FAIL 11/12`): every text line passed: fonts resolve to
  `gfont-inter`, `$24/month` is whole, texts carry position-data, layer names
  are the design's, and `Heading/L` exists and is linked to `Plan name`.
  `visual.card` failed at 6.07 %; the causes are layout ones (see
  layout-geometry.md): the rotated badge makes `Header` taller, and texts are
  stored at `ceil(width) + 1` as Penpot does.
- `write_markup` import does not resolve `data-typography` (it warns);
  `library` `apply-typography` links it. The write guide says patch applies
  `data-typography`; no journey drives that yet.
- If the MCP warns that a font could not load, check `mcp-stderr.log` before
  blaming the network.
- `ppv editor` fills in missing position-data. Audit a snapshot taken before
  it, or this check passes for the wrong reason.
- The `screenshot` image from the MCP is Penpot's render only when its caption
  says "Rendered by Penpot"; an `APPROXIMATE` caption means penpot-tools'
  converter drew it.