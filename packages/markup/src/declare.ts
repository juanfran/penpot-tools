/**
 * Components declared in import markup: `data-main="Icon / Wave"` makes an
 * element a component main; `data-variants="Button"` makes an element a
 * variant set whose children are its variants (`data-main` +
 * `data-variant="Kind=Primary"`). The set board is laid out as the HTML
 * lays it out. Copies of these new components (`data-component="Button"
 * data-variant="Kind=Ghost"`) may follow anywhere in the same markup.
 *
 * 1. `extractDeclarations` (before layout) checks the dialect, marks each
 *    main / set element (`DECL_ATTR`) and gives every main a component id.
 *    `declaredFile` is the file plus stand-ins of those components, so
 *    `extractInstances` resolves copies of them like any other.
 * 2. The builder builds mains and sets as ordinary layers.
 * 3. `declarationSteps`: one step per plain main (`planCreateComponent`) and
 *    per set (`planCreateComponent` per variant + `planDefineVariantSet` on
 *    the board), ordered so that a main holding copies of another new
 *    component comes after it; `planInstanceSlots` runs them between the
 *    copies (instances.ts).
 *
 * Read back (`serialize.ts`) prints the same attributes, so an unchanged
 * round trip writes nothing.
 */
import {
  componentFullName,
  composePlans,
  describeCreatedVariant,
  formulaToProperties,
  normalizePathName,
  planCreateComponent,
  planDefineVariantSet,
  sanitizePropertiesSet,
  splitGroupName,
  variantComponents,
  type CreatedVariant,
  type ReplicaFile,
  type Uuid,
  type VariantProperty,
  type WritePlan,
} from '@penpot-tools/penpot-edit';
import { DEFAULTS_ATTR } from '@penpot-tools/html-to-penpot';
import { parseStyle, serializeStyle, type DeclMap } from './css.ts';
import { ATTR, parseSizing } from './dialect.ts';
import { flexGrowOf, layoutFromDecls } from './map.ts';
import { isMetadataElement, textContent, type MElement, type MNode } from './html.ts';
import { newId } from './build.ts';
import { pageObjects, type Rec } from './shapes.ts';

/** Marks a main / set element; its value is the declaration's key. */
export const DECL_ATTR = 'data-penpot-decl';

export interface MainDecl {
  key: string;
  el: MElement;
  /** Component name (`path / name`); a variant's is its set's. */
  name: string;
  componentId: Uuid;
  /** Set key, for a variant. */
  set?: string;
  /** A variant's values, as written. */
  properties?: VariantProperty[];
  label: string;
}

export interface SetDecl {
  key: string;
  /** Absent for an existing set the import goes into. */
  el?: MElement;
  name: string;
  members: MainDecl[];
  /** An existing set (the import target). */
  existing?: Uuid;
}

export interface Declarations {
  mains: MainDecl[];
  sets: SetDecl[];
  /** Component id → its main's element (copies of it are measured as a clone). */
  elements: Map<Uuid, MElement>;
}

/** Penpot shows a set's variants in reverse layer order; a flex board lists its children back to front. */
function reversedInLayers(el: MElement | undefined): boolean {
  if (!el) return false;
  const style = parseStyle(el.attrs.get('style'));
  const display = style.get('display') ?? '';
  const dir = style.get('flex-direction') ?? 'row';
  return /flex/.test(display) && !dir.endsWith('reverse');
}

const labelOf = (el: MElement) => {
  const n = el.attrs.get(ATTR.name) ?? el.attrs.get(ATTR.main) ?? el.attrs.get(ATTR.variants);
  return n ? `"${n}"` : `<${el.tag}>`;
};

export interface DeclareOptions {
  file: ReplicaFile;
  pageId: Uuid;
  /** The import target, when it is a variant set: the top-level elements are its new variants. */
  intoSet?: Uuid;
}

/**
 * Find and check the `data-main` / `data-variants` elements of `nodes`
 * (import mode), mark them and strip the dialect attributes the builder must
 * not see. Problems go to `errors` (nothing is written then). Null when the
 * markup declares nothing.
 */
export function extractDeclarations(
  nodes: MNode[],
  opts: DeclareOptions,
  errors: string[],
  warnings: string[],
): Declarations | null {
  const out: Declarations = { mains: [], sets: [], elements: new Map() };
  const objects = pageObjects(opts.file, opts.pageId);
  let target: SetDecl | undefined;
  // a name used twice makes copies by that name ambiguous
  const names = new Set(
    Object.values(opts.file.data.components ?? {})
      .filter((c) => !(c as { deleted?: boolean }).deleted)
      .map((c) => componentFullName(c as never)),
  );
  const taken = (name: string, label: string) => {
    if (names.has(name))
      warnings.push(
        `${label}: a component "${name}" exists already; data-component="${name}" may be ambiguous (name one of them otherwise)`,
      );
    names.add(name);
  };
  if (opts.intoSet) {
    const board = objects[opts.intoSet];
    target = {
      key: newId(),
      name: String(board?.['name'] ?? ''),
      members: [],
      existing: opts.intoSet,
    };
    out.sets.push(target);
  }
  const main = (
    n: MElement,
    set: SetDecl | undefined,
    inside: { main?: string; copy?: string },
  ) => {
    const label = labelOf(n);
    const value = n.attrs.get(ATTR.main) ?? '';
    const variant = n.attrs.get(ATTR.variant);
    if (n.attrs.has(ATTR.component))
      errors.push(`${label}: data-main and data-component on one element (a main is not a copy)`);
    if (inside.main) errors.push(`${label}: a component main inside the main ${inside.main}`);
    if (inside.copy) errors.push(`${label}: a component main inside the copy ${inside.copy}`);
    let name: string;
    let properties: VariantProperty[] | undefined;
    if (set) {
      const asked = value.trim() ? normalizePathName(value) : set.name;
      if (asked !== set.name)
        errors.push(
          `${label}: data-main="${value}" inside the variant set "${set.name}" (a variant takes the set's name: leave data-main empty)`,
        );
      properties = variant !== undefined ? formulaToProperties(variant) : [];
      if (!properties.length)
        errors.push(
          `${label}: a variant of "${set.name}" needs its values: data-variant="Property=Value"`,
        );
      name = set.name;
    } else {
      if (variant !== undefined)
        errors.push(
          `${label}: data-variant on a main outside a data-variants set (put the variants in a data-variants board)`,
        );
      const raw = value.trim() || n.attrs.get(ATTR.name) || '';
      const clean = raw ? normalizePathName(raw) : null;
      if (!clean) {
        errors.push(`${label}: data-main needs the component name (data-main="Icon / Wave")`);
        return;
      }
      name = clean;
      taken(name, label);
    }
    const given = n.attrs.get(ATTR.name);
    if (given !== undefined && given !== name)
      warnings.push(
        `${label}: data-name "${given}" not used: a main is named after its component ("${name}")`,
      );
    const decl: MainDecl = {
      key: newId(),
      el: n,
      name,
      componentId: newId(),
      ...(set ? { set: set.key, properties: properties! } : {}),
      label,
    };
    out.mains.push(decl);
    out.elements.set(decl.componentId, n);
    set?.members.push(decl);
    n.attrs.delete(ATTR.main);
    n.attrs.delete(ATTR.variant);
    n.attrs.set(ATTR.name, name);
    n.attrs.set(DECL_ATTR, decl.key);
    // stays a board (a padded box around one text would otherwise be one)
    if (!n.attrs.has(ATTR.type) && n.tag !== 'svg' && n.children.some((c) => c.type === 'element'))
      n.attrs.set(ATTR.type, 'frame');
    visit(n.children, { main: label, ...(inside.copy ? { copy: inside.copy } : {}) }, undefined);
  };
  const setOf = (n: MElement, inside: { main?: string; copy?: string }) => {
    const label = labelOf(n);
    const raw = n.attrs.get(ATTR.variants) ?? '';
    const name = normalizePathName(raw.trim() || (n.attrs.get(ATTR.name) ?? ''));
    if (n.attrs.has(ATTR.main) || n.attrs.has(ATTR.component))
      errors.push(
        `${label}: a data-variants set is not itself a component (no data-main / data-component on it)`,
      );
    if (inside.main || inside.copy)
      errors.push(
        `${label}: a variant set cannot sit inside the component ${inside.main ?? inside.copy}`,
      );
    if (!name) {
      errors.push(`${label}: data-variants needs the set name (data-variants="Button")`);
      return;
    }
    const set: SetDecl = { key: newId(), el: n, name, members: [] };
    taken(name, label);
    out.sets.push(set);
    n.attrs.delete(ATTR.variants);
    n.attrs.set(ATTR.name, name);
    n.attrs.set(DECL_ATTR, set.key);
    n.attrs.set(ATTR.type, 'frame');
    members(n.children, set, label);
  };
  /** Every child of a set is one of its variants. */
  const members = (list: MNode[], set: SetDecl, label: string) => {
    for (const c of list) {
      if (c.type === 'text') {
        if (c.text.trim())
          errors.push(
            `${label}: text "${c.text.trim().slice(0, 30)}" in the variant set "${set.name}" (a set holds only its variants: put labels outside it)`,
          );
        continue;
      }
      // a <style> (still applied), <meta>…: no layer, so not a member
      if (isMetadataElement(c)) continue;
      if (c.attrs.has(ATTR.main)) main(c, set, {});
      else
        errors.push(
          `${label}: ${labelOf(c)}${textContent(c).trim() ? ` "${textContent(c).trim().slice(0, 30)}"` : ''} in the variant set "${set.name}" is not a variant (each child needs data-main and data-variant="Prop=Value"; labels go outside the set)`,
        );
    }
  };
  const visit = (list: MNode[], inside: { main?: string; copy?: string }, set?: SetDecl) => {
    if (set) return members(list, set, `"${set.name}"`);
    for (const n of list) {
      if (n.type !== 'element') continue;
      if (n.attrs.has(ATTR.variants)) setOf(n, inside);
      else if (n.attrs.has(ATTR.main)) main(n, undefined, inside);
      else if (n.attrs.has(ATTR.component))
        visit(n.children, { ...inside, copy: inside.copy ?? labelOf(n) });
      else visit(n.children, inside);
    }
  };
  visit(nodes, {}, target);
  const standIns = out.sets.flatMap(unstretchedVariants);
  if (standIns.length)
    nodes.unshift({
      type: 'element',
      tag: 'style',
      attrs: new Map([[DEFAULTS_ATTR, '']]),
      children: [{ type: 'text', text: standIns.join('\n') }],
    });
  return out.mains.length || out.sets.some((s) => s.el) ? out : null;
}

/**
 * Each variant of a set is measured at the size it has on its own (as
 * imported alone into the set: it hugs), not stretched by the set's
 * `align-items` (or a block's width) to the largest one: its texts and
 * boards would have taken that stretch too (a small chip as tall as the
 * large one, its label a fixed box at the top). One `:where()` rule per
 * variant gives `fit-content` on each axis its own inline CSS does not size
 * or fill (`width` / `height`, `%`, growing, `align-self` / `justify-self:
 * stretch`, `data-sizing` fill / fix). html-to-penpot reads that sheet
 * (`DEFAULTS_ATTR`) as authored CSS below any author rule, so the builder
 * sees a hugging box (its texts and boards are sized as in one) and a class
 * that sizes or stretches the variant still wins. Copies of a variant get the
 * same default (`extractInstances`).
 */
function unstretchedVariants(set: SetDecl): string[] {
  if (!set.el) return [];
  const setStyle = parseStyle(set.el.attrs.get('style'));
  const layout = layoutFromDecls(setStyle);
  const row = !(setStyle.get('flex-direction') ?? 'row').startsWith('column');
  const out: string[] = [];
  for (const m of set.members) {
    const style = parseStyle(m.el.attrs.get('style'));
    const own = ownAxes(style, parseSizing(m.el.attrs.get(ATTR.sizing)), { layout, row });
    const defaults: DeclMap = new Map();
    if (!own.w) defaults.set('width', 'fit-content');
    if (!own.h) defaults.set('height', 'fit-content');
    if (defaults.size) out.push(`:where([${DECL_ATTR}="${m.key}"]){${serializeStyle(defaults)}}`);
  }
  return out;
}

/** Axes a variant's inline CSS sizes or fills in its set (unknown layout: a stretch counts on both). */
function ownAxes(
  style: DeclMap,
  sizing: ReturnType<typeof parseSizing>,
  set: { layout: 'flex' | 'grid' | null; row: boolean },
): { w: boolean; h: boolean } {
  // `data-sizing` auto hugs: measured unstretched too
  const sized = (s: string | undefined) => s !== undefined && s !== 'auto';
  const own = {
    w: style.has('width') || sized(sizing?.[0]),
    h: style.has('height') || sized(sizing?.[1]),
  };
  const flex = set.layout === 'flex';
  if (flex && flexGrowOf(style) > 0) own[set.row ? 'w' : 'h'] = true;
  if (style.get('align-self') === 'stretch') {
    if (flex) own[set.row ? 'h' : 'w'] = true;
    else if (set.layout === 'grid') own.h = true;
    else own.w = own.h = true;
  }
  if (style.get('justify-self') === 'stretch') own.w = true;
  return own;
}

/** Stored properties of every variant of `set` (Penpot's rules), keyed by main key. */
function storedProperties(file: ReplicaFile, set: SetDecl): Map<string, VariantProperty[]> {
  const existing = set.existing ? variantComponents(file, set.existing) : [];
  const fresh = reversedInLayers(set.el) ? [...set.members] : [...set.members].reverse();
  const rows = [
    ...existing.map((c) => c.variantProperties ?? []),
    ...fresh.map((m) => m.properties ?? []),
  ];
  const clean = sanitizePropertiesSet(rows).slice(existing.length);
  return new Map(fresh.map((m, i) => [m.key, clean[i]!]));
}

/**
 * The file with stand-ins of the declared components (a main stub each, a
 * container stub per new set), for `resolveComponentRef`: copies of them in
 * the same markup resolve to their component ids. Never written.
 */
export function declaredFile(file: ReplicaFile, pageId: Uuid, decls: Declarations): ReplicaFile {
  const objects: Record<string, Rec> = { ...pageObjects(file, pageId) };
  const components: Record<string, unknown> = { ...file.data.components };
  for (const set of decls.sets) {
    const containerId = set.existing ?? (newId() as Uuid);
    const props = storedProperties(file, set);
    const stubs: Uuid[] = [];
    for (const m of set.members) {
      const stub = newId();
      stubs.push(stub);
      objects[stub] = {
        id: stub,
        type: 'frame',
        name: set.name,
        componentId: m.componentId,
        mainInstance: true,
      };
      const [path, name] = splitGroupName(set.name);
      components[m.componentId] = {
        id: m.componentId,
        name,
        path,
        mainInstanceId: stub,
        mainInstancePage: pageId,
        variantId: containerId,
        variantProperties: props.get(m.key) ?? [],
      };
    }
    // Penpot order (variantComponents reads the container's children reversed)
    const order = reversedInLayers(set.el) ? [...stubs].reverse() : stubs;
    const prev = (objects[containerId]?.['shapes'] as Uuid[] | undefined) ?? [];
    objects[containerId] = {
      ...(objects[containerId] ?? { id: containerId, type: 'frame', name: set.name }),
      shapes: [...prev, ...order],
    };
  }
  for (const m of decls.mains) {
    if (m.set) continue;
    const stub = newId();
    objects[stub] = {
      id: stub,
      type: 'frame',
      name: m.name,
      componentId: m.componentId,
      mainInstance: true,
    };
    const [path, name] = splitGroupName(m.name);
    components[m.componentId] = {
      id: m.componentId,
      name,
      path,
      mainInstanceId: stub,
      mainInstancePage: pageId,
    };
  }
  const page = file.data.pagesIndex[pageId]!;
  return {
    ...file,
    data: {
      ...file.data,
      components: components as never,
      pagesIndex: { ...file.data.pagesIndex, [pageId]: { ...page, objects: objects as never } },
    },
  };
}

/** One component-making step, run by `planInstanceSlots` once the copies inside it are made. */
export interface DeclStep {
  /** Slot ids (copies) inside the mains of this step: placed before it. */
  slots: ReadonlySet<Uuid>;
  /** Components it makes (copies of them wait for it). */
  creates: ReadonlySet<Uuid>;
  run: (file: ReplicaFile) => WritePlan;
  /** Report line, filled in by `run`. */
  line?: string;
  label: string;
}

/**
 * The steps that turn the built mains and sets into components, ordered so
 * that a step comes after those making the components its copies use.
 * `shapeOf` maps a declaration key to its built shape; `slotComponent` gives
 * the component of each slot (copy) and `inside(id, rootId)` tells whether a
 * shape is in a subtree.
 */
export function declarationSteps(
  decls: Declarations,
  pageId: Uuid,
  shapeOf: (key: string) => Uuid | undefined,
  slotComponent: ReadonlyMap<Uuid, Uuid>,
  inside: (id: Uuid, rootId: Uuid) => boolean,
  errors: string[],
): DeclStep[] {
  const steps: DeclStep[] = [];
  const slotsIn = (roots: Uuid[]) =>
    new Set([...slotComponent.keys()].filter((s) => roots.some((r) => inside(s, r))));
  for (const m of decls.mains) {
    if (m.set) continue;
    const id = shapeOf(m.key);
    if (!id) {
      errors.push(`${m.label}: the main has no box (display:none or zero size?)`);
      continue;
    }
    const step: DeclStep = {
      slots: slotsIn([id]),
      creates: new Set([m.componentId]),
      label: m.label,
      run: (f) => {
        const p = planCreateComponent(f, {
          pageId,
          shapeIds: [id],
          name: m.name,
          componentId: m.componentId,
        });
        step.line = `component "${m.name}" ${p.componentId} (main ${p.mainId})`;
        return p;
      },
    };
    steps.push(step);
  }
  for (const set of decls.sets) {
    const boardId = set.existing ?? (set.el ? shapeOf(set.key) : undefined);
    if (!boardId) {
      errors.push(`"${set.name}": the set board has no box (display:none or zero size?)`);
      continue;
    }
    if (!set.members.length) {
      if (!set.existing)
        errors.push(`"${set.name}": a data-variants set needs at least one variant`);
      continue;
    }
    const ids = set.members.map((m) => shapeOf(m.key));
    if (ids.some((x) => !x)) {
      errors.push(`"${set.name}": a variant has no box (display:none or zero size?)`);
      continue;
    }
    const step: DeclStep = {
      slots: slotsIn(ids as Uuid[]),
      creates: new Set(set.members.map((m) => m.componentId)),
      label: `"${set.name}"`,
      run: (f) => {
        const mains: Uuid[] = [];
        let made: (WritePlan & { summary: string; variants: CreatedVariant[] }) | undefined;
        const plan = composePlans(f, [
          ...set.members.map((m, i) => (g: ReplicaFile) => {
            const p = planCreateComponent(g, {
              pageId,
              shapeIds: [ids[i]!],
              name: `${set.name} / ${i + 1}`,
              componentId: m.componentId,
            });
            mains.push(p.mainId);
            return p;
          }),
          (g: ReplicaFile) =>
            (made = planDefineVariantSet(g, {
              pageId,
              boardId,
              ...(set.existing ? {} : { name: set.name }),
              variants: set.members.map((m, i) => ({
                mainId: mains[i]!,
                properties: m.properties ?? [],
              })),
            })),
        ]);
        step.line = `variant set ${boardId} · ${made!.summary} · ${made!.variants.map(describeCreatedVariant).join('; ')}`;
        return plan;
      },
    };
    steps.push(step);
  }
  // copies of a new component wait for the step that makes it
  const maker = new Map<Uuid, DeclStep>();
  for (const s of steps) for (const c of s.creates) maker.set(c, s);
  const ordered: DeclStep[] = [];
  const state = new Map<DeclStep, 'busy' | 'done'>();
  const place = (s: DeclStep): boolean => {
    if (state.get(s) === 'done') return true;
    if (state.get(s) === 'busy') return false;
    state.set(s, 'busy');
    for (const slot of s.slots) {
      const dep = maker.get(slotComponent.get(slot)!);
      if (dep && dep !== s && !place(dep)) return false;
      if (dep === s) {
        errors.push(`${s.label}: contains a copy of itself`);
        return false;
      }
    }
    state.set(s, 'done');
    ordered.push(s);
    return true;
  };
  for (const s of steps)
    if (!place(s) && !errors.some((e) => e.startsWith(s.label)))
      errors.push(`${s.label}: components that contain copies of each other`);
  return ordered;
}
