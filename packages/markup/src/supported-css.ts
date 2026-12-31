/**
 * The CSS the writer accepts, per mode, as data. `patch` is derived from
 * the planner's own tables (`PROP_GROUP` in map.ts, `TEXT_PROPS` in
 * dialect.ts), so it cannot drift from what `planMarkupPatch` maps. `import`
 * describes html-to-penpot's builder (see its AGENTS.md).
 */
import { TEXT_PROPS } from './dialect.ts';
import { PROP_GROUP, type CssGroup } from './map.ts';

export interface CssSupportRow {
  /** CSS properties of the row. */
  props: string[];
  /** What they become in Penpot. */
  penpot: string;
  /** Restrictions. */
  notes?: string;
}

const GROUP_INFO: Record<CssGroup, { penpot: string; notes?: string }> = {
  fills: {
    penpot: 'fills (bottom layer first)',
    notes:
      "colours, linear/radial-gradient (angles drawn as the user's renderer draws them), url(penpot-media:<id>) of an image in the file; conic-gradient and other layers Penpot cannot draw are dropped (warned, the rest written); repeating-*-gradient drawn once (warned); an image's background-size cover (cropped) or 100% 100% (stretched) is kept, other sizes and background-position are inert (warned)",
  },
  stroke: { penpot: 'first stroke (inner/center)', notes: 'other strokes are kept as they are' },
  outline: {
    penpot: 'a new outer stroke after the border',
    notes:
      'as the import does; read back as a box-shadow ring (first stroke) or data-strokes; outline-offset warned',
  },
  shadow: {
    penpot: 'shadow list',
    notes: 'outer `0 0 0 Npx color` = outer stroke; hidden shadows kept',
  },
  radius: { penpot: 'r1..r4', notes: '1–4 values, %, longhands' },
  opacity: { penpot: 'opacity' },
  blend: { penpot: 'blendMode' },
  blur: { penpot: 'blur (filter), backgroundBlur (backdrop-filter)', notes: 'only blur()' },
  overflow: { penpot: 'showContent (clip)', notes: 'hidden | visible' },
  layout: {
    penpot: 'flex layout',
    notes: 'display:flex|grid|none; turning a board into a grid is refused (use import)',
  },
  gap: { penpot: 'layoutGap', notes: 'flex/grid boards only; a var() per value' },
  padding: {
    penpot: 'layoutPadding',
    notes: 'flex/grid boards only; a var() per side (as import); px, rem or calc()',
  },
  'grid-tracks': {
    penpot: 'grid tracks',
    notes:
      'a new count adds/removes tracks at the end; children of cut cells are re-placed (warned)',
  },
  'item-margin': {
    penpot: 'layoutItemMargin',
    notes: 'children of flex/grid boards only (error elsewhere)',
  },
  'item-minmax': {
    penpot: 'layoutItemMin*/Max*',
    notes:
      "px; a new layer's % is resolved as import does (fill axis: against the parent's content box, noted; width:<px>;max-width:100% clamped = fill capped at the length); outside flex/grid: not stored, the layer keeps the clamped box (warned)",
  },
  'item-align': { penpot: 'layoutItemAlignSelf', notes: 'not inside grid cells' },
  'item-z': { penpot: 'layoutItemZIndex' },
  'item-absolute': {
    penpot: 'layoutItemAbsolute / geometry',
    notes: 'new elements in a plain board need position:absolute',
  },
  'grid-cell': {
    penpot: 'grid cell',
    notes:
      'grid-row / grid-column / grid-area place or move a child; justify-self refused in patch mode',
  },
  geometry: {
    penpot: 'x, y, width, height, rotation (measured)',
    notes:
      '% sizes only inside flex/grid; translate() for page-level layers; matrix() / rotate(Ndeg) / scaleX(-1): rotation (clockwise) and flips, children of a rotated board in its unrotated frame',
  },
  'sizing-infer': {
    penpot: 'fill sizing',
    notes:
      'flex:1 / width:100% on a flex child; a new grid child without a size fills the axes its cell stretches',
  },
  ignore: { penpot: '(ignored)' },
};

/** Patch mode: every property the planner maps, grouped. */
export function patchCssTable(): CssSupportRow[] {
  const byGroup = new Map<CssGroup, string[]>();
  for (const [prop, group] of Object.entries(PROP_GROUP)) {
    const list = byGroup.get(group) ?? [];
    list.push(prop);
    byGroup.set(group, list);
  }
  const rows: CssSupportRow[] = [...byGroup].map(([group, props]) => ({
    props: props.sort(),
    ...GROUP_INFO[group],
  }));
  rows.push({
    props: [...TEXT_PROPS].sort(),
    penpot: 'text content (paragraph / leaf attributes)',
    notes:
      'on the <p>/<span> inside a data-type="text" element; white-space:nowrap = auto-width; list-style-type disc / none (bullets, Penpot ≥ 2.21); fonts resolved against Penpot fonts (substitutions warned); a <span> background, vertical-align or box property is dropped (warned)',
  });
  return rows;
}

/** Everything else in patch mode. */
const PATCH_REFUSED =
  'Any other property (float, transition, animation, …) is skipped with a warning naming layer, property and value; the rest of the patch is written.';

/** Import mode: what html-to-penpot's builder maps (Chromium lays out, boxes are copied). */
export const IMPORT_CSS: CssSupportRow[] = [
  {
    props: ['display:flex', 'flex-*', 'gap', 'justify-*', 'align-*', 'padding'],
    penpot: 'flex layout',
    notes: 'children become layout items (fill/fix/auto sizing, min/max, margins, align-self)',
  },
  {
    props: ['display:grid', 'grid-template-*', 'grid-area', 'grid-row/column', 'grid-auto-*'],
    penpot: 'grid layout + cells',
    notes: 'minmax() → its max (warned)',
  },
  {
    props: ['position:absolute', 'left/top/right/bottom/inset', 'z-index'],
    penpot: 'absolute children / layer order; insets → constraints',
    notes: 'kept where the browser draws them; a containing block other than the parent is warned',
  },
  {
    props: ['width', 'height', 'min-*', 'max-*', 'margin', '%'],
    penpot: 'geometry (Chromium layout copied)',
    notes:
      "margins only through layout; a max-* clamp keeps the browser's box; min/max of flex/grid children → layoutItemMin*/Max* (px; % resolved, noted)",
  },
  {
    props: ['background', 'background-color', 'background-image'],
    penpot: 'fills',
    notes:
      "colours, linear/radial gradients (angles drawn as the user's renderer draws them); url()/conic/background-size warned",
  },
  {
    props: ['border*', 'outline', 'box-shadow'],
    penpot: 'strokes (border inner, outline outer) / shadows',
    notes:
      'per-side widths kept; mixed side colours warned; patch: the first stroke is CSS, the others data-strokes; an outline a patch adds is an outer stroke after the border',
  },
  { props: ['border-radius'], penpot: 'r1..r4', notes: '% against min(w,h)' },
  {
    props: ['opacity', 'mix-blend-mode', 'visibility:hidden', 'overflow'],
    penpot: 'opacity, blendMode, hidden, clip',
  },
  {
    props: ['filter: blur()/drop-shadow()', 'backdrop-filter: blur()'],
    penpot: 'blur, shadow, background blur',
    notes: 'other filter functions warned',
  },
  {
    props: ['transform: rotate/translate', 'scale/skew'],
    penpot: 'rotation, position',
    notes: 'scale/skew approximated (warned)',
  },
  {
    props: [
      'font-family',
      'font-size',
      'font-weight',
      'font-style',
      'line-height',
      'letter-spacing',
      'text-align',
      'direction',
      'text-decoration',
      'text-transform',
      'color',
      'white-space',
      'text-shadow',
    ],
    penpot: 'text content, grow type, shadows',
    notes: 'Penpot/Google fonts; unknown families substituted (warned)',
  },
  {
    props: ['object-fit'],
    penpot: 'image fill transform',
    notes: '<img src="penpot-media:<id>"> after upload_media',
  },
  {
    props: ['<svg>'],
    penpot: 'clipping board (the svg box, no fill) of paths/rects/ellipses placed by the viewBox',
    notes:
      'unnamed children: "<svg name> path"; data-type="path" on a one-path svg: a bare path; data-type="group": a group',
  },
  {
    props: ['list-style', '::marker'],
    penpot: 'marker text layers',
    notes: 'where Chromium draws them (warned); none by default (preflight)',
  },
];

const IMPORT_DROPPED =
  'Dropped with a warning: ::before/::after, conic-gradient, url() backgrounds, clip-path, mask, transitions, animations, currentColor in borders.';

/** Markdown for `penpot://supported-css`. */
export function supportedCssMarkdown(): string {
  const table = (rows: CssSupportRow[]) =>
    [
      '| CSS | Penpot | Notes |',
      '| --- | --- | --- |',
      ...rows.map((r) => `| ${r.props.join(', ')} | ${r.penpot} | ${r.notes ?? ''} |`),
    ].join('\n');
  return [
    '# CSS accepted by write_markup',
    '',
    'Generated from the writer’s own tables. Every declaration that cannot be written is reported: most as a warning naming layer, property and value, the rest of the write going through; a few that Penpot cannot hold at all (a stroke on a group, a `<style>` block in a patch…) as an error that writes nothing.',
    '',
    '## patch (edit what get_html({editable:true}) returned)',
    '',
    'Only declarations whose text changed are read, so anything get_html emitted round-trips.',
    '',
    table(patchCssTable()),
    '',
    PATCH_REFUSED,
    '',
    '## import (plain web HTML → new layers)',
    '',
    table(IMPORT_CSS),
    '',
    IMPORT_DROPPED,
  ].join('\n');
}
