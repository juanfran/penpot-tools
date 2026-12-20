/**
 * Component copies in markup: an element with `data-component` (and
 * optionally `data-variant`) becomes a copy of that component, placed where
 * the element sits; its children with `data-name` override the copy's
 * layers. Both write modes use it:
 *
 * 1. `extractInstances` (before layout): each instance element is replaced
 *    by an empty placeholder ("slot") that keeps its placement CSS and takes
 *    the main's size on the axes the CSS does not size, so the browser lays
 *    the rest out around a box of the copy's size.
 * 2. The import / patch planner builds the slot as an ordinary new layer.
 * 3. `planInstanceSlots`: every slot's `add-obj` is replaced by
 *    `planInstantiate` (same id, same parent and index, at the slot's
 *    position), then the components planners write the rest on the copy:
 *    `planOverride` (layout-item sizing / margins, size, name, hidden, fills,
 *    texts), `planSwap` (nested `data-component`), `planSwitchVariant`
 *    (patch: `data-variant` changed on an existing copy). One plan, so the
 *    layout pass and the component sync run once.
 */
import {
  applyChanges,
  ComponentError,
  componentFullName,
  composePlans,
  formulaToProperties,
  mapOverrides,
  planInstantiate,
  planOverride,
  planSwap,
  planSwitchVariant,
  resolveComponentRef,
  simulate,
  UPDATABLE_ATTRS,
  type Change,
  type ComponentRecord,
  type ReplicaFile,
  type ResolvedComponent,
  type Uuid,
  type WritePlan,
} from '@penpot-tools/penpot-edit';
import type { FontCatalog } from '@penpot-tools/penpot-text';
import { lengthSizing } from '@penpot-tools/html-to-penpot';
import { parseColor, parseStyle, parseVar, serializeStyle, type DeclMap } from './css.ts';
import { ATTR, parseSizing, TEXT_PROPS } from './dialect.ts';
import { cloneNode, textContent, type MElement, type MNode } from './html.ts';
import {
  fixedFlexBasis,
  flexGrowOf,
  layoutFromDecls,
  mapColorOnly,
  mapDecls,
  resolveVars,
  type MapContext,
  type MapResult,
  type TokenResolver,
} from './map.ts';
import { DEFAULT_IMAGE_URL, editableNodes, type EditableMarkupOptions } from './serialize.ts';
import {
  boxOf,
  deepEqual,
  descendants,
  layoutOf,
  pageObjects,
  type Objects,
  type Rec,
  type ShapeRec,
} from './shapes.ts';
import { newId } from './build.ts';
import { DECL_ATTR, type DeclStep } from './declare.ts';
import {
  editTextContent,
  readTextParagraphs,
  textsEqual,
  type TextMapContext,
  type TextParaM,
} from './text.ts';

/** Marks a slot element; its value is the slot's key (a uuid). */
export const INSTANCE_ATTR = 'data-penpot-instance';
/**
 * The import's `<style>` of stand-in default sizes. html-to-penpot's walker
 * does not read it as authored CSS (only what the author wrote counts).
 */
const STAND_IN_ATTR = 'data-penpot-walker';

export interface InstanceSpec {
  /** Slot key: the new layer's id in patch mode; the marker value in import. */
  key: Uuid;
  /** The instance element as written (children = overrides). */
  el: MElement;
  resolved: ResolvedComponent;
  /** Library file of the component (null = the file itself). */
  library: ReplicaFile | null;
  /** `data-name`, else the component's name: for messages and the report. */
  label: string;
  /**
   * A size written on the instance element (inline `width` / `height`, or a
   * fixed `flex-basis` on its flex parent's main axis): the copy is resized to
   * the slot's measured size on that axis (and fixed in a layout).
   */
  authored: { w: boolean; h: boolean };
  /** Axes its CSS (or `data-sizing`) makes fill / hug in a layout parent. */
  sizing: { w?: 'fill' | 'auto' | 'fix'; h?: 'fill' | 'auto' | 'fix' };
  /** Its parent has a flex / grid layout (a copy's own size there is `fix`). */
  inLayout?: boolean;
  /** Its parent's flex main axis (a flex parent only): where `flex-basis` / `flex-grow` size it. */
  mainAxis?: 'w' | 'h';
}

/**
 * The copy's own size, from the measured stand-in's CSS (a class too, not
 * only inline; `var()` resolved), sized as html-to-penpot sizes any layer
 * (`lengthSizing`): a length or a partial `%` is the measured size, `fix` in
 * a layout; `100%` / `stretch` fills a layout parent, else is the measured
 * size. The stand-in's default sizes are not authored CSS (`STAND_IN_ATTR`).
 */
export function authoredCopySize(
  spec: InstanceSpec,
  authored: Record<string, string> = {},
  computed: { flexGrow?: string } = {},
): void {
  const main = spec.mainAxis;
  if (main && !spec.authored[main] && spec.sizing[main] === undefined) {
    // a class's `flex: 1` grows it, a class's px `flex-basis` sizes it (as a board's)
    if ((parseFloat(computed.flexGrow ?? '0') || 0) > 0) spec.sizing[main] = 'fill';
    else if (fixedFlexBasis(new Map([['flex-basis', authored['flex-basis'] ?? 'auto']]))) {
      spec.authored[main] = true;
      spec.sizing[main] = 'fix';
    }
  }
  for (const [axis, prop] of [
    ['w', 'width'],
    ['h', 'height'],
  ] as const) {
    if (spec.authored[axis] || spec.sizing[axis] !== undefined) continue;
    const sizing = lengthSizing(authored[prop]);
    if (sizing === null) continue;
    if (sizing === 'fill' && spec.inLayout) {
      spec.sizing[axis] = 'fill';
      continue;
    }
    spec.authored[axis] = true;
    if (spec.inLayout) spec.sizing[axis] = 'fix';
  }
}

export interface ExtractOptions {
  file: ReplicaFile;
  libraries?: readonly ReplicaFile[];
  /** Layout of the parent of the top-level elements (the target board). */
  topLayout: { layout: 'flex' | 'grid' | null; row: boolean };
  /** Patch: only elements without `data-id` are new instances. */
  mode: 'import' | 'patch';
  /** Components declared in this markup (declare.ts): component id → its main element. */
  declared?: ReadonlyMap<Uuid, MElement>;
}

/** Declarations a slot keeps: where the copy goes and how big it is. */
const SLOT_PROP =
  /^(position|left|top|right|bottom|width|height|min-width|max-width|min-height|max-height|flex|flex-grow|flex-shrink|flex-basis|align-self|justify-self|margin(-.*)?|z-index|grid-(row|column|area)(-.*)?|box-sizing)$/;

/** Paint a layer override may change (inline style). */
const OVERRIDE_PAINT =
  /^(background(-color|-image)?|border(-.*)?|box-shadow|opacity|mix-blend-mode|filter|backdrop-filter)$/;

function stripIdPrefix(ref: string): string {
  return ref.startsWith('id:') ? ref.slice(3) : ref;
}

function mainRootOf(lib: ReplicaFile, c: ComponentRecord): ShapeRec | undefined {
  const objects = (lib.data.pagesIndex[c.mainInstancePage]?.objects ??
    c.objects ??
    {}) as unknown as Objects;
  return objects[c.mainInstanceId];
}

/**
 * The axes an element's CSS makes `fill` in a flex/grid parent: `flex: 1` on
 * the main axis, `align-self: stretch` across, a `%` width / height.
 */
export function fillAxes(
  style: DeclMap,
  parent: { layout: 'flex' | 'grid' | null; row: boolean },
): { w: boolean; h: boolean } {
  const pct = (v: string | undefined) => !!v && v.trim().endsWith('%');
  const fill = { w: false, h: false };
  if (parent.layout === 'flex' && grows(style)) fill[parent.row ? 'w' : 'h'] = true;
  if (parent.layout === 'flex' && style.get('align-self') === 'stretch')
    fill[parent.row ? 'h' : 'w'] = true;
  if (parent.layout !== null && pct(style.get('width'))) fill.w = true;
  if (parent.layout !== null && pct(style.get('height'))) fill.h = true;
  return fill;
}

function grows(style: DeclMap): boolean {
  return flexGrowOf(style) > 0;
}

/**
 * Replace every instance element of `nodes` (in place) by its slot and
 * return their specs. A reference that does not resolve is warned and the
 * element stays plain markup (its `data-component` / `data-variant`
 * removed). Instances inside an instance are overrides, not new copies.
 */
export function extractInstances(
  nodes: MNode[],
  opts: ExtractOptions,
  warnings: string[],
): InstanceSpec[] {
  const specs: InstanceSpec[] = [];
  const libs = [...(opts.libraries ?? [])];
  const visit = (list: MNode[], parent: { layout: 'flex' | 'grid' | null; row: boolean }) => {
    for (const n of list) {
      if (n.type !== 'element') continue;
      const style = parseStyle(n.attrs.get('style'));
      const ref = n.attrs.get(ATTR.component);
      const isNew = opts.mode === 'import' || !n.attrs.has(ATTR.id);
      const inner = () => ({
        layout: layoutFromDecls(style),
        row: (style.get('flex-direction') ?? 'row').startsWith('row'),
      });
      if (ref === undefined || !isNew) {
        visit(n.children, inner());
        continue;
      }
      const label0 = n.attrs.get(ATTR.name) ?? ref;
      const variant = n.attrs.get(ATTR.variant);
      let resolved: ResolvedComponent;
      try {
        resolved = resolveComponentRef(opts.file, libs, {
          component: stripIdPrefix(ref),
          ...(variant ? { variant } : {}),
        });
      } catch (err) {
        if (!(err instanceof ComponentError)) throw err;
        warnings.push(`"${label0}": ${err.message}; created as plain layers`);
        n.attrs.delete(ATTR.component);
        n.attrs.delete(ATTR.variant);
        visit(n.children, inner());
        continue;
      }
      for (const w of resolved.warnings) warnings.push(`"${label0}": ${w}`);
      const mainEl = opts.declared?.get(resolved.componentId);
      if (mainEl) {
        // a component declared in this markup: measured as a clone of its main, once
        // the copies inside that main are slots themselves
        pending.push({ n, parent, style, resolved, mainEl, el: cloneNode(n) });
        continue;
      }
      const library =
        resolved.fileId === opts.file.id ? null : libs.find((l) => l.id === resolved.fileId)!;
      const main = mainRootOf(library ?? opts.file, resolved.component);
      const size = main ? boxOf(main) : { width: 100, height: 100 };
      toSlot({ n, parent, style, resolved, library, el: cloneNode(n) }, size);
    }
  };
  /** Turn the instance element into its slot (`size`: the main's; or the main element, cloned). */
  const toSlot = (d: Pending, size: { width: number; height: number } | MElement) => {
    const { n, parent, style, resolved } = d;
    const key = newId();
    const layoutParent = parent.layout !== null;
    const fill = fillAxes(style, parent);
    // a fixed flex-basis sizes the main axis of a flex parent, as `width` does
    // (a plain board with it is `fix` at that size: html-to-penpot)
    const mainAxis = parent.layout === 'flex' ? (parent.row ? 'w' : 'h') : undefined;
    const basis = mainAxis && !fill[mainAxis] ? fixedFlexBasis(style) : undefined;
    const authored = {
      w: (style.has('width') || (basis !== undefined && mainAxis === 'w')) && !fill.w,
      h: (style.has('height') || (basis !== undefined && mainAxis === 'h')) && !fill.h,
    };
    const sizing: InstanceSpec['sizing'] = {};
    const ds = parseSizing(n.attrs.get(ATTR.sizing));
    if (layoutParent) {
      sizing.w = ds?.[0] ?? (fill.w ? 'fill' : authored.w ? 'fix' : undefined);
      sizing.h = ds?.[1] ?? (fill.h ? 'fill' : authored.h ? 'fix' : undefined);
      if (sizing.w === undefined) delete sizing.w;
      if (sizing.h === undefined) delete sizing.h;
    }
    const spec: InstanceSpec = {
      key,
      el: d.el,
      resolved,
      library: d.library ?? null,
      label: n.attrs.get(ATTR.name) ?? resolved.component.name,
      authored,
      sizing,
      ...(layoutParent ? { inLayout: true } : {}),
      ...(mainAxis ? { mainAxis } : {}),
    };
    specs.push(spec);
    // the slot: placement CSS, the main's size where nothing sizes it
    const slot: DeclMap = new Map();
    const flex = parent.layout === 'flex';
    const clone = 'type' in size ? cloneMain(size) : undefined;
    if (clone) {
      // the main's own box (not where it sat), then the copy's placement
      for (const [k, v] of parseStyle(clone.attrs.get('style')))
        if (!PLACEMENT_PROP.test(k)) slot.set(k, v);
      if (fill.w) slot.delete('width');
      if (fill.h) slot.delete('height');
    }
    for (const [k, v] of style) if (SLOT_PROP.test(k)) slot.set(k, v);
    // The stand-in's default size: in an import a rule any of the author's
    // CSS beats (`:where`, specificity 0; class sizes apply, and the walker
    // reads only the author's as authored), inline in a patch.
    const defaults: DeclMap = opts.mode === 'import' ? new Map() : slot;
    if (clone && /flex|grid/.test(slot.get('display') ?? '') && resolved.component['variantId']) {
      // A copy of a variant keeps its main's hug (the set's mains hug, see
      // `mainsKeepTheirSize`): the stand-in is not stretched by its parent
      // (`align-items` defaults) where the main sizes from its content.
      if (!slot.has('width') && !fill.w) defaults.set('width', 'fit-content');
      if (!slot.has('height') && !fill.h) defaults.set('height', 'fit-content');
    }
    if (style.has('transform') || style.has('rotate'))
      warnings.push(`"${spec.label}": transform ignored on a component copy`);
    const rawBasis = style.get('flex-basis') ?? (style.has('flex') ? style.get('flex') : undefined);
    if (mainAxis && !fill[mainAxis] && !basis && rawBasis?.includes('%') && !authored[mainAxis])
      warnings.push(
        `"${spec.label}": flex-basis ${rawBasis} not kept on a component copy (Penpot has no relative size): it keeps its own ${mainAxis === 'w' ? 'width' : 'height'}; give a px flex-basis or ${mainAxis === 'w' ? 'width' : 'height'}`,
      );
    if (!('type' in size)) {
      if (!style.has('width') && !fill.w) defaults.set('width', `${size.width}px`);
      if (!style.has('height') && !fill.h) defaults.set('height', `${size.height}px`);
      // A top-level slot is measured hugging (html-to-penpot `tops`): on a
      // fill axis (sized by the board on write) it still needs a box.
      if (parent === opts.topLayout) {
        if (fill.w && !style.has('width') && !style.has('min-width'))
          defaults.set('min-width', `${size.width}px`);
        if (fill.h && !style.has('height') && !style.has('min-height'))
          defaults.set('min-height', `${size.height}px`);
      }
    }
    // A stand-in for a main already in the file, or a copy given its own
    // size (inline or by its own class): that size is a Penpot size, a
    // border box (a page import lays the author's CSS out content-box, as a
    // browser does). A copy that only reuses a main declared here takes the
    // main's own box-sizing with the rest of its CSS: both are the same size.
    const sizesItself =
      n.attrs.has('class') ||
      basis !== undefined ||
      [...style.keys()].some((k) => /^(min-|max-)?(width|height)$/.test(k));
    if (opts.mode === 'import' && (!clone || sizesItself) && !style.has('box-sizing'))
      defaults.set('box-sizing', 'border-box');
    if (defaults !== slot && defaults.size)
      standIn.push(`:where([${INSTANCE_ATTR}="${key}"]){${serializeStyle(defaults)}}`);
    if (flex && !grows(style) && !slot.has('flex-shrink')) slot.set('flex-shrink', '0');
    // an empty flex box is a board on its own (never wrapped as a root)
    if (opts.mode === 'import' && !clone) slot.set('display', 'flex');
    const attrs = new Map<string, string>();
    for (const k of ['id', 'class']) if (n.attrs.has(k)) attrs.set(k, n.attrs.get(k)!);
    if (clone?.attrs.has('class'))
      attrs.set('class', [clone.attrs.get('class'), attrs.get('class')].filter(Boolean).join(' '));
    attrs.set(ATTR.name, spec.label);
    if (opts.mode === 'patch') attrs.set(ATTR.type, 'rect');
    else if (clone && clone.tag !== 'svg') attrs.set(ATTR.type, 'frame');
    if (n.attrs.has(ATTR.sizing)) attrs.set(ATTR.sizing, n.attrs.get(ATTR.sizing)!);
    attrs.set(INSTANCE_ATTR, key);
    attrs.set('style', serializeStyle(slot));
    if (clone)
      for (const [k, v] of clone.attrs)
        if (!attrs.has(k) && !k.startsWith('data-') && k !== 'style') attrs.set(k, v);
    n.attrs = attrs;
    n.children = clone ? clone.children : [];
    if (clone) n.tag = clone.tag;
  };
  const pending: Array<Pending & { mainEl: MElement }> = [];
  /** Default sizes of the import's stand-ins: one `<style>` in front. */
  const standIn: string[] = [];
  visit(nodes, opts.topLayout);
  // copies of components declared here, inner ones first (a Nav item main holding an Icon copy)
  const contains = (root: MElement, node: MElement): boolean =>
    root.children.some((c) => c.type === 'element' && (c === node || contains(c, node)));
  while (pending.length) {
    const i = pending.findIndex(
      (d) => d.mainEl !== d.n && !pending.some((o) => contains(d.mainEl, o.n)),
    );
    if (i < 0) {
      for (const d of pending) {
        warnings.push(
          `"${d.n.attrs.get(ATTR.name) ?? d.resolved.component.name}": a copy of "${componentFullName(d.resolved.component)}" inside its own main (or mains holding copies of each other); created as plain layers`,
        );
        d.n.attrs.delete(ATTR.component);
        d.n.attrs.delete(ATTR.variant);
      }
      break;
    }
    const d = pending.splice(i, 1)[0]!;
    toSlot(d, d.mainEl);
  }
  if (standIn.length)
    nodes.unshift({
      type: 'element',
      tag: 'style',
      attrs: new Map([[STAND_IN_ATTR, '']]),
      children: [{ type: 'text', text: standIn.join('\n') }],
    });
  return specs;
}

interface Pending {
  n: MElement;
  parent: { layout: 'flex' | 'grid' | null; row: boolean };
  style: DeclMap;
  resolved: ResolvedComponent;
  library?: ReplicaFile | null;
  el: MElement;
}

/** Placement of the main element itself (where it sat), not part of its box. */
const PLACEMENT_PROP =
  /^(position|left|top|right|bottom|flex|flex-grow|flex-shrink|flex-basis|align-self|justify-self|margin(-.*)?|z-index|grid-(row|column|area)(-.*)?|order)$/;

/** A main element as a copy's stand-in: its box and content, none of its markers. */
function cloneMain(main: MElement): MElement {
  const c = cloneNode(main);
  const strip = (e: MElement) => {
    for (const a of [
      DECL_ATTR,
      INSTANCE_ATTR,
      ATTR.main,
      ATTR.variants,
      ATTR.variant,
      ATTR.component,
    ])
      e.attrs.delete(a);
    for (const k of e.children) if (k.type === 'element') strip(k);
  };
  strip(c);
  return c;
}

// ---------------------------------------------------------------------------
// Planning the copies
// ---------------------------------------------------------------------------

/** Patch: `data-component` / `data-variant` changed on an existing copy. */
export interface CopySwitch {
  id: Uuid;
  label: string;
  /** New `data-component` (changed), else undefined. */
  component?: string;
  /** New `data-variant` formula. */
  variant?: string;
  /** Old formula (to tell which properties changed). */
  oldVariant?: string;
}

export interface InstanceSlotsInput {
  file: ReplicaFile;
  pageId: Uuid;
  libraries?: readonly ReplicaFile[];
  /** The import / patch plan, with one `add-obj` per slot. */
  base: WritePlan;
  /** Slot shape id → its spec. */
  slots: ReadonlyMap<Uuid, InstanceSpec>;
  switches?: readonly CopySwitch[];
  tokens: TokenResolver;
  catalog?: FontCatalog;
  serialize?: EditableMarkupOptions;
  /** Components declared in the markup (declare.ts), made between the copies. */
  steps?: readonly DeclStep[];
}

export interface InstanceReport {
  /** `"Day row" ×8 (Day row / State=Default)`, one per label + component. */
  lines: string[];
  overrides: number;
}

interface Run {
  file: ReplicaFile;
  pageId: Uuid;
  libs: ReplicaFile[];
  scratch: ReplicaFile;
  changes: Change[];
  warnings: string[];
  errors: string[];
  intents: NonNullable<WritePlan['intents']>;
  /** Diff notes of the component plans (a swap's rename, kept overrides). */
  notes: NonNullable<WritePlan['diffNotes']>;
  tokens: TokenResolver;
  catalog?: FontCatalog;
  serialize: EditableMarkupOptions;
  overrides: number;
}

function push(run: Run, p: WritePlan, drop?: (w: string) => boolean): void {
  run.changes.push(...p.changes);
  applyChanges(run.scratch, p.changes);
  for (const i of p.intents ?? []) run.intents.push(i);
  for (const n of p.diffNotes ?? []) run.notes.push(n);
  for (const w of p.warnings ?? [])
    if (!drop?.(w) && !run.warnings.includes(w)) run.warnings.push(w);
}

const objectsOf = (run: Run): Objects => pageObjects(run.scratch, run.pageId);

/**
 * The plan with each slot replaced by a copy of its component and the
 * overrides its markup asks for, as one plan (inverse, preconditions, diff
 * over the whole). Throws `MarkupError`-style issues through `errors`.
 */
export async function planInstanceSlots(
  input: InstanceSlotsInput,
): Promise<WritePlan & { instances: InstanceReport; components: string[]; errors: string[] }> {
  const { file, pageId } = input;
  const run: Run = {
    file,
    pageId,
    libs: [...(input.libraries ?? [])],
    scratch: structuredClone(file),
    changes: [],
    warnings: [],
    errors: [],
    intents: [...(input.base.intents ?? [])],
    notes: [...(input.base.diffNotes ?? [])],
    tokens: input.tokens,
    ...(input.catalog ? { catalog: input.catalog } : {}),
    serialize: { ...input.serialize, legend: false },
    overrides: 0,
  };
  const placed: Array<{ spec: InstanceSpec; id: Uuid; slot: Rec }> = [];
  const place = (c: Change, spec: InstanceSpec) => {
    const cc = c as unknown as Rec;
    const id = cc['id'] as Uuid;
    const slot = cc['obj'] as Rec;
    const box = boxOf(slot as ShapeRec);
    const p = planInstantiate(run.scratch, spec.library, spec.resolved.componentId, {
      pageId,
      parentId: cc['parentId'] as Uuid,
      x: box.x,
      y: box.y,
      id,
    });
    // the copy takes the markup's name (data-name): its warnings say that one
    const named = `copy ${JSON.stringify(spec.label)} ${id}`;
    p.warnings = p.warnings.map((w) => w.split(new RegExp(`copy "[^"]*" ${id}`)).join(named));
    const root = p.changes[0] as unknown as Rec;
    if (typeof cc['index'] === 'number') root['index'] = cc['index'];
    else delete root['index'];
    const parent = objectsOf(run)[cc['parentId'] as Uuid];
    const inCell = Object.values((parent?.['layoutGridCells'] ?? {}) as Record<string, Rec>).some(
      (cell) => ((cell['shapes'] as string[] | undefined) ?? []).includes(id),
    );
    push(run, p, (w) => inCell && /grid layout: the copy was not assigned/.test(w));
    placed.push({ spec, id, slot });
  };
  const counts = new Map<string, number>();
  const overrides = async (from: number) => {
    for (const { spec, id, slot } of placed.slice(from)) {
      await instanceOverrides(run, spec, id, slot);
      const r = spec.resolved;
      const comp = componentFullName(r.component);
      const what = r.variant ? `${comp} / ${r.variant}` : comp;
      const k = `"${spec.label}"\u0000${what}`;
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
  };
  const components: string[] = [];
  if (!input.steps?.length) {
    for (const c of input.base.changes) {
      const id = (c as unknown as Rec)['id'] as Uuid | undefined;
      const spec = id ? input.slots.get(id) : undefined;
      if (!spec) push(run, { changes: [c] } as WritePlan);
      else if (c.type === 'add-obj') place(c, spec); // nothing else may touch a slot
    }
    await overrides(0);
  } else {
    // Components declared in the markup (declare.ts): the layers first, then
    // each main once the copies inside it are made, then the other copies.
    const waiting = new Map<Uuid, Change>();
    const last: Change[] = [];
    for (const c of input.base.changes) {
      const id = (c as unknown as Rec)['id'] as Uuid | undefined;
      const spec = id ? input.slots.get(id) : undefined;
      if (spec) {
        if (c.type === 'add-obj') waiting.set(id!, c);
      } else if (c.type === 'reg-objects') last.push(c);
      else push(run, { changes: [c] } as WritePlan);
    }
    const placeWaiting = async (ids: Iterable<Uuid>) => {
      const from = placed.length;
      for (const id of ids) {
        const c = waiting.get(id);
        if (!c) continue;
        waiting.delete(id);
        place(c, input.slots.get(id)!);
      }
      await overrides(from);
    };
    for (const step of input.steps) {
      await placeWaiting([...waiting.keys()].filter((id) => step.slots.has(id)));
      try {
        push(run, step.run(run.scratch));
        if (step.line) components.push(step.line);
      } catch (err) {
        if (!(err instanceof ComponentError)) throw err;
        run.errors.push(`${step.label}: ${err.message}`);
        return {
          ...input.base,
          instances: { lines: [], overrides: 0 },
          components,
          errors: run.errors,
        };
      }
    }
    await placeWaiting([...waiting.keys()]);
    for (const c of last) push(run, { changes: [c] } as WritePlan);
  }
  const switched: string[] = [];
  for (const sw of input.switches ?? []) {
    const line = switchCopy(run, sw);
    if (line) switched.push(line);
  }
  const lines = [...counts].map(([k, n]) => {
    const [label, what] = k.split('\u0000');
    return `${label}${n > 1 ? ` ×${n}` : ''} (${what})`;
  });
  lines.push(...switched);
  const base = input.base;
  const composed = composePlans(file, [
    () =>
      ({
        changes: run.changes,
        inverse: [],
        preconditions: [],
        diff: [],
        warnings: [],
        rootIds: base.rootIds,
        ...(run.intents.length ? { intents: run.intents } : {}),
      }) as WritePlan,
  ]);
  const sim = simulate(file, run.changes, { intents: run.intents });
  const warnings = [...new Set([...base.warnings, ...run.warnings, ...composed.warnings])];
  for (const h of sim.hazards) warnings.push(`hazard: ${h}`);
  const slotIds = new Set(input.slots.keys());
  return {
    ...composed,
    preconditions: [
      ...base.preconditions.filter((p) => !slotIds.has(p.shapeId)),
      ...composed.preconditions,
    ],
    warnings,
    atomic: true,
    ...(run.notes.length ? { diffNotes: run.notes } : {}),
    instances: { lines, overrides: run.overrides },
    components,
    errors: run.errors,
  };
}

/** Layout-item, size, name and paint of the copy root, then its layers. */
async function instanceOverrides(run: Run, spec: InstanceSpec, id: Uuid, slot: Rec) {
  const objects = objectsOf(run);
  const copy = objects[id]!;
  const parent = objects[copy.parentId as Uuid];
  const attrs: Rec = {};
  if (layoutOf(parent)) {
    for (const k of [
      'layoutItemMargin',
      'layoutItemMarginType',
      'layoutItemAbsolute',
      'layoutItemZIndex',
      'layoutItemAlignSelf',
    ]) {
      if (slot[k] !== undefined && !deepEqual(slot[k], copy[k])) attrs[k] = slot[k];
    }
    const style = parseStyle(spec.el.attrs.get('style'));
    for (const [css, attr] of [
      ['min-width', 'layoutItemMinW'],
      ['max-width', 'layoutItemMaxW'],
      ['min-height', 'layoutItemMinH'],
      ['max-height', 'layoutItemMaxH'],
    ] as const) {
      if (style.has(css) && slot[attr] !== undefined) attrs[attr] = slot[attr];
    }
    for (const [axis, attr] of [
      ['w', 'layoutItemHSizing'],
      ['h', 'layoutItemVSizing'],
    ] as const) {
      // `auto` (hug) only on a board with a layout of its own
      const want = spec.sizing[axis];
      if (want === 'auto' && !layoutOf(copy)) {
        run.warnings.push(`"${spec.label}": hug sizing needs a flex/grid copy root; kept fixed`);
        continue;
      }
      if (want && (copy[attr] ?? 'fix') !== want) attrs[attr] = want;
    }
  } else {
    // no layout parent: a copy root that hugs its content (the main's `auto`)
    // would shrink back from an authored size; fixed on that axis instead
    for (const [axis, attr] of [
      ['w', 'layoutItemHSizing'],
      ['h', 'layoutItemVSizing'],
    ] as const) {
      if (spec.authored[axis] && copy[attr] === 'auto') attrs[attr] = 'fix';
    }
    const style = parseStyle(spec.el.attrs.get('style'));
    const minMax = ['min-width', 'max-width', 'min-height', 'max-height'].filter((p) =>
      style.has(p),
    );
    if (minMax.length)
      run.warnings.push(
        `"${spec.label}": ${minMax.join(', ')} not kept: Penpot stores a min / max size only on a flex / grid child; give the copy a width / height instead`,
      );
  }
  // fill axes are sized by the layout pass; px sizes resize the copy
  const sb = boxOf(slot as ShapeRec);
  const cb = boxOf(copy);
  if (spec.authored.w && Math.abs(sb.width - cb.width) > 0.01) attrs['width'] = sb.width;
  if (spec.authored.h && Math.abs(sb.height - cb.height) > 0.01) attrs['height'] = sb.height;
  const name = spec.el.attrs.get(ATTR.name);
  if (name !== undefined && name !== copy.name) attrs['name'] = name;
  // the rest of the root's CSS: placement and size are the slot's (above),
  // text styles go with text written on it (scopeOverrides); anything else
  // is a box / paint override or warned
  const directText =
    !spec.el.children.some((c) => c.type === 'element') && textContent(spec.el).trim() !== '';
  Object.assign(
    attrs,
    layerAttrs(
      run,
      spec.el,
      copy,
      spec.label,
      (p) =>
        SLOT_PROP.test(p) ||
        p === 'transform' ||
        p === 'rotate' ||
        (directText && TEXT_PROPS.has(p)),
    ),
  );
  if (Object.keys(attrs).length) push(run, planOverride(run.scratch, id, attrs));
  await scopeOverrides(run, spec.el, id, spec.label);
}

/** Text on the instance element itself, then its `data-name` children. */
async function scopeOverrides(run: Run, el: MElement, scopeId: Uuid, label: string) {
  const elementKids = el.children.some((c) => c.type === 'element');
  if (!elementKids && textContent(el).trim()) {
    const objects = objectsOf(run);
    const texts = [scopeId, ...descendants(objects, scopeId)].filter(
      (i) => objects[i]?.type === 'text',
    );
    if (texts.length === 1) await textOverride(run, el, texts[0]!, label);
    else
      run.warnings.push(
        `"${label}": text "${textContent(el).trim().slice(0, 40)}" ignored: the copy has ${texts.length} text layers; name the one to change with a data-name child`,
      );
  }
  await walkOverrides(run, el, scopeId, label, []);
}

function resolveIn(run: Run, scopeId: Uuid, refs: string[], label: string): Uuid | undefined {
  const m = mapOverrides(run.scratch, run.libs, scopeId, refs);
  for (const r of refs) if (m.ids[r]) return m.ids[r];
  const name = refs[refs.length - 1]!;
  const amb = refs.find((r) => m.ambiguous.includes(r));
  if (amb) {
    run.warnings.push(
      `"${label}": layer "${amb}" matches ${m.candidates[amb]!.length} layers (${m.candidates[amb]!.map((c) => c.path).join(', ')}); nest the override in its parent's data-name or write the path`,
    );
  } else {
    const objects = objectsOf(run);
    const names = descendants(objects, scopeId)
      .map((i) => String(objects[i]?.name ?? ''))
      .filter(Boolean);
    run.warnings.push(
      `"${label}": no layer "${name}" in the copy (layers: ${[...new Set(names)].slice(0, 20).join(', ')}); ignored`,
    );
  }
  return undefined;
}

async function walkOverrides(
  run: Run,
  el: MElement,
  scopeId: Uuid,
  label: string,
  path: string[],
): Promise<void> {
  for (const c of el.children) {
    if (c.type !== 'element') continue;
    const name = c.attrs.get(ATTR.name);
    if (name === undefined) {
      if (c.children.some((k) => k.type === 'element'))
        await walkOverrides(run, c, scopeId, label, path);
      else if (textContent(c).trim())
        run.warnings.push(
          `"${label}": <${c.tag}> "${textContent(c).trim().slice(0, 40)}" has no data-name: not matched to a layer, ignored`,
        );
      continue;
    }
    const full = [...path, name].join(' / ');
    const id = resolveIn(run, scopeId, path.length ? [full, name] : [name], label);
    if (!id) continue;
    const ref = c.attrs.get(ATTR.component);
    const variant = c.attrs.get(ATTR.variant);
    if (ref !== undefined || variant !== undefined) {
      // an explicit `color` on it recolours the new copy: the swap leaves its paint alone
      const recolored = parseStyle(c.attrs.get('style')).has('color');
      swapNested(run, id, ref, variant, `${label} / ${name}`, recolored);
      const target = objectsOf(run)[id]!;
      const attrs = layerAttrs(run, c, target, `${label} / ${name}`, true);
      if (Object.keys(attrs).length) {
        push(run, planOverride(run.scratch, id, attrs));
        run.overrides++;
      }
      await scopeOverrides(run, c, id, `${label} / ${name}`);
      continue;
    }
    const target = objectsOf(run)[id]!;
    if (target.type === 'text') {
      await textOverride(run, c, id, `${label} / ${name}`, true);
      continue;
    }
    const attrs = layerAttrs(run, c, target, `${label} / ${name}`, true);
    if (Object.keys(attrs).length) {
      push(run, planOverride(run.scratch, id, attrs));
      run.overrides++;
    }
    await walkOverrides(run, c, scopeId, label, [...path, name]);
  }
}

/** Nested `data-component` / `data-variant` on a nested copy: swap it. */
function swapNested(
  run: Run,
  id: Uuid,
  ref: string | undefined,
  variant: string | undefined,
  label: string,
  recolored = false,
): void {
  const target = objectsOf(run)[id]!;
  const current = target['componentId'] as Uuid | undefined;
  if (!current || !target['shapeRef']) {
    run.warnings.push(`"${label}": not a nested component copy; data-component ignored`);
    return;
  }
  try {
    const r = resolveComponentRef(run.scratch, run.libs, {
      component: ref !== undefined ? stripIdPrefix(ref) : current,
      ...(variant ? { variant } : {}),
    });
    for (const w of r.warnings) run.warnings.push(`"${label}": ${w}`);
    if (r.componentId === current) return;
    // keeping overrides: the slot's colour and size in the main (an 18 px
    // accent icon) stay on the new icon, as `components swap` does
    push(
      run,
      planSwap(run.scratch, run.libs, id, r.componentId, {
        libraryFileId: r.fileId,
        keepTouched: true,
        recolored,
      }),
    );
    run.overrides++;
  } catch (err) {
    if (!(err instanceof ComponentError)) throw err;
    run.warnings.push(`"${label}": ${err.message}; not swapped`);
  }
}

/**
 * Attributes an override element sets on a (non-text) layer: `data-hidden`,
 * paint (`background`, `border`, `opacity`… with `var(--token)`) and, on a
 * board, its box (`boxAttrs`: padding, gap, flex alignment, overflow).
 * Anything else in its style is warned (`warnRest`: true, or a test of the
 * properties the caller handles itself), never silently dropped.
 */
function layerAttrs(
  run: Run,
  el: MElement,
  shape: ShapeRec,
  label: string,
  warnRest: boolean | ((prop: string) => boolean),
): Rec {
  const attrs: Rec = {};
  if (el.attrs.has(ATTR.hidden) && !shape['hidden']) attrs['hidden'] = true;
  const style = parseStyle(el.attrs.get('style'));
  const vector = shape.type === 'path' || shape.type === 'bool';
  const paint = new Set(
    [...style.keys()].filter((p) => OVERRIDE_PAINT.test(p) || (vector && p === 'color')),
  );
  // `color` on a copy / board / group: currentColor for the vector layers inside
  const tint = !vector && shape.type !== 'text' ? style.get('color') : undefined;
  if (tint !== undefined) Object.assign(attrs, tintAttrs(run, tint, label));
  const box = shape.type === 'frame' ? boxAttrs(run, style, shape, label) : undefined;
  if (box) Object.assign(attrs, box.attrs);
  const handled = typeof warnRest === 'function' ? warnRest : () => false;
  const rest = [...style.keys()].filter(
    (p) =>
      !paint.has(p) &&
      !(p === 'color' && tint !== undefined) &&
      !(shape.type === 'text' && TEXT_PROPS.has(p)) &&
      !box?.used.has(p) &&
      !handled(p),
  );
  if (warnRest !== false && rest.length)
    run.warnings.push(
      `"${label}": ${rest.join(', ')} ignored on a ${typeof warnRest === 'function' ? 'component copy' : 'layer override'} (overrides take text, data-hidden, paint: background, border, opacity…, and a board's padding, gap and flex alignment)`,
    );
  if (paint.size && shape.type !== 'text') {
    const ctx: MapContext = {
      shape,
      type: String(shape.type),
      parentLayout: null,
      parentRow: true,
      ownLayout: layoutOf(shape),
      size: boxOf(shape),
      label: `"${label}"`,
      tokens: run.tokens,
      resolveImageUrl: DEFAULT_IMAGE_URL,
      errors: run.errors,
      warnings: run.warnings,
    };
    // colour-only declarations recolour what the main has; the rest maps as CSS
    const r: MapResult = { attrs: {}, tokens: {} };
    const own = new Map([...style].filter(([p]) => paint.has(p)));
    const used = mapColorOnly(own, ctx, r);
    const others = new Set([...paint].filter((p) => !used.has(p)));
    if (others.size) {
      const m = mapDecls(others, own, ctx);
      Object.assign(r.attrs, m.attrs);
      Object.assign(r.tokens, m.tokens);
    }
    warnRemovedPaint(run, shape, r.attrs, label);
    for (const [k, v] of Object.entries(r.attrs)) if (!deepEqual(v, shape[k])) attrs[k] = v;
    const applied = {
      ...((attrs['appliedTokens'] ?? shape['appliedTokens']) as Record<string, string> | undefined),
    };
    for (const [k, v] of Object.entries(r.tokens)) {
      if (v === null) delete applied[k];
      else applied[k] = v;
    }
    if (!deepEqual(applied, shape['appliedTokens'] ?? {})) attrs['appliedTokens'] = applied;
  } else if (paint.size) {
    run.warnings.push(
      `"${label}": ${[...paint].join(', ')} ignored: a text has no box (style the board around it)`,
    );
  }
  return attrs;
}

/** A board's box a copy may override (Penpot's layout-container / padding / gap / show-content groups). */
const OVERRIDE_BOX =
  /^(display|flex-direction|flex-wrap|align-items|align-content|justify-content|justify-items|gap|row-gap|column-gap|padding(-top|-right|-bottom|-left)?|overflow)$/;

const PADDING_SLOT: Record<string, 'p1' | 'p2' | 'p3' | 'p4'> = {
  'padding-top': 'p1',
  'padding-right': 'p2',
  'padding-bottom': 'p3',
  'padding-left': 'p4',
};

/**
 * Padding, gap, flex direction / wrap / alignment and overflow on a board of
 * a copy (its root or a layer): overrides, as Penpot lets a designer set
 * them on a copy (`layout-padding`, `layout-gap`, `layout-container`,
 * `show-content` touched groups, so a sync keeps them). Only what is written
 * changes: a lone `padding-left` keeps the other sides, a lone `row-gap` the
 * column gap. A layout the board does not have (`display`, or flex
 * properties on a board without one) is warned, not written: a copy keeps
 * its main's layout. Returns the attrs and the properties it read.
 */
function boxAttrs(
  run: Run,
  style: DeclMap,
  shape: ShapeRec,
  label: string,
): { attrs: Rec; used: Set<string> } {
  const props = [...style.keys()].filter((p) => OVERRIDE_BOX.test(p));
  const used = new Set(props);
  const attrs: Rec = {};
  if (!props.length) return { attrs, used };
  const own = layoutOf(shape);
  const display = style.get('display');
  const keep = new Set(props.filter((p) => p !== 'display'));
  // the layout the copy ends with: its own; flex added to a copy without one
  // (as a designer can in Penpot); never removed or switched (warned)
  let layout = own;
  const asked = layoutFromDecls(style);
  if (display === 'none')
    run.warnings.push(
      `"${label}": display:none ignored on a component copy; hide it with data-hidden`,
    );
  else if (asked === 'flex' && !own) layout = 'flex';
  else if (display !== undefined && asked !== own && (asked !== null || own !== null)) {
    run.warnings.push(
      `"${label}": display:${display} ignored on a component copy: it keeps its main's ${own ? `${own} layout` : 'lack of layout'} (change the main, or detach the copy)`,
    );
  }
  if (!layout) {
    const lay = [...keep].filter((p) => p !== 'overflow');
    if (lay.length)
      run.warnings.push(
        `"${label}": ${lay.join(', ')} ignored: this copy board has no flex/grid layout (its main has none); add display:flex to give the copy one, or add the layout to the main`,
      );
    for (const p of lay) keep.delete(p);
  }
  if (layout === 'grid')
    for (const p of ['flex-direction', 'flex-wrap'].filter((x) => keep.has(x))) {
      run.warnings.push(`"${label}": ${p} ignored: the copy has a grid layout`);
      keep.delete(p);
    }
  if (layout !== own) keep.add('display');
  if (!keep.size) return { attrs, used };
  const decls: DeclMap = new Map([...style].filter(([p]) => keep.has(p)));
  if (layout) decls.set('display', layout);
  // what is not written keeps the copy's value (a patch's style is complete; an override's is not)
  const written = new Set<string>();
  const pad = (shape['layoutPadding'] as Rec | undefined) ?? {};
  if (decls.has('padding')) for (const s of ['p1', 'p2', 'p3', 'p4']) written.add(s);
  else if ([...keep].some((p) => p.startsWith('padding-'))) {
    decls.set('padding', ['p1', 'p2', 'p3', 'p4'].map((s) => `${Number(pad[s] ?? 0)}px`).join(' '));
    for (const p of keep) if (PADDING_SLOT[p]) written.add(PADDING_SLOT[p]);
  }
  const gap = (shape['layoutGap'] as Rec | undefined) ?? {};
  if (decls.has('gap')) ['rowGap', 'columnGap'].forEach((s) => written.add(s));
  if (keep.has('row-gap')) written.add('rowGap');
  if (keep.has('column-gap')) written.add('columnGap');
  if (!decls.has('gap') && (keep.has('row-gap') || keep.has('column-gap'))) {
    if (!keep.has('row-gap')) decls.set('row-gap', `${Number(gap['rowGap'] ?? 0)}px`);
    if (!keep.has('column-gap')) decls.set('column-gap', `${Number(gap['columnGap'] ?? 0)}px`);
  }
  const ctx: MapContext = {
    shape,
    type: String(shape.type),
    parentLayout: null,
    parentRow: true,
    ownLayout: layout,
    size: boxOf(shape),
    label: `"${label}"`,
    tokens: run.tokens,
    resolveImageUrl: DEFAULT_IMAGE_URL,
    errors: run.errors,
    warnings: run.warnings,
  };
  const changed = new Set(keep);
  const m = mapDecls(changed, decls, ctx);
  for (const [k, v] of Object.entries(m.attrs)) if (!deepEqual(v, shape[k])) attrs[k] = v;
  const applied = { ...(shape['appliedTokens'] as Record<string, string> | undefined) };
  for (const [k, v] of Object.entries(m.tokens)) {
    if (/^(p[1-4]|rowGap|columnGap)$/.test(k) && !written.has(k)) continue;
    if (v === null) delete applied[k];
    else applied[k] = v;
  }
  if (!deepEqual(applied, shape['appliedTokens'] ?? {})) attrs['appliedTokens'] = applied;
  return { attrs, used };
}

/**
 * `color` on a non-vector layer of a copy: penpot-edit's `planOverride`
 * `color` (every visible stroke and solid fill of the vector layers inside
 * takes it, `var(--token)` binds the token; nothing to recolour is warned).
 */
function tintAttrs(run: Run, raw: string, label: string): Rec {
  const ctx = { tokens: run.tokens, errors: run.errors, label: `"${label}"` };
  const value = resolveVars(raw, ctx);
  const c = parseColor(value);
  if (!c) {
    run.errors.push(`"${label}": cannot read colour "${raw}"`);
    return {};
  }
  const ref = parseVar(raw);
  const hex = c.alpha < 1 ? `${c.hex}${alphaHex(c.alpha)}` : c.hex;
  return { color: hex, ...(ref ? { colorToken: run.tokens.tokenName(ref.name) } : {}) };
}

const alphaHex = (a: number) =>
  Math.round(Math.min(1, Math.max(0, a)) * 255)
    .toString(16)
    .padStart(2, '0');

/** An override that takes fills or strokes away from what the main has: warned. */
function warnRemovedPaint(run: Run, shape: ShapeRec, attrs: Rec, label: string): void {
  const count = (v: unknown) => (Array.isArray(v) ? v.filter((p: Rec) => !p['hidden']).length : 0);
  for (const [key, noun] of [
    ['strokes', 'stroke'],
    ['fills', 'fill'],
  ] as const) {
    if (!(key in attrs)) continue;
    const was = count(shape[key]);
    const now = count(attrs[key]);
    if (now >= was) continue;
    run.warnings.push(
      now === 0 && was === 1
        ? `"${label}": the override removes the main's ${noun}`
        : `"${label}": the override removes ${was - now} of the main's ${was} ${noun}s`,
    );
  }
}

/** How a stored text reads in the dialect (its paragraphs). */
async function storedParagraphs(run: Run, id: Uuid): Promise<TextParaM[]> {
  const nodes = await editableNodes(
    { objects: objectsOf(run), file: run.scratch },
    [id],
    run.serialize,
  );
  const el = nodes.find((n): n is MElement => n.type === 'element');
  return el ? readTextParagraphs(el) : [];
}

/**
 * Text override: the element's text (and inline text styles) on a text
 * layer of the copy. Unstyled text keeps the main's typography: the
 * element's paragraphs inherit the stored styles, so only what it writes
 * differs. Edited with the patch planner's text editor, sent as one
 * `planOverride` of `content` (+ `hidden`).
 */
async function textOverride(
  run: Run,
  el: MElement,
  id: Uuid,
  label: string,
  ownAttrs = false,
): Promise<void> {
  const shape = objectsOf(run)[id]!;
  const attrs: Rec = ownAttrs ? layerAttrs(run, el, shape, label, true) : {};
  const base = await storedParagraphs(run, id);
  const style = parseStyle(el.attrs.get('style'));
  const own = new Map([...style].filter(([k]) => TEXT_PROPS.has(k)));
  const first = base[0]?.leaves[0]?.decls ?? base[0]?.decls ?? new Map<string, string>();
  const hasText = textContent(el).trim() !== '';
  let next: TextParaM[] | undefined;
  if (hasText) {
    const inherited = new Map([...(base[0]?.decls ?? []), ...first]);
    next = readTextParagraphs(el, inherited);
  } else if (own.size) {
    next = base.map((p) => ({
      decls: new Map([...p.decls, ...own]),
      leaves: p.leaves.map((l) => ({ ...l, decls: new Map([...l.decls, ...own]) })),
    }));
  }
  if (next && !textsEqual(base, next)) {
    const ctx: TextMapContext = {
      tokens: run.tokens,
      label: `"${label}"`,
      errors: run.errors,
      warnings: run.warnings,
      ...(run.catalog ? { catalog: run.catalog } : {}),
    };
    const r = editTextContent(shape['content'] as Rec, base, next, ctx);
    if (!deepEqual(r.content, shape['content'])) attrs['content'] = r.content;
    if (r.fillToken !== undefined) {
      const applied = { ...(shape['appliedTokens'] as Record<string, string> | undefined) };
      if (r.fillToken === null) delete applied['fill'];
      else applied['fill'] = r.fillToken;
      if (!deepEqual(applied, shape['appliedTokens'] ?? {})) attrs['appliedTokens'] = applied;
    }
  }
  if (Object.keys(attrs).length) {
    push(run, planOverride(run.scratch, id, attrs));
    run.overrides++;
  }
}

/**
 * Patch: an existing copy whose `data-component` / `data-variant` changed.
 * A new component is a swap keeping the overrides; a new variant formula is
 * one `planSwitchVariant` with every changed property (Penpot's switch,
 * keeping overrides where both variants agree).
 */
/** Copy-root attrs a switch replaces that this patch may have edited (geometry and name excepted: the copy keeps its place, the rename is noted). */
const EDITABLE_ROOT_ATTRS = UPDATABLE_ATTRS.filter(
  (a) =>
    ![
      'x',
      'y',
      'width',
      'height',
      'selrect',
      'points',
      'transform',
      'transformInverse',
      'positionData',
      'name',
      'shapes',
      'content',
    ].includes(a),
);

/**
 * Push a swap / variant switch of copy `id`: an edit this same patch made to
 * the copy root that the switch does not keep (the new component differs
 * there) is warned as the user's edit dropped, instead of the switch's
 * generic "overrides … not kept" about the root.
 */
function pushSwitch(
  run: Run,
  id: Uuid,
  label: string,
  plan: WritePlan,
  target: ComponentRecord | undefined,
  changed: 'variant' | 'component',
): void {
  const orig = pageObjects(run.file, run.pageId)[id] as Rec | undefined;
  const before = objectsOf(run)[id];
  const edited = EDITABLE_ROOT_ATTRS.filter(
    (a) => orig && before && !deepEqual(orig[a] ?? null, before[a] ?? null),
  );
  const from = run.warnings.length;
  push(run, plan);
  const after = objectsOf(run)[id];
  const dropped = edited.filter((a) => !deepEqual(after?.[a] ?? null, before?.[a] ?? null));
  if (!dropped.length) return;
  const named = new Set(dropped);
  // the switch's own warning about the root, when it lists only these attrs
  const rootLoss = /^overrides on "[^"]*" not kept in "[^"]*": (.*)$/;
  const added = run.warnings.splice(from).filter((w) => {
    const m = rootLoss.exec(w);
    return !m || !m[1]!.split('; ').every((l) => named.has(l.split(' ')[0]!));
  });
  run.warnings.push(...added);
  const props = (target?.variantProperties ?? []).map((p) => `${p.name}=${p.value}`).join(', ');
  const name = target
    ? `${componentFullName(target)}${props ? ` [${props}]` : ''}`
    : 'the new component';
  const what = dropped.map((a) => (a === 'appliedTokens' ? 'tokens' : a)).join(', ');
  run.warnings.push(
    `${label}: your edit to ${what} was dropped: "${name}" differs there and a switch keeps an override only where both variants agree; change data-${changed} alone, then re-read and edit`,
  );
}

function switchCopy(run: Run, sw: CopySwitch): string | undefined {
  const shape = objectsOf(run)[sw.id];
  if (!shape) return undefined;
  const label = `"${sw.label}"`;
  try {
    if (sw.component !== undefined) {
      const r = resolveComponentRef(run.scratch, run.libs, {
        component: stripIdPrefix(sw.component),
        ...(sw.variant ? { variant: sw.variant } : {}),
      });
      for (const w of r.warnings) run.warnings.push(`${label}: ${w}`);
      if (r.componentId === shape['componentId']) return undefined;
      pushSwitch(
        run,
        sw.id,
        label,
        planSwap(run.scratch, run.libs, sw.id, r.componentId, {
          libraryFileId: r.fileId,
          keepTouched: true,
        }),
        r.component,
        'component',
      );
      return `${label} swapped to ${componentFullName(r.component)}${r.variant ? ` / ${r.variant}` : ''}`;
    }
    const want = new Map(formulaToProperties(sw.variant ?? '').map((p) => [p.name, p.value]));
    const was = new Map(formulaToProperties(sw.oldVariant ?? '').map((p) => [p.name, p.value]));
    let componentId = shape['componentId'] as Uuid;
    // every changed property in one switch (a hop per property would go
    // through intermediate variants, dropping overrides the old and the
    // final variant agree on)
    const values = [...want]
      .filter(([prop, value]) => was.get(prop) !== value)
      .map(([property, value]) => ({ property, value }));
    const lib = run.libs.find((l) => l.id === shape['componentFile']) ?? run.scratch;
    const compOf = (id: Uuid) =>
      (lib.data.components ?? {})[id] as unknown as ComponentRecord | undefined;
    if (values.length) {
      const p = planSwitchVariant(run.scratch, run.libs, sw.id, { values });
      pushSwitch(run, sw.id, label, p, compOf(p.componentId), 'variant');
      componentId = p.componentId;
    }
    const comp = compOf(componentId);
    const got = new Map((comp?.variantProperties ?? []).map((p) => [p.name, p.value]));
    const off = [...want].filter(([k, v]) => got.get(k) !== v);
    if (off.length)
      run.warnings.push(
        `${label}: no variant with ${sw.variant}; switched to the closest, ${[...got].map(([k, v]) => `${k}=${v}`).join(', ')}`,
      );
    return `${label} switched to ${comp ? componentFullName(comp) : componentId} / ${[...got].map(([k, v]) => `${k}=${v}`).join(', ')}`;
  } catch (err) {
    if (!(err instanceof ComponentError)) throw err;
    run.errors.push(`${label}: ${err.message}`);
    return undefined;
  }
}
