/**
 * Overrides on component copies: set attributes (the backend and our local
 * applier mark the attribute's sync group in `touched`), reset them back to
 * the main, and detach a copy from its component.
 *
 * Spec: `set-shape-attr` (types/container.cljc), `generate-sync-shape-direct`
 * with `reset? true` and `update-attrs` / `compare-children` /
 * `add-shape-to-instance` / `remove-shape` / `move-shape`
 * (logic/libraries.cljc), `generate-detach-instance` and
 * `generate-advance-nesting-level` (same file). Confirmed in the editor
 * (README "Oracle").
 */
import { LEGACY_SHAPE_ATTRS, shapeAttrSchemas } from '@penpot-tools/penpot-model';
import type { FontCatalog } from '@penpot-tools/penpot-text';
import { deepEqual, type ShapeRecord } from '../apply/util.ts';
import { PlanContext } from '../ops/context.ts';
import {
  applySetProps,
  checkSetProps,
  FONT_KEYS,
  readStroke,
  recolourStrokes,
  setGroupStrokes,
  TOKEN_KEYS_OF,
  warnLost,
  withGaps,
} from '../ops/props.ts';
import { expandSetAliases } from '../ops/set-aliases.ts';
import { parseTokenColor } from '../tokens/color.ts';
import { mapTextNodes } from '../tokens/text.ts';
import { resolveTokens } from '../tokens/resolve.ts';
import type { ReplicaFile, Uuid, WritePlan } from '../types.ts';
import { PlanBuilder } from './builder.ts';
import { resetInto } from './sync.ts';
import { movedShape, resizeWithConstraints, selrectXY } from './geometry.ts';
import {
  childIds,
  ComponentError,
  findContentRef,
  findRefShape,
  getChildrenIds,
  getSwapSlot,
  hasCopyParent,
  hasSwapGroup,
  inCopy,
  isInstanceHead,
  isMainInstance,
  isSwapped,
  libraryMap,
  locateShape,
  normalTouched,
  SWAP_GROUP,
  SWAP_SLOT_PREFIX,
  touchedOf,
  type Libraries,
  type Objects,
  type Rec,
} from './model.ts';

import { setSwapRef } from './swap-position.ts';

export { UPDATABLE_ATTRS, attrEqual } from './sync.ts';

// ---------------------------------------------------------------------------
// planOverride
// ---------------------------------------------------------------------------

export interface OverrideOptions {
  /**
   * Text position data for a changed text (from penpot-text's measurer).
   * Without it the stale one is cleared and Penpot lays the text out again
   * when the file is opened.
   */
  positionData?: unknown[];
  /**
   * Fonts `fontFamily` may name (Penpot's and the team's uploaded ones,
   * `catalogWithTeamFonts`); Penpot's own catalog without it.
   */
  catalog?: FontCatalog;
}

type Leaf = Rec & { text?: string };

/** Replace the text of a Penpot text `content`, keeping every style attr (fontId, …). */
export function replaceTextKeepingStyle(content: unknown, text: string): Rec {
  const root = structuredClone(content ?? {}) as Rec;
  const sets = (root['children'] as Rec[] | undefined) ?? [];
  const set = sets[0] ?? { type: 'paragraph-set', children: [] };
  const paragraphs = (set['children'] as Rec[] | undefined) ?? [];
  const lines = text.split('\n');
  const out: Rec[] = lines.map((line, i) => {
    const p = structuredClone(
      paragraphs[Math.min(i, paragraphs.length - 1)] ?? { type: 'paragraph', children: [] },
    ) as Rec;
    const leaves = (p['children'] as Leaf[] | undefined) ?? [];
    const leaf: Leaf = { ...structuredClone(leaves[0]), text: line };
    p['children'] = [leaf];
    return p;
  });
  set['children'] = out;
  root['children'] = [set, ...sets.slice(1)];
  if (!root['type']) root['type'] = 'root';
  return root;
}

/**
 * Layers `color` recolours: Penpot's plain shapes (an icon's paths, dots,
 * bools). Hidden ones too (they match once shown, as CSS `currentColor`).
 */
export const VECTOR_TYPES = new Set(['path', 'bool', 'rect', 'circle']);

export interface Recolor {
  hex: string;
  /** < 1 replaces each paint's opacity; 1 keeps it (a 50 % duotone path stays 50 %). */
  opacity: number;
  /**
   * Colour token to bind (`strokeColor`, and `fill` on a one-fill layer);
   * null unbinds. Its alpha is `opacity`: a paint left at another opacity is
   * not linked (Penpot's token would set it to the token's own), warned.
   */
  token: string | null;
}

/** link-matching's wording for a translucent paint it leaves unlinked (`LinkReport` `translucent`). */
const TRANSLUCENT =
  "translucent, not linked (a colour token would set the paint's opacity to 100%; a token with that alpha links)";

/**
 * `color` as CSS `currentColor` on an icon: every visible stroke and solid
 * fill of `id` (when it is a vector layer) and of its vector descendants
 * takes the colour; no stroke / no fill stays none, gradients and images
 * stay. Their colour tokens follow (`token`), except on a paint whose
 * opacity is kept and differs from the token's alpha (warned). Returns how
 * many layers changed.
 */
export function recolorVectorsInto(
  b: PlanBuilder,
  pageId: Uuid,
  id: Uuid,
  c: Recolor,
  label: string,
): number {
  const objects = b.objects(pageId);
  const ids = [id, ...getChildrenIds(objects, id)].filter((i) =>
    VECTOR_TYPES.has(String(objects[i]?.type)),
  );
  let n = 0;
  let painted = 0;
  let unlinked = 0;
  let translucent = 0;
  /** The paint would end at another opacity than the token's alpha. */
  const offAlpha = (p: Rec, kind: 'stroke' | 'fill') =>
    Math.abs(Number(p[`${kind}Opacity`] ?? 1) - c.opacity) > 1e-6;
  const paint = (p: Rec, kind: 'stroke' | 'fill'): Rec => {
    const out: Rec = { ...p, [`${kind}Color`]: c.hex };
    if (c.opacity < 1) out[`${kind}Opacity`] = c.opacity;
    if (String(p[`${kind}Color`]).toLowerCase() !== c.hex.toLowerCase()) {
      delete out[`${kind}ColorRefId`];
      delete out[`${kind}ColorRefFile`];
    }
    return out;
  };
  for (const sid of ids) {
    const s = b.shape(pageId, sid)!;
    const strokes = ((s['strokes'] as Rec[] | undefined) ?? []).map((st) =>
      st['hidden'] === true || typeof st['strokeColor'] !== 'string' ? st : paint(st, 'stroke'),
    );
    const fills = ((s['fills'] as Rec[] | undefined) ?? []).map((f) =>
      typeof f['fillColor'] === 'string' ? paint(f, 'fill') : f,
    );
    const hasStroke = strokes.some((st) => st['hidden'] !== true && st['strokeColor']);
    const hasFill = fills.some((f) => typeof f['fillColor'] === 'string');
    if (!hasStroke && !hasFill) continue;
    painted++;
    const tokens: Rec = { ...(s['appliedTokens'] as Rec | undefined) };
    const strokeOff = strokes.some(
      (st) => st['hidden'] !== true && st['strokeColor'] && offAlpha(st, 'stroke'),
    );
    const fillOff = fills.some((f) => typeof f['fillColor'] === 'string' && offAlpha(f, 'fill'));
    if (c.token && ((hasStroke && strokeOff) || (hasFill && fills.length === 1 && fillOff)))
      translucent++;
    if (hasStroke) {
      if (c.token && !strokeOff) tokens['strokeColor'] = c.token;
      else delete tokens['strokeColor'];
    }
    if (hasFill) {
      if (c.token && fills.length === 1 && !fillOff) tokens['fill'] = c.token;
      else {
        if (c.token && fills.length !== 1) unlinked++;
        delete tokens['fill'];
      }
    }
    const attrs: Rec = {};
    if (hasStroke) attrs['strokes'] = strokes;
    if (hasFill) attrs['fills'] = fills;
    if (!deepEqual(tokens, s['appliedTokens'] ?? {})) attrs['appliedTokens'] = tokens;
    if (b.setAttrs(pageId, sid, attrs)) n++;
  }
  if (translucent)
    b.warn(
      `${label}: {${c.token}} not linked to ${translucent} layer(s) with translucent paint: ${TRANSLUCENT}; the colour was used`,
    );
  if (unlinked)
    b.warn(
      `${label}: ${c.token} not linked to the fills of ${unlinked} layer(s) with several fills (Penpot links a colour token to a single fill); the colour was used`,
    );
  if (painted === 0)
    b.warn(
      `${label}: color recoloured nothing: no visible stroke or solid fill on ${ids.length ? 'its vector layers' : 'a vector layer (path, bool, rect, ellipse) inside it'}`,
    );
  return n;
}

/**
 * Override attributes of a shape inside a component copy. `attrs` are
 * camelCase shape attrs (`fills`, `strokes`, `hidden`, `name`, `content`…)
 * plus conveniences: `text` (replace a text's characters, keeping its
 * font ids and styles), `x`/`y` (move the shape and its children),
 * `width`/`height` (resize the shape; its children follow their
 * constraints) and `color` (a colour, or a colour token's name, recolouring
 * a text's fill, else the strokes and fills of the vector layers inside, `recolorVectorsInto`;
 * `colorToken` binds a token to the given colour), `stroke` as in `edit set`
 * (a group's goes to the layers inside) and the text style keys of
 * `edit set` (`fontFamily`, `fontSize`, `fontWeight`, `fontStyle`,
 * `lineHeight`, `letterSpacing`), written by `set`'s own code into the
 * text's paragraphs and runs. No `ignoreTouched`: Penpot marks each attr's
 * sync group in `touched` (a text's content: `text-content-*`), so the
 * override survives library syncs.
 */
export function planOverride(
  file: ReplicaFile,
  copyShapeId: Uuid,
  attrs: Rec,
  opts: OverrideOptions = {},
): WritePlan {
  const { pageId, shape } = locateShape(file, copyShapeId);
  if (!inCopy(shape)) {
    throw new ComponentError(
      isMainInstance(shape)
        ? `"${String(shape.name)}" is a component main: edit it directly (copies follow)`
        : `"${String(shape.name)}" is not inside a component copy`,
    );
  }
  const b = new PlanBuilder(file);
  const { props, fillKey } = overrideAttrs(b, attrs);
  const gaps = ['rowGap', 'columnGap'].filter((k) => k in props);
  const rest = gaps.length ? withGaps(shape, props) : props;
  // of a text `color` is its fill (else: the vector layers inside)
  let textColor: Recolor | undefined;
  if (shape.type === 'text' && ('color' in rest || 'colorToken' in rest)) {
    if ('fills' in rest) throw new ComponentError('props: give either color or fill, not both');
    textColor = colorArg(file, rest['color'], rest['colorToken']);
    rest['fills'] = [{ fillColor: textColor.hex, fillOpacity: textColor.opacity }];
    delete rest['color'];
    delete rest['colorToken'];
  }
  const before = new PlanContext(b.scratch, pageId);
  warnLost(before, copyShapeId, shape as ShapeRecord, rest, textColor ? 'color' : fillKey);
  let groupStroke: Rec | undefined;
  const recolouredStroke = 'stroke' in rest;
  if (shape.type === 'group' && ('stroke' in rest || 'strokes' in rest)) {
    groupStroke = recolouredStroke ? { stroke: rest['stroke'] } : { strokes: rest['strokes'] };
    delete rest['strokes'];
  } else if (recolouredStroke)
    rest['strokes'] = recolourStrokes(before, shape as ShapeRecord, rest['stroke'] as Rec);
  delete rest['stroke'];
  for (const w of before.warnings) b.warn(w);
  const style: Rec = {};
  for (const k of FONT_KEYS)
    if (k in rest) {
      style[k] = rest[k];
      delete rest[k];
    }
  const styled = Object.keys(style).length > 0;
  if ('text' in rest) {
    if (shape.type !== 'text') throw new ComponentError(`"${String(shape.name)}" is not a text`);
    rest['content'] = replaceTextKeepingStyle(shape['content'], String(rest['text']));
    delete rest['text'];
  }
  let recolor: Recolor | undefined;
  if ('color' in rest || 'colorToken' in rest) {
    recolor = colorArg(file, rest['color'], rest['colorToken']);
    delete rest['color'];
    delete rest['colorToken'];
  }
  const geo: Rec = {};
  for (const k of ['x', 'y', 'width', 'height']) {
    if (k in rest) {
      geo[k] = rest[k];
      delete rest[k];
    }
  }
  if ('content' in rest && shape.type === 'text' && !deepEqual(rest['content'], shape['content'])) {
    // measured for the old style when a text style follows: cleared then
    if (opts.positionData && !styled) rest['positionData'] = opts.positionData;
    else if (shape['positionData'] !== undefined) {
      rest['positionData'] = null;
      // a text style that moves glyphs says it below
      if (!styled)
        b.warn(
          `text "${String(shape.name)}": position data cleared; Penpot lays the text out again when the file is opened (pass positionData from penpot-text to avoid it)`,
        );
    }
  }
  const byValue = [...Object.keys(rest), ...Object.keys(style), ...Object.keys(geo)]
    .flatMap((k) => (k === 'layoutGap' && gaps.length ? gaps : [k]))
    .filter((k) => !(k === 'fills' && textColor?.token))
    // a colour alone keeps the token on the width
    .map((k) => (k === 'strokes' && recolouredStroke ? 'stroke' : k));
  // a text is painted by the fills of its runs (as edit set): the shape-level
  // fills alone would change nothing that shows (Penpot's
  // `update-text-with-function` drops them)
  if (shape.type === 'text' && 'fills' in rest) {
    const fills = (rest['fills'] as Rec[] | null) ?? [];
    delete rest['fills'];
    rest['content'] = mapTextNodes(rest['content'] ?? shape['content'], (node) => ({
      ...node,
      fills: structuredClone(fills),
    }));
    if (shape['fills'] !== undefined && shape['fills'] !== null) rest['fills'] = null;
    // a text change above cleared it (relaid out): only kept glyphs are recoloured
    const pd = 'positionData' in rest ? rest['positionData'] : shape['positionData'];
    if (Array.isArray(pd))
      rest['positionData'] = (pd as Rec[]).map((e) => ({ ...e, fills: structuredClone(fills) }));
  }
  // a value set by hand unapplies the token on that attribute (Penpot
  // `generate-unapply-tokens`, as edit set): else the next token resolve, or
  // an update-main into a library, puts the token's value back over it
  if (!('appliedTokens' in rest)) {
    const tokens = { ...(shape['appliedTokens'] as Record<string, string> | undefined) };
    const dropped: Array<[key: string, attr: string]> = [];
    for (const attr of byValue)
      for (const key of TOKEN_KEYS_OF[attr] ?? [])
        if (key in tokens) {
          delete tokens[key];
          dropped.push([key, attr]);
        }
    if (dropped.length) {
      rest['appliedTokens'] = Object.keys(tokens).length ? tokens : null;
      for (const [key, attr] of dropped)
        b.warn(
          `"${String(shape.name)}": token on ${key} unapplied because ${attr} was set by value`,
        );
    }
  }
  b.setAttrs(pageId, copyShapeId, rest);
  if (textColor?.token)
    b.setAttrs(pageId, copyShapeId, {
      appliedTokens: {
        ...(b.shape(pageId, copyShapeId)!['appliedTokens'] as Rec | undefined),
        fill: textColor.token,
      },
    });
  if (styled) setTextStyle(b, pageId, copyShapeId, style, opts.catalog);
  if (groupStroke) {
    const ctx = new PlanContext(b.scratch, pageId);
    setGroupStrokes(ctx, copyShapeId, groupStroke);
    emitFrom(b, ctx);
  }
  if (recolor) recolorVectorsInto(b, pageId, copyShapeId, recolor, `"${String(shape.name)}"`);
  if ('width' in geo || 'height' in geo) {
    const cur = b.shape(pageId, copyShapeId)!;
    // children follow their constraints (Penpot's resize), flex items the layout pass
    resizeWithConstraints(
      b,
      pageId,
      copyShapeId,
      Number(geo['width'] ?? cur.width),
      Number(geo['height'] ?? cur.height),
    );
    // a hand-set size turns fill/auto sizing into fix (Penpot's measures
    // panel, as `edit resize`), unless the call sets the sizing itself
    const sr = (shape['selrect'] as { width?: number; height?: number } | undefined) ?? {};
    const sizing: Rec = {};
    for (const [axis, key, was] of [
      ['width', 'layoutItemHSizing', sr.width ?? shape.width],
      ['height', 'layoutItemVSizing', sr.height ?? shape.height],
    ] as const) {
      if (!(axis in geo) || key in rest) continue;
      if (Math.abs(Number(geo[axis]) - Number(was)) <= 1e-9) continue;
      if (['fill', 'auto'].includes(String(shape[key]))) sizing[key] = 'fix';
    }
    if (Object.keys(sizing).length) {
      b.setAttrs(pageId, copyShapeId, sizing);
      b.warn(`"${String(shape.name)}": sizing switched to fix because its size was set by hand`);
    }
  }
  if ('x' in geo || 'y' in geo) {
    const cur = b.shape(pageId, copyShapeId)!;
    const at = selrectXY(cur);
    const dx = Number(geo['x'] ?? at.x) - at.x;
    const dy = Number(geo['y'] ?? at.y) - at.y;
    const objects = b.objects(pageId);
    for (const id of [copyShapeId, ...getChildrenIds(objects, copyShapeId)]) {
      const s = b.shape(pageId, id)!;
      const m = movedShape(s, dx, dy);
      const patch: Rec = {};
      for (const k of ['selrect', 'points', 'x', 'y', 'content', 'positionData']) {
        if (m[k] !== undefined && (k !== 'content' || s.type === 'path' || s.type === 'bool'))
          patch[k] = m[k];
      }
      b.setAttrs(pageId, id, patch);
    }
  }
  if (b.changes.length === 0) b.warn('nothing to change: the copy already has those values');
  b.rootIds.push(copyShapeId);
  return b.finish();
}

/**
 * The text style of `edit set` on a copy's text: `set`'s checks and writer
 * (`checkSetProps` / `applySetProps`) on the builder's state, their changes
 * emitted as the override's (no `ignoreTouched`: Penpot marks the
 * text-content groups). A layer that is no text is skipped with set's
 * warning.
 */
function setTextStyle(
  b: PlanBuilder,
  pageId: Uuid,
  id: Uuid,
  style: Rec,
  catalog: FontCatalog | undefined,
): void {
  const ctx = new PlanContext(b.scratch, pageId);
  const p = checkSetProps(ctx, style);
  applySetProps(ctx, id, p, catalog ? { catalog } : {});
  emitFrom(b, ctx);
}

function emitFrom(b: PlanBuilder, ctx: PlanContext): void {
  b.emit(...ctx.changes);
  for (const w of ctx.warnings) b.warn(w);
}

/** The conveniences of `planOverride` besides the shape attributes. */
const OVERRIDE_EXTRAS = [
  'text',
  'color',
  'colorToken',
  'stroke',
  'x',
  'y',
  'width',
  'height',
  'radius',
  'rowGap',
  'columnGap',
];

/**
 * `attrs` with the CSS names `edit set` reads translated (`borderRadius`,
 * `background`, `padding`…, `set-aliases.ts`) and `radius` (a number or
 * [r1, r2, r3, r4]) spread to the corners; an unknown key is refused with a
 * did-you-mean. `fillKey`: the short name `fills` was given by.
 */
function overrideAttrs(b: PlanBuilder, attrs: Rec): { props: Rec; fillKey?: string } {
  const x = expandSetAliases(attrs, [
    ...OVERRIDE_EXTRAS,
    ...FONT_KEYS,
    ...Object.keys(shapeAttrSchemas),
    ...LEGACY_SHAPE_ATTRS,
  ]);
  if (x.errors.length) throw new ComponentError(x.errors.join('; '));
  if (x.read.length) b.warn(`props read as Penpot attributes: ${x.read.join(', ')}`);
  const out = x.props;
  const badStroke = readStroke(out);
  if (badStroke) throw new ComponentError(badStroke);
  // a size / position in px: a number, or "260" / "260px" as CSS writes it
  for (const k of ['x', 'y', 'width', 'height']) {
    const v = out[k];
    if (v === undefined || typeof v === 'number') continue;
    const m = typeof v === 'string' ? /^\s*(-?\d+(?:\.\d+)?)\s*(?:px)?\s*$/i.exec(v) : null;
    if (!m)
      throw new ComponentError(
        `props.${k}: expected a number of px (e.g. ${k === 'width' || k === 'height' ? 260 : 40}), got ${JSON.stringify(v)}`,
      );
    out[k] = Number(m[1]);
  }
  if (
    (typeof out['width'] === 'number' && out['width'] <= 0) ||
    (typeof out['height'] === 'number' && out['height'] <= 0)
  )
    throw new ComponentError('props.width / props.height: expected a size > 0 px');
  if (out['radius'] !== undefined) {
    const r = out['radius'];
    const four = typeof r === 'number' ? [r, r, r, r] : r;
    if (
      !Array.isArray(four) ||
      four.length !== 4 ||
      four.some((v) => typeof v !== 'number' || v < 0)
    )
      throw new ComponentError('props.radius: expected a number >= 0 or [r1, r2, r3, r4]');
    (four as number[]).forEach((v, i) => (out[`r${i + 1}`] ??= v));
    delete out['radius'];
  }
  const fillKey = x.aliased.get('fills');
  return { props: out, ...(fillKey ? { fillKey } : {}) };
}

/** `color` (+ `colorToken`) of an override: a CSS colour, or the name of a colour token. */
function colorArg(file: ReplicaFile, color: unknown, colorToken: unknown): Recolor {
  if (typeof color !== 'string' || !color.trim())
    throw new ComponentError('color: expected a colour (#rrggbb) or a colour token name');
  if (colorToken !== undefined && typeof colorToken !== 'string')
    throw new ComponentError('colorToken: expected a token name');
  const direct = parseTokenColor(color);
  if (direct) return { hex: direct.hex, opacity: direct.opacity, token: colorToken ?? null };
  const t = resolveTokens(file).get(color.trim());
  const value = t?.type === 'color' && typeof t.resolved === 'string' ? t.resolved : undefined;
  const c = value ? parseTokenColor(value) : null;
  if (!c)
    throw new ComponentError(
      t
        ? `color: token "${color}" is not a colour token that resolves (${t.type})`
        : `color: "${color}" is neither a colour nor an active colour token`,
    );
  return { hex: c.hex, opacity: c.opacity, token: colorToken ?? t!.name };
}

// ---------------------------------------------------------------------------
// Reset overrides (the sync algorithm with `reset`, see sync.ts)
// ---------------------------------------------------------------------------

/**
 * Reset all overrides of a copy (top copy root or nested copy head): every
 * synced attribute takes the main's value, extra children are removed,
 * missing ones re-added, `touched` is cleared. A swapped nested copy is also
 * un-swapped (its parent copy is reset), as Penpot does.
 */
export function planResetOverrides(
  file: ReplicaFile,
  libraries: Libraries,
  copyHeadId: Uuid,
): WritePlan {
  const { pageId } = locateShape(file, copyHeadId);
  const b = new PlanBuilder(file);
  resetInto(b, libraryMap(file, libraries), pageId, copyHeadId);
  if (b.changes.length === 0) b.warn('nothing to reset: the copy has no overrides');
  b.rootIds.push(copyHeadId);
  return b.finish();
}

// ---------------------------------------------------------------------------
// Detach
// ---------------------------------------------------------------------------

const DETACH_ATTRS = [
  'componentId',
  'componentFile',
  'componentRoot',
  'mainInstance',
  'remoteSynced',
  'shapeRef',
  'touched',
];

function detachShapeAttrs(b: PlanBuilder, pageId: Uuid, id: Uuid): void {
  const s = b.shape(pageId, id)!;
  const patch: Rec = {};
  for (const k of DETACH_ATTRS) if (s[k] !== undefined && s[k] !== null) patch[k] = null;
  b.setAttrs(pageId, id, patch);
}

/** Penpot `generate-advance-nesting-level`: nested copy now references one level deeper. */
function advanceNestingLevel(
  b: PlanBuilder,
  libs: Map<Uuid, ReplicaFile>,
  pageId: Uuid,
  headId: Uuid,
  objects: Objects,
): void {
  // Refs are resolved on the state before the detach (as Penpot does: its
  // container is not updated while the detach changes are built).
  const swappedHead = (id: Uuid) => {
    const s = objects[id];
    return isInstanceHead(s) && isSwapped(s);
  };
  const ids: Uuid[] = [headId];
  const walk = (id: Uuid) => {
    for (const c of childIds(objects[id])) {
      ids.push(c);
      if (!swappedHead(c)) walk(c);
    }
  };
  walk(headId);
  const detached = new Set<Uuid>();
  // Resolve every ref first (on the state before advancing), then write.
  const plans = ids.map((id) => {
    const s = objects[id]!;
    return { id, s, ref: findRefShape(libs, objects, s, true) };
  });
  for (const { id, s, ref } of plans) {
    if (detached.has(id)) continue;
    if (!ref) {
      for (const d of [id, ...getChildrenIds(b.objects(pageId), id)]) {
        detached.add(d);
        detachShapeAttrs(b, pageId, d);
      }
      continue;
    }
    const patch: Rec = {};
    if (ref.shape.shapeRef) patch['shapeRef'] = ref.shape.shapeRef;
    const touched = new Set([...touchedOf(s), ...normalTouched(ref.shape)]);
    if (hasSwapGroup(ref.shape) && id !== headId) touched.add(SWAP_GROUP);
    const refSlot = getSwapSlot(ref.shape);
    if (refSlot && !getSwapSlot(s) && id !== headId) touched.add(`${SWAP_SLOT_PREFIX}${refSlot}`);
    // Penpot assocs the union (an empty set when there is nothing), so `touched` is always written.
    const t = [...touched];
    const prev = touchedOf(s);
    if (
      s.touched === undefined ||
      s.touched === null ||
      t.length !== prev.length ||
      t.some((g) => !prev.includes(g))
    ) {
      patch['touched'] = t;
    }
    b.setAttrs(pageId, id, patch);
  }
}

function detachRec(
  b: PlanBuilder,
  libs: Map<Uuid, ReplicaFile>,
  pageId: Uuid,
  id: Uuid,
  first: boolean,
  componentRoot: boolean,
  pre: Objects,
): void {
  const s = b.shape(pageId, id)!;
  if (isInstanceHead(s) && !first) {
    if (componentRoot) b.setAttrs(pageId, id, { componentRoot: true });
    if (hasSwapGroup(s)) {
      // no copy around it any more: a plain copy of its own component
      const main = findContentRef(libs, pre, s);
      if (main) setSwapRef(b, pageId, id, main.shape.id as Uuid, false);
      else
        for (const d of [id, ...getChildrenIds(b.objects(pageId), id)])
          detachShapeAttrs(b, pageId, d);
    } else if (getSwapSlot(s)) {
      b.setAttrs(pageId, id, {
        touched: touchedOf(s).filter((t) => !t.startsWith(SWAP_SLOT_PREFIX)),
      });
    } else {
      advanceNestingLevel(b, libs, pageId, id, pre);
    }
    return;
  }
  const kids = childIds(s);
  detachShapeAttrs(b, pageId, id);
  for (const k of kids) detachRec(b, libs, pageId, k, false, componentRoot, pre);
}

/**
 * Detach a copy: the copy root and its plain children lose every component
 * link (`componentId`, `componentFile`, `componentRoot`, `mainInstance`,
 * `remoteSynced`, `shapeRef`, `touched`). Nested copies stay copies: they
 * become top copies (`componentRoot`) when the detached shape was one, lose
 * their swap slot, and their `shapeRef`s advance one level (they now point
 * where the main they referenced pointed), as Penpot does.
 */
export function planDetach(file: ReplicaFile, libraries: Libraries, copyHeadId: Uuid): WritePlan {
  const { pageId, objects, shape } = locateShape(file, copyHeadId);
  if (!inCopy(shape) || !isInstanceHead(shape)) {
    throw new ComponentError(`"${String(shape.name)}" is not the root of a component copy`);
  }
  if (hasCopyParent(objects, copyHeadId)) {
    throw new ComponentError(
      `"${String(shape.name)}" is nested inside another copy; Penpot only detaches top-level copies (detach the outer copy first, or swap it)`,
    );
  }
  const b = new PlanBuilder(file);
  detachRec(
    b,
    libraryMap(file, libraries),
    pageId,
    copyHeadId,
    true,
    shape.componentRoot === true,
    objects,
  );
  b.rootIds.push(copyHeadId);
  return b.finish();
}
