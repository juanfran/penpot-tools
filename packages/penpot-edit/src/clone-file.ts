/**
 * Copies of a decoded file. A write needs several (plan, simulation, layout,
 * the read a patch is compared with), and on a file of thousands of layers
 * copying it whole each time was most of a write's time and memory.
 */
import type { ReplicaFile } from './types.ts';

/**
 * Deep copy of plain data, as `structuredClone` makes it but faster. Anything
 * that is not a plain object or an array goes to `structuredClone`. Unlike
 * it, two references to one object become two copies.
 */
export function cloneFile<T>(value: T): T {
  return copy(value) as T;
}

/**
 * A copy to run `applyChanges` on that shares its layers with `file`:
 * `applyChanges` replaces a layer it changes and leaves the shared one alone.
 * The shared layers are frozen, so code that would write one in place throws
 * instead of changing both files. Everything but the layers is copied.
 */
export function shareFile(file: ReplicaFile): ReplicaFile {
  const { data, ...rest } = file;
  const { pagesIndex, ...library } = data;
  const pages: Record<string, unknown> = {};
  for (const [id, page] of Object.entries(pagesIndex)) {
    const { objects, ...own } = page;
    for (const k in objects) freeze(objects[k as keyof typeof objects]);
    pages[id] = { ...cloneFile(own), objects: { ...objects } };
  }
  return { ...cloneFile(rest), data: { ...cloneFile(library), pagesIndex: pages } } as ReplicaFile;
}

/** `objects[id]` to write on: a layer other files share is replaced by a copy first. */
export function writable<T extends object>(objects: Record<string, T>, id: string): T | undefined {
  const shape = objects[id];
  return shape && Object.isFrozen(shape) ? (objects[id] = { ...shape }) : shape;
}

/**
 * The layers of a {@link shareFile} copy for code that keeps a layer while it
 * emits changes (the planners): a layer still shared is replaced by its own
 * copy when it is read, so a later change shows on the one the caller holds.
 * Read from the plain map, it would stay as it was before the change.
 */
export function liveObjects<T extends object>(objects: Record<string, T>): Record<string, T> {
  return new Proxy(objects, LIVE) as Record<string, T>;
}

const LIVE: ProxyHandler<Record<string, object>> = {
  get: (objects, id) =>
    typeof id === 'string' && Object.hasOwn(objects, id)
      ? writable(objects, id)
      : Reflect.get(objects, id),
};

/** What is frozen already is frozen all the way down: only this function freezes. */
function freeze(v: unknown): void {
  if (v === null || typeof v !== 'object' || Object.isFrozen(v)) return;
  Object.freeze(v);
  if (Array.isArray(v)) for (const x of v) freeze(x);
  else for (const k in v) freeze((v as Record<string, unknown>)[k]);
}

function copy(v: unknown): unknown {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) {
    const list = new Array<unknown>(v.length);
    for (let i = 0; i < v.length; i++) list[i] = copy(v[i]);
    return list;
  }
  const proto: unknown = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return structuredClone(v);
  const out: Record<string, unknown> = {};
  for (const k in v) {
    const x = copy((v as Record<string, unknown>)[k]);
    // a layer or token may be called anything, and this name sets the prototype
    if (k === '__proto__')
      Object.defineProperty(out, k, {
        value: x,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    else out[k] = x;
  }
  return out;
}
