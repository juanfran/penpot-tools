/**
 * A patch may carry only the layers it changes, each whole with its data-id,
 * instead of the whole target. `fillFragments` puts them back into the markup
 * they were read from, so the rest of the patch planner sees the whole target
 * and nothing is taken out of its place.
 *
 * A layer is a fragment when its parent is nowhere in the markup and the
 * markup has it directly in the nearest ancestor that is there (or at the
 * top, when none is). A layer whose old parent is there, or that has a new
 * wrapper around it, is a move and stays as written.
 */
import { ATTR } from './dialect.ts';
import { cloneNode, elementChildren, walkElements, type MElement, type MNode } from './html.ts';

/** Elements by layer id with the nearest layer above each, and how many times each id appears. */
function layersOf(nodes: readonly MNode[], known?: ReadonlyMap<string, unknown>) {
  const at = new Map<string, { el: MElement; parent: MElement | null }>();
  const repeated = new Set<string>();
  walkElements(nodes, (el, parent) => {
    const id = el.attrs.get(ATTR.id);
    if (!id || (known && !known.has(id))) return;
    if (at.has(id)) repeated.add(id);
    at.set(id, { el, parent });
  });
  return { at, repeated };
}

const idOf = (el: MElement | null | undefined) => el?.attrs.get(ATTR.id);

/** Where the first of `ids` that is in `list` is, or -1. */
function placed(list: readonly MNode[], ids: ReadonlyArray<string | undefined>): number {
  for (const id of ids) {
    const i = list.findIndex((n) => n.type === 'element' && idOf(n) === id);
    if (id && i >= 0) return i;
  }
  return -1;
}

export interface Fragments {
  nodes: MNode[];
  /** Layers patched where they are although the markup shows a layer above their parent. */
  inPlace: string[];
}

/**
 * `nodes` with its fragments put back in the parts of `base` they come from.
 * `pageMode`: `base` is the page's top layers, else one element, the target.
 * With `prune` a missing parent of a target that is there is a deletion, so
 * only a markup without the target itself is filled.
 */
export function fillFragments(
  nodes: MNode[],
  base: readonly MNode[],
  opts: { pageMode: boolean; prune: boolean },
): Fragments {
  const same: Fragments = { nodes, inPlace: [] };
  const was = layersOf(base).at;
  const { at: now, repeated } = layersOf(nodes, was);
  const root = opts.pageMode ? null : idOf(base.find((n): n is MElement => n.type === 'element'));
  const targetMissing = !opts.pageMode && !!root && !now.has(root);
  if (repeated.size || (opts.prune && !targetMissing)) return same;

  /** The layers above `id` in `base`, nearest first. */
  const above = (id: string) => {
    const out: string[] = [];
    for (let p = was.get(id)?.parent; p; p = was.get(idOf(p)!)?.parent) out.push(idOf(p)!);
    return out;
  };
  // holder ('' = the top) → the branches of `base` missing in it → their fragments
  const missing = new Map<string, Map<string, Set<string>>>();
  const fragments = new Set<MNode>();
  for (const [id, { el, parent }] of now) {
    const path = above(id);
    if (!path.length || now.has(path[0]!)) continue;
    const i = path.findIndex((p) => now.has(p));
    const holder = i < 0 ? undefined : path[i];
    if (parent ? idOf(parent) !== holder : holder !== undefined) continue;
    const branch = path[(i < 0 ? path.length : i) - 1]!;
    const branches = missing.get(holder ?? '') ?? new Map<string, Set<string>>();
    missing.set(holder ?? '', branches);
    branches.set(branch, (branches.get(branch) ?? new Set()).add(id));
    fragments.add(el);
  }
  if (!missing.size) return same;

  /** A branch of `base` with its fragments as the markup has them, without the layers it has elsewhere. */
  const filled = (el: MElement, ids: ReadonlySet<string>): MElement => {
    const copy = cloneNode({ ...el, children: [] } as MElement);
    copy.children = el.children.flatMap((c): MNode[] => {
      const id = c.type === 'element' ? idOf(c) : undefined;
      if (c.type === 'text' || !id) return [cloneNode(c)];
      if (ids.has(id)) return [now.get(id)!.el];
      return now.has(id) ? [] : [filled(c, ids)];
    });
    return copy;
  };
  const inPlace: string[] = [];
  let top = nodes;
  for (const [holder, branches] of missing) {
    const from = holder ? elementChildren(was.get(holder)!.el) : base;
    const order = from.flatMap((n) => (n.type === 'element' ? [idOf(n)] : []));
    const written = holder ? now.get(holder)!.el.children : nodes;
    const list = written.filter((n) => !fragments.has(n));
    // only fragments of the page: its other layers are not "missing" either
    const wholePage = !holder && opts.pageMode && !list.some((n) => n.type === 'element');
    for (const id of order) {
      if (!id || (!branches.has(id) && !(wholePage && !now.has(id)))) continue;
      const el = filled(was.get(id)!.el, branches.get(id) ?? new Set());
      // beside the sibling it follows in `base`, so putting it back moves nothing
      const i = order.indexOf(id);
      const after = placed(list, order.slice(0, i).reverse());
      const next = placed(list, order.slice(i + 1));
      list.splice(after >= 0 ? after + 1 : Math.max(next, 0), 0, el);
    }
    if (holder) {
      now.get(holder)!.el.children = list;
      for (const ids of branches.values()) inPlace.push(...ids);
    } else top = list;
  }
  return { nodes: top, inPlace };
}
