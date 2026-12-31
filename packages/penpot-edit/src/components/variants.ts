/**
 * Variants: a variant set is a board (`isVariantContainer: true`) whose
 * children are the mains of its components; each component carries
 * `variantId` (= the container's id) and `variantProperties`
 * ([{name, value}], same names in the same order for the whole set), and
 * each main carries `variantId` and `variantName` (the non-empty values
 * joined by ", "). The container, every main and every component are named
 * after the set (component `path` / `name` from its `path / name`).
 *
 * Spec: Penpot `types/variant.cljc`, `logic/variants.cljc`,
 * `logic/variant_properties.cljc`, `files/variant.cljc` and the editor
 * events of `data/workspace/variants.cljs` (`combine-as-variants`,
 * `transform-in-variant`, `add-new-variant`, `add-new-property`,
 * `update-property-name`, `update-property-value`, `remove-property`,
 * `rename-variant`, `variants-switch`). Confirmed in the editor (README).
 */
import { randomUUID } from 'node:crypto';
import { makeSelrect, rectToPoints } from '@penpot-tools/penpot-geom';
import type { ReplicaFile, Uuid, WritePlan } from '../types.ts';
import { composePlans, PlanBuilder } from './builder.ts';
import { modComponent, planCreateComponent, renameVariantSetInto, wrapperBoard } from './create.ts';
import { boundsOf, movedShape } from './geometry.ts';
import { swapInto } from './swap.ts';
import { withCopyTokens } from '../tokens/resync.ts';
import { VARIANT_STROKE } from './variant-chrome.ts';
import {
  childIds,
  ComponentError,
  componentContainer,
  componentsOf,
  getComponent,
  getParentIds,
  hasLayout,
  isFrame,
  isInstanceHead,
  isMainInstance,
  isVariantContainer,
  libraryMap,
  locateShape,
  nestingLoop,
  normalizePathName,
  parentsOf,
  ROOT_ID,
  splitGroupName,
  splitPath,
  joinPath,
  subtreePreorder,
  inCopy,
  type ComponentRecord,
  type Libraries,
  type Objects,
  type Rec,
  type ShapeRecord,
} from './model.ts';

export interface VariantProperty {
  name: string;
  value: string;
}

// ---------------------------------------------------------------------------
// Property text rules (Penpot `types/variant.cljc`)
// ---------------------------------------------------------------------------

export const PROPERTY_MAX_LENGTH = 60;
const PROPERTY_PREFIX = 'Property ';
const VALUE_PREFIX = 'Value ';

function sanitizeText(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  return v.replace(/[,=]/g, '').trim();
}

/** Penpot `prepare-property-name`: cleaned name, or null when invalid. */
export function preparePropertyName(v: unknown): string | null {
  const s = sanitizeText(v);
  if (s === null || s === '' || s.length > PROPERTY_MAX_LENGTH) return null;
  return s;
}

/** Penpot `prepare-property-value` (null → ""). */
export function preparePropertyValue(v: unknown): string | null {
  const s = sanitizeText(v === null || v === undefined ? '' : v);
  if (s === null || s.length > PROPERTY_MAX_LENGTH) return null;
  return s;
}

/**
 * A property name or value as Penpot stores it (`,` and `=` removed: they
 * separate the parts of a variant name; trimmed). Look a property up with
 * it so the caller's original spelling still finds the stored one.
 */
export function normalizePropertyText(v: string): string {
  return sanitizeText(v) ?? '';
}

/** Index of the property called `name`: exact, else as Penpot would have stored it. */
export function propertyIndex(props: readonly { name: string }[], name: string): number {
  const exact = props.findIndex((p) => p.name === name);
  if (exact >= 0) return exact;
  const clean = normalizePropertyText(name);
  return props.findIndex((p) => p.name === clean);
}

/** Why a property text the caller gave is invalid (for the error message). */
function invalidReason(v: string, name: boolean): string {
  const s = normalizePropertyText(v);
  if (s.length > PROPERTY_MAX_LENGTH) return ` (over ${PROPERTY_MAX_LENGTH} characters)`;
  if (name && s === '') return v.trim() === '' ? ' (empty)' : ' (empty without "," and "=")';
  return '';
}

/**
 * Warn when Penpot's rules store `given` as something else (no silent
 * normalisation): `,` / `=` removed, cut to 60 characters, made unique.
 */
function noteStored(b: PlanBuilder, what: string, given: string, stored: string): void {
  if (given.trim() === stored) return;
  const why: string[] = [];
  if (/[,=]/.test(given)) why.push('"," and "=" are not allowed');
  const clean = normalizePropertyText(given);
  if (clean.length > PROPERTY_MAX_LENGTH) why.push(`max ${PROPERTY_MAX_LENGTH} characters`);
  if (stored !== clean.slice(0, PROPERTY_MAX_LENGTH).trim()) why.push('made unique');
  b.warn(`${what} "${given}" stored as "${stored}"${why.length ? ` (${why.join('; ')})` : ''}`);
}

/** Property names and values of a set: `[{ name, values }]` in property order, values in first-seen order. */
export function variantSetProperties(
  file: ReplicaFile,
  variantId: Uuid,
): Array<{ name: string; values: string[] }> {
  const comps = variantComponents(file, variantId);
  const out: Array<{ name: string; values: string[] }> = [];
  for (const c of comps) {
    (c.variantProperties ?? []).forEach((p, i) => {
      const col = (out[i] ??= { name: p.name, values: [] });
      if (!col.values.includes(p.value)) col.values.push(p.value);
    });
  }
  return out;
}

/** `Nav item: State=Active|Inactive, Layout=Row|Stacked` (a blank value prints as `""`). */
export function describeVariantSet(file: ReplicaFile, variantId: Uuid): string {
  const comps = variantComponents(file, variantId);
  const name = comps[0]
    ? comps[0].path
      ? `${comps[0].path} / ${comps[0].name}`
      : comps[0].name
    : '';
  const props = variantSetProperties(file, variantId)
    .map((p) => `${p.name}=${p.values.map((v) => (v === '' ? '""' : v)).join('|')}`)
    .join(', ');
  return `${name}: ${props}`;
}

export function propertiesToName(props: readonly VariantProperty[]): string {
  return props
    .map((p) => p.value)
    .filter((v) => v !== '')
    .join(', ');
}

/** `Type=Primary, State=Hover` (blank values omitted). */
export function propertiesToFormula(props: readonly VariantProperty[]): string {
  return props
    .filter((p) => p.value.trim() !== '')
    .map((p) => `${p.name}=${p.value}`)
    .join(', ');
}

/**
 * `Type=Primary, Size=` → properties, in order: the one parser of variant
 * formulas (markup `data-variant`, component refs). A part without `=` or
 * without a name is skipped; an empty value (`Size=`, or `Size=""` as
 * `describeVariantSet` prints it) is kept as the blank value Penpot stores.
 */
export function formulaToProperties(s: string): VariantProperty[] {
  const out: VariantProperty[] = [];
  for (const part of s.split(',')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const name = part.slice(0, i).trim();
    const raw = part.slice(i + 1).trim();
    if (name) out.push({ name, value: raw === '""' ? '' : raw });
  }
  return out;
}

export function nextPropertyNumber(props: readonly { name: string }[]): number {
  let max = 0;
  for (const p of props) {
    const m = /Property (\d+)/.exec(p.name);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return Math.max(max, props.length) + 1;
}

function addNewProps(props: VariantProperty[], values: string[]): VariantProperty[] {
  const n = nextPropertyNumber(props);
  return [...props, ...values.map((value, i) => ({ name: `${PROPERTY_PREFIX}${n + i}`, value }))];
}

function splitBaseAndNumber(item: string): [string, number] {
  const m = /\((\d+)\)$/.exec(item);
  return [item.replace(/\(\d+\)$/, '').trim(), m ? Number(m[1]) : 0];
}

/** Penpot `update-number-in-repeated-item`. */
export function uniqueInList(items: readonly string[], item: string): string {
  const taken = new Map<string, Set<number>>();
  for (const it of items) {
    const [b, n] = splitBaseAndNumber(it);
    if (!taken.has(b)) taken.set(b, new Set());
    taken.get(b)!.add(n);
  }
  const [base, num] = splitBaseAndNumber(item);
  const nums = taken.get(base) ?? new Set();
  let n = num;
  while (nums.has(n)) n++;
  return `${base}${n > 0 ? ` (${n})` : ''}`;
}

function numbered(base: string, n: number): string {
  const suffix = ` (${n})`;
  const b = base.slice(0, PROPERTY_MAX_LENGTH - suffix.length).trim();
  return b === '' ? `(${n})` : `${b}${suffix}`;
}

/** Penpot `unique-property-text`. */
function uniqueText(taken: readonly string[], text0: string): string {
  let text = text0.trim();
  const [b0, n0] = splitBaseAndNumber(text);
  text =
    n0 > 0 && text.length > PROPERTY_MAX_LENGTH
      ? numbered(b0, n0)
      : text.slice(0, PROPERTY_MAX_LENGTH).trim();
  const set = new Set(taken);
  if (!set.has(text)) return text;
  const [base, num] = splitBaseAndNumber(text);
  for (let i = Math.max(num, 1); ; i++) {
    const c = numbered(base, i);
    if (!set.has(c)) return c;
  }
}

function sanitizeValue(v: unknown): string {
  return (sanitizeText(v) ?? '').slice(0, PROPERTY_MAX_LENGTH).trim();
}

function sanitizeProperties(props: VariantProperty[]): VariantProperty[] {
  const out: VariantProperty[] = [];
  for (const p of props) {
    let name = sanitizeText(p.name) ?? '';
    if (name.trim() === '') name = `${PROPERTY_PREFIX}${nextPropertyNumber(out)}`;
    out.push({
      ...p,
      name: uniqueText(
        out.map((x) => x.name),
        name,
      ),
      value: sanitizeValue(p.value),
    });
  }
  return out;
}

/** Penpot `sanitize-properties-set` (vectors in layers-panel order, top first). */
export function sanitizePropertiesSet(seq: VariantProperty[][]): VariantProperty[][] {
  const cleaned = seq.map(sanitizeProperties);
  const names: string[] = [];
  for (const props of cleaned)
    for (const p of props) if (!names.includes(p.name)) names.push(p.name);
  const aligned = cleaned.map((props) =>
    names.map((n) => props.find((p) => p.name === n) ?? { name: n, value: '' }),
  );
  const acc: VariantProperty[][] = [];
  for (const props of aligned) {
    const seen = acc.map((a) => JSON.stringify(a.map((p) => p.value)));
    if (props.length === 0 || !seen.includes(JSON.stringify(props.map((p) => p.value)))) {
      acc.push(props);
      continue;
    }
    let idx = 0;
    props.forEach((p, i) => {
      if (p.value.trim() !== '') idx = i;
    });
    const taken = acc.map((a) => a[idx]?.value ?? '');
    const next = props.map((p) => ({ ...p }));
    next[idx]!.value = uniqueText(taken, next[idx]!.value);
    acc.push(next);
  }
  return acc;
}

/** Penpot `distance`: earlier properties weigh more. */
export function propertiesDistance(
  a: readonly VariantProperty[],
  b: readonly VariantProperty[],
): number {
  let d = 0;
  const n = a.length;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i]!.name !== b[i]!.name || a[i]!.value !== b[i]!.value) d += 2 ** (n - i);
  }
  return d;
}

function removePrefix(name: string, prefix: string): string {
  if (name.startsWith(`${prefix} / `)) return name.slice(prefix.length + 3);
  if (name.startsWith(prefix)) return name.slice(prefix.length);
  return name;
}

/** Penpot `path-to-properties`. */
function pathToProperties(
  path: string,
  properties: VariantProperty[],
  minProps = 0,
): VariantProperty[] {
  const cpath = splitPath(path).map(sanitizeValue);
  const total = Math.max(cpath.length, minProps);
  const assigned = properties.map((p, i) => ({ ...p, value: cpath[i] ?? '' }));
  const full = [...cpath, ...Array<string>(Math.max(0, total - cpath.length)).fill('')].slice(
    0,
    total,
  );
  return addNewProps(assigned, full.slice(properties.length));
}

// ---------------------------------------------------------------------------
// Lookups
// ---------------------------------------------------------------------------

/** Components of a variant set, in Penpot's order (`find-variant-components`: reverse of the container's children). */
export function variantComponents(file: ReplicaFile, variantId: Uuid): ComponentRecord[] {
  const comps = Object.values(componentsOf(file));
  const any = comps.find((c) => c.variantId === variantId && !c.deleted);
  if (!any) return [];
  const objects = (file.data.pagesIndex[any.mainInstancePage]?.objects ?? {}) as unknown as Objects;
  return childIds(objects[variantId])
    .map((id) => objects[id]?.componentId as Uuid | undefined)
    .map((cid) => (cid ? componentsOf(file)[cid] : undefined))
    .filter((c): c is ComponentRecord => !!c)
    .reverse();
}

function setPage(file: ReplicaFile, variantId: Uuid): Uuid {
  for (const pid of file.data.pages) {
    if (file.data.pagesIndex[pid]?.objects?.[variantId]) return pid;
  }
  throw new ComponentError(`variant container ${variantId} not found`);
}

function liveComponent(b: PlanBuilder, id: Uuid): ComponentRecord {
  const c = getComponent(b.scratch, id, true);
  if (!c) throw new ComponentError(`component ${id} not found`);
  return c;
}

function setComponentProps(
  b: PlanBuilder,
  c: ComponentRecord,
  props: VariantProperty[],
  pageId: Uuid,
  extra: Partial<ComponentRecord> = {},
): void {
  b.emit(modComponent(c, { ...extra, variantProperties: props }));
  b.setAttrs(pageId, c.mainInstanceId, { variantName: propertiesToName(props) });
}

// ---------------------------------------------------------------------------
// Create a set
// ---------------------------------------------------------------------------

function containerBoard(
  id: Uuid,
  name: string,
  box: { x: number; y: number; width: number; height: number },
  parentId: Uuid,
  frameId: Uuid,
  flex: boolean,
): ShapeRecord {
  const s = wrapperBoard(id, name, box, parentId, frameId) as Rec;
  if (!flex && frameId === ROOT_ID) {
    // `create-artboard-from-shapes` on the root: a normal (shown) board.
    delete s['hideInViewer'];
    delete s['showContent'];
  }
  Object.assign(s, {
    r1: 20,
    r2: 20,
    r3: 20,
    r4: 20,
    strokes: [{ ...VARIANT_STROKE }],
    fills: [],
    isVariantContainer: true,
  });
  if (flex) {
    Object.assign(s, {
      layout: 'flex',
      layoutFlexDir: 'row',
      layoutGapType: 'multiple',
      layoutGap: { rowGap: 0, columnGap: 20 },
      layoutPadding: { p1: 30, p2: 30, p3: 30, p4: 30 },
      layoutPaddingType: 'simple',
      layoutWrapType: 'nowrap',
      layoutAlignItems: 'start',
      layoutJustifyContent: 'start',
      layoutAlignContent: 'stretch',
      layoutItemHSizing: 'auto',
      layoutItemVSizing: 'auto',
    });
  }
  return s as ShapeRecord;
}

function mainsOf(
  file: ReplicaFile,
  pageId: Uuid,
  ids: Uuid[],
): Array<{ shape: ShapeRecord; comp: ComponentRecord }> {
  const objects = file.data.pagesIndex[pageId]?.objects as unknown as Objects | undefined;
  if (!objects) throw new ComponentError(`page ${pageId} not found`);
  return ids.map((id) => {
    const shape = objects[id];
    if (!shape) throw new ComponentError(`shape ${id} not found on page ${pageId}`);
    if (!isMainInstance(shape))
      throw new ComponentError(`"${String(shape.name)}" is not a component main`);
    const comp = getComponent(file, shape.componentId as Uuid);
    if (!comp) throw new ComponentError(`component of "${String(shape.name)}" not found`);
    if (comp.variantId) throw new ComponentError(`"${String(shape.name)}" is already a variant`);
    return { shape, comp };
  });
}

export interface CombineOptions {
  pageId: Uuid;
  /** Main instance roots of plain (non-variant) components; their order is the variants' order. */
  mainIds: Uuid[];
  variantId?: Uuid;
  /**
   * Name for the set (`path / name`). Without it Penpot's rule applies: the
   * common path prefix of the mains' names, or `Component` when they share
   * none (e.g. mains named `Primary` and `Secondary`). With it the result is
   * what the editor leaves after "Combine as variants" + renaming the set:
   * property values still come from the mains' names.
   */
  name?: string;
  /**
   * Names for the value columns the mains' paths make, in order
   * (`Nav item / Active / Row` → `['State', 'Layout']`). Columns without one
   * keep `Property N`; more names than columns is an error.
   */
  properties?: string[];
}

export interface CombineResult {
  variantId: Uuid;
  /** Property names and values the set ended up with (Penpot's normalisation applied). */
  properties: Array<{ name: string; values: string[] }>;
  /** `Set name: Prop=A|B, …`, for the caller. */
  summary: string;
}

/**
 * Combine existing components into one variant set (Penpot "Combine as
 * variants"). The set is named after the common path prefix of the mains
 * (`Button / Primary` + `Button / Secondary` → `Button`, values `Primary`,
 * `Secondary`), or `Component` when there is none.
 */
export function planCombineAsVariants(
  file: ReplicaFile,
  opts: CombineOptions,
): WritePlan & CombineResult {
  const ids = [...new Set(opts.mainIds)];
  if (ids.length < 2) throw new ComponentError('combine needs at least two component mains');
  const mains = mainsOf(file, opts.pageId, ids);
  const b = new PlanBuilder(file);
  const { pageId } = opts;
  const objects = b.objects(pageId);

  const rect = (() => {
    const xs = mains.map((m) => Number(m.shape.x));
    const ys = mains.map((m) => Number(m.shape.y));
    const x2 = mains.map((m) => Number(m.shape.x) + Number(m.shape.width));
    const y2 = mains.map((m) => Number(m.shape.y) + Number(m.shape.height));
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { x, y, width: Math.max(...x2) - x, height: Math.max(...y2) - y };
  })();
  const paths = mains.map((m) => splitPath(String(m.shape.name)));
  const prefix: string[] = [];
  for (let i = 0; paths.every((p) => i < p.length && p[i] === paths[0]![i]); i++)
    prefix.push(paths[0]![i]!);
  const addWrapper = prefix.length === 0;
  const chains = ids.map((id) => [...getParentIds(objects, id)].reverse());
  let commonParent: Uuid = ROOT_ID;
  for (let i = 0; chains.every((c) => i < c.length && c[i] === chains[0]![i]); i++)
    commonParent = chains[0]![i]!;

  // Name and properties of the first main (transform-in-variant with a prefix).
  const first = mains[0]!;
  let cpath = splitPath(
    addWrapper ? `Component/${String(first.shape.name)}` : String(first.shape.name),
  );
  if (prefix.length) cpath = [joinPath(prefix), ...cpath.slice(prefix.length)];
  const name = cpath[0]!;
  const numProps = Math.max(1, cpath.length - 1);
  const variantId = opts.variantId ?? (randomUUID() as Uuid);

  const container = containerBoard(
    variantId,
    name,
    { x: rect.x - 30, y: rect.y - 30, width: rect.width + 60, height: rect.height + 60 },
    commonParent,
    commonParent === ROOT_ID || isFrame(objects[commonParent])
      ? commonParent
      : (objects[commonParent]!.frameId as Uuid),
    false,
  );
  b.emit({
    type: 'add-obj',
    pageId,
    id: variantId,
    obj: container,
    parentId: commonParent,
    frameId: container.frameId,
  });
  for (const m of mains)
    if (isFrame(m.shape)) b.setAttrs(pageId, m.shape.id as Uuid, { hideInViewer: true });
  b.emit({
    type: 'mov-objects',
    pageId,
    parentId: variantId,
    shapes: [...ids].reverse(),
    index: 0,
  });

  const [cp, cn] = splitGroupName(name);
  // first main: properties from its path
  const firstProps: VariantProperty[] = Array.from({ length: numProps }, (_, i) => ({
    name: `${PROPERTY_PREFIX}${i + 1}`,
    value: cpath.length > 1 ? sanitizeValue(cpath[i + 1] ?? '') : `${VALUE_PREFIX}${i + 1}`,
  }));
  const assigned = new Map<Uuid, VariantProperty[]>([[first.comp.id, firstProps]]);
  const order: Uuid[] = [first.comp.id];
  // the others, one at a time like the editor's relocations
  for (const m of mains.slice(1)) {
    const names = assigned.get(order[0]!)!.map((p) => ({ name: p.name, value: '' }));
    let props = pathToProperties(removePrefix(String(m.shape.name), name), names, names.length);
    if (props.length > names.length) {
      for (const cid of order) {
        const cur = assigned.get(cid)!;
        assigned.set(cid, [
          ...cur,
          ...props.slice(cur.length).map((p) => ({ name: p.name, value: '' })),
        ]);
      }
    }
    const used = new Set([...assigned.values()].flatMap((ps) => ps.map((p) => p.value)));
    if (props.length && props.every((p) => p.value.trim() === '')) {
      let n = 1;
      while (used.has(`${VALUE_PREFIX}${n}`)) n++;
      props = props.map((p, i) =>
        i === props.length - 1 ? { ...p, value: `${VALUE_PREFIX}${n}` } : p,
      );
    }
    assigned.set(m.comp.id, props);
    order.push(m.comp.id);
  }
  // Values the mains' paths gave that Penpot's rules changed.
  mains.forEach((m, k) => {
    const raw = k === 0 ? cpath.slice(1) : splitPath(removePrefix(String(m.shape.name), name));
    raw.forEach((given, i) => {
      const stored = assigned.get(m.comp.id)![i]?.value;
      if (stored !== undefined && sanitizeValue(given) === stored)
        noteStored(b, `value (from "${String(m.shape.name)}")`, given, stored);
    });
  });
  if (opts.properties?.length) {
    const names = assigned.get(order[0]!)!.map((p) => p.name);
    if (opts.properties.length > names.length) {
      throw new ComponentError(
        `${opts.properties.length} property names for ${names.length} value column(s): the mains' names make ${names.length} (e.g. "${String(first.shape.name)}"; "Set / A / B" = 2 columns)`,
      );
    }
    opts.properties.forEach((given, i) => {
      const clean = preparePropertyName(given);
      if (!clean)
        throw new ComponentError(`invalid property name "${given}"${invalidReason(given, true)}`);
      const unique = uniqueInList(
        names.filter((_, j) => j !== i),
        clean,
      );
      noteStored(b, 'property name', given, unique);
      names[i] = unique;
    });
    for (const [cid, props] of assigned)
      assigned.set(
        cid,
        props.map((p, i) => ({ ...p, name: names[i] ?? p.name })),
      );
  }
  for (const m of mains) {
    const props = assigned.get(m.comp.id)!;
    b.setAttrs(pageId, m.shape.id as Uuid, {
      name,
      variantId,
      variantName: propertiesToName(props),
      constraintsH: 'left',
      constraintsV: 'top',
      fixedScroll: false,
    });
    b.emit(modComponent(m.comp, { name: cn, path: cp, variantId, variantProperties: props }));
  }
  b.emit({ type: 'reg-objects', pageId, shapes: [variantId] });
  if (opts.name !== undefined) {
    const clean = normalizePathName(opts.name);
    if (!clean) throw new ComponentError(`invalid variant set name "${opts.name}"`);
    if (clean !== name) renameVariantSetInto(b, variantId, clean, pageId);
  }
  warnOverlaps(b, pageId, variantId, commonParent, ids);
  b.rootIds.push(variantId);
  const properties = variantSetProperties(b.scratch, variantId);
  const summary = describeVariantSet(b.scratch, variantId);
  return { ...b.finish(), variantId, properties, summary };
}

/**
 * Penpot wraps the mains where they are (their bounds + 30 px, no layout),
 * so the new set can cover layers next to them (another specimen, a section
 * rule): each one it overlaps is warned, with how to fix it.
 */
function warnOverlaps(
  b: PlanBuilder,
  pageId: Uuid,
  variantId: Uuid,
  parentId: Uuid,
  mainIds: Uuid[],
): void {
  const objects = b.objects(pageId);
  const set = objects[variantId];
  // in a flex / grid board the layout pass places the set as one more item
  if (hasLayout(objects[parentId])) return;
  if (!set) return;
  const box = boundsOf([set]);
  const mains = new Set<string>(mainIds);
  const hits: string[] = [];
  for (const id of childIds(objects[parentId])) {
    if (id === variantId || mains.has(id)) continue;
    const s = objects[id];
    if (!s || s['hidden'] === true) continue;
    const o = boundsOf([s]);
    const w = Math.min(box.x + box.width, o.x + o.width) - Math.max(box.x, o.x);
    const h = Math.min(box.y + box.height, o.y + o.height) - Math.max(box.y, o.y);
    if (w > 0.5 && h > 0.5)
      hits.push(`"${String(s.name)}" ${id} (${Math.round(w)}×${Math.round(h)} px)`);
  }
  if (!hits.length) return;
  const r = (n: number) => Math.round(n);
  b.warn(
    `the new variant set "${String(set.name)}" (its mains wrapped in place, as Penpot: their bounds + 30 px, at ${r(box.x)},${r(box.y)} ${r(box.width)}×${r(box.height)}) overlaps ${hits.length} layer${hits.length === 1 ? '' : 's'} next to them: ${hits.slice(0, 8).join(', ')}${hits.length > 8 ? ', …' : ''}; move them or the set (edit move), or declare the set in write_markup (data-variants) to lay it out`,
  );
}

/**
 * Turn one component into a variant set (Penpot "Create variant"): a flex
 * container around its main, a first property (`Property 1`, or one per
 * path item), and a duplicate as the second variant.
 */
export function planCreateVariantSet(
  file: ReplicaFile,
  opts: { pageId: Uuid; mainId: Uuid; variantId?: Uuid; duplicate?: boolean },
): WritePlan & { variantId: Uuid; variants: CreatedVariant[]; summary: string } {
  const [{ shape: main, comp }] = mainsOf(file, opts.pageId, [opts.mainId]);
  const b = new PlanBuilder(file);
  const { pageId } = opts;
  const objects = b.objects(pageId);
  const parentId = main!.parentId as Uuid;
  const parent = objects[parentId];
  const cpath = splitPath(String(main!.name));
  const name = cpath[0]!;
  const numProps = Math.max(1, cpath.length - 1);
  const delta = hasLayout(parent) ? { x: 0, y: 0 } : { x: -30, y: -30 };
  const variantId = opts.variantId ?? (randomUUID() as Uuid);
  const w = Number(main!.width);
  const h = Number(main!.height);
  const duplicate = opts.duplicate !== false;
  const box = {
    x: Number(main!.x) + delta.x,
    y: Number(main!.y) + delta.y,
    width: w + 60,
    height: h + 60,
  };
  const frameId = parentId === ROOT_ID || isFrame(parent) ? parentId : (parent!.frameId as Uuid);
  const container = containerBoard(variantId, name, box, parentId, frameId, true);
  const siblings = childIds(parent);
  b.emit({
    type: 'add-obj',
    pageId,
    id: variantId,
    obj: container,
    parentId,
    frameId,
    index: siblings.indexOf(main!.id as Uuid) + 1,
  });
  if (isFrame(main)) b.setAttrs(pageId, main!.id as Uuid, { hideInViewer: true });
  b.emit({ type: 'mov-objects', pageId, parentId: variantId, shapes: [main!.id], index: 0 });
  const props: VariantProperty[] = Array.from({ length: numProps }, (_, i) => ({
    name: `${PROPERTY_PREFIX}${i + 1}`,
    value: cpath.length > 1 ? sanitizeValue(cpath[i + 1] ?? '') : `${VALUE_PREFIX}${i + 1}`,
  }));
  cpath
    .slice(1)
    .forEach((given, i) =>
      noteStored(b, `value (from "${String(main!.name)}")`, given, props[i]?.value ?? ''),
    );
  const [cp, cn] = splitGroupName(name);
  b.setAttrs(pageId, main!.id as Uuid, { name, variantId, variantName: propertiesToName(props) });
  b.emit(modComponent(comp, { name: cn, path: cp, variantId, variantProperties: props }));
  const made = [comp.id as Uuid];
  if (duplicate) made.push(addVariantInto(b, liveComponent(b, comp.id), pageId));
  b.rootIds.push(variantId);
  return {
    ...b.finish(),
    variantId,
    variants: made.map((id) => createdVariant(b, id)),
    summary: describeVariantSet(b.scratch, variantId),
  };
}

/** A variant an op made: its component, main and property values. */
export interface CreatedVariant {
  componentId: Uuid;
  mainId: Uuid;
  properties: VariantProperty[];
}

function createdVariant(b: PlanBuilder, componentId: Uuid): CreatedVariant {
  const c = liveComponent(b, componentId);
  return {
    componentId,
    mainId: c.mainInstanceId as Uuid,
    properties: structuredClone(c.variantProperties ?? []),
  };
}

/** `Type=Primary, Size=L (component <id>, main <id>)`, for op reports. */
export function describeCreatedVariant(v: CreatedVariant): string {
  const props = v.properties.map((p) => `${p.name}=${p.value}`).join(', ');
  return `${props || '(no properties)'} (component ${v.componentId}, main ${v.mainId})`;
}

// ---------------------------------------------------------------------------
// Add a variant (duplicate one)
// ---------------------------------------------------------------------------

function addVariantInto(
  b: PlanBuilder,
  comp: ComponentRecord,
  pageId: Uuid,
  newComponentId?: Uuid,
): Uuid {
  if (!comp.variantId) throw new ComponentError(`"${comp.name}" is not a variant`);
  const variantId = comp.variantId;
  const objects = b.objects(pageId);
  const container = objects[variantId];
  const main = objects[comp.mainInstanceId];
  if (!container || !main) throw new ComponentError(`variant set of "${comp.name}" not found`);
  const props = comp.variantProperties ?? [];
  const comps = variantComponents(b.scratch, variantId);
  const last = props[props.length - 1];
  const distinct = new Set(
    comps.map((c) => c.variantProperties?.find((p) => p.name === last?.name)?.value ?? ''),
  );
  const value = `${VALUE_PREFIX}${distinct.size + 1}`;
  const flex = hasLayout(container) === 'flex';

  // Where the duplicate goes.
  const gap = Number((container['layoutGap'] as Rec | undefined)?.['columnGap'] ?? 20);
  let dx: number;
  let dy = 0;
  if (flex) {
    const right = Math.max(
      ...childIds(container).map((id) => Number(objects[id]!.x) + Number(objects[id]!.width)),
    );
    dx = right + gap - Number(main.x);
    dy =
      Number((objects[childIds(container)[childIds(container).length - 1]!] ?? main).y) -
      Number(main.y);
  } else {
    const width = Number(container.width) + Number(main.width) + 20;
    dx = Number(container.x) + width - (Number(main.width) + 30) - Number(main.x);
  }

  // Penpot `duplicate-component`: clone the main tree with new ids.
  const newCompId = newComponentId ?? (randomUUID() as Uuid);
  const order = subtreePreorder(objects, main.id as Uuid);
  const ids = new Map(order.map((id) => [id, randomUUID() as Uuid]));
  const newRootId = ids.get(main.id as Uuid)!;
  const shapes: ShapeRecord[] = order.map((id) => {
    const n = movedShape(objects[id]!, dx, dy);
    n.id = ids.get(id)!;
    if (id === main.id) {
      n.componentId = newCompId;
      n.parentId = variantId;
      n.frameId = variantId;
    } else {
      const p = objects[objects[id]!.parentId as Uuid]!;
      n.parentId = ids.get(p.id as Uuid)!;
      n.frameId = isFrame(p)
        ? ids.get(p.id as Uuid)!
        : (ids.get(objects[id]!.frameId as Uuid) ?? (objects[id]!.frameId as Uuid));
    }
    if (Array.isArray(n['shapes']))
      n['shapes'] = (n['shapes'] as Uuid[]).map((c) => ids.get(c) ?? c);
    return n;
  });
  for (const s of shapes) {
    b.emit({
      type: 'add-obj',
      pageId,
      id: s.id,
      obj: s,
      parentId: s.parentId,
      frameId: s.frameId,
      ignoreTouched: true,
    });
  }
  b.emit({
    type: 'add-component',
    id: newCompId,
    name: comp.name,
    path: comp.path ?? '',
    mainInstanceId: newRootId,
    mainInstancePage: pageId,
    // Penpot's add-new-variant goes through generate-duplicate-component: the annotation stays
    ...(comp.annotation ? { annotation: comp.annotation } : {}),
    variantId,
    ...(props.length ? { variantProperties: structuredClone(props) } : {}),
  });
  const newProps = props.map((p, i) => (i === props.length - 1 ? { ...p, value } : { ...p }));
  if (props.length) setComponentProps(b, liveComponent(b, newCompId), newProps, pageId);
  b.emit({ type: 'mov-objects', pageId, parentId: variantId, shapes: [newRootId], index: 0 });
  if (!flex) {
    const width = Number(container.width) + Number(main.width) + 20;
    const c = b.shape(pageId, variantId)!;
    const sr = makeSelrect(Number(c.x), Number(c.y), width, Number(c.height));
    b.setAttrs(pageId, variantId, { width: sr.width, selrect: sr, points: rectToPoints(sr) });
  } else if (container['layoutItemHSizing'] === 'auto') {
    const c = b.shape(pageId, variantId)!;
    const width = Number(c.width) + Number(main.width) + gap;
    const sr = makeSelrect(Number(c.x), Number(c.y), width, Number(c.height));
    b.setAttrs(pageId, variantId, { width: sr.width, selrect: sr, points: rectToPoints(sr) });
  }
  b.rootIds.push(newRootId);
  return newCompId;
}

/** Add a variant to a set by duplicating `componentId` (Penpot "Add new variant"). */
export function planAddVariant(
  file: ReplicaFile,
  componentId: Uuid,
): WritePlan & { componentId: Uuid; variants: CreatedVariant[]; summary: string } {
  const comp = getComponent(file, componentId);
  if (!comp?.variantId) throw new ComponentError(`component ${componentId} is not a variant`);
  const b = new PlanBuilder(file);
  const id = addVariantInto(b, comp, comp.mainInstancePage);
  return {
    ...b.finish(),
    componentId: id,
    variants: [createdVariant(b, id)],
    summary: describeVariantSet(b.scratch, comp.variantId),
  };
}

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------

/** Add a property to every variant of the set (value "" or `value`). */
export function planAddVariantProperty(
  file: ReplicaFile,
  variantId: Uuid,
  opts: { name?: string; value?: string } = {},
): WritePlan {
  const comps = variantComponents(file, variantId);
  if (!comps.length) throw new ComponentError(`variant set ${variantId} not found`);
  const props = comps[comps.length - 1]!.variantProperties ?? [];
  let name =
    opts.name !== undefined
      ? preparePropertyName(opts.name)
      : `${PROPERTY_PREFIX}${nextPropertyNumber(props)}`;
  if (!name)
    throw new ComponentError(
      `invalid property name "${opts.name}"${invalidReason(opts.name ?? '', true)}`,
    );
  name = uniqueInList(
    props.map((p) => p.name),
    name,
  );
  const value = opts.value ? preparePropertyValue(opts.value) : '';
  if (value === null)
    throw new ComponentError(
      `invalid property value "${opts.value}"${invalidReason(opts.value ?? '', false)}`,
    );
  const b = new PlanBuilder(file);
  if (opts.name !== undefined) noteStored(b, 'property name', opts.name, name);
  if (opts.value) noteStored(b, 'value', opts.value, value);
  const pageId = setPage(file, variantId);
  for (const c of comps) {
    setComponentProps(
      b,
      liveComponent(b, c.id),
      [...(c.variantProperties ?? []), { name, value }],
      pageId,
    );
  }
  b.rootIds.push(variantId);
  return b.finish();
}

/** Rename the property at `pos` in every variant (made unique with " (n)"). */
export function planRenameVariantProperty(
  file: ReplicaFile,
  variantId: Uuid,
  pos: number,
  newName: string,
): WritePlan {
  const clean = preparePropertyName(newName);
  if (!clean)
    throw new ComponentError(`invalid property name "${newName}"${invalidReason(newName, true)}`);
  const comps = variantComponents(file, variantId);
  const props = comps[comps.length - 1]?.variantProperties ?? [];
  if (pos < 0 || pos >= props.length) throw new ComponentError(`no property at position ${pos}`);
  const others = props.filter((_, i) => i !== pos).map((p) => p.name);
  const name = uniqueInList(others, clean);
  const b = new PlanBuilder(file);
  noteStored(b, 'property name', newName, name);
  for (const c of comps) {
    const next = (c.variantProperties ?? []).map((p, i) => (i === pos ? { ...p, name } : p));
    b.emit(modComponent(liveComponent(b, c.id), { variantProperties: next }));
  }
  b.rootIds.push(variantId);
  return b.finish();
}

/** Set the value of the property at `pos` for one variant. */
export function planSetVariantPropertyValue(
  file: ReplicaFile,
  componentId: Uuid,
  pos: number,
  value: string,
): WritePlan {
  const c = getComponent(file, componentId);
  if (!c?.variantId) throw new ComponentError(`component ${componentId} is not a variant`);
  const v = preparePropertyValue(value);
  if (v === null)
    throw new ComponentError(`invalid property value "${value}"${invalidReason(value, false)}`);
  const props = c.variantProperties ?? [];
  if (pos < 0 || pos >= props.length) throw new ComponentError(`no property at position ${pos}`);
  const next = props.map((p, i) => (i === pos ? { ...p, value: v } : p));
  const b = new PlanBuilder(file);
  noteStored(b, 'value', value, v);
  setComponentProps(b, c, next, c.mainInstancePage);
  b.rootIds.push(c.mainInstanceId);
  return b.finish();
}

/** Remove the property at `pos` from every variant; clashing combinations get " (n)" like Penpot. */
export function planRemoveVariantProperty(
  file: ReplicaFile,
  variantId: Uuid,
  pos: number,
): WritePlan {
  const pageId = setPage(file, variantId);
  const objects = file.data.pagesIndex[pageId]!.objects as unknown as Objects;
  const container = objects[variantId]!;
  const members = childIds(container)
    .map((id) => objects[id])
    .filter((s): s is ShapeRecord => !!s && s.variantId === variantId)
    .map((s) => getComponent(file, s.componentId as Uuid, true))
    .filter((c): c is ComponentRecord => !!c && c.variantId === variantId)
    .reverse();
  const props = members[0]?.variantProperties ?? [];
  if (pos < 0 || pos >= props.length) throw new ComponentError(`no property at position ${pos}`);
  if (props.length <= 1) throw new ComponentError('a variant set needs at least one property');
  const stripped = members.map((c) => (c.variantProperties ?? []).filter((_, i) => i !== pos));
  const sanitized = sanitizePropertiesSet(stripped);
  const b = new PlanBuilder(file);
  members.forEach((c, i) => {
    stripped[i]!.forEach((p, j) => {
      const after = sanitized[i]![j]!;
      if (after.value !== p.value)
        b.warn(
          `"${propertiesToName(stripped[i]!) || c.name}": value "${p.value}" of ${after.name} stored as "${after.value}" (two variants would be identical without ${props[pos]!.name})`,
        );
    });
  });
  members.forEach((c, i) => setComponentProps(b, liveComponent(b, c.id), sanitized[i]!, pageId));
  b.rootIds.push(variantId);
  return b.finish();
}

/** Rename a variant set: container, mains and components (`path / name`). */
export function planRenameVariantSet(file: ReplicaFile, variantId: Uuid, name: string): WritePlan {
  const clean = normalizePathName(name) ?? '';
  const b = new PlanBuilder(file);
  renameVariantSetInto(b, variantId, clean, setPage(file, variantId));
  return b.finish();
}

// ---------------------------------------------------------------------------
// Switch the variant of a copy
// ---------------------------------------------------------------------------

export interface PropertyValue {
  /** Property name or position. */
  property: string | number;
  value: string;
}

/** One property, or several at once (`values`: one switch, never through intermediate variants). */
export type SwitchVariantOptions = PropertyValue | { values: PropertyValue[] };

/**
 * Switch a variant copy to the sibling variant with `property = value`
 * (the nearest by Penpot's weighted distance on the other properties), as
 * a swap that keeps the overrides both variants agree on. With `values`,
 * the variant with every value given (else the nearest to them all), in
 * one swap: a hop per property would go through intermediate variants,
 * losing (and warning about) overrides the old and the final variant agree
 * on.
 */
export function planSwitchVariant(
  file: ReplicaFile,
  libraries: Libraries,
  copyHeadId: Uuid,
  opts: SwitchVariantOptions,
): WritePlan & { componentId: Uuid } {
  const libs = libraryMap(file, libraries);
  const { objects, shape } = locateShape(file, copyHeadId);
  if (!inCopy(shape) || !isInstanceHead(shape)) {
    throw new ComponentError(`"${String(shape.name)}" is not the root of a component copy`);
  }
  const lib = libs.get(shape.componentFile as Uuid);
  const comp = getComponent(lib, shape.componentId as Uuid);
  if (!lib || !comp)
    throw new ComponentError(
      `component of "${String(shape.name)}" not found (library not passed?)`,
    );
  if (!comp.variantId)
    throw new ComponentError(`"${String(shape.name)}" is not a copy of a variant`);
  const props = comp.variantProperties ?? [];
  const all = variantComponents(lib, comp.variantId);
  const asked = 'values' in opts ? opts.values : [opts];
  if (!asked.length) throw new ComponentError('switch: no property given');
  const wanted = new Map<number, string>();
  for (const a of asked) {
    const pos = typeof a.property === 'number' ? a.property : propertyIndex(props, a.property);
    if (pos < 0 || pos >= props.length)
      throw new ComponentError(
        `no property ${String(a.property)} in "${comp.name}" (${props.map((p) => p.name).join(', ')})`,
      );
    // The caller's spelling, or the form Penpot stored it in (no "," / "=").
    const value = all.some((c) => c.variantProperties?.[pos]?.value === a.value)
      ? a.value
      : normalizePropertyText(a.value);
    if (!all.some((c) => c.variantProperties?.[pos]?.value === value)) {
      const values = [...new Set(all.map((c) => c.variantProperties?.[pos]?.value))];
      throw new ComponentError(
        `no variant with ${props[pos]!.name}=${a.value} (values: ${values.join(', ')})`,
      );
    }
    wanted.set(pos, value);
  }
  const b = new PlanBuilder(file);
  if ([...wanted].every(([pos, v]) => props[pos]!.value === v)) {
    b.warn(`the copy already has ${wanted.size > 1 ? 'those values' : 'that value'}`);
    return { ...b.finish(), componentId: comp.id };
  }
  const target = props.map((p, i) => (wanted.has(i) ? { ...p, value: wanted.get(i)! } : p));
  const has = (c: ComponentRecord) =>
    [...wanted].every(([pos, v]) => c.variantProperties?.[pos]?.value === v);
  const others = all.filter((c) => c.id !== comp.id);
  // Penpot's switch: the variants with that value (several values: with
  // them all, or failing that every other variant), nearest first.
  const exact = others.filter(has);
  const valid = (exact.length ? exact : others).slice().reverse();
  if (!valid.length) throw new ComponentError(`no other variant in "${comp.name}"`);
  // clojure min-key: the last of the minima
  let nearest = valid[0]!;
  for (const c of valid) {
    if (
      propertiesDistance(target, c.variantProperties ?? []) <=
      propertiesDistance(target, nearest.variantProperties ?? [])
    )
      nearest = c;
  }
  const cc = componentContainer(lib, nearest);
  const kids = subtreePreorder(cc.objects, nearest.mainInstanceId).map((id) => cc.objects[id]!);
  const parents = [
    objects[shape.parentId as Uuid],
    ...parentsOf(objects, shape.parentId as Uuid),
  ].filter((x): x is ShapeRecord => !!x);
  if (nestingLoop(kids, parents))
    throw new ComponentError('the switch would nest a component in itself');
  const rootId = swapInto(b, libs, copyHeadId, nearest.id, {
    libraryFileId: lib.id,
    keepTouched: true,
  });
  // the editor re-resolves the switched copy's tokens against this file
  return { ...withCopyTokens(file, b.finish(), [rootId]), componentId: nearest.id };
}

export { isVariantContainer };

// ---------------------------------------------------------------------------
// A set from scratch
// ---------------------------------------------------------------------------

export interface VariantSetFromShapesOptions {
  pageId: Uuid;
  /** Set name, `path / name` style (e.g. `Controls / Button`). */
  name: string;
  /**
   * One entry per variant: the shapes that make it (one board, or several
   * shapes to wrap) and its property values in order (`['Primary', 'Default']`).
   */
  variants: Array<{ shapeIds: Uuid[]; values: string[] }>;
  /** Property names, in order. Default `Property 1…n`. */
  properties?: string[];
}

/**
 * Build a variant set from plain shapes in one atomic plan: a component per
 * variant, combined into a set named `name`, then the properties and values
 * set as given.
 */
export function planCreateVariantSetFromShapes(
  file: ReplicaFile,
  opts: VariantSetFromShapesOptions,
): WritePlan & { variantId: Uuid } {
  if (opts.variants.length < 2)
    throw new ComponentError('a variant set needs at least two variants');
  const n = Math.max(1, ...opts.variants.map((v) => v.values.length));
  const base = normalizePathName(opts.name);
  if (!base) throw new ComponentError(`invalid set name "${opts.name}"`);
  const combos = new Set(opts.variants.map((v) => JSON.stringify(v.values.map(sanitizeValue))));
  if (combos.size !== opts.variants.length)
    throw new ComponentError('two variants have the same property values');
  const mains: Uuid[] = [];
  const comps: Uuid[] = [];
  const variantId = randomUUID() as Uuid;
  const steps: Array<(f: ReplicaFile) => WritePlan> = opts.variants.map(
    (v, i) => (f: ReplicaFile) => {
      // Unique placeholder names make combine take `base` as the set name.
      const p = planCreateComponent(f, {
        pageId: opts.pageId,
        shapeIds: v.shapeIds,
        name: `${base} / ${i + 1}`,
      });
      mains.push(p.mainId);
      comps.push(p.componentId);
      return p;
    },
  );
  steps.push((f) => planCombineAsVariants(f, { pageId: opts.pageId, mainIds: mains, variantId }));
  for (let k = 1; k < n; k++) steps.push((f) => planAddVariantProperty(f, variantId));
  opts.variants.forEach((v, i) => {
    for (let pos = 0; pos < n; pos++) {
      steps.push((f) => planSetVariantPropertyValue(f, comps[i]!, pos, v.values[pos] ?? ''));
    }
  });
  (opts.properties ?? []).slice(0, n).forEach((name, pos) => {
    steps.push((f) => planRenameVariantProperty(f, variantId, pos, name));
  });
  return { ...composePlans(file, steps), variantId };
}

// ---------------------------------------------------------------------------
// A board as the set (markup `data-variants`)
// ---------------------------------------------------------------------------

export interface DefineVariantSetOptions {
  pageId: Uuid;
  /**
   * The board that becomes the set, its children the variants, laid out as
   * they are (its layout, fills and strokes stay). An existing set takes
   * the new variants in.
   */
  boardId: Uuid;
  /** Set name (`path / name`). Required for a new set; an existing set keeps its own. */
  name?: string;
  /** Mains of plain components, children of the board, and their property values. */
  variants: Array<{ mainId: Uuid; properties: VariantProperty[] }>;
}

/**
 * Make `boardId` a variant set whose children are the given mains, with the
 * property values given (what Penpot's combine ends with: container flagged
 * `isVariantContainer` and named after the set, mains and components named
 * after it with `variantId` / `variantName` / `variantProperties`), without
 * moving anything: the board keeps its place, size, layout and paint. On an
 * existing set the mains are added to it (Penpot: moving a main into a set);
 * a property the set lacks is added to every variant with an empty value.
 * Penpot's property rules apply (`sanitize-properties-set`), each change
 * warned. Every child of the board must be one of its variants.
 */
export function planDefineVariantSet(
  file: ReplicaFile,
  opts: DefineVariantSetOptions,
): WritePlan & CombineResult & { variants: CreatedVariant[] } {
  const { pageId, boardId } = opts;
  const objects = file.data.pagesIndex[pageId]?.objects as unknown as Objects | undefined;
  const board = objects?.[boardId];
  if (!objects || !board) throw new ComponentError(`board ${boardId} not found on page ${pageId}`);
  if (!isFrame(board)) throw new ComponentError(`"${String(board.name)}" is not a board`);
  const existing = isVariantContainer(board);
  if (
    !existing &&
    (isInstanceHead(board) ||
      inCopy(board) ||
      parentsOf(objects, boardId).some((p) => isMainInstance(p) || inCopy(p)))
  )
    throw new ComponentError(
      `"${String(board.name)}": a variant set cannot be a component nor sit inside one`,
    );
  if (!opts.variants.length) throw new ComponentError('a variant set needs at least one variant');
  const mains = mainsOf(
    file,
    pageId,
    opts.variants.map((v) => v.mainId),
  );
  const kids = childIds(board);
  for (const m of mains)
    if (m.shape.parentId !== boardId)
      throw new ComponentError(
        `"${String(m.shape.name)}" is not a child of "${String(board.name)}"`,
      );
  const given = new Map(opts.variants.map((v) => [v.mainId as string, v.properties]));
  for (const id of kids) {
    const s = objects[id];
    if (!s || given.has(id) || (existing && s.variantId === boardId)) continue;
    throw new ComponentError(
      `"${String(s.name)}" in variant set "${String(board.name)}" is not a variant: every child of a set is a component main with property values`,
    );
  }
  let name: string;
  if (existing) {
    name = String(board.name);
    const asked = opts.name === undefined ? undefined : normalizePathName(opts.name);
    if (asked && asked !== name)
      throw new ComponentError(
        `"${name}" is a variant set already; rename it with components rename-set, not "${opts.name}"`,
      );
  } else {
    const clean = opts.name === undefined ? null : normalizePathName(opts.name);
    if (!clean) throw new ComponentError(`invalid variant set name "${opts.name ?? ''}"`);
    name = clean;
  }
  const b = new PlanBuilder(file);
  // Penpot's layers-panel order (top first) = the set's component order. On
  // an existing set its variants go first, so Penpot's dedupe renames the
  // newcomer, never a value copies already use (markup declare.ts
  // `storedProperties` resolves copies in the same order).
  const panel = [...kids].reverse().filter((id) => objects[id]);
  const order = [...panel.filter((id) => !given.has(id)), ...panel.filter((id) => given.has(id))];
  const rows = order.map((id) => {
    const props = given.get(id);
    if (props) return props.map((p) => ({ name: p.name, value: p.value }));
    const c = getComponent(file, objects[id]!.componentId as Uuid, true);
    return structuredClone(c?.variantProperties ?? []);
  });
  const sanitized = sanitizePropertiesSet(rows);
  if (!sanitized.some((r) => r.length))
    throw new ComponentError(
      `variant set "${name}" needs at least one property (data-variant="Prop=Value")`,
    );
  const [cp, cn] = splitGroupName(name);
  if (!existing) b.setAttrs(pageId, boardId, { isVariantContainer: true, name });
  order.forEach((id, i) => {
    const props = sanitized[i]!;
    const shape = objects[id]!;
    const asked = given.get(id);
    if (!asked) {
      // an existing variant: a property the new ones brought, with an empty value
      const c = liveComponent(b, shape.componentId as Uuid);
      const was = c.variantProperties ?? [];
      if (deepEqualProps(was, props)) return;
      setComponentProps(b, c, props, pageId);
      const gained = props.length > was.length && was.every((p, k) => p.value === props[k]?.value);
      b.warn(
        `variant "${propertiesToFormula(was) || String(shape.name)}" of "${name}" now reads ${formulaWithBlanks(props)}${gained ? ' (the set gained a property)' : ''}`,
      );
      return;
    }
    const label = `"${propertiesToFormula(asked) || String(shape.name)}"`;
    asked.forEach((p, j) => {
      const stored = props.find((q, k) => k === j || q.name === p.name);
      if (!stored) return;
      noteStored(b, `${label}: property name`, p.name, stored.name);
      noteStored(b, `${label}: value of ${stored.name}`, p.value, stored.value);
    });
    const comp = liveComponent(b, shape.componentId as Uuid);
    if (isFrame(shape)) b.setAttrs(pageId, id, { hideInViewer: true });
    b.setAttrs(pageId, id, {
      name,
      variantId: boardId,
      variantName: propertiesToName(props),
      constraintsH: 'left',
      constraintsV: 'top',
      fixedScroll: false,
    });
    b.emit(
      modComponent(comp, { name: cn, path: cp, variantId: boardId, variantProperties: props }),
    );
  });
  b.rootIds.push(boardId);
  return {
    ...b.finish(),
    variantId: boardId,
    properties: variantSetProperties(b.scratch, boardId),
    summary: describeVariantSet(b.scratch, boardId),
    variants: opts.variants.map((v) =>
      createdVariant(b, b.shape(pageId, v.mainId)!.componentId as Uuid),
    ),
  };
}

/** `Kind=Primary, Size=""`: every property, blanks shown. */
export function formulaWithBlanks(props: readonly VariantProperty[]): string {
  return props.map((p) => `${p.name}=${p.value === '' ? '""' : p.value}`).join(', ');
}

function deepEqualProps(a: readonly VariantProperty[], b: readonly VariantProperty[]): boolean {
  return (
    a.length === b.length && a.every((p, i) => p.name === b[i]!.name && p.value === b[i]!.value)
  );
}
