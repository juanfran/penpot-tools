/**
 * Splitting a plan when some preconditions fail.
 *
 * Every change is mapped to the entities it targets or depends on (its
 * "refs") and the ones it creates. A change whose refs include a failed
 * entity is dropped; whatever it would have created becomes failed too, so
 * changes that build on it (children added to a dropped board, edits of a
 * dropped shape…) are dropped transitively. `reg-objects` only loses the
 * dropped ids. Deleting a shape also depends on its whole subtree: if any
 * descendant changed since it was read, the delete is dropped rather than
 * taking that change with it; and when a delete is dropped, the deletes of
 * its descendants in the same batch are dropped too (undoing an instantiate
 * whose copy was renamed since keeps the copy whole, not an empty root).
 *
 * The caller then checks the reduced plan structurally (see `simulate`) and
 * refuses everything if it would leave the tree inconsistent.
 */
import type { Change } from '@penpot-tools/penpot-model';
import { getChildrenIds, ROOT_ID, type Objects } from './apply/util.ts';
import type { Precondition, ReplicaFile, Uuid } from './types.ts';

type Rec = Record<string, unknown>;

export function entityKey(p: Pick<Precondition, 'kind' | 'pageId' | 'shapeId'>): string {
  const kind = p.kind ?? 'shape';
  if (kind === 'shape') return `shape|${p.pageId}|${p.shapeId}`;
  if (kind === 'token') return `token|${p.pageId}|${p.shapeId}`;
  if (kind === 'guide') return `guide|${p.shapeId}|${p.pageId}`;
  return `${kind}|${p.shapeId}`;
}

const shapeKey = (pageId: unknown, id: unknown) => `shape|${String(pageId)}|${String(id)}`;

interface Deps {
  refs: string[];
  creates: string[];
}

/** Entities a change depends on / creates, as `entityKey`s. */
export function changeDeps(file: ReplicaFile, change: Change): Deps {
  const c = change as unknown as Rec;
  const page = c['pageId'] ?? `component:${String(c['componentId'])}`;
  const refs: string[] = [];
  const creates: string[] = [];
  const objects = c['pageId']
    ? ((file.data.pagesIndex[c['pageId'] as string]?.objects ?? {}) as Objects)
    : ({} as Objects);
  switch (change.type) {
    case 'add-obj':
      refs.push(shapeKey(page, c['id']));
      for (const k of ['parentId', 'frameId']) {
        if (c[k] && c[k] !== ROOT_ID) refs.push(shapeKey(page, c[k]));
      }
      creates.push(shapeKey(page, c['id']));
      break;
    case 'mod-obj':
      refs.push(shapeKey(page, c['id']));
      break;
    case 'del-obj':
      refs.push(shapeKey(page, c['id']));
      for (const d of getChildrenIds(objects, c['id'] as Uuid)) refs.push(shapeKey(page, d));
      break;
    case 'mov-objects':
      refs.push(shapeKey(page, c['parentId']));
      for (const id of c['shapes'] as Uuid[]) {
        refs.push(shapeKey(page, id));
        const pp = objects[id]?.parentId;
        if (pp && pp !== ROOT_ID) refs.push(shapeKey(page, pp));
      }
      break;
    case 'reorder-children':
      refs.push(shapeKey(page, c['parentId']));
      break;
    case 'add-page':
    case 'mod-page':
    case 'del-page':
    case 'mov-page': {
      const id = (c['id'] ?? (c['page'] as Rec | undefined)?.['id']) as string;
      refs.push(`page|${id}`);
      // deleting a page deletes its layers: it depends on each of them
      if (change.type === 'del-page')
        for (const oid of Object.keys(file.data.pagesIndex[id]?.objects ?? {}))
          refs.push(shapeKey(id, oid));
      if (change.type === 'add-page') creates.push(`page|${id}`);
      break;
    }
    case 'add-color':
    case 'mod-color':
    case 'del-color':
      refs.push(`color|${String(c['id'] ?? (c['color'] as Rec)['id'])}`);
      break;
    case 'add-typography':
    case 'mod-typography':
    case 'del-typography':
      refs.push(`typography|${String(c['id'] ?? (c['typography'] as Rec)['id'])}`);
      break;
    case 'add-component':
    case 'mod-component':
    case 'del-component':
    case 'restore-component':
      refs.push(`component|${String(c['id'])}`);
      if (c['mainInstanceId'] && c['mainInstancePage'])
        refs.push(shapeKey(c['mainInstancePage'], c['mainInstanceId']));
      else if (change.type === 'del-component') {
        // deleting a component goes with deleting (or un-maining) its main:
        // never one without the other, so a kept component keeps its main
        const comp = (file.data.components as Rec | undefined)?.[c['id'] as string] as
          | Rec
          | undefined;
        if (comp?.['mainInstanceId'] && comp['mainInstancePage']) {
          const main = shapeKey(comp['mainInstancePage'], comp['mainInstanceId']);
          refs.push(main);
          creates.push(main);
        }
      }
      break;
    case 'set-guide': {
      // the guide itself on any page (an undone move-to-page removes it from
      // one page and adds it back on another: both or neither), and a board
      // guide goes with its board
      refs.push(`guide|${String(c['id'])}`);
      const was = (file.data.pagesIndex[c['pageId'] as string] as unknown as Rec | undefined)?.[
        'guides'
      ] as Record<string, Rec> | undefined;
      for (const b of [
        (c['params'] as Rec | null)?.['frameId'],
        was?.[c['id'] as string]?.['frameId'],
      ])
        if (typeof b === 'string') refs.push(shapeKey(c['pageId'], b));
      break;
    }
    case 'set-flow':
    case 'set-default-grid':
      refs.push(`page|${String(c['pageId'])}`);
      break;
    case 'set-plugin-data': {
      const kind = c['objectType'] as string;
      if (kind === 'shape') refs.push(shapeKey(page, c['objectId']));
      else if (kind !== 'file') refs.push(`${kind}|${String(c['objectId'])}`);
      break;
    }
    case 'set-token':
      refs.push(
        `token|${String(c['setId'])}|${String(c['tokenId'])}`,
        `token-set|${String(c['setId'])}`,
      );
      break;
    case 'set-token-set':
      refs.push(`token-set|${String(c['id'])}`);
      creates.push(`token-set|${String(c['id'])}`);
      break;
    case 'set-token-theme':
      refs.push(`token-theme|${String(c['id'])}`);
      break;
    default:
      break;
  }
  return { refs, creates };
}

export interface PartitionResult {
  kept: Change[];
  dropped: Array<{ index: number; change: Change; reason: string }>;
}

/** Drop the changes that depend on `failedKeys` (transitively). */
export function partitionChanges(
  file: ReplicaFile,
  changes: readonly Change[],
  failedKeys: ReadonlySet<string>,
): PartitionResult {
  const blocked = new Map<string, string>([...failedKeys].map((k) => [k, 'precondition failed']));
  // a guide changed since on one page holds its changes on every page
  for (const k of failedKeys)
    if (k.startsWith('guide|')) blocked.set(`guide|${k.split('|')[1]}`, 'precondition failed');
  const deps = changes.map((c) => changeDeps(file, c));
  // a page the batch deletes is kept whole or deleted whole: when its delete
  // is dropped, so are the batch's other changes on it (no emptied page)
  const delPages = new Set(changes.filter((c) => c.type === 'del-page').map((c) => c.id));
  changes.forEach((c, i) => {
    const pageId = (c as unknown as Rec)['pageId'];
    if (typeof pageId === 'string' && delPages.has(pageId as Uuid))
      deps[i]!.refs.push(`page-delete|${pageId}`);
  });
  // del-obj → the del-objs of the same batch that delete one of its ancestors
  const delAt = new Map<string, number>();
  changes.forEach((c, i) => {
    if (c.type === 'del-obj') delAt.set(shapeKey(c.pageId, c.id), i);
  });
  const deletedAncestors = changes.map((c) => {
    if (c.type !== 'del-obj' || !c.pageId) return [] as number[];
    const objects = (file.data.pagesIndex[c.pageId]?.objects ?? {}) as Objects;
    const out: number[] = [];
    let p = objects[c.id]?.parentId;
    for (let n = 0; p && p !== ROOT_ID && n < 1000; n++) {
      const j = delAt.get(shapeKey(c.pageId, p));
      if (j !== undefined) out.push(j);
      p = objects[p]?.parentId;
    }
    return out;
  });
  // a component the batch deletes while copies outside it still use it
  // (made since, typically): kept, with its main
  for (const c of changes) {
    if (c.type !== 'del-component') continue;
    const removes = c.skipUndelete || (c as unknown as Rec)['skipUndelete?'];
    if (removes && file.isShared) {
      // other files may hold copies this file cannot see
      blocked.set(
        `component|${c.id}`,
        'this file is a shared library: files linking it may use the component, so it is kept with its main (to delete it: edit delete with force: true, a soft delete restorable from the assets panel)',
      );
      continue;
    }
    const used = copiesLeft(file, c.id as Uuid, changes, delAt);
    if (!used.length) continue;
    const names = used
      .slice(0, 3)
      .map((n) => `"${n}"`)
      .join(', ');
    blocked.set(
      `component|${c.id}`,
      `${used.length} cop${used.length === 1 ? 'y' : 'ies'} still use${used.length === 1 ? 's' : ''} it (${names}${used.length > 3 ? ', …' : ''}): kept, with its main`,
    );
  }
  const droppedAt = new Map<number, string>();
  let changed = true;
  while (changed) {
    changed = false;
    changes.forEach((c, i) => {
      if (droppedAt.has(i) || c.type === 'reg-objects') return;
      const kept = deletedAncestors[i]!.find((j) => droppedAt.has(j));
      if (kept !== undefined) {
        const parent = (changes[kept] as unknown as Rec)['id'];
        droppedAt.set(i, `its ancestor ${String(parent)} is not deleted (${droppedAt.get(kept)})`);
        changed = true;
        const own = shapeKey((c as unknown as Rec)['pageId'], (c as unknown as Rec)['id']);
        if (!blocked.has(own)) blocked.set(own, 'its delete was dropped');
        for (const k of deps[i]!.creates)
          if (!blocked.has(k)) blocked.set(k, `the ${c.type} that goes with it is not undone`);
        return;
      }
      const hit = deps[i]!.refs.find((r) => blocked.has(r));
      if (hit === undefined) return;
      const on = describeKey(file, hit);
      droppedAt.set(i, `depends on ${on} (${blocked.get(hit)})`);
      // a dropped delete keeps its layer: what depends on it going (its
      // descendants' deletes, its component's delete) is dropped on the next pass
      if (c.type === 'del-obj') {
        changed = true;
        const k = shapeKey(c.pageId, c.id);
        if (!blocked.has(k)) blocked.set(k, 'its delete was dropped');
      }
      // a kept page stays where it is (no reorder of a page the undo keeps)
      if (c.type === 'del-page') {
        if (!blocked.has(`page|${c.id}`)) blocked.set(`page|${c.id}`, 'its delete was dropped');
        blocked.set(`page-delete|${c.id}`, 'its page is kept');
        changed = true;
      }
      for (const k of deps[i]!.creates) {
        if (!blocked.has(k)) {
          blocked.set(k, `the ${c.type} that goes with it is not undone`);
          changed = true;
        }
      }
    });
  }
  const kept: Change[] = [];
  const dropped: PartitionResult['dropped'] = [];
  changes.forEach((c, i) => {
    const reason = droppedAt.get(i);
    if (reason) {
      dropped.push({ index: i, change: c, reason });
      return;
    }
    if (c.type === 'reg-objects' && blocked.size > 0) {
      const page = c.pageId ?? `component:${String(c.componentId)}`;
      const shapes = c.shapes.filter((id) => !blocked.has(shapeKey(page, id)));
      if (shapes.length === 0) {
        dropped.push({ index: i, change: c, reason: 'all its shapes were dropped' });
        return;
      }
      kept.push({ ...c, shapes });
      return;
    }
    kept.push(c);
  });
  return { kept, dropped };
}

/** How a refusal names what a change depends on: `component "Pill"`, `guide <id>`, `<page> <shape>`. */
function describeKey(file: ReplicaFile, key: string): string {
  const [kind, a, b] = key.split('|');
  if (kind === 'guide') return `guide ${a}`;
  if (kind === 'component') {
    const name = ((file.data.components as Rec | undefined)?.[a!] as Rec | undefined)?.['name'];
    return `component ${typeof name === 'string' ? `"${name}"` : a}`;
  }
  if (kind === 'shape') {
    const name = (file.data.pagesIndex[a!]?.objects as Rec | undefined)?.[b!] as Rec | undefined;
    return `shape ${b}${name?.['name'] ? ` (${String(name['name'])})` : ''}`;
  }
  return key.split('|').slice(1).join(' ');
}

/** Names of the copies of `componentId` in this file that the batch leaves in place. */
function copiesLeft(
  file: ReplicaFile,
  componentId: Uuid,
  changes: readonly Change[],
  delAt: ReadonlyMap<string, number>,
): string[] {
  const gonePages = new Set(changes.filter((c) => c.type === 'del-page').map((c) => c.id));
  const out: string[] = [];
  for (const [pageId, page] of Object.entries(file.data.pagesIndex)) {
    if (gonePages.has(pageId as Uuid)) continue;
    const objects = (page?.objects ?? {}) as unknown as Record<string, Rec>;
    for (const [id, o] of Object.entries(objects)) {
      if (o['componentId'] !== componentId || o['mainInstance'] === true) continue;
      if (o['componentFile'] && o['componentFile'] !== file.id) continue;
      let gone = false;
      for (let p: unknown = id, n = 0; typeof p === 'string' && p !== ROOT_ID && n < 1000; n++) {
        if (delAt.has(shapeKey(pageId, p))) {
          gone = true;
          break;
        }
        p = objects[p]?.['parentId'];
      }
      if (!gone) out.push(String(o['name'] ?? id));
    }
  }
  return out;
}
