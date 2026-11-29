/**
 * Layout sanity after a write: lint's `outside-parent` (flow children that
 * stick out of their layout board, layers cut by a clipping board, fill
 * children Penpot can only give their min size) and `text-overflow`'s clip
 * errors, on the subtrees the write touched or re-laid out, as a few
 * aggregated warning lines. Only what the write introduced or changed is
 * reported (an overflow already there, unchanged, is not repeated).
 */
import type { Change } from '@penpot-tools/penpot-model';
import { ROOT_ID } from '../apply/util.ts';
import { touchedIds } from '../replica.ts';
import type { ReplicaFile, Uuid } from '../types.ts';
import { checkOutsideParent } from './bounds.ts';
import { LintContext } from './context.ts';
import { checkTextOverflow } from './overflow.ts';
import type { LintIssue } from './types.ts';

/** Lines at most (the last one says how many more). */
const MAX_LINES = 4;
const NAMES = 3;

function issuesOn(file: ReplicaFile, pageId: Uuid, touched: ReadonlySet<string>): LintIssue[] {
  const objects = file.data.pagesIndex[pageId]?.objects as unknown as
    | Record<string, Record<string, unknown>>
    | undefined;
  if (!objects) return [];
  const roots = new Set<Uuid>();
  for (const id of touched) {
    const s = objects[id];
    if (!s || id === ROOT_ID) continue;
    const pid = s['parentId'] as string | undefined;
    roots.add((pid && pid !== ROOT_ID && objects[pid] ? pid : id) as Uuid);
  }
  if (!roots.size) return [];
  const ctx = new LintContext(file, pageId, [...roots]);
  checkOutsideParent(ctx);
  checkTextOverflow(ctx, new Map());
  return ctx.issues.filter(
    (i) =>
      (i.check === 'outside-parent' ? i.severity !== 'info' : i.severity === 'error') &&
      (touched.has(i.shapeId) || (!!i.relatedId && touched.has(i.relatedId))),
  );
}

const keyOf = (i: LintIssue) => `${i.check}|${i.shapeId}|${i.relatedId ?? ''}|${i.message}`;
const shortPath = (p: string) => p.split(' / ').slice(-2).join(' / ');
const PX = /\d+(?:\.\d+)?(?=px)/g;
const amount = (m: string) => (m.match(PX) ?? []).reduce((a, n) => a + Number(n), 0);

/**
 * Warning lines for the layout problems `changes` (planned + layout pass)
 * leave in `post` that `pre` did not have. Empty when the layout is sound.
 */
export function layoutFitWarnings(
  pre: ReplicaFile,
  post: ReplicaFile,
  changes: readonly Change[],
): string[] {
  const touched = touchedIds(changes);
  const pages = new Set<Uuid>();
  for (const c of changes as unknown as Array<Record<string, unknown>>)
    if (typeof c['pageId'] === 'string') pages.add(c['pageId'] as Uuid);
  const found: LintIssue[] = [];
  for (const pageId of pages) {
    const before = new Set(issuesOn(pre, pageId, touched).map(keyOf));
    for (const i of issuesOn(post, pageId, touched)) if (!before.has(keyOf(i))) found.push(i);
  }
  if (!found.length) return [];
  // One line per kind of message + fix (amounts aside), its worst amount:
  // `2 layers "A", "B" sticks out of … (up to 64px below) → fix`.
  const groups = new Map<string, LintIssue[]>();
  for (const i of found) {
    const k = `${i.severity}|${i.message.replace(PX, '#')}|${i.fix ?? ''}`;
    groups.set(k, [...(groups.get(k) ?? []), i]);
  }
  const sorted = [...groups.values()].sort(
    (a, b) =>
      Number(b[0]!.severity === 'error') - Number(a[0]!.severity === 'error') ||
      b.length - a.length,
  );
  const lines = sorted.slice(0, MAX_LINES).map((g) => {
    const worst = g.reduce((a, b) => (amount(b.message) > amount(a.message) ? b : a));
    const names = [...new Set(g.map((x) => `"${shortPath(x.path)}"`))];
    const who =
      g.length > 1
        ? `${g.length} layers ${names.slice(0, NAMES).join(', ')}${names.length > NAMES ? ' …' : ''}`
        : names[0]!;
    const message = g.some((x) => x.message !== worst.message)
      ? worst.message.replace('(', '(up to ')
      : worst.message;
    return `layout: ${who} ${message}${worst.fix ? ` → ${worst.fix}` : ''}`;
  });
  if (sorted.length > MAX_LINES)
    lines.push(
      `layout: +${sorted.length - MAX_LINES} more (lint checks:["outside-parent","text-overflow"] lists them)`,
    );
  return lines;
}
