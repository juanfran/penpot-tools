/** A design review of two decoded file versions. All identity and attribute
 * comparisons come from the replica change log. Nothing here updates a replica. */
import {
  parsePathContent,
  samePathContent,
  transformPathContent,
  translate,
  type PathContentInput,
} from '@penpot-tools/penpot-geom';
import { childIds, closeValue, ROOT_ID, type Objects, type ShapeRecord } from './apply/util.ts';
import { diffReplicas, sameAttr, type EntityTouch } from './changelog.ts';
import { findContentRef, hasLayout } from './components/model.ts';
import { foldSubtrees, layerPath, objectsOf } from './diff.ts';
import { fillColors, runFonts, shapeText, strokeColors } from './find/find.ts';
import { lookupEntity, rootAttr, tokenIndex } from './preconditions.ts';
import type { DiffEntry, ReplicaFile, Uuid } from './types.ts';

type Rec = Record<string, unknown>;
type Layer = DiffEntry & { pageId: Uuid; attrs: string[]; copies: number; inside?: number };
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const quote = (s: unknown) => JSON.stringify(clip(String(s), 120)).replaceAll('```', "'''");
const value = (v: unknown) =>
  v == null ? 'none' : typeof v === 'string' ? quote(v) : clip(JSON.stringify(v), 120);
function delta(k: string, a: unknown, b: unknown) {
  // A change near the end of a paragraph must survive clipping.
  if (typeof a === 'string' && typeof b === 'string' && a.length > 120 && b.length > 120) {
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    if (i > 60) return `${k} ${quote('…' + a.slice(i - 40))} → ${quote('…' + b.slice(i - 40))}`;
  }
  return `${k} ${value(a)} → ${value(b)}`;
}
const shown = new Set([
  'name',
  'width',
  'height',
  'x',
  'y',
  'fontFamily',
  'fontSize',
  'color',
  'value',
]);
const derived = new Set([
  'selrect',
  'points',
  'positionData',
  'transformInverse',
  'proportion',
  'frameId',
  'parentId',
  'touched',
  'remoteSynced',
  'modifiedAt',
]);

// Only a change in relative order matters. Adding, removing or reparenting a
// child is already reported on that child.
function reordered(a: ShapeRecord, b: ShapeRecord): boolean {
  const x = new Set(childIds(a));
  const y = new Set(childIds(b));
  const common = [...x].filter((id) => y.has(id));
  return [...y].filter((id) => x.has(id)).some((id, i) => common[i] !== id);
}

function shift(a: ShapeRecord, b: ShapeRecord, axis: 'x' | 'y') {
  return (b[axis] ?? b.selrect?.[axis] ?? 0) - (a[axis] ?? a.selrect?.[axis] ?? 0);
}

/**
 * The layout, not a person, gives the value: the place of an item in a flex or
 * grid board, the side that fills it or fits its content.
 */
function fromLayout(k: string, s: ShapeRecord, objects: Objects): boolean {
  if (k === 'x' || k === 'y')
    return !!hasLayout(objects[s.parentId]) && s['layoutItemAbsolute'] !== true;
  if (k !== 'width' && k !== 'height') return false;
  const sizing = String(s[k === 'width' ? 'layoutItemHSizing' : 'layoutItemVSizing']);
  if (sizing === 'fill' ? hasLayout(objects[s.parentId]) : sizing === 'auto') return true;
  return (
    s.type === 'text' &&
    (s['growType'] === 'auto-width' || (k === 'height' && s['growType'] === 'auto-height'))
  );
}

/** `s` with x and y as Penpot shows them: from its board, not the page. */
function placed(s: ShapeRecord, objects: Objects): ShapeRecord {
  const board = s.frameId === ROOT_ID ? undefined : objects[s.frameId as Uuid];
  if (!board) return s;
  const round = (n: number) => Math.round(n * 100) / 100;
  const at = (axis: 'x' | 'y') =>
    round(
      Number(s[axis] ?? s.selrect?.[axis] ?? 0) - Number(board[axis] ?? board.selrect?.[axis] ?? 0),
    );
  return { ...s, x: at('x'), y: at('y') };
}

function visibleAttrs(
  attrs: Set<string>,
  before: Objects,
  after: Objects,
  a: ShapeRecord,
  b: ShapeRecord,
) {
  const pa = before[a.parentId];
  const pb = after[b.parentId];
  return [...attrs].filter((k) => {
    if (derived.has(k) || rootAttr(k) !== k) return false;
    if (k === 'shapes') return reordered(a, b);
    if ((k === 'x' || k === 'y') && a.parentId === b.parentId && pa && pb)
      return !closeValue(shift(a, b, k), shift(pa, pb, k), 1e-5);
    // Paths store points in page space, so even their content moves with the board.
    if (k === 'content' && (a.type === 'path' || a.type === 'bool') && a.type === b.type) {
      const moved = transformPathContent(
        parsePathContent(a[k] as PathContentInput),
        translate(shift(a, b, 'x'), shift(a, b, 'y')),
      );
      return !samePathContent(moved, b[k] as PathContentInput, 1e-4);
    }
    // Migration 0029 moved an existing background effect to its own field.
    if (k === 'blur' || k === 'backgroundBlur') {
      const wasMoved = (x: ShapeRecord, y: ShapeRecord) =>
        x.blur?.type === 'background-blur' &&
        !x.backgroundBlur &&
        !y.blur &&
        closeValue(x.blur, y.backgroundBlur, 1e-6);
      if (wasMoved(a, b) || wasMoved(b, a)) return false;
    }
    // Penpot migration 0030 removed the redundant stroke-per-side flag.
    if (k === 'strokes') {
      const strokes = (s: ShapeRecord) =>
        (s.strokes ?? []).map(({ ...stroke }) => {
          delete (stroke as Rec)['strokePerSide'];
          return stroke;
        });
      return !closeValue(strokes(a), strokes(b), 1e-6);
    }
    if (['hidden', 'blocked', 'flipX', 'flipY'].includes(k)) return !!a[k] !== !!b[k];
    return !closeValue(a[k], b[k], 1e-6);
  });
}

/** The change of a layer; `reflowed` when only its layout moved or sized it. */
function layerChange(
  t: EntityTouch,
  prev: ReplicaFile,
  next: ReplicaFile,
): Layer | 'reflowed' | undefined {
  const { container: pageId, id } = t;
  const before = objectsOf(prev, pageId);
  const after = objectsOf(next, pageId);
  const a = before[id];
  const b = after[id];
  const s = (b ?? a)!;
  const visible = a && b ? visibleAttrs(t.attrs, before, after, a, b) : [];
  const attrs = visible.filter((k) => !(fromLayout(k, a!, before) && fromLayout(k, b!, after)));
  const kind = !a ? 'created' : !b ? 'deleted' : a.parentId !== b.parentId ? 'moved' : 'modified';
  if (kind === 'modified' && !attrs.length) return visible.length ? 'reflowed' : undefined;
  return {
    kind,
    id,
    pageId,
    parentId: s.parentId,
    name: s.name,
    path: layerPath(b ? after : before, id),
    attrs,
    copies: 0,
  };
}

/** A matching attribute name alone is not enough: keep independent overrides. */
function foldCopies(layers: Layer[], prev: ReplicaFile, next: ReplicaFile): Layer[] {
  const byShape = new Map<ShapeRecord, Layer>();
  const current = new Map([[next.id, next]]);
  const previous = new Map([[prev.id, prev]]);
  const objectsFor = (l: Layer) => objectsOf(l.kind === 'deleted' ? prev : next, l.pageId);
  for (const l of layers) byShape.set(objectsFor(l)[l.id]!, l);
  return layers.filter((l) => {
    if (l.kind === 'moved') return true;
    const objects = objectsFor(l);
    const b = objects[l.id]!;
    if (!b.shapeRef) return true;
    const ref = findContentRef(l.kind === 'deleted' ? previous : current, objects, b)?.shape;
    const main = ref && byShape.get(ref);
    if (!main || !ref || main === l) return true;
    if (l.kind === 'created' || l.kind === 'deleted') {
      // A child synced into an existing copy, not a separately placed instance.
      if (main.kind !== l.kind || b.componentRoot) return true;
      main.copies++;
      return false;
    }
    const a = objectsOf(prev, l.pageId)[l.id]!;
    const old = objectsOf(prev, main.pageId)[main.id];
    if (
      !old ||
      !l.attrs.every(
        (k) =>
          main.attrs.includes(k) &&
          (k === 'x' || k === 'y'
            ? closeValue(shift(a, b, k), shift(old, ref, k), 1e-5)
            : sameAttr(a, old, k) && sameAttr(b, ref, k)),
      )
    )
      return true;
    main.copies++;
    return false;
  });
}

function summarize(v: unknown) {
  if (!Array.isArray(v)) return v;
  const unique = [...new Set(v)];
  return unique.length > 1 ? unique.join(', ') : unique[0];
}

function describeAttr(k: string, a: Rec, b: Rec): string {
  if (k === 'hidden') return delta(k, !!a[k], !!b[k]);
  if (shown.has(k)) return delta(k, a[k], b[k]);
  if (k === 'shapes') return 'child order';
  return /^\w+$/.test(k) ? clip(k, 60) : quote(k);
}

function details(keys: string[], a: ShapeRecord, b: ShapeRecord): string[] {
  const out = new Set<string>();
  for (const k of keys) {
    const values: Array<[string, unknown, unknown]> = [];
    if (k === 'content' && a.type === 'text' && b.type === 'text') {
      const x = runFonts(a);
      const y = runFonts(b);
      values.push(
        ['text', shapeText(a), shapeText(b)],
        ['fontFamily', x.map((f) => f.names[0]), y.map((f) => f.names[0])],
        ['fontSize', x.map((f) => f.size), y.map((f) => f.size)],
        ['fill', fillColors(a), fillColors(b)],
      );
    }
    if (k === 'fills') values.push(['fill', fillColors(a), fillColors(b)]);
    if (k === 'strokes') values.push(['stroke', strokeColors(a), strokeColors(b)]);
    const differences = values
      .map(([label, x, y]) => [label, summarize(x), summarize(y)] as const)
      .filter(([, x, y]) => x !== y);
    if (!differences.length) out.add(describeAttr(k, a, b));
    for (const [label, x, y] of differences) out.add(delta(label, x, y));
  }
  return [...out];
}

function layerLine(l: Layer, prev: ReplicaFile, next: ReplicaFile) {
  const before = objectsOf(prev, l.pageId);
  const after = objectsOf(next, l.pageId);
  const verb = { created: 'added', deleted: 'deleted', moved: 'moved', modified: 'changed' }[
    l.kind
  ];
  const pathLabel = (path: string) => quote(path.length > 120 ? '…' + path.slice(-119) : path);
  const path =
    l.kind === 'moved'
      ? pathLabel(layerPath(before, l.id)) + ' → ' + pathLabel(l.path)
      : pathLabel(l.path);
  const parts = [`${verb} ${l.id} ${path}`];
  if (l.inside) parts.push(`+${l.inside} inside`);
  if (l.attrs.length)
    parts.push(
      details(l.attrs, placed(before[l.id]!, before), placed(after[l.id]!, after)).join(', '),
    );
  if (l.copies) parts.push(`${l.copies} ${l.copies === 1 ? 'copy' : 'copies'} followed`);
  return parts.join(' · ');
}

const libraryKinds = ['component', 'token', 'token-set', 'token-theme', 'color', 'typography'];
function libraryLine(t: EntityTouch, after: Rec | undefined) {
  const before = t.before;
  const was = before && !before['deleted'];
  const now = after && !after['deleted'];
  if (!was && !now) return;
  const keys = [...t.attrs].filter((k) => rootAttr(k) === k && k !== 'objects' && k !== 'tokens');
  if (was && now && !keys.length) return;
  const what = !was ? 'added' : !now ? 'removed' : 'changed';
  const name = (now ? after : before)!['name'];
  const attrs = was && now ? keys.map((k) => describeAttr(k, before, after)) : [];
  return `${what} ${t.kind} ${quote(name)} ${t.id}${attrs.length ? ' · ' + attrs.join(', ') : ''}`;
}

function scope(prev: ReplicaFile, next: ReplicaFile, ref: string) {
  const pages = new Set([...prev.data.pages, ...next.data.pages]);
  if (pages.has(ref as Uuid)) return ref as Uuid;
  const named = [...pages].filter((id) =>
    [prev, next].some((f) => f.data.pagesIndex[id]?.name === ref),
  );
  if (named.length === 1) return named[0]!;
  throw new Error(
    named.length
      ? 'Ambiguous page name. Pass the pageId.'
      : `No page ${quote(ref)} in either version.`,
  );
}

/** Whole-file review or just one page (including a page that no longer exists). */
export function compareVersions(prev: ReplicaFile, next: ReplicaFile, pageId?: string): string {
  const only = pageId === undefined ? undefined : scope(prev, next, pageId);
  const pages: string[] = [];
  const layers: Layer[] = [];
  const library: string[] = [];
  let reflowed = 0;
  const index = tokenIndex(next);
  const pageName = (id: Uuid) =>
    quote((next.data.pagesIndex[id] ?? prev.data.pagesIndex[id])!.name);
  for (const t of diffReplicas(prev, next).values()) {
    if (only && t.container !== only) continue;
    if (t.kind === 'page') {
      const a = prev.data.pagesIndex[t.id];
      const b = next.data.pagesIndex[t.id];
      if (!a || !b) pages.push(`${a ? 'removed' : 'added'} page ${pageName(t.id)} ${t.id}`);
      else if (t.attrs.has('name'))
        pages.push(`renamed page ${quote(a.name)} → ${quote(b.name)} ${t.id}`);
    } else if (t.kind === 'shape' && t.id !== ROOT_ID) {
      const l = layerChange(t, prev, next);
      if (l === 'reflowed') reflowed++;
      else if (l) layers.push(l);
      // Penpot's own theme for the sets switched on by hand
    } else if (!only && libraryKinds.includes(t.kind) && t.id !== ROOT_ID) {
      const line = libraryLine(t, lookupEntity(next, t.kind, t.container, t.id, index));
      if (line) library.push(line);
    }
  }
  if (!pages.length && !layers.length && !library.length && !reflowed) return 'No differences.';
  const counts = { created: 0, deleted: 0, moved: 0, modified: 0 };
  for (const l of layers) counts[l.kind]++;
  // The change log visits existing shapes before additions on every page.
  // Regroup them before rendering, so each page has just one heading.
  const groups = new Map<Uuid, Layer[]>();
  for (const layer of foldCopies(foldSubtrees(layers), prev, next)) {
    const group = groups.get(layer.pageId);
    if (group) group.push(layer);
    else groups.set(layer.pageId, [layer]);
  }
  const totals = [
    `${pages.length} page change${pages.length === 1 ? '' : 's'}`,
    `Layers: ${counts.created} added, ${counts.deleted} deleted, ${counts.moved} moved, ${counts.modified} changed`,
  ];
  if (reflowed) totals.push(`${reflowed} more only moved or resized by their layout (not listed)`);
  if (!only) totals.push(`${library.length} library change${library.length === 1 ? '' : 's'}`);
  const result = [totals.join(' · ')];
  let left = 16_000;
  let omitted = 0;
  function append(line: string, reserve = 0) {
    if (line.length + 1 + reserve > left) {
      omitted++;
      return false;
    }
    left -= line.length + 1;
    result.push(line);
    return true;
  }
  for (const page of pages) append(page);
  // Leave room for later page ids and avoid formatting thousands of hidden layers.
  let remainingPages = groups.size;
  for (const [id, group] of groups) {
    remainingPages--;
    if (!append(`Page ${pageName(id)} ${id}`)) {
      omitted += group.length;
      continue;
    }
    const reserve = Math.min(left / 2, remainingPages * 180 + (library.length ? 1200 : 0));
    for (const [i, layer] of group.entries()) {
      if (!append('  ' + layerLine(layer, prev, next), reserve)) {
        omitted += group.length - i - 1;
        break;
      }
    }
  }
  if (library.length) {
    if (append('Library')) {
      for (const line of library) append(line);
    } else omitted += library.length;
  }
  if (omitted)
    result.push(
      `… ${omitted} more lines omitted.${only ? '' : ' Pass pageId to compare one page.'}`,
    );
  return result.join('\n');
}
