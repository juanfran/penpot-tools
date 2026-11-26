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
  const out = new Map<string, DiffEntry>();
  const put = (e: DiffEntry) => {
    const prev = out.get(e.id);
    if (!prev) return void out.set(e.id, e);
    if (prev.kind === 'created' || e.kind === 'deleted') {
      if (e.kind === 'deleted')
        out.set(e.id, prev.kind === 'created' ? { ...e, kind: 'deleted' } : e);
      return;
    }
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
            c.operations.filter((o) => o.type === 'set').map((o) => (o as { attr: string }).attr),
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
  return [...out.values()];
}
