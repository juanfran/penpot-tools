/** Human-sized summary of what a list of shape changes does (`WritePlan.diff`). */
import type { Change } from '@penpot-tools/penpot-model';
import { getParentIds, ROOT_ID, type Objects } from './apply/util.ts';
import type { DiffEntry, ReplicaFile, Uuid } from './types.ts';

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

export function diffOf(
  pre: ReplicaFile,
  post: ReplicaFile,
  changes: readonly Change[],
): DiffEntry[] {
  // One slot per id for its life (created / deleted), one for attribute
  // changes and one for moves: a shape modified and moved by the same plan
  // reports both. Created or deleted shapes report only that.
  const out = new Map<string, DiffEntry>();
  const life = (id: Uuid) => out.get(`${id}|life`);
  const put = (e: DiffEntry) => {
    const lived = life(e.id);
    if (e.kind === 'created' || e.kind === 'deleted') {
      out.delete(`${e.id}|modified`);
      out.delete(`${e.id}|moved`);
      if (!lived || e.kind === 'deleted') out.set(`${e.id}|life`, lived ? { ...lived, ...e } : e);
      return;
    }
    if (lived) return;
    const key = `${e.id}|${e.kind}`;
    const prev = out.get(key);
    if (!prev) return void out.set(key, e);
    if (e.attrs) prev.attrs = [...new Set([...(prev.attrs ?? []), ...e.attrs])];
  };
  for (const c of changes) {
    const pageId = (c as { pageId?: Uuid }).pageId;
    const after = objectsOf(post, pageId);
    const before = objectsOf(pre, pageId);
    const entry = (kind: DiffEntry['kind'], id: Uuid, attrs?: string[]): DiffEntry => {
      const objs = after[id] ? after : before;
      return {
        kind,
        id,
        name: String(objs[id]?.name ?? id),
        path: layerPath(objs, id),
        ...(attrs ? { attrs } : {}),
      };
    };
    switch (c.type) {
      case 'add-obj':
        put(entry('created', c.id));
        break;
      case 'del-obj':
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
      default:
        break;
    }
  }
  // Deleted and re-added with the same id (a swap keeps the copy's id): it
  // was replaced, not deleted; and an id that existed before is not "created".
  for (const [key, e] of out) {
    if (!key.endsWith('|life')) continue;
    const pageOf = (f: ReplicaFile) =>
      f.data.pages.find((p) => f.data.pagesIndex[p]?.objects?.[e.id]) as Uuid | undefined;
    const pre0 = pageOf(pre);
    const post0 = pageOf(post);
    if (!pre0 || !post0) continue;
    const a = objectsOf(pre, pre0)[e.id]!;
    const b = objectsOf(post, post0)[e.id]!;
    const attrs = ['replaced'];
    if (a['componentId'] !== b['componentId']) attrs.push('componentId');
    if (a['name'] !== b['name']) attrs.push('name');
    out.set(key, {
      kind: 'modified',
      id: e.id,
      name: String(b['name'] ?? e.id),
      path: layerPath(objectsOf(post, post0), e.id),
      attrs,
    });
  }
  return [...out.values()];
}
