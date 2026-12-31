/**
 * Safety for bulk ops (edit, and components ops that take a selector):
 * - `expect: N` on an op: the write is refused (all of it) unless the op
 *   reached exactly N layers — a selector that matched more, or fewer, than
 *   the agent meant never writes;
 * - a call that leaves more than {@link CONFIRM_OVER} layers of the page
 *   missing (counted on the whole plan, however they go: a delete, a group
 *   then a delete of it, a reparent into a deleted board, flatten, ungroup,
 *   a swap) needs `confirm: true` on one of its ops. A copy's content that a
 *   swap / switch-variant replaces is not counted (the copy stays), nor a drawing
 *   of up to that many layers that `replace` puts a copy in place of. A dry
 *   run says what it would need instead.
 */
import { ROOT_ID, type DiffEntry } from '@penpot-tools/penpot-edit';
import { firstOfElided } from '../result.ts';

/** Layers a call may remove without `confirm: true`. */
export const CONFIRM_OVER = 50;

/** Thrown with every problem: the call is refused, nothing written. */
export class BulkGuardError extends Error {
  override name = 'BulkGuardError';
  constructor(readonly errors: string[]) {
    super(errors.join('\n'));
  }
}

/** The fields this guard reads, left out of what the planners get. */
export function withoutGuardFields<T extends Record<string, unknown>>(op: T): T {
  const { expect: _e, confirm: _c, ...rest } = op;
  return rest as T;
}

interface GuardOp {
  op: string;
  expect?: unknown;
  confirm?: unknown;
  selector?: unknown;
}

/** An `expect` op #`index` does not meet with `targets` (the layers it reached). */
export function expectError(
  index: number,
  op: GuardOp,
  targets: readonly string[],
  /** A replace: the copy layers that only follow their main. */
  followed?: number,
): string | undefined {
  if (op.expect === undefined || targets.length === op.expect) return undefined;
  if (followed !== undefined)
    return `op #${index} ${op.op}: expect ${String(op.expect)} layer(s), but it changes ${targets.length}${targets.length ? ` (${firstOfElided(targets, 5)})` : ''}${followed ? `, and ${followed} more in component copies follow their mains (not counted)` : ''}: fix expect or where it looks`;
  const by = op.selector !== undefined ? 'its selector matched' : 'it reached';
  return `op #${index} ${op.op}: expect ${String(op.expect)} layer(s), but ${by} ${targets.length}${targets.length ? ` (${firstOfElided(targets, 5)})` : ''}: narrow the ${op.selector !== undefined ? 'selector' : 'ids'} (find lists the matches) or fix expect`;
}

type Objects = Record<string, Record<string, unknown> | undefined>;

/**
 * Layers of `pageId` the plan removes (its diff's `deleted` entries, which
 * hold every layer missing afterwards), less a copy's content replaced while
 * the copy stays (swap, switch-variant).
 */
export function removedLayers(diff: readonly DiffEntry[], pre: Objects, pageId: string): string[] {
  const gone = new Set(
    diff
      .filter((d) => d.kind === 'deleted' && (!d.pageId || d.pageId === pageId))
      .map((d) => d.id as string),
  );
  const keptCopy = (id: string): boolean => {
    for (
      let at = pre[id]?.['parentId'] as string | undefined, n = 0;
      at && at !== ROOT_ID && n < 500;
      n++
    ) {
      const s = pre[at];
      if (!s) return false;
      // a copy (not a main) that is still there: its content was replaced
      if (s['componentId'] && !s['mainInstance'] && !gone.has(at)) return true;
      at = s['parentId'] as string | undefined;
    }
    return false;
  };
  return [...gone].filter((id) => pre[id] && !keptCopy(id));
}

/**
 * The call's removal: more than {@link CONFIRM_OVER} layers without
 * `confirm: true` on any op is an error (a warning in a dry run).
 */
export function removalCheck(
  removed: readonly string[],
  ops: readonly GuardOp[],
  dryRun: boolean | undefined,
  /** Where the consent goes (write_markup: the call's own `confirm`). */
  where = 'on the op that removes them',
): { error?: string; warning?: string } {
  if (removed.length <= CONFIRM_OVER || ops.some((o) => o.confirm === true)) return {};
  const removers = ops
    .map((o, i) => ({ o, i }))
    .filter(({ o }) =>
      [
        'delete',
        'flatten',
        'ungroup',
        'swap',
        'replace',
        'switch-variant',
        'detach',
        'reparent',
        'group',
        'update-main',
      ].includes(o.op),
    )
    .map(({ o, i }) => `#${i} ${o.op}`);
  const what = `this call removes ${removed.length} layers (over ${CONFIRM_OVER})${removers.length ? `, by op ${removers.join(', ')}` : ''}`;
  if (dryRun) return { warning: `${what}: the real write needs confirm:true ${where}` };
  return {
    error: `${what}: refused without confirm:true ${where}. Check what it removes first (dryRun:true lists it), then resend with confirm:true`,
  };
}
