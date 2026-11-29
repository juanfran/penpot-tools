/**
 * Bulk-scope feedback for selector-driven writes: when a selector's matches
 * span more than one top-level board, or sit inside component copies, one
 * line says where (`op #0 scope: 6 layers in 2 top-level boards ("Mobile",
 * "Desktop") · 1 in 1 component copy ("Nav / Forecast")`), so a selector
 * that reached further than meant shows without a screenshot.
 */
import { findShapes, type ReplicaFile, type Selector } from '@penpot-tools/penpot-edit';

const ROOT_ID = '00000000-0000-0000-0000-000000000000';
/** Names listed per kind; scope lines per call. */
const MAX_NAMES = 3;
const MAX_LINES = 5;

type Objects = Record<string, Record<string, unknown> | undefined>;

export interface SelectorMatch {
  /** Op index in the call. */
  index: number;
  pageId: string;
  /** Layers the selector matched. */
  ids: readonly string[];
  /** The file as the op saw it (default: the one given to {@link scopeLines}). */
  file?: ReplicaFile;
}

const isCopyHead = (s: Record<string, unknown>) => !!s['componentId'] && !!s['shapeRef'];

/** `"Mobile", "Card" ×2, +3 more`: names in order, repeats counted. */
function names(list: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const n of list) counts.set(n, (counts.get(n) ?? 0) + 1);
  const all = [...counts].map(([n, k]) => `"${n}"${k > 1 ? ` ×${k}` : ''}`);
  const shown = all.slice(0, MAX_NAMES);
  if (all.length > MAX_NAMES) shown.push(`+${all.length - MAX_NAMES} more`);
  return shown.join(', ');
}

/** The scope line of one op's matches, or undefined when they stay in one board, outside copies. */
export function scopeLine(file: ReplicaFile, m: SelectorMatch): string | undefined {
  const objects = (file.data.pagesIndex[m.pageId as never]?.objects ?? {}) as unknown as Objects;
  const boards = new Map<string, string>();
  const copies = new Map<string, string>();
  let inCopies = 0;
  let found = 0;
  for (const id of m.ids) {
    if (!objects[id]) continue;
    found++;
    let top = id;
    let copy: string | undefined;
    for (let at: string | undefined = id, guard = 0; at && guard < 500; guard++) {
      const cur: Record<string, unknown> | undefined = objects[at];
      if (!cur) break;
      top = at;
      if (isCopyHead(cur)) copy = at; // the outermost copy wins
      const pid = cur['parentId'] as string | undefined;
      at = pid && pid !== ROOT_ID && pid !== at ? pid : undefined;
    }
    if (!boards.has(top)) boards.set(top, String(objects[top]?.['name'] ?? top));
    if (copy) {
      inCopies++;
      if (!copies.has(copy)) copies.set(copy, String(objects[copy]?.['name'] ?? copy));
    }
  }
  if (boards.size <= 1 && copies.size === 0) return undefined;
  const where =
    boards.size === 1
      ? `in board ${names([...boards.values()])}`
      : `in ${boards.size} top-level boards (${names([...boards.values()])})`;
  const inCopy = copies.size
    ? ` · ${inCopies} in ${copies.size} component cop${copies.size === 1 ? 'y' : 'ies'} (${names([...copies.values()])})`
    : '';
  return `op #${m.index} scope: ${found} layer${found === 1 ? '' : 's'} ${where}${inCopy}`;
}

/** {@link scopeLine} of every op, capped at a few lines. */
export function scopeLines(file: ReplicaFile, matches: readonly SelectorMatch[]): string[] {
  const lines = matches.map((m) => scopeLine(m.file ?? file, m)).filter((l): l is string => !!l);
  if (lines.length <= MAX_LINES) return lines;
  const rest = lines.length - MAX_LINES;
  return [
    ...lines.slice(0, MAX_LINES),
    `scope: ${rest} more op${rest === 1 ? '' : 's'} matched across boards / component copies`,
  ];
}

/** What `selector` matches on `pageId` of `file` (none when it is invalid: the planner says why). */
export function selectorMatches(
  file: ReplicaFile,
  index: number,
  pageId: string,
  selector: unknown,
): SelectorMatch {
  try {
    const r = findShapes(file, { pageId: pageId as never, selector: selector as Selector });
    return { index, pageId, ids: r.matches.map((m) => m.id), file };
  } catch {
    return { index, pageId, ids: [] };
  }
}
