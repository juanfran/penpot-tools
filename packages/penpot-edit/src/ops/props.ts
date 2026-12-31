/**
 * `set`, `rename`, `hide/show`, `lock/unlock`. One `mod-obj` per shape with
 * only the attributes that change. Values are checked with penpot-model's
 * shape attribute schemas before anything is emitted.
 */
import { formatIssues, shapeAttrSchemas, type Change } from '@penpot-tools/penpot-model';
import {
  parseFontStyle,
  parseFontWeight,
  PENPOT_TEXT_DEFAULTS,
  penpotFontCatalog,
  type FontCatalog,
} from '@penpot-tools/penpot-text';
import { deepEqual, inComponentCopy, ROOT_ID, type ShapeRecord } from '../apply/util.ts';
import { layerRename } from '../components/create.ts';
import { ComponentError, findRefShape } from '../components/model.ts';
import { newGridCells, reorderGridChildren, resizeGridTracks } from '../layout/grid-cells.ts';
import {
  calculateFlexParams,
  calculateGridParams,
  type FlexParams,
  type ParamShape,
  stackAxis,
} from '../layout/params.ts';
import { COPY_BULLETS_NOTE, losesBullets } from './bullets.ts';
import { PageQuery, shapeText } from '../find/find.ts';
import {
  mapTextNodes,
  pickFamily,
  pickWeight,
  writeTextAttrs,
  type TextWriteResult,
} from '../tokens/text.ts';
import type { ReplicaFile, Uuid } from '../types.ts';
import { PlanContext } from './context.ts';
import { buildExport, type ExportInput } from './prototype.ts';
import { resizeLayer } from './resize.ts';
import { DEFAULT_STROKE, expandSetAliases, fill, px, stroke } from './set-aliases.ts';
import {
  fixFlexSizing,
  flowsReversed,
  hasLayout,
  isCol,
  isFlex,
  isGrid,
  layoutItemCleanup,
} from './tree.ts';
import { checkPluginData, pluginDataEdits, type PluginDataInput } from '../plugin-data.ts';

type Rec = Record<string, unknown>;

const CONTAINER_KEYS = [
  'layout',
  'layoutFlexDir',
  'layoutGap',
  'layoutGapType',
  'layoutWrapType',
  'layoutPadding',
  'layoutPaddingType',
  'layoutJustifyContent',
  'layoutJustifyItems',
  'layoutAlignContent',
  'layoutAlignItems',
  'layoutGridDir',
  'layoutGridRows',
  'layoutGridColumns',
] as const;

const ITEM_KEYS = [
  'layoutItemHSizing',
  'layoutItemVSizing',
  'layoutItemMinW',
  'layoutItemMaxW',
  'layoutItemMinH',
  'layoutItemMaxH',
  'layoutItemAlignSelf',
  'layoutItemAbsolute',
  'layoutItemZIndex',
  'layoutItemMargin',
  'layoutItemMarginType',
] as const;

const PLAIN_KEYS = [
  'name',
  'hidden',
  'blocked',
  'fills',
  'strokes',
  'shadow',
  'blur',
  'backgroundBlur',
  'opacity',
  'blendMode',
  'r1',
  'r2',
  'r3',
  'r4',
  'constraintsH',
  'constraintsV',
  'proportionLock',
  'fixedScroll',
  'showContent',
  'hideFillOnExport',
] as const;

/** Text style keys: written into the paragraphs and runs of a text's content. */
export const FONT_KEYS = [
  'fontFamily',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'lineHeight',
  'letterSpacing',
  'textTransform',
  'textDecoration',
  'textAlign',
  'textDirection',
  'listStyleType',
  'verticalAlign',
] as const;

/** The ones a library typography does not hold: setting them keeps it linked. */
const NOT_TYPOGRAPHY = new Set([
  'textDecoration',
  'textAlign',
  'textDirection',
  'listStyleType',
  'verticalAlign',
]);

/** Every key `set` accepts, documented in README.md. */
export const SET_KEYS: readonly string[] = [
  ...PLAIN_KEYS,
  'shadows',
  'radius',
  'text',
  ...FONT_KEYS,
  'growType',
  'appliedTokens',
  ...CONTAINER_KEYS,
  ...ITEM_KEYS,
  'exports',
  'hideInViewer',
  // of a text: its fills
  'color',
  // the colour of its strokes, the rest of them kept
  'stroke',
  // one side of `layoutGap`
  'rowGap',
  'columnGap',
  // geometry: resized (`resizeLayer`) / mirrored by the planner (`setFlips`), not plain attributes
  'width',
  'height',
  'flipX',
  'flipY',
  'grids',
  'pluginData',
];

const RADIUS_TYPES = new Set(['rect', 'frame', 'image']);

/** The applied-token keys an attribute set by value unapplies (Penpot `shape-attr->token-attrs`). */
export const TOKEN_KEYS_OF: Record<string, string[]> = {
  fills: ['fill'],
  strokes: ['strokeColor', 'strokeWidth'],
  stroke: ['strokeColor'],
  r1: ['r1'],
  r2: ['r2'],
  r3: ['r3'],
  r4: ['r4'],
  opacity: ['opacity'],
  shadow: ['shadow'],
  layoutGap: ['rowGap', 'columnGap'],
  rowGap: ['rowGap'],
  columnGap: ['columnGap'],
  layoutPadding: ['p1', 'p2', 'p3', 'p4'],
  layoutItemMargin: ['m1', 'm2', 'm3', 'm4'],
  layoutItemMinW: ['layoutItemMinW'],
  layoutItemMaxW: ['layoutItemMaxW'],
  layoutItemMinH: ['layoutItemMinH'],
  layoutItemMaxH: ['layoutItemMaxH'],
  // Penpot `shape-attr->token-attrs`: a text attribute also unapplies the typography token
  fontSize: ['fontSize', 'typography'],
  fontFamily: ['fontFamily', 'typography'],
  fontWeight: ['fontWeight', 'typography'],
  fontStyle: ['fontWeight', 'typography'],
  lineHeight: ['lineHeight', 'typography'],
  letterSpacing: ['letterSpacing', 'typography'],
  textTransform: ['textCase', 'typography'],
  textDecoration: ['textDecoration', 'typography'],
};

/** Penpot's `initial-flex-layout` / `initial-grid-layout` (data/workspace/shape_layout.cljs). */
const LAYOUT_DEFAULTS: Record<'flex' | 'grid', Rec> = {
  flex: {
    layoutFlexDir: 'row',
    layoutGapType: 'multiple',
    layoutGap: { rowGap: 0, columnGap: 0 },
    layoutAlignItems: 'start',
    layoutJustifyContent: 'start',
    layoutAlignContent: 'stretch',
    layoutWrapType: 'nowrap',
    layoutPaddingType: 'simple',
    layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
  },
  grid: {
    layoutGridDir: 'row',
    layoutGapType: 'multiple',
    layoutGap: { rowGap: 0, columnGap: 0 },
    layoutAlignItems: 'start',
    layoutJustifyItems: 'start',
    layoutAlignContent: 'stretch',
    layoutJustifyContent: 'stretch',
    layoutPaddingType: 'simple',
    layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
    layoutGridCells: {},
    layoutGridRows: [],
    layoutGridColumns: [],
  },
};

/** Checked props → the CSS names some of their keys came from (`fills` ← `background`). */
const ALIASED = new WeakMap<Rec, Map<string, string>>();

/** Normalize and validate `props` once (shape-independent). Throws through `ctx.fail`. */
export function checkSetProps(ctx: PlanContext, props: unknown): Rec {
  if (!props || typeof props !== 'object' || Array.isArray(props))
    ctx.fail('props: expected an object');
  const x = expandSetAliases(props as Rec, SET_KEYS);
  if (x.errors.length) ctx.fail(x.errors.join('; '));
  if (x.read.length) ctx.warn(`props read as Penpot attributes: ${x.read.join(', ')}`);
  const p = x.props;
  if (x.aliased.size) ALIASED.set(p, x.aliased);
  if (p['shadows'] !== undefined) {
    if (p['shadow'] !== undefined) ctx.fail('props: give either shadow or shadows, not both');
    p['shadow'] = p['shadows'];
    delete p['shadows'];
  }
  for (const k of ['width', 'height']) {
    if (p[k] === undefined) continue;
    const n = px(p[k]);
    if (n === undefined || n <= 0) ctx.fail(`props.${k}: expected a size > 0 px`);
    p[k] = n;
  }
  if (p['color'] !== undefined) {
    if (p['fills'] !== undefined) ctx.fail('props: give either color or fill, not both');
    const f = fill(p['color']);
    if (typeof f === 'string') ctx.fail(`props.color: ${f}`);
    p['color'] = (f as Rec)['fills'];
  }
  const badStroke = readStroke(p);
  if (badStroke) ctx.fail(badStroke);
  if (p['radius'] !== undefined) {
    const r = p['radius'];
    const four = typeof r === 'number' ? [r, r, r, r] : r;
    if (
      !Array.isArray(four) ||
      four.length !== 4 ||
      four.some((x) => typeof x !== 'number' || x < 0)
    ) {
      ctx.fail('props.radius: expected a number >= 0 or [r1, r2, r3, r4]');
    }
    (four as number[]).forEach((x, i) => (p[`r${i + 1}`] ??= x));
    delete p['radius'];
  }
  if (p['exports'] !== undefined && p['exports'] !== null) {
    if (!Array.isArray(p['exports']))
      ctx.fail('props.exports: expected a list of {type, scale?, suffix?} ([] = none)');
    p['exports'] = (p['exports'] as ExportInput[]).map((e, i) =>
      buildExport(ctx, e, `props.exports[${i}]`),
    );
  }
  if (p['hideInViewer'] !== undefined && typeof p['hideInViewer'] !== 'boolean')
    ctx.fail('props.hideInViewer: expected a boolean');
  for (const k of ['flipX', 'flipY'])
    if (p[k] !== undefined && typeof p[k] !== 'boolean')
      ctx.fail(`props.${k}: expected true or false (the layer is mirrored to match)`);
  if (p['grids'] !== undefined) p['grids'] = normalizeGrids(ctx, p['grids']);
  if (p['pluginData'] !== undefined) checkPluginData(ctx, p['pluginData'], 'props.pluginData');
  if (p['text'] !== undefined && typeof p['text'] !== 'string')
    ctx.fail('props.text: expected a string');
  checkFontProps(ctx, p);
  if (p['name'] !== undefined && (typeof p['name'] !== 'string' || !(p['name'] as string).trim())) {
    ctx.fail('props.name: expected a non-empty string');
  }
  if (p['appliedTokens'] !== undefined) {
    const t = p['appliedTokens'];
    if (!t || typeof t !== 'object' || Array.isArray(t))
      ctx.fail('props.appliedTokens: expected { attr: tokenName | null }');
    for (const [k, v] of Object.entries(t as Rec)) {
      if (v !== null && typeof v !== 'string')
        ctx.fail(`props.appliedTokens.${k}: expected a token name or null`);
    }
  }
  const errors: string[] = [];
  for (const [k, v] of Object.entries(p)) {
    if (k === 'text' || k === 'appliedTokens' || k === 'pluginData' || v === null) continue;
    if ((FONT_KEYS as readonly string[]).includes(k)) continue;
    const schema = shapeAttrSchemas[k];
    if (!schema) continue;
    const r = schema.safeParse(v, { reportInput: true });
    if (!r.success) for (const m of formatIssues(r.error)) errors.push(`props.${k}: ${m}`);
  }
  if (errors.length) ctx.fail(errors.join('; '));
  return p;
}

/** Read `p.stroke` in place: its colour, or a whole border as `strokes`. Returns what is wrong. */
export function readStroke(p: Rec): string | undefined {
  if (p['stroke'] === undefined) return undefined;
  if (p['strokes'] !== undefined) return 'props: give either stroke or border / strokes';
  const st = stroke(p['stroke']);
  if (typeof st === 'string') return `props.stroke: ${st}`;
  if ('color' in st) p['stroke'] = st.color;
  else {
    p['strokes'] = st.strokes;
    delete p['stroke'];
  }
  return undefined;
}

/** The strokes of `s` in `color`, the rest of each kept; one of 1px inside when it has none. */
export function recolourStrokes(ctx: PlanContext, s: ShapeRecord, color: Rec): Rec[] {
  const had = (s['strokes'] as Rec[] | undefined) ?? [];
  if (had.some((st) => st['strokeColorGradient'] || st['strokeImage']))
    ctx.warn(
      `${ctx.describe(s.id as Uuid)}: stroke replaced a gradient or image stroke by the colour`,
    );
  return (had.length ? had : [DEFAULT_STROKE]).map((st: Rec) => {
    const {
      strokeColorGradient: _g,
      strokeImage: _i,
      strokeColorRefId: _r,
      strokeColorRefFile: _f,
      ...kept
    } = st;
    return { ...kept, ...color };
  });
}

/**
 * `stroke` / `strokes` of a group: Penpot draws none on it, and its editor
 * edits those of the layers inside (`type->read-mode` in
 * `options/shapes/multiple.cljs`: nested groups open, boards and booleans
 * whole, images out). A colour goes to the ones with a stroke, or to all when
 * none has one.
 */
export function setGroupStrokes(ctx: PlanContext, id: Uuid, props: Rec): void {
  const inside = (g: Uuid): Uuid[] =>
    ctx.children(g).flatMap((k) => {
      const type = ctx.need(k).type;
      return type === 'group' ? inside(k) : type === 'image' ? [] : [k];
    });
  const all = inside(id);
  const stroked = all.filter((k) => (ctx.need(k)['strokes'] as Rec[] | undefined)?.length);
  const ids = 'stroke' in props && stroked.length ? stroked : all;
  for (const k of ids) applySetProps(ctx, k, props);
  const shown = ids.slice(0, 5).map((k) => ctx.describe(k));
  ctx.warn(
    `${ctx.describe(id)} is a group, and Penpot draws no stroke on a group: ` +
      (ids.length
        ? `set on ${ids.length} layer${ids.length === 1 ? '' : 's'} inside, as its editor does: ${shown.join(', ')}${ids.length > 5 ? ` and ${ids.length - 5} more` : ''}`
        : 'nothing inside takes one'),
  );
}

/** Apply already-checked props to one shape. */
export function applySetProps(
  ctx: PlanContext,
  id: Uuid,
  props: Rec,
  opts: { catalog?: FontCatalog } = {},
): void {
  const s = ctx.need(id);
  if ('color' in props) {
    if (s.type !== 'text')
      ctx.fail(
        `props.color: ${ctx.describe(id)} is a ${typeName(s)}, and color is the colour of a text; its paint is fill`,
      );
    const { color, ...rest } = props;
    props = { ...rest, fills: color };
    ALIASED.set(props, new Map([['fills', 'color']]));
  }
  const gaps = (['rowGap', 'columnGap'] as const).filter((k) => k in props);
  if (gaps.length) props = withGaps(s, props);
  if (s.type === 'group' && ('stroke' in props || 'strokes' in props)) {
    const { stroke: color, strokes, ...rest } = props;
    setGroupStrokes(ctx, id, color ? { stroke: color } : { strokes });
    const names = ALIASED.get(props);
    props = rest;
    if (names) ALIASED.set(props, names);
  }
  const recolour = 'stroke' in props;
  if (recolour) {
    const { stroke: color, ...rest } = props;
    const names = ALIASED.get(props);
    props = { ...rest, strokes: recolourStrokes(ctx, s, color as Rec) };
    if (names) ALIASED.set(props, names);
  }
  // A CSS `background` colour stands for a solid fill: on a layer painted by
  // an image or a gradient it would silently drop that paint.
  const bg = ALIASED.get(props)?.get('fills');
  if (bg && s.type !== 'text') {
    const fills = (s['fills'] as Rec[] | undefined) ?? [];
    if (fills.some((f) => f['fillImage'] || f['fillColorGradient']))
      ctx.fail(
        `props.${bg}: ${ctx.describe(id)} is painted by an image or gradient fill, which ${bg} would replace; give fills (the whole list) to replace it`,
      );
  }
  warnLost(ctx, id, s, props, bg);
  const attrs: Rec = {};
  /** Props set by value (they unapply the tokens on those attributes). */
  const byValue = new Set<string>();
  const skip = (key: string, why: string) =>
    ctx.warn(`${key} not set on ${ctx.describe(id)}: ${why}`);
  for (const k of PLAIN_KEYS) {
    if (!(k in props)) continue;
    if (/^r[1-4]$/.test(k) && !RADIUS_TYPES.has(String(s.type))) {
      skip(k, `a ${String(s.type)} has no corner radius`);
      continue;
    }
    // a text is painted by the fills of its runs: see writeText below
    if (k === 'fills' && s.type === 'text') continue;
    if ((k === 'showContent' || k === 'hideFillOnExport') && s.type !== 'frame') {
      skip(k, 'only boards have it');
      continue;
    }
    attrs[k] = props[k];
    byValue.add(k === 'strokes' && recolour ? 'stroke' : k);
  }
  // Penpot's editor stores a gradient / image paint at opacity 1 (import and
  // patch do too); without it the opacity is left to each renderer's default.
  if (Array.isArray(attrs['fills']))
    attrs['fills'] = (attrs['fills'] as Rec[]).map((f) =>
      (f['fillColorGradient'] || f['fillImage']) && f['fillOpacity'] === undefined
        ? { ...f, fillOpacity: 1 }
        : f,
    );
  if (Array.isArray(attrs['strokes']))
    attrs['strokes'] = (attrs['strokes'] as Rec[]).map((st) =>
      (st['strokeColorGradient'] || st['strokeImage']) && st['strokeOpacity'] === undefined
        ? { ...st, strokeOpacity: 1 }
        : st,
    );
  if ('fills' in attrs || 'strokes' in attrs) warnSvgWrapper(ctx, id, s, attrs);
  // Penpot `fixed-scroll?`: only a layer directly in a board (not on the
  // canvas, not inside a group) stays put while its board scrolls in view mode
  if (props['fixedScroll'] === true && (s.frameId === ROOT_ID || s.parentId !== s.frameId))
    ctx.warn(
      `fixedScroll set on ${ctx.describe(id)}, but it only takes effect on a layer directly inside a board (Penpot's "Fix when scrolling"); this one is ${s.frameId === ROOT_ID ? 'not in a board' : 'inside a group'}`,
    );
  if ('exports' in props) attrs['exports'] = props['exports'] ?? [];
  if ('grids' in props) {
    // Penpot's board options: layout grids are a board's (`frame_grid.cljs`)
    if (s.type !== 'frame') skip('grids', 'only boards have layout grids');
    else attrs['grids'] = props['grids'];
  }
  if ('pluginData' in props) emitPluginData(ctx, id, props['pluginData'] as PluginDataInput);
  if ('hideInViewer' in props) {
    if (s.type !== 'frame') skip('hideInViewer', 'only boards are listed in view mode');
    // Penpot's `change-show-in-viewer` stores the flag either way
    else attrs['hideInViewer'] = props['hideInViewer'];
  }
  // layout container
  const containerKeys = CONTAINER_KEYS.filter((k) => k in props);
  if (containerKeys.length) {
    if (s.type !== 'frame') skip(containerKeys.join(', '), 'only boards have a layout');
    else {
      const layout = 'layout' in props ? props['layout'] : s['layout'];
      if (layout === null || layout === undefined) {
        if ('layout' in props && hasLayout(s)) {
          // remove-layout: container attrs go, children lose their item data
          for (const k of [...CONTAINER_KEYS, 'layoutGridCells'])
            if (s[k] !== undefined) attrs[k] = null;
          for (const kid of ctx.children(id)) ctx.mod(kid, layoutItemCleanup(ctx.need(kid)));
        } else if (containerKeys.some((k) => k !== 'layout')) {
          skip(
            containerKeys.join(', '),
            'the board has no layout (set layout: "flex" or "grid" too)',
          );
        }
      } else {
        if (layout !== s['layout']) {
          for (const [k, v] of Object.entries(LAYOUT_DEFAULTS[layout as 'flex' | 'grid'])) {
            if (s[k] === undefined) attrs[k] = structuredClone(v);
          }
        }
        for (const k of containerKeys) {
          attrs[k] = props[k];
          for (const g of k === 'layoutGap' && gaps.length ? gaps : [k]) byValue.add(g);
        }
        if (!hasLayout(s)) ctx.layoutStarts.add(id);
        if (layout === 'flex' && !hasLayout(s)) startFlex(ctx, id, s, props, attrs);
        if (layout === 'grid' && s['layout'] !== 'grid') startGrid(ctx, id, s, props, attrs);
        if (layout === 'grid' && s['layout'] === 'grid') regrid(ctx, id, s, props, attrs);
        if (props['layoutAlignItems'] === 'stretch' && layout === 'flex')
          ctx.warn(
            `${ctx.describe(id)}: layoutAlignItems stretch resizes no child in Penpot (laid out as start); give the children fill sizing on the cross axis`,
          );
      }
    }
  }
  // layout item
  const itemKeys = ITEM_KEYS.filter((k) => k in props);
  if (itemKeys.length) {
    if (!hasLayout(ctx.parentOf(id)) && !hasLayout(s)) {
      ctx.warn(
        `${itemKeys.join(', ')} on ${ctx.describe(id)} has no effect: its parent has no flex/grid layout`,
      );
    }
    for (const k of itemKeys) {
      attrs[k] = props[k];
      byValue.add(k);
    }
    if (props['layoutItemAlignSelf'] === 'stretch') stretchSelf(ctx, id, s, props, attrs);
  }
  // text: content, fills of the runs, text style
  const fontKeys = FONT_KEYS.filter((k) => k in props);
  const textKeys = [
    ...('text' in props ? ['text'] : []),
    ...(s.type === 'text' && 'fills' in props ? ['fills'] : []),
    ...fontKeys,
    ...('growType' in props ? ['growType'] : []),
  ];
  if (textKeys.length) {
    if (s.type !== 'text') {
      if ('text' in props) skip('text', `it is a ${String(s.type)}, not a text`);
      const style = textKeys.filter((k) => k !== 'text');
      if (style.length) skip(style.join(', '), `it is a ${String(s.type)}, not a text`);
    } else {
      const r = writeText(ctx, id, s, props, fontKeys, opts.catalog);
      Object.assign(attrs, r.attrs);
      for (const k of r.byValue) byValue.add(k);
    }
  }
  // applied tokens, key by key
  const tokens = { ...(s['appliedTokens'] as Record<string, string> | undefined) };
  let tokensChanged = false;
  const given = (props['appliedTokens'] ?? {}) as Record<string, string | null>;
  for (const [attr, keys] of Object.entries(TOKEN_KEYS_OF)) {
    if (!byValue.has(attr)) continue;
    for (const k of keys) {
      if (k in tokens && !(k in given)) {
        delete tokens[k];
        tokensChanged = true;
        ctx.warn(`${ctx.describe(id)}: token on ${k} unapplied because ${attr} was set by value`);
      }
    }
  }
  for (const [k, v] of Object.entries(given)) {
    if (v === null) {
      if (k in tokens) {
        delete tokens[k];
        tokensChanged = true;
      }
    } else if (tokens[k] !== v) {
      tokens[k] = v;
      tokensChanged = true;
    }
  }
  if (Object.keys(given).some((k) => given[k] !== null)) {
    ctx.warn(
      `${ctx.describe(id)}: applied token names recorded; the shape keeps its current values until the tokens are resolved (use the tokens tool to apply with values)`,
    );
  }
  if (tokensChanged) attrs['appliedTokens'] = Object.keys(tokens).length ? tokens : null;
  const name = attrs['name'];
  delete attrs['name'];
  const constraints = { constraintsH: s['constraintsH'], constraintsV: s['constraintsV'] };
  ctx.mod(id, attrs);
  keepConstraintPlace(ctx, id, constraints);
  if (typeof name === 'string') renameLayer(ctx, id, name);
  if (itemKeys.length) fixLayoutSizing(ctx, id);
  const { width, height } = props as { width?: number; height?: number };
  if (width !== undefined || height !== undefined) resizeLayer(ctx, id, { width, height }, props);
}

/**
 * 2.21 (`generate-author-constraint-places`): a copy's layer whose constraint
 * changes, in a board of another size than its main's on that axis, keeps the
 * place it has as its own: a sync would put it through the new constraint.
 */
function keepConstraintPlace(ctx: PlanContext, id: Uuid, was: Rec): void {
  const now = ctx.need(id);
  if (!ctx.v221 || !now.shapeRef) return;
  const axes = (['constraintsH', 'constraintsV'] as const)
    .filter((k) => now[k] !== was[k])
    .map((k) => (k === 'constraintsH' ? 'width' : 'height'));
  const touched = now.touched ?? [];
  if (!axes.length || touched.includes('geometry-group')) return;
  if (hasLayout(ctx.parentOf(id)) && now['layoutItemAbsolute'] !== true) return;
  const board = ctx.shape(now.frameId as Uuid);
  if (!board?.shapeRef) return;
  const main = findRefShape(new Map([[ctx.work.id, ctx.work]]), ctx.objects(), board)?.shape;
  const size = (s: ShapeRecord) => s.selrect as unknown as Record<string, number>;
  // a library's main is not at hand: a board resized by hand has its own size
  const differs = main
    ? axes.some((k) => Math.abs(size(board)[k]! - size(main)[k]!) >= 0.01)
    : (board.touched ?? []).includes('geometry-group');
  if (!differs) return;
  ctx.emit({
    type: 'mod-obj',
    pageId: ctx.pageId,
    id,
    operations: [{ type: 'set-touched', touched: [...touched, 'geometry-group'] }],
  } as Change);
}

const typeName = (s: ShapeRecord) => (s.type === 'frame' ? 'board' : String(s.type));

/** `rowGap` / `columnGap` put in `layoutGap`, the other side as `s` has it. */
export function withGaps(s: Rec, props: Rec): Rec {
  const { rowGap, columnGap, ...rest } = props;
  return {
    ...rest,
    layoutGap: {
      ...((props['layoutGap'] ?? s['layoutGap'] ?? { rowGap: 0, columnGap: 0 }) as Rec),
      ...(rowGap !== undefined ? { rowGap } : {}),
      ...(columnGap !== undefined ? { columnGap } : {}),
    },
  };
}

/**
 * Layers a colour recolours: Penpot's plain shapes (an icon's paths, dots,
 * bools). Hidden ones too (they match once shown, as CSS `currentColor`).
 */
export const VECTOR_TYPES = new Set(['path', 'bool', 'rect', 'circle']);

/**
 * An imported `<svg>` is a paint-less clipping board around its vector
 * layers: fills / strokes (caps included) set on it paint the board, not the
 * icon, and agents target it by the svg's name. Written as asked (a board may
 * take a fill), with a warning naming the layers that draw the icon.
 */
function warnSvgWrapper(ctx: PlanContext, id: Uuid, s: ShapeRecord, attrs: Rec): void {
  if (s.type !== 'frame' || hasLayout(s)) return;
  if (((s['fills'] as unknown[] | undefined) ?? []).length) return;
  if (((s['strokes'] as unknown[] | undefined) ?? []).length) return;
  const kids = ctx.children(id);
  if (!kids.length) return;
  const vectors: Uuid[] = [];
  const allVector = (ids: readonly Uuid[]): boolean =>
    ids.every((k) => {
      const t = String(ctx.need(k).type);
      if (t === 'group') return allVector(ctx.children(k));
      if (!VECTOR_TYPES.has(t)) return false;
      vectors.push(k);
      return true;
    });
  if (!allVector(kids)) return;
  if (!vectors.some((k) => ['path', 'bool'].includes(String(ctx.need(k).type)))) return;
  const what = ['fills', 'strokes'].filter((k) => k in attrs).join(' / ');
  const shown = vectors.slice(0, 5).map((k) => ctx.describe(k));
  ctx.warn(
    `${ctx.describe(id)} is a board around vector layers (an imported <svg>'s clipping board): ${what} set on the board, not on the drawing; to paint the icon target ${vectors.length === 1 ? 'its path' : 'its layers'} ${shown.join(', ')}${vectors.length > 5 ? ` and ${vectors.length - 5} more` : ''} (ids: ${vectors.join(', ')})`,
  );
}

/**
 * What the editor's `update-layout-child` does after a layout-item edit, so a
 * board never hugs a child that fills it (Penpot collapses such a child to
 * its min size): the parent that hugs on that axis becomes fixed at its
 * current size (`fix-parent-sizing`, the same rule as `change-h/v-sizing?`),
 * and the edited board's own fill children become fixed when it now hugs
 * them (`fix-child-sizing`).
 */
function fixLayoutSizing(ctx: PlanContext, id: Uuid): void {
  const pid = ctx.parentOf(id)?.id as Uuid | undefined;
  if (pid) fixFlexSizing(ctx, pid);
  const self = ctx.shape(id);
  if (!self || !isFlex(self)) return;
  const kids = ctx
    .children(id)
    .map((c) => ctx.shape(c))
    .filter((c): c is ShapeRecord => !!c && c['layoutItemAbsolute'] !== true);
  if (!kids.length) return;
  const col = isCol(self);
  const changed: string[] = [];
  const axes = new Set<string>();
  for (const k of ['layoutItemHSizing', 'layoutItemVSizing'] as const) {
    if (self[k] !== 'auto') continue;
    const main = (k === 'layoutItemHSizing') !== col;
    // main axis: each fill child; across: only when every child fills
    const fixes = main
      ? kids.filter((c) => c[k] === 'fill')
      : kids.every((c) => c[k] === 'fill')
        ? kids
        : [];
    for (const c of fixes) {
      ctx.mod(c.id as Uuid, { [k]: 'fix' });
      changed.push(ctx.describe(c.id as Uuid));
      axes.add(k === 'layoutItemHSizing' ? 'width' : 'height');
    }
  }
  const names = [...new Set(changed)];
  if (names.length)
    ctx.warn(
      `${ctx.describe(id)} now hugs its ${[...axes].join(' and ')}: its fill children ${names.slice(0, 4).join(', ')}${names.length > 4 ? ` (+${names.length - 4} more)` : ''} are now fixed at their current size, as the Penpot editor does`,
    );
}

/** Board attributes the caller leaves to where the children are. */
const inferred = (s: ShapeRecord, props: Rec, params: Rec | undefined): Rec =>
  Object.fromEntries(
    Object.entries(params ?? {}).filter(([k]) => !(k in props) && s[k] === undefined),
  );

function setChildren(ctx: PlanContext, id: Uuid, s: ShapeRecord, shapes: Uuid[]): void {
  // a copy keeps its main's order
  if (inComponentCopy(s) || deepEqual(shapes, ctx.children(id))) return;
  ctx.emit({ type: 'reorder-children', pageId: ctx.pageId, parentId: id, shapes } as Change);
}

/** `b` covers `board` whole: a background, whatever its place in the layers. */
const covers = (b: Box, board: Box) =>
  b.x <= board.x + 1 &&
  b.y <= board.y + 1 &&
  b.x + b.width >= board.x + board.width - 1 &&
  b.y + b.height >= board.y + board.height - 1;

/**
 * A plain board becomes flex: direction, gap and padding from where its
 * children are (Penpot's "add flex layout", but the direction is the axis
 * they are stacked along, never a reversed one), a background left out, and
 * the children sorted by position along the direction, so the layout keeps
 * the order they show in. A copy keeps its order: reversed when it runs back.
 */
function startFlex(ctx: PlanContext, id: Uuid, s: ShapeRecord, props: Rec, attrs: Rec): void {
  const shape = (k: Uuid) => ctx.need(k) as unknown as ParamShape;
  const inFlow = (k: Uuid) => ctx.need(k)['layoutItemAbsolute'] !== true;
  const kids = childrenInReadingOrder(ctx, id).filter(inFlow);
  const board = s.selrect as unknown as Box;
  const front = inComponentCopy(s) ? ctx.children(id).filter(inFlow).reverse() : kids;
  const visible = front.map(shape).filter((k) => !k.hidden);
  const content = visible.filter((k) => !covers(k.selrect, board));
  const shown = content.length ? content : visible;
  let way = (props['layoutFlexDir'] ?? s['layoutFlexDir']) as FlexParams['layoutFlexDir'];
  if (!way && shown.length) {
    const angle = calculateFlexParams(shown)!.layoutFlexDir;
    way = stackAxis(shown.map((k) => k.selrect)) ?? (angle.startsWith('row') ? 'row' : 'column');
    const along = way === 'row' ? 'x' : 'y';
    if (inComponentCopy(s) && shown[0]!.selrect[along] > shown.at(-1)!.selrect[along])
      way = `${way}-reverse`;
  }
  const params = calculateFlexParams(shown, board, way);
  if (!params) return;
  if (shown.length < visible.length)
    for (const k of visible.filter((x) => !shown.includes(x)))
      ctx.warn(
        `${ctx.describe(k.id)} fills ${ctx.describe(id)} and is now an item of its layout; a background: edit set {layoutItemAbsolute:true} on it`,
      );
  Object.assign(attrs, inferred(s, props, params as unknown as Rec));
  const dir = params.layoutFlexDir;
  if (attrs['layoutWrapType'] !== 'wrap') {
    const [a, b] = dir.startsWith('row') ? (['x', 'y'] as const) : (['y', 'x'] as const);
    const at = (k: Uuid) => shape(k).selrect;
    kids.sort((p, q) => at(p)[a] - at(q)[a] || at(p)[b] - at(q)[b]);
  }
  // Penpot lays `shapes` out from its end; a reverse direction, seen from the
  // left / top, from its start
  if (!dir.endsWith('reverse')) kids.reverse();
  let i = 0;
  setChildren(
    ctx,
    id,
    s,
    ctx.children(id).map((k) => (inFlow(k) ? kids[i++]! : k)),
  );
}

/**
 * A board becomes a grid with its children in cells: the tracks given,
 * filled in reading order, else the ones the children already form
 * (Penpot's "add grid layout"; 2 × 2 for an empty board).
 */
function startGrid(ctx: PlanContext, id: Uuid, s: ShapeRecord, props: Rec, attrs: Rec): void {
  const kids = childrenInReadingOrder(ctx, id).filter((k) => {
    const c = ctx.need(k);
    return c['layoutItemAbsolute'] !== true && c['hidden'] !== true;
  });
  const params = calculateGridParams(
    kids.map((k) => ctx.need(k) as unknown as ParamShape),
    s.selrect as unknown as Box,
  );
  const tracks = {
    columns: attrs['layoutGridColumns'] as Rec[] | undefined,
    rows: attrs['layoutGridRows'] as Rec[] | undefined,
  };
  const own = !tracks.columns?.length && !tracks.rows?.length;
  if (params)
    Object.assign(
      attrs,
      inferred(s, props, {
        layoutGap: params.layoutGap,
        layoutPadding: params.layoutPadding,
        ...(own ? { layoutGridDir: params.layoutGridDir } : {}),
      }),
    );
  if (own) {
    const fr = (n: number) => Array.from({ length: n }, () => ({ type: 'flex', value: 1 }));
    tracks.columns = fr(params?.columns.length ?? 2);
    tracks.rows = fr(params?.rows.length ?? 2);
  }
  const at = (list: Uuid[][] | undefined, k: Uuid) =>
    (list ?? []).findIndex((t) => t.includes(k)) + 1;
  const board = { ...s, ...attrs, shapes: ctx.children(id) } as unknown as ShapeRecord;
  const grid = newGridCells(
    board,
    ctx.objects(),
    tracks,
    kids.map((k) =>
      own ? { id: k, row: at(params?.rows, k), column: at(params?.columns, k) } : { id: k },
    ),
    ctx.newId,
  );
  Object.assign(attrs, grid);
  setChildren(ctx, id, s, reorderGridChildren(board, grid.layoutGridCells));
}

/** A grid's track count changed: its cells follow (Penpot's add/remove track). */
function regrid(ctx: PlanContext, id: Uuid, s: ShapeRecord, props: Rec, attrs: Rec): void {
  const len = (v: unknown) => (Array.isArray(v) ? v.length : 0);
  const next: { columns?: Rec[]; rows?: Rec[] } = {};
  if (Array.isArray(props['layoutGridColumns'])) next.columns = props['layoutGridColumns'] as Rec[];
  if (Array.isArray(props['layoutGridRows'])) next.rows = props['layoutGridRows'] as Rec[];
  if (
    (!next.columns || next.columns.length === len(s['layoutGridColumns'])) &&
    (!next.rows || next.rows.length === len(s['layoutGridRows']))
  )
    return;
  const r = resizeGridTracks(s, ctx.objects(), next, ctx.newId);
  attrs['layoutGridColumns'] = r.layoutGridColumns;
  attrs['layoutGridRows'] = r.layoutGridRows;
  attrs['layoutGridCells'] = r.layoutGridCells;
  for (const w of r.warnings) ctx.warn(`grid ${ctx.describe(id)}: ${w}`);
}

/**
 * `layoutItemAlignSelf: stretch` resizes nothing in Penpot: its flex layout
 * treats it as no align-self (the board's align-items applies) and the
 * editor only offers start/center/end; a child spans the cross axis by
 * `fill` sizing. So the cross-axis sizing becomes `fill` too (as the markup
 * dialect reads `align-self: stretch`), unless the caller set it; noted
 * either way. In a grid a child's alignment is its cell's.
 */
function stretchSelf(ctx: PlanContext, id: Uuid, s: ShapeRecord, props: Rec, attrs: Rec): void {
  const parent = ctx.parentOf(id);
  const absolute = (props['layoutItemAbsolute'] ?? s['layoutItemAbsolute']) === true;
  if (!parent || absolute) return;
  if (isGrid(parent)) {
    ctx.warn(
      `${ctx.describe(id)}: layoutItemAlignSelf stretch has no effect in a grid (alignment is the cell's); set layoutItemHSizing / layoutItemVSizing: fill to fill the cell`,
    );
    return;
  }
  if (!isFlex(parent)) return;
  const key = isCol(parent) ? 'layoutItemHSizing' : 'layoutItemVSizing';
  if (key in props) {
    if (props[key] !== 'fill')
      ctx.warn(
        `${ctx.describe(id)}: layoutItemAlignSelf stretch does not stretch in Penpot (only ${key}: fill does); ${key} ${String(props[key])} kept as given`,
      );
    return;
  }
  if (s[key] === 'fill') return;
  attrs[key] = 'fill';
  ctx.warn(
    `${ctx.describe(id)}: layoutItemAlignSelf stretch → ${key}: fill too (Penpot stretches a flex child by fill sizing, not align-self)`,
  );
}

/** Validate and normalize the text style props in place. */
function checkFontProps(ctx: PlanContext, p: Rec): void {
  const positive = (k: string, allowNegative = false) => {
    const v = p[k];
    if (v === undefined) return;
    const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
    if (typeof n !== 'number' || !Number.isFinite(n) || (!allowNegative && n <= 0)) {
      ctx.fail(`props.${k}: expected a number${allowNegative ? '' : ' > 0'}`);
    }
    p[k] = n;
  };
  positive('fontSize');
  positive('lineHeight');
  positive('letterSpacing', true);
  if (p['fontFamily'] !== undefined) {
    const f = p['fontFamily'];
    if (typeof f !== 'string' || !f.trim()) ctx.fail('props.fontFamily: expected a family name');
  }
  if (p['fontWeight'] !== undefined) {
    const w = p['fontWeight'];
    const ok =
      (typeof w === 'number' && w >= 1 && w <= 1000) ||
      (typeof w === 'string' && /^(normal|bold|\d{1,4})$/i.test(w.trim()));
    if (!ok) ctx.fail('props.fontWeight: expected 100…900, "normal" or "bold"');
    p['fontWeight'] = String(parseFontWeight(w as string | number));
  }
  if (p['fontStyle'] !== undefined) {
    const st = p['fontStyle'];
    if (st !== 'normal' && st !== 'italic') ctx.fail('props.fontStyle: expected normal or italic');
  }
  for (const [k, values] of Object.entries(TEXT_WORDS))
    if (p[k] !== undefined && !values.includes(p[k] as string))
      ctx.fail(`props.${k}: expected ${values.join(' | ')}`);
}

const TEXT_WORDS: Record<string, readonly string[]> = {
  textTransform: ['none', 'uppercase', 'lowercase', 'capitalize'],
  textDirection: ['ltr', 'rtl'],
  listStyleType: ['none', 'disc'],
};

/** Style of a run that a new text or fill flattens. */
const RUN_KEYS = [
  'fills',
  'fontFamily',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'lineHeight',
  'letterSpacing',
  'textTransform',
  'textDecoration',
] as const;

/**
 * One warning when the new `text` or fill drops what the layer has: styles
 * of its runs, or all its fills but one (a `fills` list is the caller's own).
 */
export function warnLost(
  ctx: PlanContext,
  id: Uuid,
  s: ShapeRecord,
  props: Rec,
  /** The short name `fills` was given by (`fill`, `color`). */
  key?: string,
): void {
  const runs: Rec[] = [];
  if (s.type === 'text')
    mapTextNodes(s['content'], (node, kind) => {
      if (kind === 'leaf' && node['text']) runs.push(node);
      return node;
    });
  const value = (r: Rec, k: (typeof RUN_KEYS)[number]) => r[k] ?? PENPOT_TEXT_DEFAULTS[k];
  const mixed = RUN_KEYS.filter((k) =>
    runs.some((r) => !deepEqual(value(r, k), value(runs[0]!, k))),
  );
  const keep = 'to keep them, undo and patch its <span>s with write_markup';
  const lost = 'text' in props ? mixed.filter((k) => !(k in props)) : [];
  if (lost.length) {
    ctx.warn(
      `${ctx.describe(id)}: its runs differed in ${lost.join(', ')}; the new text has the first run's style only (${keep})`,
    );
    return;
  }
  if (!('fills' in props)) return;
  if (mixed.includes('fills')) {
    const colors = runs.map(
      (r) => (value(r, 'fills') as readonly Rec[])[0]?.['fillColor'] ?? 'other',
    );
    ctx.warn(
      `${ctx.describe(id)}: its runs had different fills (${[...new Set(colors)].join(', ')}), now all the same (${keep})`,
    );
    return;
  }
  const had = ((s.type === 'text' ? runs[0]?.['fills'] : s['fills']) as Rec[] | undefined) ?? [];
  if (key && had.length > 1)
    ctx.warn(
      `${ctx.describe(id)}: ${key} replaced its ${had.length} fills (to keep the others, undo and give fills: the whole list)`,
    );
}

/**
 * `text`, `fills` and the text style of a text shape, the way Penpot's editor
 * writes them (`update-text-with-function` / `update-text-attrs`): into
 * every paragraph and run of the content, dropping the shape-level fills;
 * the stored position-data keeps up (fills patched in place; anything that
 * moves glyphs clears it so the text is measured again — the MCP measures it
 * before sending, Penpot otherwise lays it out when the page opens).
 */
function writeText(
  ctx: PlanContext,
  id: Uuid,
  s: ShapeRecord,
  props: Rec,
  fontKeys: ReadonlyArray<(typeof FONT_KEYS)[number]>,
  catalog: FontCatalog = penpotFontCatalog(),
): { attrs: Rec; byValue: string[] } {
  const attrs: Rec = {};
  const byValue: string[] = [];
  let content: unknown = s['content'];
  let relayout = false;
  const step = (r: TextWriteResult) => {
    content = r.content;
    relayout ||= r.layoutChanged;
  };
  if ('text' in props) {
    content = replaceText(s, props['text'] as string);
    relayout = true;
  }
  let fills: Rec[] | undefined;
  if ('fills' in props) {
    fills = (props['fills'] as Rec[] | null) ?? [];
    content = mapTextNodes(content, (node) => ({ ...node, fills: structuredClone(fills) }));
    byValue.push('fills');
  }
  const warned = new Set<string>();
  const warn = (m: string) => {
    if (!warned.has(m)) ctx.warn(`${ctx.describe(id)}: ${m}`);
    warned.add(m);
  };
  for (const k of ['fontSize', 'lineHeight', 'letterSpacing'] as const) {
    if (!fontKeys.includes(k)) continue;
    step(writeTextAttrs(content, { [k]: String(props[k]) }));
    byValue.push(k);
  }
  const family = props['fontFamily'] as string | undefined;
  const weight = props['fontWeight'] as string | undefined;
  const style = props['fontStyle'] as 'normal' | 'italic' | undefined;
  if (family !== undefined) {
    step(
      writeTextAttrs(content, (node) => {
        const pick = pickFamily(
          [family],
          {
            fontWeight: weight ?? node['fontWeight'] ?? '400',
            fontStyle: style ?? node['fontStyle'] ?? 'normal',
          },
          catalog,
          warn,
        );
        return pick ? { ...pick } : {};
      }),
    );
    byValue.push('fontFamily');
    if (weight !== undefined) byValue.push('fontWeight');
    if (style !== undefined) byValue.push('fontStyle');
  } else if (weight !== undefined || style !== undefined) {
    step(
      writeTextAttrs(content, (node) =>
        pickWeight(
          weight ?? String(node['fontWeight'] ?? '400'),
          style ?? parseFontStyle(node['fontStyle'] as string | undefined),
          node,
          catalog,
          warn,
        ),
      ),
    );
    if (weight !== undefined) byValue.push('fontWeight');
    if (style !== undefined) byValue.push('fontStyle');
  }
  if ('textTransform' in props) {
    step(writeTextAttrs(content, { textTransform: props['textTransform'] }));
    byValue.push('textTransform');
  }
  const decoration = props['textDecoration'];
  if ('textDecoration' in props) {
    step(writeTextAttrs(content, { textDecoration: decoration }, { keepTypographyRef: true }));
    byValue.push('textDecoration');
  }
  const paragraph: Rec = {};
  for (const k of ['textAlign', 'textDirection']) if (k in props) paragraph[k] = props[k];
  const placed = mapTextNodes(content, (node, kind) =>
    kind === 'paragraph' ? { ...node, ...paragraph } : node,
  );
  if ('verticalAlign' in props) placed['verticalAlign'] = props['verticalAlign'];
  if (!deepEqual(placed, content)) {
    content = placed;
    relayout = true;
  }
  if ('listStyleType' in props)
    content = writeBullets(content, props['listStyleType'], warn, ctx.v221);
  if ('listStyleType' in props && s['shapeRef'] && losesBullets(s.touched, s['content'], content))
    warn(COPY_BULLETS_NOTE);
  const grow = props['growType'] ?? s['growType'];
  if ('growType' in props && grow !== (s['growType'] ?? 'fixed')) {
    attrs['growType'] = grow;
    relayout = true;
    const fills = (axis: string) => (props[axis] ?? s[axis]) === 'fill';
    if (
      hasLayout(ctx.parentOf(id)) &&
      ((grow === 'auto-width' && fills('layoutItemHSizing')) ||
        (grow !== 'fixed' && fills('layoutItemVSizing')))
    )
      warn(
        `growType ${String(grow)} hugs the text, so its fill sizing has no effect (to fill the width: auto-height; the height: fixed)`,
      );
  }
  attrs['content'] = content;
  warnDetached(
    ctx,
    id,
    s['content'],
    content,
    fontKeys.filter((k) => !NOT_TYPOGRAPHY.has(k)),
  );
  // Penpot's `update-text-with-function` drops the shape-level fills of texts.
  if (fills && s['fills'] !== undefined && s['fills'] !== null) attrs['fills'] = null;
  const pd = s['positionData'];
  if (relayout) {
    if (pd !== undefined && pd !== null) attrs['positionData'] = null;
    ctx.warn(
      `text ${ctx.describe(id)}: position data cleared; Penpot lays the text out again when the page is opened${grow !== 'fixed' ? ` (and resizes its ${String(grow ?? 'auto')} box)` : ''}`,
    );
  } else if ((fills || decoration) && Array.isArray(pd)) {
    attrs['positionData'] = (pd as unknown as Rec[]).map((e) => ({
      ...e,
      ...(fills ? { fills: structuredClone(fills) } : {}),
      ...(decoration ? { textDecoration: decoration } : {}),
    }));
  }
  return { attrs, byValue };
}

/** A bullet on every paragraph, or none. It hangs outside the box: nothing to measure again. */
function writeBullets(
  content: unknown,
  value: unknown,
  warn: (m: string) => void,
  v221: boolean,
): unknown {
  if (value === 'disc' && !v221) {
    warn(
      'listStyleType not written: the texts of this Penpot have no bullets (they need 2.21); put "• " in the text',
    );
    return content;
  }
  return mapTextNodes(content, (node, kind) =>
    kind === 'paragraph' && (node['listStyleType'] ?? 'none') !== value
      ? { ...node, listStyleType: value }
      : node,
  );
}

/** `typographyRefId` of the paragraphs and runs of `content`. */
function typographyRefs(content: unknown): Set<string> {
  const out = new Set<string>();
  mapTextNodes(content, (node) => {
    const ref = node['typographyRefId'];
    if (typeof ref === 'string') out.add(ref);
    return node;
  });
  return out;
}

/**
 * Setting a text style by value detaches the library typography from the
 * runs it changes (Penpot only lets you edit those fields after "detach").
 * Say which one, and how to link it again.
 */
function warnDetached(
  ctx: PlanContext,
  id: Uuid,
  before: unknown,
  after: unknown,
  fontKeys: readonly string[],
): void {
  if (!fontKeys.length) return;
  const was = typographyRefs(before);
  if (!was.size) return;
  const now = typographyRefs(after);
  const typos = (
    ctx.work.data as { typographies?: Record<string, { name?: string; path?: string }> }
  ).typographies;
  const names = [...was]
    .filter((ref) => !now.has(ref))
    .map((ref) => {
      const t = typos?.[ref];
      if (!t) return `typography ${ref}`;
      const full = t.path ? `${t.path} / ${String(t.name ?? '')}` : String(t.name ?? ref);
      return `typography "${full}"`;
    });
  if (!names.length) return;
  ctx.warn(
    `${ctx.describe(id)}: ${fontKeys.join(', ')} set by value detached it from ${names.join(', ')} (as Penpot's detach); library apply-typography links it again`,
  );
}

type TextNode = Rec & { children?: TextNode[] };

/**
 * Text content with `text`, keeping the first paragraph's and first run's
 * style. Bullets stay line by line; lines past the last one take its own.
 */
export function replaceText(s: ShapeRecord, text: string): Rec {
  const root = structuredClone((s['content'] as TextNode | null | undefined) ?? null);
  const set = root?.children?.[0];
  const para = set?.children?.[0];
  const leaf = para?.children?.[0];
  const strip = (n: TextNode | undefined): Rec => {
    if (!n) return {};
    const { children: _c, text: _t, key: _k, ...rest } = n;
    return rest;
  };
  const paraAttrs = { ...strip(para), type: 'paragraph' };
  const leafAttrs = strip(leaf);
  const bullets = (set?.children ?? []).map((p) => p['listStyleType']);
  const lineAttrs = (i: number): Rec => {
    const { listStyleType: _l, ...rest } = paraAttrs as Rec;
    const own = bullets[Math.min(i, bullets.length - 1)];
    return own === undefined ? rest : { ...rest, listStyleType: own };
  };
  const lines = text.split('\n');
  return {
    ...strip(root ?? undefined),
    type: 'root',
    children: [
      {
        ...strip(set),
        type: 'paragraph-set',
        children: lines.map((line, i) => ({
          ...lineAttrs(i),
          children: [{ ...leafAttrs, text: line }],
        })),
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// rename
// ---------------------------------------------------------------------------

/**
 * `{index}` numbers the targets in reading order when `byReadingOrder`
 * (targets from a selector, whose own order is the layer panel's, front
 * first); an explicit `ids` list keeps the order it was given in.
 */
export function renameShapes(
  ctx: PlanContext,
  ids: Uuid[],
  template: string,
  byReadingOrder = false,
): void {
  if (typeof template !== 'string' || !template.trim())
    ctx.fail('name: expected a non-empty string');
  const q = new PageQuery(ctx.work, ctx.pageId);
  // a set renamed here names its variants (they carry its name): not their own rename
  ids = ids.filter((id) => !variantOfSetIn(ctx, id, ids));
  const ordered = byReadingOrder && template.includes('{index}') ? readingOrder(ctx, ids) : ids;
  ordered.forEach((id, i) => {
    const s = ctx.need(id);
    let name = template;
    if (name.includes('{text}')) {
      let t = shapeText(s);
      if (!t) {
        const first = q
          .order()
          .find((d) => ctx.ancestors(d).includes(id) && ctx.shape(d)?.type === 'text');
        t = first ? shapeText(ctx.shape(first)) : '';
      }
      t = t.replace(/\s+/g, ' ').trim().slice(0, 80);
      if (!t) {
        ctx.warn(`${ctx.describe(id)} has no text: {text} left as its current name`);
        t = String(s.name);
      }
      name = name.replaceAll('{text}', t);
    }
    name = name
      .replaceAll('{name}', String(s.name))
      .replaceAll('{index}', String(i + 1))
      .replaceAll('{type}', String(s.type));
    renameLayer(ctx, id, name);
  });
}

/** `id` is a variant main whose set (its parent board) is one of `ids`. */
function variantOfSetIn(ctx: PlanContext, id: Uuid, ids: readonly Uuid[]): boolean {
  const s = ctx.shape(id);
  if (!s?.mainInstance || !s['variantId']) return false;
  const p = ctx.parentOf(id);
  return !!p && p['isVariantContainer'] === true && ids.includes(p.id as Uuid);
}

/**
 * Name layer `id` as the editor's rename does (`layerRename`): a main's
 * component and a variant set's mains and components follow, a variant
 * main is refused.
 */
function renameLayer(ctx: PlanContext, id: Uuid, name: string): void {
  const label = ctx.describe(id);
  let r;
  try {
    r = layerRename(ctx.work, ctx.pageId, id, name);
  } catch (err) {
    if (err instanceof ComponentError) ctx.fail(`${label}: ${err.message}`);
    throw err;
  }
  for (const n of r.names) ctx.mod(n.id, { name: n.name });
  ctx.emit(...(r.components as unknown as Change[]));
  for (const note of r.notes) ctx.warn(`${label}: ${note}`);
}

type Box = { x: number; y: number; width: number; height: number };

/**
 * `ids` in visual reading order. Each shape gets a path of positions from
 * the page root down; at every container the children are ranked the way
 * they are seen: a flex board in its visual order (left-to-right or
 * top-to-bottom, whatever the direction), a grid by cell (row, then column),
 * anything else top-to-bottom in lines, left-to-right within a line. An
 * ancestor comes before its descendants.
 */
export function readingOrder(ctx: PlanContext, ids: readonly Uuid[]): Uuid[] {
  const ranks = new Map<Uuid, Map<Uuid, number>>();
  const rankIn = (parent: Uuid): Map<Uuid, number> => {
    let r = ranks.get(parent);
    if (!r)
      ranks.set(parent, (r = new Map(childrenInReadingOrder(ctx, parent).map((k, i) => [k, i]))));
    return r;
  };
  const pathOf = (id: Uuid): number[] => {
    const chain = [...ctx.ancestors(id)].reverse().concat(id);
    const out: number[] = [];
    for (let i = 1; i < chain.length; i++) out.push(rankIn(chain[i - 1]!).get(chain[i]!) ?? 0);
    return out;
  };
  const paths = new Map(ids.map((id) => [id, pathOf(id)]));
  return [...ids].sort((a, b) => {
    const pa = paths.get(a)!;
    const pb = paths.get(b)!;
    for (let i = 0; i < Math.min(pa.length, pb.length); i++)
      if (pa[i] !== pb[i]) return pa[i]! - pb[i]!;
    return pa.length - pb.length;
  });
}

/** `item 4 of 4 in "Nav"`: where a layer its parent's flex / grid layout places shows, else undefined. */
export function placeInLayout(file: ReplicaFile, pageId: Uuid, id: Uuid): string | undefined {
  const ctx = new PlanContext(file, pageId);
  const parent = ctx.parentOf(id);
  const absolute = (k: Uuid) => ctx.shape(k)?.['layoutItemAbsolute'] === true;
  if (!parent || !hasLayout(parent) || absolute(id)) return undefined;
  const items = childrenInReadingOrder(ctx, parent.id as Uuid).filter((k) => !absolute(k));
  return `item ${items.indexOf(id) + 1} of ${items.length} in "${String(parent.name)}"`;
}

function childrenInReadingOrder(ctx: PlanContext, parentId: Uuid): Uuid[] {
  const parent = ctx.shape(parentId);
  const kids = ctx.children(parentId);
  const boxOf = (id: Uuid): Box => {
    const sr = ctx.shape(id)?.selrect as unknown as Box | undefined;
    return sr ?? { x: 0, y: 0, width: 0, height: 0 };
  };
  const byGeometry = (list: Uuid[]): Uuid[] => {
    // lines: a shape whose vertical centre falls inside the current line joins it
    const sorted = [...list].sort((a, b) => boxOf(a).y - boxOf(b).y || boxOf(a).x - boxOf(b).x);
    const lines: Array<{ bottom: number; ids: Uuid[] }> = [];
    for (const id of sorted) {
      const b = boxOf(id);
      const line = lines[lines.length - 1];
      if (line && b.y + b.height / 2 <= line.bottom) {
        line.ids.push(id);
        line.bottom = Math.max(line.bottom, b.y + b.height);
      } else lines.push({ bottom: b.y + b.height, ids: [id] });
    }
    return lines.flatMap((l) => l.ids.sort((a, b) => boxOf(a).x - boxOf(b).x));
  };
  const absolute = (id: Uuid) => ctx.shape(id)?.['layoutItemAbsolute'] === true;
  if (parent && parent['layout'] === 'flex') {
    // Penpot lays `shapes` out from its end; a reverse direction, seen from
    // the left / top, from its start (as `placementIndex`)
    const inFlow = kids.filter((k) => !absolute(k));
    if (!flowsReversed(parent)) inFlow.reverse();
    return [...inFlow, ...byGeometry(kids.filter(absolute))];
  }
  if (parent && parent['layout'] === 'grid') {
    const cells = Object.values(
      (parent['layoutGridCells'] ?? {}) as Record<
        string,
        { row?: number; column?: number; shapes?: Uuid[] }
      >,
    );
    const pos = new Map<Uuid, [number, number]>();
    for (const c of cells)
      for (const id of c.shapes ?? []) pos.set(id, [Number(c.row ?? 0), Number(c.column ?? 0)]);
    const placed = kids.filter((k) => pos.has(k) && !absolute(k));
    placed.sort((a, b) => pos.get(a)![0] - pos.get(b)![0] || pos.get(a)![1] - pos.get(b)![1]);
    return [...placed, ...byGeometry(kids.filter((k) => !placed.includes(k)))];
  }
  return byGeometry(kids);
}

// ---------------------------------------------------------------------------
// flags
// ---------------------------------------------------------------------------

/** hide/show touch only the shape; lock/unlock also its descendants (Penpot `update-shape-flags`). */
export function setFlag(
  ctx: PlanContext,
  ids: Uuid[],
  op: 'hide' | 'show' | 'lock' | 'unlock',
): void {
  for (const id of ids) {
    if (op === 'hide' || op === 'show') ctx.mod(id, { hidden: op === 'hide' });
    else for (const d of [id, ...ctx.descendants(id)]) ctx.mod(d, { blocked: op === 'lock' });
  }
}

// ---------------------------------------------------------------------------
// Layout grids (board guides): `grids`
// ---------------------------------------------------------------------------

const TRACK_GRID: Rec = {
  size: 12,
  type: 'stretch',
  itemLength: null,
  gutter: 8,
  margin: 0,
  color: { color: '#DE4762', opacity: 0.1 },
};

/** Penpot `default-grid-params` (common/types/grid.cljc) with `colors/info` / `default-layout`. */
const GRID_DEFAULTS: Record<'square' | 'column' | 'row', Rec> = {
  square: { size: 16, color: { color: '#59B9E2', opacity: 0.4 } },
  column: TRACK_GRID,
  row: TRACK_GRID,
};

const GRID_FLAT = ['size', 'gutter', 'margin', 'itemLength', 'align', 'color', 'opacity'] as const;

/**
 * `grids`: the whole list of a board's layout grids (`[]` / `null` = none).
 * Each entry is Penpot's own `{type, display, params}` or the flat form
 * `{type, size?, gutter?, margin?, itemLength?, align?, color?, opacity?,
 * display?}` (`align` is the params' `type`: stretch | left | center |
 * right). Missing params take the page's default grid of that type, else
 * Penpot's defaults, as the editor's "add grid" does.
 */
function normalizeGrids(ctx: PlanContext, v: unknown): Rec[] {
  if (v === null) return [];
  if (!Array.isArray(v))
    ctx.fail(
      "props.grids: expected a list of grids ([] = none), e.g. [{type:'column', size:12, gutter:16, margin:24}]",
    );
  const page = ctx.work.data.pagesIndex[ctx.pageId] as unknown as
    | { defaultGrids?: Record<string, Rec> }
    | undefined;
  return (v as unknown[]).map((g, i) => {
    const at = `props.grids[${i}]`;
    if (!g || typeof g !== 'object' || Array.isArray(g)) ctx.fail(`${at}: expected an object`);
    const e = g as Rec;
    const type = e['type'];
    if (type !== 'column' && type !== 'row' && type !== 'square')
      ctx.fail(`${at}.type: expected 'column', 'row' or 'square'`);
    const t = type as 'column' | 'row' | 'square';
    const known = new Set(['type', 'display', 'params', ...GRID_FLAT]);
    const unknown = Object.keys(e).filter((k) => !known.has(k));
    if (unknown.length)
      ctx.fail(
        `${at}: unknown key(s) ${unknown.join(', ')} (a grid is {type, display?, params?} or {type, ${GRID_FLAT.join('?, ')}?, display?})`,
      );
    if (e['display'] !== undefined && typeof e['display'] !== 'boolean')
      ctx.fail(`${at}.display: expected a boolean (shown in the editor)`);
    const flat = GRID_FLAT.filter((k) => e[k] !== undefined);
    if (flat.length && e['params'] !== undefined)
      ctx.fail(`${at}: give params or the flat keys (${flat.join(', ')}), not both`);
    const params: Rec = structuredClone({
      ...GRID_DEFAULTS[t],
      ...page?.defaultGrids?.[t],
    });
    if (e['params'] !== undefined) {
      if (!e['params'] || typeof e['params'] !== 'object')
        ctx.fail(`${at}.params: expected an object`);
      Object.assign(params, e['params']);
    } else {
      for (const k of ['size', 'gutter', 'margin', 'itemLength'] as const)
        if (e[k] !== undefined) params[k] = e[k];
      if (e['align'] !== undefined) {
        if (t === 'square') ctx.fail(`${at}.align: a square grid has no alignment`);
        params['type'] = e['align'];
      }
      if (e['color'] !== undefined || e['opacity'] !== undefined) {
        const c = e['color'];
        const base = params['color'] as Rec;
        params['color'] =
          typeof c === 'string'
            ? { color: c, opacity: e['opacity'] ?? base['opacity'] }
            : c && typeof c === 'object'
              ? {
                  ...base,
                  ...(c as Rec),
                  ...(e['opacity'] !== undefined ? { opacity: e['opacity'] } : {}),
                }
              : { ...base, opacity: e['opacity'] };
      }
    }
    if (t === 'square')
      for (const k of ['type', 'itemLength', 'gutter', 'margin']) delete params[k];
    const grid = { type: t, display: (e['display'] as boolean | undefined) ?? true, params };
    const r = shapeAttrSchemas['grids']!.safeParse([grid], { reportInput: true });
    if (!r.success)
      ctx.fail(
        formatIssues(r.error)
          .map((m) => `${at}: ${m.replace(/^\[0\]\.?/, '')}`)
          .join('; '),
      );
    return grid;
  });
}

// ---------------------------------------------------------------------------
// Plugin data: `pluginData`
// ---------------------------------------------------------------------------

/**
 * One `set-plugin-data` per key that changes (Penpot's `setSharedPluginData`):
 * a plain namespace is the shared one plugins read (`plugin-data.ts`).
 */
function emitPluginData(ctx: PlanContext, id: Uuid, data: PluginDataInput): void {
  const edits = pluginDataEdits(ctx.need(id)['pluginData'], data);
  ctx.emit(
    ...edits.map(
      (e) =>
        ({
          type: 'set-plugin-data',
          objectType: 'shape',
          objectId: id,
          pageId: ctx.pageId,
          ...e,
        }) as Change,
    ),
  );
}
