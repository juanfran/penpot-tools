/** Human-sized summary of what a list of shape changes does (`WritePlan.diff`). */
import { samePathContent, type PathContentInput } from '@penpot-tools/penpot-geom';
import type { Change } from '@penpot-tools/penpot-model';
import { getParentIds, ROOT_ID, type Objects } from './apply/util.ts';
import { displayNamespace } from './plugin-data.ts';
import type { DiffEntry, DiffNote, ReplicaFile, Uuid } from './types.ts';

function objectsOf(file: ReplicaFile, pageId: Uuid | undefined): Objects {
  return ((pageId && file.data.pagesIndex[pageId]?.objects) ?? {}) as Objects;
}

/** `Board / Group / Shape` from the page root (root frame excluded). */
export function layerPath(objects: Objects, id: Uuid): string {
  const names = [id, ...getParentIds(objects, id)]
    .filter((x) => x !== ROOT_ID)
    .map((x) => String(objects[x]?.name ?? x))
    .reverse();
  return names.join(' / ');
}

/**
 * Append planner notes to the diff entries of their layers (a `modified`
 * entry first, else any entry of that layer); a note whose layer has no
 * entry is dropped. Returns a new list.
 */
export function withDiffNotes(
  diff: readonly DiffEntry[],
  notes: readonly DiffNote[] | undefined,
): DiffEntry[] {
  if (!notes?.length) return [...diff];
  const out = diff.map((d) => ({ ...d, ...(d.attrs ? { attrs: [...d.attrs] } : {}) }));
  for (const n of notes) {
    const same = (d: DiffEntry) =>
      d.id === n.id && (!n.pageId || !d.pageId || d.pageId === n.pageId);
    const e = out.find((d) => same(d) && d.kind === 'modified') ?? out.find(same);
    if (!e) continue;
    e.attrs = [...(e.attrs ?? []).filter((a) => a !== n.note), n.note];
  }
  return out;
}

export function diffOf(
  pre: ReplicaFile,
  post: ReplicaFile,
  changes: readonly Change[],
): DiffEntry[] {
  // One slot per layer (page + id: a duplicated page keeps the ids) for its
  // life (created / deleted), one for attribute changes and one for moves: a
  // shape modified and moved by the same plan reports both. Created or
  // deleted shapes report only that.
  const out = new Map<string, DiffEntry>();
  const slot = (e: DiffEntry) => `${e.pageId ?? ''}|${e.id}`;
  // a flow that goes with its deleted board is still worth a line: its label
  // stays on the board's `deleted` entry
  const flowLabels = (attrs: readonly string[] | undefined) =>
    (attrs ?? []).filter((a) => a.startsWith('flow "'));
  const put = (e: DiffEntry) => {
    const lived = out.get(`${slot(e)}|life`);
    if (e.kind === 'created' || e.kind === 'deleted') {
      const flows = e.kind === 'deleted' ? flowLabels(out.get(`${slot(e)}|modified`)?.attrs) : [];
      out.delete(`${slot(e)}|modified`);
      out.delete(`${slot(e)}|moved`);
      if (!lived || e.kind === 'deleted') {
        const next = lived ? { ...lived, ...e } : { ...e };
        if (flows.length) next.attrs = [...new Set([...(next.attrs ?? []), ...flows])];
        out.set(`${slot(e)}|life`, next);
      }
      return;
    }
    if (lived) {
      const flows = flowLabels(e.attrs);
      if (lived.kind === 'deleted' && flows.length)
        lived.attrs = [...new Set([...(lived.attrs ?? []), ...flows])];
      return;
    }
    const key = `${slot(e)}|${e.kind}`;
    const prev = out.get(key);
    if (!prev) return void out.set(key, e);
    if (e.attrs) prev.attrs = [...new Set([...(prev.attrs ?? []), ...e.attrs])];
  };
  const createdHere = new Set<string>();
  for (const c of changes) {
    const pageId = (c as { pageId?: Uuid }).pageId;
    const after = objectsOf(post, pageId);
    const before = objectsOf(pre, pageId);
    const entry = (kind: DiffEntry['kind'], id: Uuid, attrs?: string[]): DiffEntry => {
      const objs = after[id] ? after : before;
      const parentId = objs[id]?.parentId as Uuid | undefined;
      return {
        kind,
        id,
        name: String(objs[id]?.name ?? id),
        path: layerPath(objs, id),
        ...(attrs ? { attrs } : {}),
        ...(pageId ? { pageId } : {}),
        ...(parentId ? { parentId } : {}),
      };
    };
    switch (c.type) {
      case 'add-obj':
        createdHere.add(`${pageId ?? ''}|${c.id}`);
        put(entry('created', c.id));
        break;
      case 'del-obj':
        if (createdHere.has(`${pageId ?? ''}|${c.id}`)) {
          // created and deleted by the same plan (e.g. grouped then ungrouped): nothing to report
          const k = `${pageId ?? ''}|${c.id}`;
          out.delete(`${k}|life`);
          out.delete(`${k}|modified`);
          out.delete(`${k}|moved`);
          break;
        }
        if (before[c.id]) put(entry('deleted', c.id));
        break;
      case 'mod-obj':
        put(
          entry(
            'modified',
            c.id,
            c.operations.flatMap((o) =>
              o.type === 'set' ? [o.attr] : o.type === 'assign' ? Object.keys(o.value) : [],
            ),
          ),
        );
        break;
      case 'mov-objects':
        for (const id of c.shapes) put(entry('moved', id));
        break;
      case 'reorder-children':
        put(entry('modified', c.parentId, ['shapes']));
        break;
      case 'set-flow': {
        // a flow is reported on the board it starts at
        const was = (pre.data.pagesIndex[c.pageId] as unknown as Record<string, any> | undefined)?.[
          'flows'
        ]?.[c.id] as { name?: string; startingFrame?: Uuid } | undefined;
        const board = c.params?.startingFrame ?? was?.startingFrame;
        if (!board || (!after[board] && !before[board])) break;
        const label = !c.params
          ? `flow "${was?.name ?? ''}" removed`
          : !was
            ? `flow "${c.params.name}" starts here`
            : was.name !== c.params.name
              ? `flow "${was.name}" renamed "${c.params.name}"`
              : `flow "${c.params.name}"`;
        put(entry('modified', board, [label]));
        break;
      }
      case 'set-plugin-data': {
        const cc = c as unknown as { objectType: string; objectId: Uuid };
        if (cc.objectType === 'shape' && (after[cc.objectId] || before[cc.objectId]))
          put(entry('modified', cc.objectId, ['pluginData']));
        break;
      }
      case 'set-guide': {
        const was = (pre.data.pagesIndex[c.pageId] as unknown as Record<string, any> | undefined)?.[
          'guides'
        ]?.[c.id] as { frameId?: Uuid } | undefined;
        const board = c.params?.frameId ?? was?.frameId;
        if (board && (after[board] || before[board]))
          put(entry('modified', board, [c.params ? 'guide' : 'guide removed']));
        break;
      }
      default:
        break;
    }
  }
  // Every layer the plan leaves missing is deleted, whatever removed it: the
  // content of a deleted parent (Penpot's del-obj takes the subtree), layers
  // moved into a parent a later change deletes (reported "moved" above).
  const pagesTouched = new Set(
    changes.map((c) => (c as { pageId?: Uuid }).pageId).filter((p): p is Uuid => !!p),
  );
  for (const pageId of pagesTouched) {
    const before = objectsOf(pre, pageId);
    const after = objectsOf(post, pageId);
    if (!post.data.pagesIndex[pageId]) continue; // a deleted page: its own entry
    for (const id of Object.keys(before) as Uuid[]) {
      if (id === ROOT_ID || after[id]) continue;
      const parentId = before[id]?.parentId as Uuid | undefined;
      put({
        kind: 'deleted',
        id,
        name: String(before[id]?.name ?? id),
        path: layerPath(before, id),
        pageId,
        ...(parentId ? { parentId } : {}),
      });
    }
    // created by the plan and gone again (a duplicate then a delete of it,
    // a layer inside a created board deleted later): nothing is left
    for (const [key, e] of out) {
      if (e.kind !== 'created' || (e.pageId ?? '') !== pageId || after[e.id]) continue;
      out.delete(key);
      out.delete(`${slot(e)}|modified`);
      out.delete(`${slot(e)}|moved`);
    }
  }
  // Deleted and re-added on the same page with the same id (a swap keeps the
  // copy's id): it was replaced, not deleted; and a layer that existed before
  // on that page is not "created".
  for (const [key, e] of out) {
    if (!key.endsWith('|life') || !e.pageId) continue;
    const a = objectsOf(pre, e.pageId)[e.id];
    const b = objectsOf(post, e.pageId)[e.id];
    if (!a || !b) continue;
    const attrs = ['replaced'];
    if (a['componentId'] !== b['componentId']) attrs.push('componentId');
    if (a['name'] !== b['name']) attrs.push('name');
    out.set(key, {
      kind: 'modified',
      id: e.id,
      name: String(b['name'] ?? e.id),
      path: layerPath(objectsOf(post, e.pageId), e.id),
      attrs,
      pageId: e.pageId,
    });
  }
  // Report what the plan changes, not what it touches: attributes that end
  // where they started and moves that land where the layer was are dropped.
  const result: DiffEntry[] = [];
  for (const e of out.values()) {
    if (e.kind === 'modified' || e.kind === 'moved') {
      const page = e.pageId ?? pageOf(pre, e.id) ?? pageOf(post, e.id);
      const a = page ? objectsOf(pre, page)[e.id] : undefined;
      const b = page ? objectsOf(post, page)[e.id] : undefined;
      if (a && b) {
        if (e.kind === 'moved') {
          const sameParent = a['parentId'] === b['parentId'];
          const pa = objectsOf(pre, page)[a['parentId'] as Uuid]?.['shapes'] as Uuid[] | undefined;
          const pb = objectsOf(post, page)[b['parentId'] as Uuid]?.['shapes'] as Uuid[] | undefined;
          if (sameParent && (pa?.indexOf(e.id) ?? -1) === (pb?.indexOf(e.id) ?? -1)) continue;
        } else if (e.attrs) {
          // labels a planner adds (e.g. "replaced") are not attributes: kept
          const attrs = e.attrs.filter(
            (k) => k === 'shapes' || !(k in a || k in b) || !sameAttr(k, a, b),
          );
          if (!attrs.length) continue;
          e.attrs = attrs;
        }
      }
    }
    result.push(e);
  }
  return result;
}

function pageOf(file: ReplicaFile, id: Uuid): Uuid | undefined {
  for (const p of file.data.pages) if (objectsOf(file, p)[id]) return p;
  return undefined;
}

/**
 * Same final value of `attr`; a path's `content` compares as a path (Penpot
 * stores `M640.0,…`, a rewrite of the same path spells it `M640,…`).
 */
function sameAttr(attr: string, a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  if (
    attr === 'content' &&
    (a['type'] === 'path' || a['type'] === 'bool') &&
    (typeof a[attr] === 'string' || Array.isArray(a[attr])) &&
    (typeof b[attr] === 'string' || Array.isArray(b[attr]))
  )
    return samePathContent(a[attr] as PathContentInput, b[attr] as PathContentInput);
  return sameFinal(a[attr], b[attr]);
}

/** Same final value (numbers within 1e-6). */
function sameFinal(a: unknown, b: unknown): boolean {
  if ((a === undefined || a === null) && (b === undefined || b === null)) return true;
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-6;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((x, i) => sameFinal(x, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys)
      if (!sameFinal((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
        return false;
    return true;
  }
  return a === b;
}

/** One entry per layer and kind: merges attrs (plan, sync and layout entries of the same layer). */
export function mergeDiff(entries: readonly DiffEntry[]): DiffEntry[] {
  const out = new Map<string, DiffEntry>();
  for (const e of entries) {
    // an entry without a page (sync / layout summaries) joins the layer's entry
    const same = !e.pageId
      ? [...out.entries()].find(([k]) => k.endsWith(`|${e.id}|${e.kind}`))?.[0]
      : undefined;
    const key = same ?? `${e.pageId ?? ''}|${e.id}|${e.kind}`;
    const prev = out.get(key);
    if (!prev) {
      out.set(key, { ...e, ...(e.attrs ? { attrs: [...e.attrs] } : {}) });
      continue;
    }
    if (e.attrs) prev.attrs = [...new Set([...(prev.attrs ?? []), ...e.attrs])];
  }
  return [...out.values()];
}

/**
 * Created / deleted layers inside a created / deleted parent folded under it
 * (`inside`: how many), in order: a duplicated board is one line, not one per
 * layer. Entries with a `parentId` fold by id (two created copies of one
 * component share a path, not their children); others by path. Other
 * entries pass through.
 */
export function foldSubtrees<
  T extends Pick<DiffEntry, 'kind' | 'path'> &
    Partial<Pick<DiffEntry, 'id' | 'pageId' | 'parentId'>>,
>(entries: readonly T[]): Array<T & { inside?: number }> {
  type Out = T & { inside?: number };
  const tops: Out[] = [];
  /** `kind|page|id` of every created / deleted entry → the line it shows under. */
  const lineOf = new Map<string, Out>();
  const key = (kind: string, pageId: string | undefined, id: string) =>
    `${kind}|${pageId ?? ''}|${id}`;
  const kept = new Map<number, Out>();
  const byLen = [...entries]
    .map((d, i) => ({ d, i }))
    .sort((a, b) => a.d.path.length - b.d.path.length);
  for (const { d, i } of byLen) {
    const life = d.kind === 'created' || d.kind === 'deleted';
    const parent = !life
      ? undefined
      : d.parentId && d.id
        ? lineOf.get(key(d.kind, d.pageId, d.parentId))
        : tops.find((t) => t.kind === d.kind && t.path && d.path.startsWith(`${t.path} / `));
    if (parent) {
      parent.inside = (parent.inside ?? 0) + 1;
      if (d.id) lineOf.set(key(d.kind, d.pageId, d.id), parent);
      continue;
    }
    const e: Out = { ...d };
    if (life) {
      tops.push(e);
      if (d.id) lineOf.set(key(d.kind, d.pageId, d.id), e);
    }
    kept.set(i, e);
  }
  return entries.flatMap((_, i) => kept.get(i) ?? []);
}

/** What a write changes outside the layers: a page, the file, a library entry. */
export interface OtherDiffEntry {
  /** `page "Home"`, `file`, `color "Brand"`, `typography "Body"`, `component "Button"`. */
  what: string;
  attrs: string[];
}

/**
 * The changes `diffOf` does not list (it lists layers): free ruler guides
 * (board guides are on their board's entry) and plugin data of a page, the
 * file or a library colour / typography / component. Names come from `pre`.
 */
export function otherDiffOf(pre: ReplicaFile, changes: readonly Change[]): OtherDiffEntry[] {
  const out = new Map<string, OtherDiffEntry>();
  const add = (key: string, what: string, attr: string) => {
    const e = out.get(key) ?? { what, attrs: [] };
    if (!e.attrs.includes(attr)) e.attrs.push(attr);
    out.set(key, e);
  };
  const data = pre.data as unknown as Record<string, any>;
  const pageLabel = (id: string) =>
    `page ${JSON.stringify(String(data['pagesIndex']?.[id]?.name ?? id))}`;
  const LIB: Record<string, string> = {
    color: 'colors',
    typography: 'typographies',
    component: 'components',
  };
  for (const ch of changes) {
    const c = ch as unknown as Record<string, any>;
    if (c['type'] === 'set-guide') {
      const was = data['pagesIndex']?.[c['pageId']]?.['guides']?.[c['id']];
      if (c['params']?.frameId || was?.frameId) continue; // on its board's layer entry
      add(
        `page|${c['pageId']}`,
        pageLabel(c['pageId']),
        !c['params'] ? 'guide removed' : was ? 'guide' : 'guide added',
      );
    } else if (c['type'] === 'set-plugin-data') {
      const ns = `pluginData ${displayNamespace(String(c['namespace']))}`;
      const kind = String(c['objectType']);
      if (kind === 'page') add(`page|${c['objectId']}`, pageLabel(c['objectId']), ns);
      else if (kind === 'file') add('file', 'file', ns);
      else if (LIB[kind]) {
        const name = data[LIB[kind]]?.[c['objectId']]?.name ?? c['objectId'];
        add(`${kind}|${c['objectId']}`, `${kind} ${JSON.stringify(String(name))}`, ns);
      }
    }
  }
  return [...out.values()];
}
