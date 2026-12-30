/**
 * Read-side helpers for component planning: lookups across a file and its
 * linked libraries, tree walks, and Penpot's naming rules. Re-expressed from
 * the behaviour of Penpot's `types/component.cljc`, `types/container.cljc`,
 * `types/file.cljc` and `path_names.cljc` (spec only, no code taken).
 */
import { noteStoredShapeAttrs } from '@penpot-tools/penpot-model';
import {
  getChildrenIds,
  getParentIds,
  ROOT_ID,
  type Objects,
  type ShapeRecord,
} from '../apply/util.ts';
import type { ReplicaFile, Uuid } from '../types.ts';

export type Rec = Record<string, unknown>;
export { ROOT_ID, type Objects, type ShapeRecord };

/** A component record as stored in `data.components`. */
export interface ComponentRecord {
  id: Uuid;
  name: string;
  path: string;
  mainInstanceId: Uuid;
  mainInstancePage: Uuid;
  annotation?: string;
  variantId?: Uuid;
  variantProperties?: Array<{ name: string; value: string }>;
  deleted?: boolean;
  objects?: Objects;
  modifiedAt?: string;
}

/**
 * The file being edited plus the library files it may reference
 * (`componentFile` ≠ file id). Fetch them with `PenpotClient.getFile` for
 * each id `getFileLibraries` returns.
 */
export type Libraries = ReadonlyArray<ReplicaFile> | ReadonlyMap<Uuid, ReplicaFile>;

export function libraryMap(file: ReplicaFile, libraries: Libraries = []): Map<Uuid, ReplicaFile> {
  const out = new Map<Uuid, ReplicaFile>();
  const list = Array.isArray(libraries)
    ? libraries
    : [...(libraries as ReadonlyMap<Uuid, ReplicaFile>).values()];
  for (const l of list) {
    // copies of its components keep the undeclared attributes they carry
    noteStoredShapeAttrs(l.data);
    out.set(l.id, l);
  }
  out.set(file.id, file);
  return out;
}

export class ComponentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ComponentError';
  }
}

// --- shapes -----------------------------------------------------------------

export function pageObjects(file: ReplicaFile, pageId: Uuid): Objects {
  const page = file.data.pagesIndex[pageId];
  if (!page) throw new ComponentError(`page ${pageId} not found in file ${file.id}`);
  return page.objects as unknown as Objects;
}

/** Find a shape anywhere in the file's pages. */
export function locateShape(
  file: ReplicaFile,
  shapeId: Uuid,
  pageId?: Uuid,
): { pageId: Uuid; objects: Objects; shape: ShapeRecord } {
  const pages = pageId ? [pageId] : file.data.pages;
  for (const pid of pages) {
    const objects = file.data.pagesIndex[pid]?.objects as unknown as Objects | undefined;
    const shape = objects?.[shapeId];
    if (objects && shape) return { pageId: pid, objects, shape };
  }
  throw new ComponentError(`shape ${shapeId} not found${pageId ? ` on page ${pageId}` : ''}`);
}

export function childIds(shape: ShapeRecord | undefined): Uuid[] {
  return (shape?.['shapes'] as Uuid[] | undefined) ?? [];
}

/** `id` and its descendants in Penpot's clone order (pre-order, children in `shapes` order). */
export function subtreePreorder(objects: Objects, id: Uuid): Uuid[] {
  const out: Uuid[] = [];
  const seen = new Set<Uuid>();
  const walk = (x: Uuid) => {
    if (seen.has(x) || !objects[x]) return;
    seen.add(x);
    out.push(x);
    for (const c of childIds(objects[x])) walk(c);
  };
  walk(id);
  return out;
}

export { getChildrenIds, getParentIds };

// --- component predicates (Penpot `types/component.cljc`) -------------------

export const isInstanceRoot = (s: ShapeRecord | undefined): boolean => s?.componentRoot === true;
export const isInstanceHead = (s: ShapeRecord | undefined): boolean =>
  s?.componentId !== undefined && s?.componentId !== null;
export const inCopy = (s: ShapeRecord | undefined): boolean =>
  s?.shapeRef !== undefined && s?.shapeRef !== null;
export const isMainInstance = (s: ShapeRecord | undefined): boolean => s?.mainInstance === true;
export const isVariantContainer = (s: ShapeRecord | undefined): boolean =>
  s?.['isVariantContainer'] === true;

/**
 * How a file marks a swapped nested copy (README "Two override formats").
 * Before 2.21: a slot group naming the main's child it replaces, `shapeRef` →
 * its own component's main. In 2.21: `swap-group`, `shapeRef` → the child it
 * replaces (its position).
 */
export const SWAP_SLOT_PREFIX = 'swap-slot-';
export const SWAP_GROUP = 'swap-group';

export function touchedOf(s: ShapeRecord | undefined): string[] {
  return Array.isArray(s?.touched) ? [...(s!.touched as string[])] : [];
}

export function getSwapSlot(s: ShapeRecord | undefined): Uuid | undefined {
  const g = touchedOf(s).find((t) => t.startsWith(SWAP_SLOT_PREFIX));
  return g ? (g.slice(SWAP_SLOT_PREFIX.length) as Uuid) : undefined;
}

export const isSwapMark = (group: string): boolean =>
  group === SWAP_GROUP || group.startsWith(SWAP_SLOT_PREFIX);

/** Swapped in the 2.21 format: `shapeRef` names its position. */
export const hasSwapGroup = (s: ShapeRecord | undefined): boolean =>
  touchedOf(s).includes(SWAP_GROUP);

/** Swapped, in either format. */
export const isSwapped = (s: ShapeRecord | undefined): boolean => touchedOf(s).some(isSwapMark);

export function normalTouched(s: ShapeRecord | undefined): string[] {
  return touchedOf(s).filter((t) => !isSwapMark(t));
}

/** Ancestors of `id` (nearest first), without the root frame. */
export function parentsOf(objects: Objects, id: Uuid): ShapeRecord[] {
  return getParentIds(objects, id)
    .filter((p) => p !== ROOT_ID)
    .map((p) => objects[p])
    .filter((x): x is ShapeRecord => !!x);
}

/** Penpot `has-any-copy-parent?`. */
export function hasCopyParent(objects: Objects, id: Uuid): boolean {
  return parentsOf(objects, id).some(inCopy);
}

/** Penpot `get-instance-root`: nearest shape (self included) with `componentRoot`. */
export function instanceRoot(objects: Objects, id: Uuid): ShapeRecord | undefined {
  let cur: ShapeRecord | undefined = objects[id];
  const seen = new Set<string>();
  while (cur && cur.id !== ROOT_ID && !seen.has(cur.id)) {
    seen.add(cur.id);
    if (isInstanceRoot(cur)) return cur;
    cur = objects[cur.parentId as Uuid];
  }
  return undefined;
}

/** Penpot `find-component-main` (only-direct-child? = true). */
export function findComponentMain(objects: Objects, id: Uuid): ShapeRecord | undefined {
  let cur: ShapeRecord | undefined = objects[id];
  const seen = new Set<string>();
  while (cur && cur.id !== ROOT_ID && !seen.has(cur.id)) {
    seen.add(cur.id);
    if (cur.parentId === undefined || cur.parentId === null) return cur;
    if (isMainInstance(cur)) return cur;
    if (isInstanceHead(cur)) return undefined;
    cur = objects[cur.parentId as Uuid];
  }
  return undefined;
}

/** Penpot `in-any-component?`: inside a copy, a head, or inside a main. */
export function inAnyComponent(objects: Objects, shape: ShapeRecord | undefined): boolean {
  if (!shape || shape.id === ROOT_ID) return false;
  return (
    inCopy(shape) || isInstanceHead(shape) || findComponentMain(objects, shape.id) !== undefined
  );
}

/** Heads that are ancestors of `id` (self included), top-down (Penpot `get-parent-heads`). */
export function parentHeads(objects: Objects, id: Uuid): ShapeRecord[] {
  const chain = [objects[id], ...parentsOf(objects, id)].filter(
    (x): x is ShapeRecord => !!x && x.id !== ROOT_ID,
  );
  return chain.filter(isInstanceHead).reverse();
}

/** Nearest head (self included) of the copy `id` belongs to (Penpot `get-head-shape`). */
export function headShape(objects: Objects, id: Uuid): ShapeRecord | undefined {
  let cur: ShapeRecord | undefined = objects[id];
  const seen = new Set<string>();
  while (cur && cur.id !== ROOT_ID && !seen.has(cur.id)) {
    seen.add(cur.id);
    if (isInstanceHead(cur)) return cur;
    if (!inCopy(cur)) return undefined;
    cur = objects[cur.parentId as Uuid];
  }
  return undefined;
}

/** Penpot `get-component-shape`: the top copy root (or copy head nested in a main). */
export function componentShape(objects: Objects, id: Uuid): ShapeRecord | undefined {
  let cur: ShapeRecord | undefined = objects[id];
  const seen = new Set<string>();
  while (cur && cur.id !== ROOT_ID && !seen.has(cur.id)) {
    seen.add(cur.id);
    if (isInstanceRoot(cur)) return cur;
    if (!inCopy(cur)) return undefined;
    const parent: ShapeRecord | undefined = objects[cur.parentId as Uuid];
    if (isInstanceHead(cur) && !inCopy(parent)) return cur;
    cur = parent;
  }
  return undefined;
}

// --- components ---------------------------------------------------------------

export function componentsOf(file: ReplicaFile): Record<string, ComponentRecord> {
  return ((file.data as unknown as Rec)['components'] ?? {}) as Record<string, ComponentRecord>;
}

export function getComponent(
  file: ReplicaFile | undefined,
  id: Uuid | undefined,
  includeDeleted = false,
): ComponentRecord | undefined {
  if (!file || !id) return undefined;
  const c = componentsOf(file)[id];
  if (!c) return undefined;
  if (c.deleted && !includeDeleted) return undefined;
  return c;
}

/**
 * Where a component's shapes live: its main instance's page, or the
 * component record itself when deleted.
 */
export interface ComponentContainer {
  file: ReplicaFile;
  component: ComponentRecord;
  objects: Objects;
  /** Page id, or undefined for a deleted component (container = component). */
  pageId?: Uuid;
  root: ShapeRecord | undefined;
}

export function componentContainer(
  file: ReplicaFile,
  component: ComponentRecord,
): ComponentContainer {
  if (component.deleted) {
    const objects = (component.objects ?? {}) as Objects;
    return {
      file,
      component,
      objects,
      root: objects[component.mainInstanceId] ?? objects[component.id],
    };
  }
  const objects = (file.data.pagesIndex[component.mainInstancePage]?.objects ??
    {}) as unknown as Objects;
  return {
    file,
    component,
    objects,
    pageId: component.mainInstancePage,
    root: objects[component.mainInstanceId],
  };
}

/** Shape `shapeId` inside the main tree of `component` (Penpot `get-component-shape` of file.cljc). */
export function componentShapeById(cc: ComponentContainer, shapeId: Uuid): ShapeRecord | undefined {
  if (!cc.root) return undefined;
  const s = cc.objects[shapeId];
  if (!s) return undefined;
  if (s.id === cc.root.id) return s;
  return getParentIds(cc.objects, shapeId).includes(cc.root.id) ? s : undefined;
}

export interface RefShape {
  shape: ShapeRecord;
  container: ComponentContainer;
}

/**
 * Penpot `find-ref-shape`: the shape `shape.shapeRef` names, looked up in
 * the component of each parent head (top-down) until found.
 */
export function findRefShape(
  libs: Map<Uuid, ReplicaFile>,
  objects: Objects,
  shape: ShapeRecord,
  includeDeleted = true,
): RefShape | undefined {
  const ref = shape.shapeRef as Uuid | undefined;
  if (!ref) return undefined;
  for (const head of parentHeads(objects, shape.id)) {
    const lib = libs.get(head.componentFile as Uuid);
    const comp = getComponent(lib, head.componentId as Uuid, includeDeleted);
    if (!lib || !comp) continue;
    const cc = componentContainer(lib, comp);
    const found = componentShapeById(cc, ref);
    if (found) return { shape: found, container: cc };
  }
  return undefined;
}

/**
 * The shape whose content `shape` copies: its own component's main for a head
 * swapped in the 2.21 format (its `shapeRef` is the position it takes), else
 * `findRefShape` (Penpot 2.21 `find-content-ref-shape`).
 */
export function findContentRef(
  libs: Map<Uuid, ReplicaFile>,
  objects: Objects,
  shape: ShapeRecord,
  includeDeleted = true,
): RefShape | undefined {
  if (!hasSwapGroup(shape)) return findRefShape(libs, objects, shape, includeDeleted);
  const lib = libs.get(shape.componentFile as Uuid);
  const comp = getComponent(lib, shape.componentId as Uuid, includeDeleted);
  if (!lib || !comp) return undefined;
  const cc = componentContainer(lib, comp);
  return cc.root && { shape: cc.root, container: cc };
}

/**
 * Penpot `find-swap-slot`: the swap slot a copy head occupies (its own, or
 * the one of the shape it references, or the referenced main's id).
 */
export function findSwapSlot(
  libs: Map<Uuid, ReplicaFile>,
  objects: Objects,
  shape: ShapeRecord,
  seen: Set<string> = new Set(),
): Uuid | undefined {
  if (seen.has(shape.id)) return undefined;
  const own = getSwapSlot(shape);
  if (own) return own;
  const ref = findRefShape(libs, objects, shape);
  if (!ref) return shape.id as Uuid;
  const refSlot = getSwapSlot(ref.shape);
  if (refSlot) return refSlot;
  if (isMainInstance(ref.shape)) return shape.id as Uuid;
  seen.add(shape.id);
  return findSwapSlot(libs, ref.container.objects, ref.shape, seen);
}

// --- names (Penpot `path_names.cljc`) ------------------------------------------

/**
 * Penpot's `trim` (cuerdas): only `\n \f \r \t` and the space, unlike
 * `String.trim()`, which also strips NBSP, ideographic space… A name
 * Penpot keeps as is must not be rewritten (or judged invalid) here.
 */
export function penpotTrim(s: string): string {
  return s.replace(/^[\n\f\r\t ]+|[\n\f\r\t ]+$/g, '');
}

/** Penpot's `blank?` (cuerdas): empty, or only whitespace / Unicode separators. */
export function penpotBlank(s: string): boolean {
  return s.length === 0 || /^[\s\p{Z}]+$/u.test(s);
}

export function splitPath(path: string): string[] {
  return path
    .split('/')
    .map(penpotTrim)
    .filter((s) => s.length > 0);
}

export function joinPath(parts: readonly string[]): string {
  return parts.join(' / ');
}

/** `'a / b / c'` → `['a / b', 'c']`. */
export function splitGroupName(name: string): [string, string] {
  const parts = splitPath(name);
  return [joinPath(parts.slice(0, -1)), parts[parts.length - 1] ?? ''];
}

export function mergePathItem(path: string, name: string): string {
  if (path) return name ? `${path} / ${name}` : path;
  return name;
}

export function cleanPath(path: string): string {
  return joinPath(splitPath(path));
}

/** Penpot `normalize-path-name`: trimmed, cleaned, or null when unusable. */
export function normalizePathName(name: string): string | null {
  const t = penpotTrim(name);
  const clean = cleanPath(t);
  if (t.endsWith('/') || penpotBlank(clean)) return null;
  return clean;
}

/** `path / name` of a component, the name its main instance root carries. */
export function componentFullName(c: ComponentRecord): string {
  return mergePathItem(c.path ?? '', c.name);
}

// --- misc -----------------------------------------------------------------------

export function clone<T>(v: T): T {
  return v === undefined ? v : structuredClone(v);
}

export function isFrame(s: ShapeRecord | undefined): boolean {
  return s?.type === 'frame';
}

/** frameId a child of `parent` gets: the parent if it is a board, else the parent's frame. */
export function frameIdFor(objects: Objects, parentId: Uuid): Uuid {
  const p = objects[parentId];
  if (!p) return ROOT_ID;
  if (p.id === ROOT_ID || isFrame(p)) return p.id as Uuid;
  return (p.frameId as Uuid | undefined) ?? ROOT_ID;
}

export function hasLayout(s: ShapeRecord | undefined): 'flex' | 'grid' | undefined {
  const l = s?.['layout'];
  return l === 'flex' || l === 'grid' ? l : undefined;
}

/**
 * Descendant ids in Penpot's `get-children-ids` order: a node's direct
 * children first, then each child's descendants (not a plain pre-order).
 */
export function penpotChildrenIds(objects: Objects, id: Uuid): Uuid[] {
  const out: Uuid[] = [];
  const seen = new Set<Uuid>();
  const collect = (pid: Uuid) => {
    if (seen.has(pid)) return;
    seen.add(pid);
    const kids = childIds(objects[pid]);
    out.push(...kids);
    for (const k of kids) collect(k);
  };
  collect(id);
  return out;
}

/** Penpot `components-nesting-loop?`: would `children` under `parents` nest a component in itself? */
export function nestingLoop(children: ShapeRecord[], parents: ShapeRecord[]): boolean {
  const cs = new Set(children.map((s) => s.componentId).filter(Boolean));
  return parents.some((p) => p.componentId && cs.has(p.componentId));
}
