/**
 * Safety for bulk ops (edit, and components ops that take a selector):
 * - `expect: N` on an op: the write is refused (all of it) unless the op
 *   reached exactly N layers — a selector that matched more, or fewer, than
 *   the agent meant never writes;
 * - an op that removes layers (edit delete / flatten / ungroup, components
 *   swap) reaching more than {@link CONFIRM_OVER} of them needs
 *   `confirm: true` on the op. A dry run says what it would need instead.
 */
import { layersUnder } from '../../runtime.ts';

/** Layers an op may remove without `confirm: true`. */
export const CONFIRM_OVER = 50;

/** Ops that remove layers, and what they remove of their targets. */
const REMOVES: Record<string, 'subtree' | 'self'> = {
  delete: 'subtree',
  flatten: 'subtree',
  ungroup: 'self',
  swap: 'subtree',
};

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

/**
 * The problems of op #`index` that reached `targets`: an `expect` it does
 * not meet; a removal of more than {@link CONFIRM_OVER} layers without
 * `confirm` (a warning in a dry run). `objects`: the page before the call.
 */
export function guardOp(
  index: number,
  op: GuardOp,
  targets: readonly string[],
  objects: Record<string, { shapes?: readonly string[] } | undefined>,
  dryRun: boolean | undefined,
): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const by = op.selector !== undefined ? 'its selector matched' : 'it reached';
  if (op.expect !== undefined && targets.length !== op.expect)
    errors.push(
      `op #${index} ${op.op}: expect ${String(op.expect)} layer(s), but ${by} ${targets.length}${targets.length ? ` (${targets.slice(0, 5).join(', ')}${targets.length > 5 ? ', …' : ''})` : ''}: narrow the ${op.selector !== undefined ? 'selector' : 'ids'} (find lists the matches) or fix expect`,
    );
  const removes = REMOVES[op.op];
  if (removes && op.confirm !== true) {
    const n = removes === 'subtree' ? layersUnder(objects, targets).length : targets.length;
    if (n > CONFIRM_OVER) {
      const what = `op #${index} ${op.op} removes ${n} layers (over ${CONFIRM_OVER})`;
      if (dryRun) warnings.push(`${what}: the real write needs confirm:true on the op`);
      else
        errors.push(
          `${what}: refused without confirm:true on the op. Check what it reaches first (dryRun:true, or find with the same selector), then resend with confirm:true`,
        );
    }
  }
  return { errors, warnings };
}
