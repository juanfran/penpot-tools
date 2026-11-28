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
  findRefShape,
  libraryMap,
  locateShape,
  splitPath,
  type ComponentRecord,
  type Libraries,
  type Objects,
  type ShapeRecord,
} from './model.ts';
import { formulaToProperties, propertiesToFormula, variantComponents } from './variants.ts';

export interface ComponentRef {
  /** `path / name` (or just the name) of a component or of a variant set; or a component id. */
  component: string;
  /** `Prop=Value, Prop=Value`. Unlisted properties fall back to the set's primary variant. */
  variant?: string;
  /** Restrict the search to one file (the local file or a library). */
  fileId?: Uuid;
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
  let matches = byId ? [byId] : [];
  for (const t of tiers) {
    if (matches.length) break;
    matches = all.filter(t);
  }
  if (!matches.length) {
    const names = [...new Set(all.map((x) => componentFullName(x.c)))].slice(0, 30);
    throw new ComponentError(
      `component "${ref.component}" not found${names.length ? ` (available: ${names.join(', ')})` : ''}`,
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
  if (sets.size > 1) {
    throw new ComponentError(
      `"${ref.component}" is ambiguous: ${matches.map((m) => `${componentFullName(m.c)} (${m.c.id})`).join(', ')}`,
    );
  }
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
  if (defaulted) {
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
  /** override name → copy shape id */
  ids: Record<string, Uuid>;
  missing: string[];
  /** names that matched several shapes (the shallowest was taken) */
  ambiguous: string[];
}

/**
 * Map `data-override` names to the shapes of a copy. A name matches a copy
 * shape whose *main* counterpart has that name (copies keep the main's
 * names unless overridden, so this survives renames), or whose own name
 * is that; `A / B` matches by the path of main names under the copy root.
 */
export function mapOverrides(
  file: ReplicaFile,
  libraries: Libraries,
  copyRootId: Uuid,
  names: readonly string[],
): OverrideTargets {
  const libs = libraryMap(file, libraries);
  const { objects } = locateShape(file, copyRootId);
  const entries: Array<{
    id: Uuid;
    depth: number;
    mainName: string;
    ownName: string;
    path: string;
  }> = [];
  const walk = (id: Uuid, depth: number, path: string[]) => {
    for (const c of childIds(objects[id])) {
      const s = objects[c] as ShapeRecord | undefined;
      if (!s) continue;
      const ref = findRefShape(libs, objects as Objects, s, true);
      const mainName = String(ref?.shape.name ?? s.name ?? '');
      const p = [...path, mainName];
      entries.push({ id: c, depth, mainName, ownName: String(s.name ?? ''), path: p.join(' / ') });
      walk(c, depth + 1, p);
    }
  };
  walk(copyRootId, 0, []);
  const out: OverrideTargets = { ids: {}, missing: [], ambiguous: [] };
  for (const raw of names) {
    const n = norm(raw);
    const isPath = splitPath(raw).length > 1;
    const tiers = [
      (e: (typeof entries)[number]) =>
        isPath ? e.path === n || e.path.endsWith(` / ${n}`) : e.mainName === n,
      (e: (typeof entries)[number]) => e.ownName === raw || e.ownName === n,
      (e: (typeof entries)[number]) => e.mainName.toLowerCase() === n.toLowerCase(),
    ];
    let found: typeof entries = [];
    for (const t of tiers) {
      found = entries.filter(t);
      if (found.length) break;
    }
    if (!found.length) {
      out.missing.push(raw);
      continue;
    }
    found.sort((a, b) => a.depth - b.depth);
    if (found.length > 1 && found[0]!.depth === found[1]!.depth) out.ambiguous.push(raw);
    out.ids[raw] = found[0]!.id;
  }
  return out;
}
