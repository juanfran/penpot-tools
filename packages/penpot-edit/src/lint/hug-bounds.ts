/**
 * Min / max sizes a write stores that Penpot does not apply: up to Penpot
 * 2.20, a board sized by its content (`layoutItemHSizing` / `VSizing`
 * `auto`, "fit content") ignores its `layoutItemMin*` / `Max*` on that axis
 * (both layouts; the fields are not even shown for fit content), and so does
 * the engine on their files: such a bound is stored and has no effect, warned
 * with the fixed size that gives what was asked. Penpot 2.21 (commit 033a5859
 * "Apply min and max sizes to boards that fit their content") clamps them, and
 * the engine on its files too: nothing to warn.
 *
 * Only the layers the write creates or whose bounds / sizing it sets, and
 * only a bound that would change the size now (a min above it, a max below
 * it): one already met changes nothing in any version.
 */
import type { Change } from '@penpot-tools/penpot-model';
import { toCamel } from '@penpot-tools/penpot-model';
import { round2 } from '../apply/util.ts';
import { isPenpot221File } from '../client/save-command.ts';
import type { ReplicaFile, Uuid } from '../types.ts';

const BOUND_ATTRS = new Set([
  'layoutItemMinW',
  'layoutItemMaxW',
  'layoutItemMinH',
  'layoutItemMaxH',
  'layoutItemHSizing',
  'layoutItemVSizing',
]);

type Rec = Record<string, unknown>;

/** Warning lines for min / max sizes the write left on an axis that fits its content. */
export function ignoredBoundWarnings(post: ReplicaFile, changes: readonly Change[]): string[] {
  if (isPenpot221File(post)) return [];
  const asked = new Map<Uuid, Set<Uuid>>(); // page → layers
  for (const c of changes as unknown as Rec[]) {
    const pageId = c['pageId'];
    const id = c['id'];
    if (typeof pageId !== 'string' || typeof id !== 'string') continue;
    const sets =
      c['type'] === 'add-obj' ||
      (c['type'] === 'mod-obj' &&
        ((c['operations'] as Rec[] | undefined) ?? []).some(
          (op) => op['type'] === 'set' && BOUND_ATTRS.has(toCamel(String(op['attr']))),
        ));
    if (!sets) continue;
    const ids = asked.get(pageId as Uuid) ?? new Set<Uuid>();
    ids.add(id as Uuid);
    asked.set(pageId as Uuid, ids);
  }
  const out: string[] = [];
  for (const [pageId, ids] of asked) {
    const objects = post.data.pagesIndex[pageId]?.objects as unknown as
      | Record<string, Rec>
      | undefined;
    if (!objects) continue;
    for (const id of ids) {
      const s = objects[id];
      if (!s || s['type'] !== 'frame' || !s['layout']) continue;
      for (const axis of ['w', 'h'] as const) {
        const sizing = s[axis === 'w' ? 'layoutItemHSizing' : 'layoutItemVSizing'];
        if (sizing !== 'auto') continue;
        const size = Number(s[axis === 'w' ? 'width' : 'height']);
        const min = Number(s[axis === 'w' ? 'layoutItemMinW' : 'layoutItemMinH']);
        const max = Number(s[axis === 'w' ? 'layoutItemMaxW' : 'layoutItemMaxH']);
        const dim = axis === 'w' ? 'width' : 'height';
        let bound: string | undefined;
        let want = size;
        if (Number.isFinite(min) && min > size + 0.5) {
          bound = `min-${dim} ${round2(min)}`;
          want = min;
        } else if (Number.isFinite(max) && max > 0 && max < size - 0.5) {
          bound = `max-${dim} ${round2(max)}`;
          want = max;
        }
        if (!bound || !Number.isFinite(size)) continue;
        out.push(
          `"${String(s['name'])}" ${id} fits its content (${round2(size)} ${dim === 'width' ? 'wide' : 'high'}): its ${bound} is stored but not applied, since Penpot up to 2.20 ignores min / max sizes on an axis sized by its content (2.21 applies them). For that ${dim}, fix it: edit {op:"resize", ids:"${id}", ${dim}:${round2(want)}} (markup: ${dim}:${round2(want)}px)`,
        );
      }
    }
  }
  return out;
}
