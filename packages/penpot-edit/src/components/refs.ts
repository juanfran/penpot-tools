/**
 * Helpers for the markup layer (`data-component`, `data-variant`,
 * `data-override`): resolve a component reference to a component id + file
 * id, and map override names to the shape ids of a copy.
 */
import type { ReplicaFile, Uuid } from '../types.ts';
import {
  childIds,
  ComponentError,
  componentFullName,
  componentsOf,
  findContentRef,
  libraryMap,
  locateShape,
  splitPath,
  type ComponentRecord,
  type Libraries,
  type Objects,
  type ShapeRecord,
} from './model.ts';
import { formulaToProperties, propertiesToFormula, variantComponents } from './variants.ts';
import { suggestNames } from '../suggest.ts';

export interface ComponentRef {
  /** `path / name` (or just the name) of a component or of a variant set; or a component id. */
  component: string;
  /** `Prop=Value, Prop=Value`. Unlisted properties fall back to the set's primary variant. */
  variant?: string;
  /** Restrict the search to one file (the local file or a library). */
  fileId?: Uuid;
  /**
   * `set`: the caller acts on the whole variant set (rename it, edit its
   * properties), so picking its default variant is not worth a warning.
   * Default `component`.
   */
  scope?: 'component' | 'set';
}

export interface ResolvedComponent {
  componentId: Uuid;
  fileId: Uuid;
  component: ComponentRecord;
  /** Set when the component is a variant: its properties as a formula. */
  variant?: string;
  /**
   * True when the reference named a whole variant set (its name) without a
   * variant formula, so the set's default variant was taken. A warning says
   * so. Never set for an exact component id.
   */
  defaulted?: boolean;
  warnings: string[];
}

const norm = (s: string) => splitPath(s).join(' / ');

/**
 * The refusal for a name several variant sets / components share: one entry
 * per set (its id, how many variants, where its board is) or per plain
 * component, and how to pick one.
 */
function ambiguous(
  name: string,
  matches: Array<{ file: ReplicaFile; c: ComponentRecord }>,
): string {
  const groups = new Map<string, Array<{ file: ReplicaFile; c: ComponentRecord }>>();
  for (const m of matches) {
    const key = m.c.variantId ?? `plain:${m.c.id}`;
    groups.set(key, [...(groups.get(key) ?? []), m]);
  }
  const at = (f: ReplicaFile, page: Uuid, id: Uuid) => {
    const o = (f.data.pagesIndex[page]?.objects as Objects | undefined)?.[id] as
      | { x?: number; y?: number }
      | undefined;
    return typeof o?.x === 'number' && typeof o.y === 'number'
      ? ` at ${Math.round(o.x)},${Math.round(o.y)}`
      : '';
  };
  const items = [...groups.values()].map((g) => {
    const { file: f, c } = g[0]!;
    if (!c.variantId) return `component "${componentFullName(c)}" ${c.id}`;
    const n = variantComponents(f, c.variantId).length || g.length;
    return `variant set "${componentFullName(c)}" ${c.variantId} (${n} variant${n === 1 ? '' : 's'}${at(f, c.mainInstancePage, c.variantId)})`;
  });
  const set = [...groups.keys()].find((k) => !k.startsWith('plain:'));
  return (
    `"${name}" is ambiguous: ${groups.size} matches: ${items.join('; ')}. ` +
    'Pass one of these ids as the component (a set id takes the set, with its variant)' +
    (set
      ? `, or rename a set apart: components {op:"rename-variant-set", component:"${set}", name}`
      : '')
  );
}

/**
 * Find the component a reference names. Looks in the file first, then in
 * the libraries (in the order given). An exact component id always resolves
 * to that very component (with `variant`, to the closest variant of its set
 * starting from its own values). Otherwise: exact `path / name`, then the
 * bare name, then case-insensitively. A name shared by a variant set is a
 * set-level reference: narrowed with `variant`, unlisted properties take the
 * values of the set's default variant (the last one in the container, the
 * one Penpot shows first) and the closest variant wins; without `variant`
 * the default variant itself is returned, flagged `defaulted` with a warning.
 */
export function resolveComponentRef(
  file: ReplicaFile,
  libraries: Libraries,
  ref: ComponentRef,
): ResolvedComponent {
  const libs = libraryMap(file, libraries);
  const files = [file, ...[...libs.values()].filter((f) => f.id !== file.id)].filter(
    (f) => !ref.fileId || f.id === ref.fileId,
  );
  const warnings: string[] = [];
  const all: Array<{ file: ReplicaFile; c: ComponentRecord }> = [];
  for (const f of files) {
    for (const c of Object.values(componentsOf(f))) if (!c.deleted) all.push({ file: f, c });
  }
  const byId = all.find((x) => x.c.id === ref.component);
  const want = norm(ref.component);
  const tiers: Array<(x: { c: ComponentRecord }) => boolean> = [
    (x) => componentFullName(x.c) === want,
    (x) => x.c.name === want,
    (x) => componentFullName(x.c).toLowerCase() === want.toLowerCase(),
    (x) => x.c.name.toLowerCase() === want.toLowerCase(),
  ];
  // A variant set's id (its container's, as `edit duplicate` reports a new
  // set) names the set, as its name does.
  let matches = byId ? [byId] : all.filter((x) => x.c.variantId === ref.component);
  for (const t of tiers) {
    if (matches.length) break;
    matches = all.filter(t);
  }
  if (!matches.length) {
    const every = [...new Set(all.flatMap((x) => [componentFullName(x.c), x.c.name]))];
    const close = suggestNames(ref.component, every);
    const names = [...new Set(all.map((x) => componentFullName(x.c)))].slice(0, 30);
    throw new ComponentError(
      `component "${ref.component}" not found` +
        (close.length
          ? `; did you mean ${close.map((n) => `"${n}"`).join(', ')}?`
          : names.length
            ? ` (available: ${names.join(', ')})`
            : ''),
    );
  }
  // Same name in several files: prefer the local one, else the first library.
  const fileOrder = files.map((f) => f.id);
  const firstFile = matches
    .map((m) => m.file.id)
    .sort((a, b) => fileOrder.indexOf(a) - fileOrder.indexOf(b))[0]!;
  if (new Set(matches.map((m) => m.file.id)).size > 1) {
    warnings.push(
      `"${ref.component}" exists in several files; using the one in ${firstFile === file.id ? 'this file' : `library ${firstFile}`}`,
    );
  }
  matches = matches.filter((m) => m.file.id === firstFile);
  const sets = new Set(matches.map((m) => m.c.variantId ?? `plain:${m.c.id}`));
  if (sets.size > 1) throw new ComponentError(ambiguous(ref.component, matches));
  const lib = matches[0]!.file;
  const first = matches[0]!.c;
  if (!first.variantId) {
    if (ref.variant)
      warnings.push(`"${componentFullName(first)}" is not a variant set; data-variant ignored`);
    return { componentId: first.id, fileId: lib.id, component: first, warnings };
  }
  const comps = variantComponents(lib, first.variantId);
  if (byId && !ref.variant) {
    return {
      componentId: first.id,
      fileId: lib.id,
      component: first,
      variant: propertiesToFormula(first.variantProperties ?? []),
      warnings,
    };
  }
  // the base the unlisted properties come from: the named component, or the set's default
  const primary = byId ? first : (comps[0] ?? first);
  const asked = ref.variant ? formulaToProperties(ref.variant) : [];
  const names = (primary.variantProperties ?? []).map((p) => p.name);
  for (const a of asked) {
    if (!names.includes(a.name)) {
      throw new ComponentError(
        `variant property "${a.name}" not in "${componentFullName(first)}" (properties: ${names.join(', ')})`,
      );
    }
  }
  const target = (primary.variantProperties ?? []).map(
    (p) => asked.find((a) => a.name === p.name) ?? p,
  );
  const exact = comps.filter((c) =>
    asked.every((a) => c.variantProperties?.find((p) => p.name === a.name)?.value === a.value),
  );
  if (!exact.length) {
    const values = names.map(
      (n) =>
        `${n}: ${[...new Set(comps.map((c) => c.variantProperties?.find((p) => p.name === n)?.value))].join('|')}`,
    );
    throw new ComponentError(
      `no variant ${ref.variant} in "${componentFullName(first)}" (${values.join('; ')})`,
    );
  }
  const score = (c: ComponentRecord) =>
    target.reduce(
      (d, p, i) =>
        d + ((c.variantProperties?.[i]?.value ?? '') === p.value ? 0 : 2 ** (target.length - i)),
      0,
    );
  const best = exact.reduce((a, c) => (score(c) < score(a) ? c : a), exact[0]!);
  const variant = propertiesToFormula(best.variantProperties ?? []);
  const defaulted = !byId && !ref.variant;
  if (defaulted && ref.scope !== 'set') {
    warnings.push(
      `"${ref.component}" names the variant set "${componentFullName(first)}": no variant given, so its default variant ${variant} (${best.id}) was used; pass a variant formula or a component id to pick another`,
    );
  }
  return {
    componentId: best.id,
    fileId: lib.id,
    component: best,
    variant,
    ...(defaulted ? { defaulted: true } : {}),
    warnings,
  };
}

export interface OverrideTargets {
  /** override name → copy shape id (only for names that matched exactly one shape) */
  ids: Record<string, Uuid>;
  missing: string[];
  /** names that matched several shapes: not mapped; see `candidates` */
  ambiguous: string[];
  /** for each ambiguous name, the shapes it matched (`path`, `id`) */
  candidates: Record<string, Array<{ id: Uuid; path: string }>>;
}

interface LayerEntry {
  id: Uuid;
  depth: number;
  mainName: string;
  ownName: string;
  /** main names from under the copy root */
  path: string;
  /** own (copy) names from under the copy root */
  ownPath: string;
  /** the same, one entry per layer (names as stored) */
  segs: string[];
  ownSegs: string[];
}

function layerEntries(file: ReplicaFile, libraries: Libraries, copyRootId: Uuid): LayerEntry[] {
  const libs = libraryMap(file, libraries);
  const { objects } = locateShape(file, copyRootId);
  const entries: LayerEntry[] = [];
  const walk = (
    id: Uuid,
    depth: number,
    path: string[],
    own: string[],
    segs: string[],
    ownSegs: string[],
  ) => {
    for (const c of childIds(objects[id])) {
      const s = objects[c] as ShapeRecord | undefined;
      if (!s) continue;
      const ref = findContentRef(libs, objects as Objects, s, true);
      const mainName = String(ref?.shape.name ?? s.name ?? '');
      const ownName = String(s.name ?? '');
      const p = [...path, norm(mainName)];
      const o = [...own, norm(ownName)];
      const e: LayerEntry = {
        id: c,
        depth,
        mainName,
        ownName,
        path: p.join(' / '),
        ownPath: o.join(' / '),
        segs: [...segs, mainName.trim()],
        ownSegs: [...ownSegs, ownName.trim()],
      };
      entries.push(e);
      walk(c, depth + 1, p, o, e.segs, e.ownSegs);
    }
  };
  walk(copyRootId, 0, [], [], [], []);
  return entries;
}

/**
 * A path written with `\/` (a slash inside one layer name): its segments,
 * split on the other slashes. Null when the reference has no escape.
 */
function escapedSegments(raw: string): string[] | null {
  if (!raw.includes('\\/')) return null;
  return raw
    .split(/(?<!\\)\//)
    .map((x) => x.replace(/\\\//g, '/').trim())
    .filter((x) => x.length > 0);
}

const endsWith = (a: readonly string[], b: readonly string[], fold = false) =>
  b.length <= a.length &&
  b.every((x, i) => {
    const y = a[a.length - b.length + i]!;
    return fold ? x.toLowerCase() === y.toLowerCase() : x === y;
  });

/** The shapes of a copy a layer reference matches (by id, path or name), best tier only. */
function matchLayer(entries: LayerEntry[], rootName: string, raw: string): LayerEntry[] {
  const byId = entries.find((e) => e.id === raw);
  if (byId) return [byId];
  // `\/` = a slash inside a layer name: one segment per layer, exactly
  const esc = escapedSegments(raw);
  if (esc) {
    const root = rootName.trim();
    const tiers = [
      (e: LayerEntry) =>
        [e.segs, e.ownSegs].some(
          (s) =>
            (s.length === esc.length && endsWith(s, esc)) ||
            (s.length + 1 === esc.length && endsWith([root, ...s], esc)),
        ),
      (e: LayerEntry) => endsWith(e.segs, esc) || endsWith(e.ownSegs, esc),
      (e: LayerEntry) => endsWith(e.segs, esc, true) || endsWith(e.ownSegs, esc, true),
    ];
    for (const t of tiers) {
      const found = entries.filter(t);
      if (found.length) return found;
    }
    return [];
  }
  const n = norm(raw);
  if (splitPath(raw).length > 1) {
    const root = norm(rootName);
    const lit = raw.trim();
    const tiers = [
      (e: LayerEntry) =>
        e.path === n ||
        e.ownPath === n ||
        `${root} / ${e.path}` === n ||
        `${root} / ${e.ownPath}` === n,
      // a layer named exactly so (`Icon / Wind`), at any depth, before suffixes
      (e: LayerEntry) => e.mainName.trim() === lit || e.ownName.trim() === lit,
      (e: LayerEntry) => e.path.endsWith(` / ${n}`) || e.ownPath.endsWith(` / ${n}`),
      (e: LayerEntry) =>
        e.path.toLowerCase() === n.toLowerCase() || e.ownPath.toLowerCase() === n.toLowerCase(),
    ];
    for (const t of tiers) {
      const found = entries.filter(t);
      if (found.length) return found;
    }
    return [];
  }
  const tiers = [
    (e: LayerEntry) => e.mainName === n || e.mainName === raw,
    (e: LayerEntry) => e.ownName === raw || e.ownName === n,
    (e: LayerEntry) =>
      e.mainName.toLowerCase() === n.toLowerCase() || e.ownName.toLowerCase() === n.toLowerCase(),
  ];
  for (const t of tiers) {
    const found = entries.filter(t);
    if (found.length) return found;
  }
  return [];
}

/**
 * Map `data-override` names to the shapes of a copy. A reference is a layer
 * id inside the copy, a name — of the *main* counterpart (copies keep the
 * main's names unless overridden, so this survives renames) or the copy
 * layer's own — or a path (`Tag / Tag text`, optionally starting with the
 * copy's name). A reference matching several layers is not mapped: it is
 * reported in `ambiguous` with its `candidates`.
 */
export function mapOverrides(
  file: ReplicaFile,
  libraries: Libraries,
  copyRootId: Uuid,
  names: readonly string[],
): OverrideTargets {
  const entries = layerEntries(file, libraries, copyRootId);
  const { shape } = locateShape(file, copyRootId);
  const out: OverrideTargets = { ids: {}, missing: [], ambiguous: [], candidates: {} };
  for (const raw of names) {
    const found = matchLayer(entries, String(shape.name ?? ''), raw);
    if (!found.length) out.missing.push(raw);
    else if (found.length > 1) {
      out.ambiguous.push(raw);
      out.candidates[raw] = found.map((e) => ({
        id: e.id,
        path: `${String(shape.name)} / ${e.ownPath}`,
      }));
    } else out.ids[raw] = found[0]!.id;
  }
  return out;
}

/** One layer of a copy (id, path or name); refuses a missing or ambiguous reference. */
export function resolveLayer(
  file: ReplicaFile,
  libraries: Libraries,
  copyRootId: Uuid,
  layer: string,
): Uuid {
  if (layer === copyRootId) return copyRootId;
  const m = mapOverrides(file, libraries, copyRootId, [layer]);
  const id = m.ids[layer];
  if (id) return id;
  const { shape } = locateShape(file, copyRootId);
  if (m.ambiguous.length) {
    throw new ComponentError(
      `layer "${layer}" matches ${m.candidates[layer]!.length} layers in copy "${String(shape.name)}": ${m.candidates[layer]!.map((c) => `${c.path} (${c.id})`).join(', ')}; pass the layer id or a path`,
    );
  }
  throw new ComponentError(
    `layer "${layer}" not found in copy "${String(shape.name)}" (${copyRootId})`,
  );
}
