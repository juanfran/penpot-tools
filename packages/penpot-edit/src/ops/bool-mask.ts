/**
 * Booleans, masks and flatten. Spec (read, re-implemented):
 *   - boolean → `create-bool`, `group-to-bool`, `change-bool-type`
 *               (frontend data/workspace/bool.cljs); content and geometry
 *               `update-bool-shape` (common/types/path.cljc), computed with
 *               penpot-geom's port of the backend's algorithm and sent with a
 *               `reg-objects`, so the backend recomputes the same content
 *   - mask / unmask → `mask-group`, `unmask-group` (data/workspace/groups.cljs)
 *   - flatten → `convert-selected-to-path` (data/workspace/path/shapes_to_path.cljs)
 */
import type { Change } from '@penpot-tools/penpot-model';
import {
  BOOL_TYPES,
  boolShapeContent,
  identity,
  parsePathContent,
  pathGeometry,
  pathShapeGeometry,
  shapePathContent,
  toFloat32Content,
  type BoolType,
  type PathSourceShape,
} from '@penpot-tools/penpot-geom';
import type { ShapeRecord } from '../apply/util.ts';
import type { Uuid } from '../types.ts';
import type { PlanContext } from './context.ts';
import { groupShapes, refuseCopyStructure, refuseVariant, siblingsFor } from './structure.ts';
import {
  assignGridCell,
  cellOf,
  cleanLoops,
  freeGridCells,
  hasCopyAncestor,
  isGrid,
  layoutItemCleanup,
  regObjects,
} from './tree.ts';

type Rec = Record<string, unknown>;

/** Penpot `bool/style-properties`: what a bool takes from its head shape. */
const BOOL_STYLE = ['fills', 'strokes', 'shadow', 'blur', 'backgroundBlur'] as const;
const DEFAULT_BOOL_FILLS = [{ fillColor: '#000000', fillOpacity: 1 }];

function lookup(ctx: PlanContext) {
  const objects = ctx.objects();
  return (id: string) => objects[id] as unknown as PathSourceShape | undefined;
}

function checkBoolType(ctx: PlanContext, type: unknown): BoolType {
  if (!BOOL_TYPES.includes(type as BoolType))
    ctx.fail(`type must be one of ${BOOL_TYPES.join(', ')}; got ${JSON.stringify(type)}`);
  return type as BoolType;
}

/**
 * What can go into a boolean. Boards never can (the editor disables the
 * buttons). Texts are refused too: the backend (and the editor without WASM)
 * would compute the boolean from the text's box, not its glyphs, so the
 * stored path and what the WASM editor draws would differ.
 */
function checkBoolOperands(ctx: PlanContext, ids: Uuid[], what: string): void {
  for (const id of ids) {
    for (const d of [id, ...ctx.descendants(id)]) {
      const t = ctx.need(d).type;
      if (t === 'frame')
        ctx.fail(
          `${what}: ${ctx.describe(d)} is a board: boards cannot be part of a boolean (ungroup it or wrap its content in a group)`,
        );
      if (t === 'text')
        ctx.fail(
          `${what}: ${ctx.describe(d)} is a text: a boolean written through the API is computed from the text's box, not its letters; convert the text to a path in Penpot first`,
        );
      if (t === 'svg-raw')
        ctx.warn(`${ctx.describe(d)} is raw SVG: Penpot leaves it out of the boolean's shape`);
    }
  }
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** The bool's style: Penpot copies it from the head (bottom shape for difference, top otherwise). */
function headStyle(head: ShapeRecord): Rec {
  const out: Rec = {};
  for (const k of BOOL_STYLE) if (head[k] !== undefined) out[k] = structuredClone(head[k]);
  const fills = out['fills'] as unknown[] | undefined;
  if (head['svgAttrs'] !== undefined && (!fills || fills.length === 0))
    out['fills'] = structuredClone(DEFAULT_BOOL_FILLS);
  return out;
}

/**
 * `boolean`: several siblings → a new bool around them (`create-bool`); one
 * group → that group becomes a bool (`group-to-bool`); one bool → its type
 * changes (`change-bool-type`). Returns the bool.
 */
export function booleanOp(ctx: PlanContext, ids: Uuid[], type0: unknown, name?: string): Uuid {
  const type = checkBoolType(ctx, type0);
  ids = cleanLoops(ctx, ids);
  if (ids.length === 1) {
    const id = ids[0]!;
    const s = ctx.need(id);
    if (s.type === 'bool') {
      refuseCopyStructure(ctx, id, 'changing its boolean type');
      if (s['boolType'] === type) return id;
      if (ctx.descendants(id).some((d) => ctx.shape(d)?.type === 'text'))
        ctx.warn(
          `${ctx.describe(id)} holds a text: the stored path is computed from the text's box (the WASM editor still draws its letters)`,
        );
      ctx.mod(id, { boolType: type });
      regObjects(ctx, [id]);
      return id;
    }
    if (s.type === 'group') return groupToBool(ctx, id, type);
    ctx.fail(
      `${ctx.describe(id)} is a ${String(s.type)}: a boolean needs at least two shapes, or one group or boolean`,
    );
  }
  const { parentId, ordered } = siblingsFor(ctx, ids, 'boolean');
  checkBoolOperands(ctx, ordered, 'boolean');
  const parent = ctx.need0(parentId);
  // the bool sits right above its head (Penpot)
  const headId = type === 'difference' ? ordered[0]! : ordered[ordered.length - 1]!;
  const head = ctx.need(headId);
  const topCell = cellOf(ctx, parentId, ordered[ordered.length - 1]!);
  const id = ctx.newId();
  const probe: Rec = { id, type: 'bool', boolType: type, shapes: ordered };
  const content = boolShapeContent(probe as PathSourceShape, lookup(ctx));
  const geo = pathShapeGeometry(probe as PathSourceShape, content);
  const bool: Rec = {
    id,
    type: 'bool',
    name: name ?? capitalize(type),
    boolType: type,
    parentId,
    frameId: head.frameId,
    shapes: [],
    x: null,
    y: null,
    width: null,
    height: null,
    rotation: 0,
    selrect: geo.selrect,
    points: geo.points,
    transform: identity(),
    transformInverse: identity(),
    proportion: 1,
    proportionLock: false,
    fills: [],
    strokes: [],
    ...headStyle(head),
    content,
  };
  const index = ctx.children(parentId).indexOf(headId) + 1;
  ctx.emit({
    type: 'add-obj',
    pageId: ctx.pageId,
    id,
    obj: bool,
    parentId,
    frameId: bool['frameId'],
    index,
  } as unknown as Change);
  for (const c of ordered) ctx.mod(c, layoutItemCleanup(ctx.need(c)));
  ctx.emit({ type: 'mov-objects', pageId: ctx.pageId, parentId: id, shapes: ordered } as Change);
  if (isGrid(parent)) {
    freeGridCells(ctx, parentId, ordered);
    assignGridCell(ctx, parentId, id, topCell);
  }
  regObjects(ctx, [id]);
  return id;
}

function groupToBool(ctx: PlanContext, id: Uuid, type: BoolType): Uuid {
  const s = ctx.need(id);
  refuseCopyStructure(ctx, id, 'turning it into a boolean');
  refuseVariant(ctx, id, 'turning it into a boolean');
  if (s.componentId)
    ctx.fail(
      `${ctx.describe(id)} is a component instance: it cannot become a boolean (detach it first)`,
    );
  if (s['maskedGroup'] === true)
    ctx.fail(`${ctx.describe(id)} is a masked group: unmask it first ({op:"unmask"})`);
  const kids = ctx.children(id);
  if (kids.length === 0) ctx.fail(`${ctx.describe(id)} is empty`);
  checkBoolOperands(ctx, kids, 'boolean');
  const head = ctx.need(type === 'difference' ? kids[0]! : kids[kids.length - 1]!);
  const probe = {
    ...structuredClone(s),
    type: 'bool',
    boolType: type,
  } as unknown as PathSourceShape;
  const content = boolShapeContent(probe, lookup(ctx));
  const geo = pathShapeGeometry(probe, content);
  // `type` first: the attributes after it are the bool's
  ctx.mod(id, {
    type: 'bool',
    boolType: type,
    ...headStyle(head),
    content,
    selrect: geo.selrect,
    points: geo.points,
  });
  regObjects(ctx, [id]);
  return id;
}

/**
 * `mask`: one group → masked (its bottom layer is the mask); otherwise the
 * siblings are grouped (`Mask`) and the group masked (`mask-group`).
 */
export function maskOp(ctx: PlanContext, ids: Uuid[], name?: string): Uuid {
  ids = cleanLoops(ctx, ids);
  let gid: Uuid;
  const one = ids.length === 1 ? ctx.need(ids[0]!) : undefined;
  if (one && one.type === 'group') {
    gid = ids[0]!;
    if (one['maskedGroup'] === true) return gid;
    refuseCopyStructure(ctx, gid, 'masking it');
    refuseVariant(ctx, gid, 'masking it');
    if (name !== undefined) ctx.mod(gid, { name });
  } else {
    if (ids.length === 1)
      ctx.warn(
        `${ctx.describe(ids[0]!)} alone: it is grouped and becomes the mask of an otherwise empty group (give the shapes to mask too, the mask at the bottom)`,
      );
    gid = groupShapes(ctx, ids, name ?? 'Mask');
  }
  const kids = ctx.children(gid);
  for (const k of kids) ctx.mod(k, { constraintsH: 'scale', constraintsV: 'scale' });
  const mask = ctx.need(kids[0]!);
  ctx.mod(gid, {
    maskedGroup: true,
    selrect: structuredClone(mask.selrect),
    points: structuredClone(mask.points),
    transform: structuredClone(mask.transform),
    transformInverse: structuredClone(mask.transformInverse),
  });
  regObjects(ctx, [gid]);
  return gid;
}

/** `unmask`: masked groups become plain groups (their box: all their children again). */
export function unmaskOp(ctx: PlanContext, ids: Uuid[]): void {
  for (const id of ids) {
    const s = ctx.need(id);
    if (s['maskedGroup'] !== true) {
      ctx.warn(`${ctx.describe(id)} is not a masked group: nothing to unmask`);
      continue;
    }
    ctx.mod(id, { maskedGroup: null });
    regObjects(ctx, [id]);
  }
}

/**
 * `flatten`: booleans, rectangles and ellipses become paths with the same
 * outline (a bool's children are deleted); a rotated path gets its rotation
 * baked into its points.
 */
export function flattenOp(ctx: PlanContext, ids: Uuid[]): void {
  const parents = new Set<Uuid>();
  for (const id of cleanLoops(ctx, ids)) {
    const s = ctx.need(id);
    if (hasCopyAncestor(ctx, id))
      ctx.fail(
        `${ctx.describe(id)} is inside a component copy: flattening would change its structure`,
      );
    refuseVariant(ctx, id, 'flattening');
    if (s.componentId)
      ctx.fail(`${ctx.describe(id)} is a component instance: detach it before flattening`);
    const t = String(s.type);
    switch (t) {
      case 'bool': {
        const kids = ctx.children(id);
        if (kids.some((k) => [k, ...ctx.descendants(k)].some((d) => ctx.shape(d)?.type === 'text')))
          ctx.fail(
            `${ctx.describe(id)} holds a text: flattening it here would use the text's box; flatten it in Penpot`,
          );
        const content = boolShapeContent(s as unknown as PathSourceShape, lookup(ctx));
        const geo = pathShapeGeometry(s as unknown as PathSourceShape, content);
        ctx.mod(id, {
          type: 'path',
          boolType: null,
          content,
          selrect: geo.selrect,
          points: geo.points,
        });
        for (const k of kids) ctx.emit({ type: 'del-obj', pageId: ctx.pageId, id: k } as Change);
        break;
      }
      case 'rect':
      case 'circle': {
        const content = shapePathContent(s as unknown as PathSourceShape, lookup(ctx))!;
        const attrs: Rec = { type: 'path', content, x: null, y: null, width: null, height: null };
        for (const k of ['r1', 'r2', 'r3', 'r4', 'rx', 'ry'])
          if (s[k] !== undefined) attrs[k] = null;
        ctx.mod(id, attrs);
        break;
      }
      case 'path': {
        const m = s.transform as unknown as Rec | undefined;
        const rotated =
          Number(s.rotation ?? 0) !== 0 ||
          s.flipX === true ||
          s.flipY === true ||
          (!!m && (m['a'] !== 1 || m['b'] !== 0 || m['c'] !== 0 || m['d'] !== 1));
        if (!rotated) continue;
        // the content is already in page coordinates: drop the rotation
        const segs = toFloat32Content(parsePathContent(s['content'] as never));
        const g = pathGeometry(segs);
        ctx.mod(id, {
          rotation: 0,
          flipX: false,
          flipY: false,
          transform: g.transform,
          transformInverse: g.transformInverse,
          selrect: g.selrect,
          points: g.points,
        });
        break;
      }
      case 'group':
        ctx.fail(
          `${ctx.describe(id)} is a group: make it a boolean first ({op:"boolean", type:"union"}), then flatten it`,
        );
        break;
      default:
        ctx.fail(
          `${ctx.describe(id)} is a ${t === 'frame' ? 'board' : t}: only booleans, rectangles, ellipses and paths can be flattened`,
        );
    }
    parents.add(s.parentId as Uuid);
  }
  regObjects(ctx, [...parents]);
}
