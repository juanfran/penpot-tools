/**
 * Component lifecycle: create from shapes, rename, delete (soft) and
 * restore. Spec: Penpot `generate-add-component` /
 * `generate-add-component-changes` (logic/libraries.cljc),
 * `prepare-create-artboard-from-selection` (files/shapes_helpers.cljc),
 * `generate-delete-shapes` (logic/shapes.cljc), `prepare-restore-component`,
 * and the editor events `add-component`, `rename-component-and-main-instance`,
 * `delete-component`, `restore-component` (frontend
 * data/workspace/libraries.cljs). Every attribute below was confirmed by
 * running the same operation in the editor (README "Oracle").
 */
import { randomUUID } from 'node:crypto';
import { makeSelrect, rectToPoints } from '@penpot-tools/penpot-geom';
import type { ReplicaFile, Uuid, WritePlan } from '../types.ts';
import { PlanBuilder } from './builder.ts';
import { boundsOf, movedShape } from './geometry.ts';
import {
  childIds,
  ComponentError,
  componentFullName,
  componentsOf,
  getChildrenIds,
  getComponent,
  hasCopyParent,
  hasLayout,
  hasSwapGroup,
  instanceRoot,
  isFrame,
  isInstanceHead,
  isMainInstance,
  isVariantContainer,
  libraryMap,
  locateShape,
  mergePathItem,
  normalizePathName,
  pageObjects,
  parentsOf,
  ROOT_ID,
  splitGroupName,
  subtreePreorder,
  touchedOf,
  type ComponentRecord,
  type Objects,
  type Rec,
  type ShapeRecord,
} from './model.ts';

const IDENTITY = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

/** Layout-child attrs a wrapping board takes from a single wrapped shape (Penpot `layout-child-attrs`). */
const LAYOUT_CHILD_ATTRS = [
  'layoutItemMargin',
  'layoutItemMarginType',
  'layoutItemHSizing',
  'layoutItemVSizing',
  'layoutItemMaxH',
  'layoutItemMinH',
  'layoutItemMaxW',
  'layoutItemMinW',
  'layoutItemAbsolute',
  'layoutItemZIndex',
  'layoutItemAlignSelf',
];

/** A board as Penpot's `setup-shape` makes it for "selection to board" (fill-less, hidden in viewer). */
export function wrapperBoard(
  id: Uuid,
  name: string,
  box: { x: number; y: number; width: number; height: number },
  parentId: Uuid,
  frameId: Uuid,
): ShapeRecord {
  const selrect = makeSelrect(box.x, box.y, box.width, box.height);
  return {
    id,
    name,
    type: 'frame',
    x: selrect.x,
    y: selrect.y,
    width: selrect.width,
    height: selrect.height,
    rotation: 0,
    selrect,
    points: rectToPoints(selrect),
    transform: IDENTITY,
    transformInverse: IDENTITY,
    parentId,
    frameId,
    proportion: 1,
    proportionLock: false,
    r1: 0,
    r2: 0,
    r3: 0,
    r4: 0,
    hideFillOnExport: false,
    fills: [],
    strokes: [],
    shapes: [],
    hideInViewer: true,
    showContent: true,
  } as unknown as ShapeRecord;
}

/** Penpot `valid-shape-for-component?`: no main above/below, not inside a copy. */
function checkValidForComponent(objects: Objects, shape: ShapeRecord): void {
  const below = [shape.id, ...getChildrenIds(objects, shape.id as Uuid)].map((id) => objects[id]);
  if (below.some(isMainInstance) || parentsOf(objects, shape.id as Uuid).some(isMainInstance)) {
    throw new ComponentError(
      `"${String(shape.name)}" is or contains (or is inside) a component main; mains cannot be nested`,
    );
  }
  if (hasCopyParent(objects, shape.id as Uuid)) {
    throw new ComponentError(`"${String(shape.name)}" is inside a component copy`);
  }
}

export interface CreateComponentOptions {
  pageId: Uuid;
  /** Shapes to turn into a component. One board → it becomes the main; otherwise they are wrapped in a new board. */
  shapeIds: Uuid[];
  /** Component name, `path / name` style. Default: the board's name ("Component 1" for several shapes, like Penpot). */
  name?: string;
  /** Ids to use (tests, idempotent retries). */
  componentId?: Uuid;
  boardId?: Uuid;
  /**
   * An artwork main (see {@link artworkLayers}: an icon, an imported SVG)
   * gets `scale` constraints on its layers left at the default left / top,
   * so a copy sized to another px size scales its drawing. Default true.
   */
  scaleArtwork?: boolean;
}

/** Layer types an artwork main is drawn with (`svg-raw`: an SVG import). */
const ARTWORK_TYPES = new Set(['path', 'bool', 'svg-raw', 'rect', 'circle', 'group', 'frame']);
const DRAWN_TYPES = new Set(['path', 'bool', 'svg-raw']);

/**
 * The layers of `rootId` when it is artwork: a board without layout whose
 * whole subtree is vector shapes, groups and boards without layout (an
 * imported `<svg>` is a board holding its paths), at least one of them
 * drawn (path, bool, svg-raw), no copy, text or image. Undefined otherwise.
 */
export function artworkLayers(objects: Objects, rootId: Uuid): Uuid[] | undefined {
  const root = objects[rootId];
  if (!root || hasLayout(root)) return undefined;
  const ids = getChildrenIds(objects, rootId);
  let drawn = false;
  for (const id of ids) {
    const s = objects[id];
    if (!s || !ARTWORK_TYPES.has(String(s.type)) || isInstanceHead(s) || hasLayout(s))
      return undefined;
    if (DRAWN_TYPES.has(String(s.type))) drawn = true;
  }
  return drawn ? ids : undefined;
}

/**
 * Deliberate difference: Penpot imports an `<svg>` as a group, whose layers
 * always scale with it, and a component made from it wraps it with `scale`
 * constraints; our import makes the svg a clipping board (its viewport), so
 * its layers would keep the default left / top and a smaller copy would
 * crop its drawing. Their default constraints become `scale` (an explicit
 * right / center / … stays). Layers of groups follow their group anyway.
 */
function scaleArtwork(b: PlanBuilder, pageId: Uuid, rootId: Uuid): number {
  const objects = b.objects(pageId);
  const ids = artworkLayers(objects, rootId);
  if (!ids) return 0;
  let n = 0;
  for (const id of ids) {
    const s = objects[id]!;
    const parent = objects[s.parentId as Uuid];
    if (!parent || parent.type === 'group' || parent.type === 'bool') continue;
    const attrs: Rec = {};
    if (s['constraintsH'] === undefined || s['constraintsH'] === 'left')
      attrs['constraintsH'] = 'scale';
    if (s['constraintsV'] === undefined || s['constraintsV'] === 'top')
      attrs['constraintsV'] = 'scale';
    if (b.setAttrs(pageId, id, attrs)) n++;
  }
  return n;
}

export function planCreateComponent(
  file: ReplicaFile,
  opts: CreateComponentOptions,
): WritePlan & { componentId: Uuid; mainId: Uuid } {
  const { pageId } = opts;
  const b = new PlanBuilder(file);
  const objects = b.objects(pageId);
  if (!objects[ROOT_ID]) throw new ComponentError(`page ${pageId} not found`);
  if (opts.shapeIds.length === 0) throw new ComponentError('no shapes given');
  const shapes = [...new Set(opts.shapeIds)].map((id) => {
    const s = objects[id];
    if (!s) throw new ComponentError(`shape ${id} not found on page ${pageId}`);
    if (id === ROOT_ID) throw new ComponentError('the root frame cannot be a component');
    return s;
  });
  for (const s of shapes) checkValidForComponent(objects, s);

  const first = shapes[0]!;
  const parentId = first.parentId as Uuid;
  if (shapes.some((s) => s.parentId !== parentId)) {
    throw new ComponentError('all shapes must have the same parent');
  }
  const single = shapes.length === 1 && isFrame(first) && !isInstanceHead(first);

  let rootId: Uuid;
  let oldRootChildren: Uuid[];
  if (single) {
    rootId = first.id as Uuid;
    oldRootChildren = childIds(first);
  } else {
    if (shapes.length > 1 && shapes.every(isFrame))
      b.warn(
        `${shapes.length} boards wrapped in ONE component; for a component each, undo and give one create op per board`,
      );
    rootId = opts.boardId ?? (randomUUID() as Uuid);
    const siblings = childIds(objects[parentId]);
    const ordered = [...shapes].sort((a, b2) => siblings.indexOf(a.id) - siblings.indexOf(b2.id));
    const index = siblings.indexOf(ordered[0]!.id) + 1;
    const board = wrapperBoard(
      rootId,
      shapes.length === 1 ? String(first.name) : 'Component 1',
      boundsOf(shapes),
      parentId,
      (first.frameId as Uuid) ?? ROOT_ID,
    );
    if (shapes.length === 1 && hasLayout(objects[parentId])) {
      for (const k of LAYOUT_CHILD_ATTRS) if (first[k] !== undefined) (board as Rec)[k] = first[k];
    }
    b.emit({
      type: 'add-obj',
      pageId,
      id: rootId,
      obj: board,
      parentId,
      frameId: board.frameId,
      index,
    });
    // Boards moved into a board are hidden in the viewer (Penpot `prepare-move-shapes-into-frame`).
    for (const s of ordered)
      if (isFrame(s)) b.setAttrs(pageId, s.id as Uuid, { hideInViewer: true });
    b.emit({
      type: 'mov-objects',
      pageId,
      parentId: rootId,
      shapes: ordered.map((s) => s.id),
      index: 0,
    });
    for (const s of ordered) {
      b.setAttrs(pageId, s.id as Uuid, { constraintsH: 'scale', constraintsV: 'scale' });
    }
    oldRootChildren = ordered.map((s) => s.id as Uuid);
  }

  if (opts.name !== undefined) {
    const n = normalizePathName(opts.name);
    if (!n) throw new ComponentError(`invalid component name "${opts.name}"`);
    b.setAttrs(pageId, rootId, { name: n });
  }
  const root = b.shape(pageId, rootId)!;
  const [path, name] = splitGroupName(String(root.name ?? ''));
  const normalized = mergePathItem(path, name);
  if (!name) throw new ComponentError('the component needs a non-empty name');
  if (normalized !== root.name)
    b.setAttrs(pageId, rootId, { name: normalized }, { ignoreTouched: true });

  const componentId = opts.componentId ?? (randomUUID() as Uuid);
  const inside = instanceRoot(b.objects(pageId), root.parentId as Uuid) !== undefined;
  b.emit({
    type: 'add-component',
    id: componentId,
    name,
    path,
    mainInstanceId: rootId,
    mainInstancePage: pageId,
  });
  b.setAttrs(pageId, rootId, {
    componentId,
    componentFile: file.id,
    componentRoot: inside ? null : true,
    mainInstance: true,
  });
  const objs = b.objects(pageId);
  for (const id of getChildrenIds(objs, rootId)) {
    if (objs[id]?.componentRoot !== undefined) b.setAttrs(pageId, id, { componentRoot: null });
  }
  void oldRootChildren;
  if (opts.scaleArtwork !== false && scaleArtwork(b, pageId, rootId) > 0)
    b.note(pageId, rootId, 'artwork: its layers scale with it (constraints scale)');
  b.rootIds.push(rootId);
  return { ...b.finish(), componentId, mainId: rootId };
}

// --- main → copies propagation (the slice of Penpot's component sync we need) ---

/**
 * After a main shape's `attrs` changed, give every copy of it (in this file,
 * any page, through nested chains) the new value unless the copy has that
 * attr's sync group touched — what Penpot's component sync does when the
 * editor saves a main. Only for the attrs our planners change on mains.
 */
export function propagateToCopies(
  b: PlanBuilder,
  mainId: Uuid,
  attrs: Record<string, string>,
): void {
  const frontier: Uuid[] = [mainId];
  const seen = new Set<Uuid>(frontier);
  const valueOf = (id: Uuid): Rec | undefined => {
    for (const pid of b.scratch.data.pages) {
      const s = b.objects(pid)[id];
      if (s) return s as Rec;
    }
    return undefined;
  };
  while (frontier.length) {
    const ref = frontier.shift()!;
    const origin = valueOf(ref);
    if (!origin) continue;
    for (const pid of b.scratch.data.pages) {
      const objs = b.objects(pid);
      for (const s of Object.values(objs)) {
        // a head swapped in the 2.21 format copies its own component's main
        const copied = hasSwapGroup(s)
          ? getComponent(b.scratch, s.componentId as Uuid)?.mainInstanceId
          : s.shapeRef;
        if (copied !== ref || seen.has(s.id as Uuid)) continue;
        seen.add(s.id as Uuid);
        const touched = touchedOf(s);
        const patch: Rec = {};
        for (const [attr, group] of Object.entries(attrs)) {
          if (!touched.includes(group)) patch[attr] = origin[attr];
        }
        b.setAttrs(pid, s.id as Uuid, patch, { ignoreTouched: true });
        frontier.push(s.id as Uuid);
      }
    }
  }
}

// --- rename -------------------------------------------------------------------

/**
 * `mod-component` for `c` with `patch` applied. Penpot's mod-component
 * REMOVES `annotation`, `variantId` and `variantProperties` it does not
 * carry, so the values to keep always travel; a key set to `undefined` /
 * `null` in `patch` is an intended removal (declare it with
 * `PlanBuilder.intend`, or `simulate` refuses it as data loss).
 */
export function modComponent(c: ComponentRecord, patch: Partial<ComponentRecord>): Rec {
  const next = { ...c, ...patch };
  const out: Rec = { type: 'mod-component', id: c.id, name: next.name, path: next.path ?? '' };
  if (next.annotation !== undefined && next.annotation !== null)
    out['annotation'] = next.annotation;
  if (next.variantId) out['variantId'] = next.variantId;
  if (next.variantProperties !== undefined && next.variantProperties !== null)
    out['variantProperties'] = structuredClone(next.variantProperties);
  return out;
}

/**
 * Rename a component and its main instance root (`path / name` style), and
 * propagate the new name to copies whose name is not overridden. A variant
 * component renames its whole variant set (see `planRenameVariantSet`).
 */
export function planRenameComponent(
  file: ReplicaFile,
  componentId: Uuid,
  newName: string,
): WritePlan {
  const c = getComponent(file, componentId);
  if (!c) throw new ComponentError(`component ${componentId} not found`);
  const clean = normalizePathName(newName);
  if (!clean) throw new ComponentError(`invalid component name "${newName}"`);
  const b = new PlanBuilder(file);
  if (c.variantId) {
    renameVariantSetInto(b, c.variantId, clean, c.mainInstancePage);
    return b.finish();
  }
  const [path, name] = splitGroupName(clean);
  if (
    c.name === name &&
    String(c.path ?? '') === String(path ?? '') &&
    b.shape(c.mainInstancePage, c.mainInstanceId)?.name === clean
  ) {
    b.warn(`nothing to change: the component is already named "${clean}"`);
    return b.finish();
  }
  b.emit(modComponent(c, { name, path }));
  b.setAttrs(c.mainInstancePage, c.mainInstanceId, { name: clean });
  propagateToCopies(b, c.mainInstanceId, { name: 'name-group' });
  b.rootIds.push(c.mainInstanceId);
  b.warn(
    'copies in other files that use this library get the new name when Penpot syncs them (on open, after accepting the library update)',
  );
  return b.finish();
}

/** The editor's annotation field holds this many characters (`component.cljs`, `:max-length 300`). */
export const ANNOTATION_MAX = 300;

/**
 * Create, edit or remove (`null`) a component's annotation, as the
 * editor's `update-component-annotation` (`workspace.cljs`): one
 * `mod-component` carrying the component's other fields. The component
 * must be this file's (a library's is annotated in the library). A blank
 * text is a removal, as the editor never keeps one; past the editor's 300
 * characters it is stored and warned.
 */
export function planAnnotateComponent(
  file: ReplicaFile,
  componentId: Uuid,
  annotation: string | null,
): WritePlan {
  const c = getComponent(file, componentId);
  if (!c) {
    const deleted = getComponent(file, componentId, true);
    throw new ComponentError(
      deleted
        ? `component "${deleted.name}" is deleted; restore it before annotating it`
        : `component ${componentId} not found in this file (a library's component is annotated in the library: fileId of that library)`,
    );
  }
  const b = new PlanBuilder(file);
  const label = c.path ? `${c.path} / ${c.name}` : c.name;
  let text = annotation;
  if (text !== null && text.trim() === '') {
    b.warn('an empty annotation removes it (the editor never keeps a blank one)');
    text = null;
  }
  const before = c.annotation ?? null;
  if ((before ?? null) === text) {
    b.warn(
      `nothing to change: component "${label}" ${text === null ? 'has no annotation' : 'already has that annotation'}`,
    );
    return b.finish();
  }
  if (text !== null && text.length > ANNOTATION_MAX)
    b.warn(
      `the annotation of "${label}" is ${text.length} characters; stored whole, but the editor's field holds ${ANNOTATION_MAX}`,
    );
  if (text === null)
    b.intend({ kind: 'drop-component-fields', componentId: c.id, fields: ['annotation'] });
  b.emit(modComponent(c, { annotation: text ?? undefined }));
  const short = (v: string) => JSON.stringify(v.length > 60 ? `${v.slice(0, 57)}…` : v);
  b.warn(
    `annotation of component "${label}": ${before === null ? '(none)' : short(before)} → ${text === null ? '(none)' : short(text)}`,
  );
  return b.finish();
}

/**
 * Duplicate a component as a NEW component (Penpot assets panel
 * "Duplicate", `generate-duplicate-component` in logic/libraries.cljc): its
 * main tree cloned with new ids, `width + 50` to the right of the main, in
 * the same parent; a new component record with the same path, name and
 * annotation (Penpot keeps the name; `name` gives another). Mains of other
 * components nested inside become copies of them (Penpot
 * `convert-nested-main`). A variant is not duplicated here: Penpot's
 * "Add new variant" (`planAddVariant`) makes a new variant of its set.
 */
export function planDuplicateComponent(
  file: ReplicaFile,
  componentId: Uuid,
  opts: { name?: string; newComponentId?: Uuid } = {},
): WritePlan & { componentId: Uuid; mainId: Uuid } {
  const c = getComponent(file, componentId);
  if (!c) {
    const deleted = getComponent(file, componentId, true);
    throw new ComponentError(
      deleted
        ? `component "${deleted.name}" is deleted; restore it before duplicating it`
        : `component ${componentId} not found in this file (a library's component is duplicated in the library)`,
    );
  }
  if (c.variantId)
    throw new ComponentError(
      `"${componentFullName(c)}" is a variant: add-variant duplicates it into its set`,
    );
  const pageId = c.mainInstancePage;
  const objects = pageObjects(file, pageId);
  const main = objects[c.mainInstanceId];
  if (!main) throw new ComponentError(`the main of "${c.name}" is not on its page`);
  const b = new PlanBuilder(file);
  const newCompId = opts.newComponentId ?? (randomUUID() as Uuid);
  const order = subtreePreorder(objects, main.id as Uuid);
  const ids = new Map(order.map((id) => [id, randomUUID() as Uuid]));
  const inverted = new Map([...ids].map(([a, n]) => [n, a]));
  // mains of other components inside this one (legacy files)
  const nestedMains = new Set(
    order.filter(
      (id) => id !== main.id && isMainInstance(objects[id]) && objects[id]!.componentId !== c.id,
    ),
  );
  const dx = Number(main.width) + 50;
  const shapes: ShapeRecord[] = order.map((id) => {
    const n = movedShape(objects[id]!, dx, 0);
    n.id = ids.get(id)!;
    if (id === main.id) n.componentId = newCompId;
    else n.parentId = ids.get(objects[id]!.parentId as Uuid) ?? (objects[id]!.parentId as Uuid);
    n.frameId = ids.get(objects[id]!.frameId as Uuid) ?? (objects[id]!.frameId as Uuid);
    if (Array.isArray(n['shapes']))
      n['shapes'] = (n['shapes'] as Uuid[]).map((x) => ids.get(x) ?? x);
    const origin = inverted.get(n.id as Uuid)!;
    if (nestedMains.has(origin)) delete n['mainInstance'];
    if (
      [...parentsOf(objects, origin), objects[origin]].some(
        (p) => p && nestedMains.has(p.id as Uuid),
      )
    )
      n['shapeRef'] = origin;
    return n;
  });
  for (const s of shapes)
    b.emit({
      type: 'add-obj',
      pageId,
      id: s.id,
      obj: s,
      parentId: s.parentId,
      frameId: s.frameId,
      ignoreTouched: true,
    });
  const clean = opts.name !== undefined ? normalizePathName(opts.name) : undefined;
  if (opts.name !== undefined && !clean)
    throw new ComponentError(`invalid component name "${opts.name}"`);
  const [path, name] = clean ? splitGroupName(clean) : [c.path ?? '', c.name];
  const newRootId = ids.get(main.id as Uuid)!;
  b.emit({
    type: 'add-component',
    id: newCompId,
    name,
    path: path ?? '',
    mainInstanceId: newRootId,
    mainInstancePage: pageId,
    ...(c.annotation ? { annotation: c.annotation } : {}),
  });
  if (clean) b.setAttrs(pageId, newRootId, { name: clean });
  const parent = objects[main.parentId as Uuid];
  if (parent && hasLayout(parent) === 'grid')
    b.warn(
      `the duplicate is in grid "${String(parent.name)}": Penpot assigns it a cell when the editor lays the grid out`,
    );
  if (!clean)
    b.warn(
      `the duplicate is named "${componentFullName(c)}" like the original (as Penpot does): components rename gives it its own name`,
    );
  b.rootIds.push(newRootId);
  return { ...b.finish(), componentId: newCompId, mainId: newRootId };
}

/** Shared with variants.ts: rename the container, every variant main and every component of the set. */
export function renameVariantSetInto(
  b: PlanBuilder,
  variantId: Uuid,
  clean: string,
  pageId: Uuid,
): void {
  const r = variantSetRename(b.scratch, pageId, variantId, clean);
  for (const n of r.names) b.setAttrs(pageId, n.id, { name: n.name });
  b.emit(...r.components);
  for (const n of r.names.slice(1)) propagateToCopies(b, n.id, { name: 'name-group' });
  b.rootIds.push(variantId);
}

/**
 * Penpot `generate-rename-variant`: the container and every variant main
 * take the stored name (`clean`, or `(empty)`), every component of the set
 * its path / name.
 */
function variantSetRename(
  file: ReplicaFile,
  pageId: Uuid,
  variantId: Uuid,
  clean: string,
): LayerRename {
  const stored = clean === '' ? '(empty)' : clean;
  const [path, name] = splitGroupName(stored);
  const container = pageObjects(file, pageId)[variantId];
  if (!container) throw new ComponentError(`variant container ${variantId} not found`);
  const names = [variantId, ...childIds(container)].map((id) => ({ id, name: stored }));
  const comps = Object.values(componentsOf(file));
  const components: Rec[] = [];
  for (const mainId of [...childIds(container)].reverse()) {
    const comp = comps.find((x) => x.mainInstanceId === mainId && !x.deleted);
    if (comp) components.push(modComponent(comp, { name, path }));
  }
  return { names, components, notes: [] };
}

/** A layer rename as the editor writes it: see {@link layerRename}. */
export interface LayerRename {
  /** Layers and their new names; the renamed layer first. */
  names: Array<{ id: Uuid; name: string }>;
  /** `mod-component` changes: the components whose main takes the new name. */
  components: Rec[];
  /** What the rename did besides the layer's own name (for warnings). */
  notes: string[];
}

/**
 * Rename layer `id` the way the Penpot editor does (`end-rename-shape`):
 * - a plain layer or a copy: only its name;
 * - the main of a component: the name in path form (`Icons/Star` →
 *   `Icons / Star`) and the component's path / name with it
 *   (`rename-component`). Penpot refuses a main whose name is not its
 *   component's `path / name` (`invalid-main-instance-name`);
 * - a variant container: the whole set (`rename-variant`);
 * - a variant main: refused, its name is its set's.
 * Throws {@link ComponentError} for what the editor refuses.
 */
export function layerRename(file: ReplicaFile, pageId: Uuid, id: Uuid, name: string): LayerRename {
  const s = pageObjects(file, pageId)[id];
  if (!s) throw new ComponentError(`shape ${id} not found`);
  const set = isVariantContainer(s);
  const comp = isMainInstance(s) ? getComponent(file, s.componentId as Uuid) : undefined;
  const main = !!comp && comp.mainInstanceId === id;
  if (!set && !main) return { names: [{ id, name }], components: [], notes: [] };
  // a variant main keeping its name (`{name}`, its set's new name) is no rename
  if (main && (s['variantId'] || comp!.variantId) && normalizePathName(name) === s.name)
    return { names: [], components: [], notes: [] };
  if (main && (s['variantId'] || comp!.variantId))
    throw new ComponentError(
      `a variant's name is its set's: rename the set (components {op:"rename-variant-set"}) or change this variant's property values (components {op:"set-variant-property"})`,
    );
  const clean = normalizePathName(name);
  if (!clean)
    throw new ComponentError(
      `"${name}" is not a usable ${set ? 'variant set' : 'component'} name (empty, or ending in "/")`,
    );
  const kind = set ? 'variant set' : 'component';
  const notes = clean === name ? [] : [`${kind} names are stored in path form: "${clean}"`];
  if (set) {
    const r = variantSetRename(file, pageId, id, clean);
    const comps = componentsOf(file);
    const changed = r.components.filter((c) => {
      const was = comps[c['id'] as string];
      return was?.name !== c['name'] || String(was?.path ?? '') !== c['path'];
    });
    const n = r.names.length - 1;
    if (changed.length)
      notes.push(
        `renames the whole set: ${n} variant main${n === 1 ? '' : 's'} and their components`,
      );
    return { ...r, components: changed, notes };
  }
  const [path, cname] = splitGroupName(clean);
  const same = comp!.name === cname && String(comp!.path ?? '') === path;
  return {
    names: [{ id, name: clean }],
    components: same ? [] : [modComponent(comp!, { name: cname, path })],
    notes: same ? notes : [...notes, `its component is renamed with it`],
  };
}

// --- delete / restore -------------------------------------------------------------

/**
 * Delete a component the way the editor does: the component record is
 * marked deleted and keeps a copy of the main's shapes (so it can be
 * restored), then the main instance is removed from its page. Copies stay
 * and keep pointing at the deleted component (Penpot shows them as
 * "component not found" until it is restored or they are detached).
 */
export function planDeleteComponent(file: ReplicaFile, componentId: Uuid): WritePlan {
  const c = getComponent(file, componentId);
  if (!c) throw new ComponentError(`component ${componentId} not found (or already deleted)`);
  const pageId = c.mainInstancePage;
  const b = new PlanBuilder(file);
  const objects = b.objects(pageId);
  const root = objects[c.mainInstanceId];
  if (!root) throw new ComponentError(`main instance of "${c.name}" not found`);
  const parent = objects[root.parentId as Uuid];
  b.emit({ type: 'del-component', id: componentId });
  const descendants = getChildrenIds(objects, root.id as Uuid).reverse();
  for (const id of descendants) b.emit({ type: 'del-obj', pageId, id, ignoreTouched: true });
  b.emit({ type: 'del-obj', pageId, id: root.id });
  // Empty groups / variant containers go too (Penpot `find-all-empty-parents`).
  let p = parent;
  while (
    p &&
    p.id !== ROOT_ID &&
    (p.type === 'group' || p.type === 'bool' || isVariantContainer(p)) &&
    childIds(b.shape(pageId, p.id as Uuid)).length === 0
  ) {
    const next = b.objects(pageId)[p.parentId as Uuid];
    b.emit({ type: 'del-obj', pageId, id: p.id });
    p = next;
  }
  const groups = parentsOf(b.objects(pageId), (p?.id ?? ROOT_ID) as Uuid).filter(
    (x) => x.type === 'group' || x.type === 'bool',
  );
  if (p && (p.type === 'group' || p.type === 'bool')) groups.unshift(p);
  if (groups.length) b.emit({ type: 'reg-objects', pageId, shapes: groups.map((g) => g.id) });
  const copies = countCopies(file, componentId);
  if (copies) {
    b.warn(
      `${copies} cop${copies === 1 ? 'y' : 'ies'} of "${componentFullName(c)}" in this file now point to a deleted component (restore it, or detach them)`,
    );
  }
  return b.finish();
}

function countCopies(file: ReplicaFile, componentId: Uuid): number {
  let n = 0;
  for (const pid of file.data.pages) {
    for (const s of Object.values(pageObjects(file, pid))) {
      if (s.componentId === componentId && !isMainInstance(s)) n++;
    }
  }
  return n;
}

/** Restore a deleted component: its main shapes go back where they were, the record is undeleted. */
export function planRestoreComponent(
  file: ReplicaFile,
  componentId: Uuid,
  opts: { pageId?: Uuid } = {},
): WritePlan {
  const c = getComponent(file, componentId, true);
  if (!c) throw new ComponentError(`component ${componentId} not found`);
  if (!c.deleted) throw new ComponentError(`component "${c.name}" is not deleted`);
  const stored = (c.objects ?? {}) as Objects;
  const mainRoot = stored[c.mainInstanceId];
  if (!mainRoot)
    throw new ComponentError(`deleted component "${c.name}" has no stored main shapes`);
  const pageId =
    opts.pageId ??
    (file.data.pagesIndex[c.mainInstancePage]
      ? c.mainInstancePage
      : file.data.pages[file.data.pages.length - 1]!);
  const b = new PlanBuilder(file);
  const objects = b.objects(pageId);
  const order = subtreePreorder(stored, c.mainInstanceId);
  const parentId = objects[mainRoot.parentId as Uuid] ? (mainRoot.parentId as Uuid) : ROOT_ID;
  const parent = objects[parentId]!;
  const inside = instanceRoot(objects, parentId) !== undefined;
  order.forEach((id, i) => {
    const s = structuredClone(stored[id]!) as ShapeRecord;
    if (i === 0) {
      s.parentId = parentId;
      if (parentId === ROOT_ID || !objects[s.frameId as Uuid]) {
        s.frameId =
          parentId === ROOT_ID ? ROOT_ID : ((isFrame(parent) ? parentId : parent.frameId) as Uuid);
      }
      if (inside) delete s.componentRoot;
      else s.componentRoot = true;
    }
    b.emit({
      type: 'add-obj',
      pageId,
      id: s.id,
      obj: s,
      parentId: s.parentId,
      frameId: s.frameId,
      ignoreTouched: true,
    });
  });
  if (c.variantId && !isVariantContainer(parent)) {
    // Penpot `generate-make-shapes-no-variant`: back to a plain component.
    const root = b.shape(pageId, c.mainInstanceId)!;
    const vname = String(root['variantName'] ?? '');
    const newName = mergePathItem(String(root.name ?? ''), vname.replace(/, /g, ' / '));
    const [path, name] = splitGroupName(newName);
    b.emit(modComponent(c, { name, path, variantId: undefined, variantProperties: undefined }));
    b.intend({
      kind: 'drop-component-fields',
      componentId: c.id,
      fields: ['variantId', 'variantProperties'],
    });
    b.setAttrs(pageId, c.mainInstanceId, { variantId: null, variantName: null, name: newName });
    b.warn(
      `"${c.name}" was a variant whose set is gone: restored as a plain component "${newName}"`,
    );
  }
  b.emit({ type: 'restore-component', id: componentId, pageId });
  if (parent.type === 'group' || parent.type === 'bool') {
    b.emit({ type: 'reg-objects', pageId, shapes: [parentId] });
  }
  b.rootIds.push(c.mainInstanceId);
  return b.finish();
}

export { libraryMap, locateShape };
