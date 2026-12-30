/**
 * Layer ids as the agent sees and sends them: the last 8 characters. A full
 * id is ~26 tokens and a page lists hundreds of them; the short one is ~5.
 *
 * - Out ({@link shortenIds}): the id of a layer or component of a file the
 *   call read is cut, unless another one of that file ends the same (then it
 *   stays whole). File, page, media, write… ids are never cut.
 * - In ({@link expandShortIds}): where a call names a layer (`shapeId`,
 *   `ids`, `parent`…, `data-id` in markup), 8 characters that end exactly one
 *   layer or component of the target file are replaced by its id. Read from
 *   the file, not from what was printed: they work after a restart and in
 *   another session. Anything else goes on as given, and the tool says it is
 *   not found. Full ids always work.
 */
import type { ReplicaFile } from '@penpot-tools/penpot-edit';

const LENGTH = 8;
/** An id in a text: not one after `=` or `/` (a link's `board-id=`, a path). */
const UUID_IN_TEXT = /(?<![\w=/-])[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?![\w-])/g;
const SHORT = /^[0-9a-f]{8}$/;
const MARKUP_IDS = /(\bdata-(?:id|component)\s*=\s*)(["'])([0-9a-f]{8})\2/g;

/** The arguments and op fields that name layers (or components). */
const ID_KEYS = new Set([
  'above',
  'below',
  'board',
  'childOf',
  'component',
  'destination',
  'id',
  'ids',
  'layer',
  'parent',
  'relativeTo',
  'scopeId',
  'shapeId',
  'shapeIds',
  'target',
  'within',
]);

/** Short id → full id; null: two of the file end so. */
type Index = Map<string, string | null>;
const indexes = new WeakMap<ReplicaFile, { revn: number; index: Index }>();

/** Every layer and component of the file by its short id (kept until its revn moves). */
function indexOf(file: ReplicaFile): Index {
  const known = indexes.get(file);
  if (known?.revn === file.revn) return known.index;
  const index: Index = new Map();
  const add = (id: string) => {
    // the page root (all zeros)
    if (id.startsWith('00000000-0000-0000-0000-')) return;
    const short = id.slice(-LENGTH);
    const other = index.get(short);
    index.set(short, other === undefined || other === id ? id : null);
  };
  for (const page of Object.values(file.data.pagesIndex)) for (const id in page.objects) add(id);
  for (const id in file.data.components ?? {}) add(id);
  indexes.set(file, { revn: file.revn, index });
  return index;
}

/** `text` with the ids of the layers and components of `files` cut (see the module comment). */
export function shortenIds(text: string, files: readonly ReplicaFile[]): string {
  if (!files.length) return text;
  const all = files.map(indexOf);
  return text.replace(UUID_IN_TEXT, (id) => {
    const short = id.slice(-LENGTH);
    return all.some((index) => index.get(short) === id) ? short : id;
  });
}

/** Whether `args` names something by a short id (nothing to look up otherwise). */
export function hasShortIds(args: unknown): boolean {
  let found = false;
  visit(args, (short) => {
    found = true;
    return short;
  });
  return found;
}

/** The short ids of `args` that `file` knows, replaced in place by the full ones. */
export function expandShortIds(args: unknown, file: ReplicaFile): void {
  const index = indexOf(file);
  visit(args, (short) => index.get(short) ?? short);
}

/** Calls `replace` with every short id in `value`, writing back what it returns. */
function visit(value: unknown, replace: (short: string) => string): void {
  if (!value || typeof value !== 'object') return;
  const holder = value as Record<string, unknown>;
  for (const [key, v] of Object.entries(holder)) {
    if (typeof v === 'string') {
      if (key === 'markup')
        holder[key] = v.replace(MARKUP_IDS, (_, attr: string, q: string, short: string) => {
          return `${attr}${q}${replace(short)}${q}`;
        });
      else if (ID_KEYS.has(key) && SHORT.test(v)) holder[key] = replace(v);
    } else if (Array.isArray(v) && ID_KEYS.has(key)) {
      v.forEach((x, i) => {
        if (typeof x === 'string' && SHORT.test(x)) v[i] = replace(x);
        else visit(x, replace);
      });
    } else visit(v, replace);
  }
}
