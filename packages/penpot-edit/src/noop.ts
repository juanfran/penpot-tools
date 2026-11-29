/**
 * Ops of a batch that changed nothing, named in one warning so a caller of a
 * 14-op call knows which ones were already satisfied (edit, components,
 * tokens batches).
 */

/** An op of the caller's batch (0-based `index`, as `op #N`) that changed nothing. */
export interface NoopOp {
  index: number;
  /** `override "Day row"`, `set "Alerts" +2`, `update-token color.bg`. */
  label: string;
}

/** Prefix of the per-op no-op warning. */
export const NOOP_PREFIX = 'nothing to change in';

/** The warning of a batch where no op changed anything. */
export const ALL_NOOP = 'nothing to change: every op was already satisfied';

/** Per-op no-op warnings of a step, superseded by the batch's {@link noopOpsWarning}. */
export const isNoopWarning = (w: string): boolean =>
  /^(op #\d+[^:]*: )?nothing to change\b/.test(w);

/**
 * `nothing to change in 3 of 14 ops: #2, #5 override "Day row"; #9 set "Alerts"`
 * — ops grouped by label (first-seen order), at most `max` indices listed;
 * {@link ALL_NOOP} when every op is one.
 */
export function noopOpsWarning(noops: readonly NoopOp[], total: number, max = 12): string {
  if (!noops.length) return '';
  if (noops.length >= total) return ALL_NOOP;
  const groups = new Map<string, number[]>();
  for (const n of noops) {
    const g = groups.get(n.label);
    if (g) g.push(n.index);
    else groups.set(n.label, [n.index]);
  }
  const parts: string[] = [];
  let shown = 0;
  for (const [label, idx] of groups) {
    if (shown >= max) break;
    const take = idx.slice(0, max - shown);
    shown += take.length;
    parts.push(`${take.map((i) => `#${i}`).join(', ')} ${label}`);
  }
  const more = noops.length - shown;
  return `${NOOP_PREFIX} ${noops.length} of ${total} ops: ${parts.join('; ')}${more > 0 ? ` (+${more} more)` : ''}`;
}

/** `"Name"` of the first target, `+N` for the others. */
export function targetsLabel(names: readonly string[]): string {
  if (!names.length) return '';
  return `${names[0]}${names.length > 1 ? ` +${names.length - 1}` : ''}`;
}
