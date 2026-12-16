/**
 * Layout sanity after a write: lint's `outside-parent` (flow children that
 * stick out of their layout board, layers cut by a clipping board, fill
 * children Penpot can only give their min size, texts spilling out of a
 * board), `text-overflow`'s clip errors, `collapsed-layer` (with what took
 * the space of a fill layer squeezed to 0.01), `contrast`
 * errors, texts drawn over other texts (of their top-level board) and
 * sibling overlaps that involve a text, on the subtrees the write touched or
 * re-laid out, as a few aggregated warning lines. Only what the write introduced or changed is
 * reported (an overflow already there, unchanged, is not repeated).
 */
import type { Change } from '@penpot-tools/penpot-model';
import { ROOT_ID } from '../apply/util.ts';
import { touchedIds } from '../replica.ts';
import type { ReplicaFile, Uuid } from '../types.ts';
import { checkOutsideParent, overhang } from './bounds.ts';
import {
  boxOf,
  clips,
  contains,
  fmt,
  hasLayout,
  isBoard,
  isRotated,
  LintContext,
} from './context.ts';
import { checkTextOverflow } from './overflow.ts';
import { checkCollapsed } from './collapsed.ts';
import { checkContrast } from './contrast.ts';
import { checkOverlap, checkTextCollisions } from './overlap.ts';
import type { LintIssue } from './types.ts';

/**
 * Layers in the touched subtrees above which the post-write check runs only
 * its cheap checks (layout, collapsed layers): contrast and text collisions
 * walk ancestors / pairs. Measured: 4000 touched layers (cards of texts)
 * check in ~130 ms, before and after the write together (`fit-cost.test.ts`).
 */
export const POST_WRITE_BUDGET = 4000;

/** Lines at most (the last one says how many more). */
const MAX_LINES = 4;
/** px a layer may stick out before it counts (as lint `outside-parent`). */
const TOL = 2;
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
  checkCollapsed(ctx);
  if (ctx.scope.length <= POST_WRITE_BUDGET) {
    checkContrast(ctx);
    checkOverlap(ctx);
    // texts collide across cards: compare with every text of their top-level
    // board (a text moved onto the neighbouring card's), when that is cheap
    const tops = new Set<Uuid>();
    for (const r of roots) tops.add(topLevel(objects, r));
    const wide = tops.size ? new LintContext(file, pageId, [...tops]) : ctx;
    if (wide !== ctx && wide.scope.length <= POST_WRITE_BUDGET) {
      checkTextCollisions(wide);
      ctx.issues.push(...wide.issues);
    } else checkTextCollisions(ctx);
  }
  const isText = (id: string | undefined) => !!id && objects[id]?.['type'] === 'text';
  return ctx.issues.filter(
    (i) =>
      (i.check === 'outside-parent'
        ? i.severity !== 'info' || isArtworkCrop(i)
        : i.check === 'unintended-overlap'
          ? i.message.startsWith('text overlaps text') ||
            // a sibling overlap or cover that involves a text
            (i.severity === 'warning' && (isText(i.shapeId) || isText(i.relatedId)))
          : i.severity === 'error') &&
      (touched.has(i.shapeId) || (!!i.relatedId && touched.has(i.relatedId))),
  );
}

/** The layer right under the page root holding `id` (itself at the top). */
function topLevel(objects: Record<string, Record<string, unknown>>, id: Uuid): Uuid {
  let cur = id;
  for (let n = 0; n < 1000; n++) {
    const pid = objects[cur]?.['parentId'] as Uuid | undefined;
    if (!pid || pid === ROOT_ID || pid === cur || !objects[pid]) return cur;
    cur = pid;
  }
  return cur;
}

/** lint's `info` for a layer an artwork board (an svg's viewport) crops. */
const isArtworkCrop = (i: LintIssue) =>
  i.check === 'outside-parent' && i.message.startsWith('cropped by artwork board');

type Objs = Record<string, Record<string, unknown>>;
const objectsAt = (file: ReplicaFile, pageId: string): Objs | undefined =>
  file.data.pagesIndex[pageId]?.objects as unknown as Objs | undefined;

/**
 * Boards without layout the write resized whose layers stayed behind: a
 * layer that fit its board before (in `pre`, or in the main for a new copy)
 * and sticks out of it now, its constraints keeping it in place (an 18 px
 * copy of a 24 px icon whose drawing is pinned left / top). Reported
 * whether the board clips (a crop) or not (the drawing spills over its
 * neighbours), artwork boards included: the crop is the write's, not the
 * drawing's. Texts are left to `text-overflow`.
 */
function resizeIssues(
  pre: ReplicaFile,
  post: ReplicaFile,
  pageId: Uuid,
  touched: ReadonlySet<string>,
): LintIssue[] {
  const objects = objectsAt(post, pageId);
  if (!objects) return [];
  const before = objectsAt(pre, pageId) ?? {};
  let mains: Map<string, Record<string, unknown>> | undefined;
  /** A main shape anywhere in the file (a copy's `shapeRef`). */
  const mainShape = (id: unknown) => {
    if (typeof id !== 'string') return undefined;
    if (!mains) {
      mains = new Map();
      for (const pid of post.data.pages)
        for (const [k, v] of Object.entries(objectsAt(post, pid) ?? {})) mains.set(k, v);
    }
    return mains.get(id);
  };
  const found: Array<{ board: Record<string, unknown>; child: Record<string, unknown> }> = [];
  for (const id of touched) {
    const s = objects[id];
    if (!s || id === ROOT_ID || !isBoard(s) || hasLayout(s) || isRotated(s)) continue;
    const old = before[id];
    const ref = old ?? mainShape(s['shapeRef']);
    const box = boxOf(s);
    const refBox = ref ? boxOf(ref) : null;
    if (!box || !refBox) continue;
    const resized =
      Math.abs(box.width - refBox.width) > 0.5 || Math.abs(box.height - refBox.height) > 0.5;
    if (!resized) continue;
    for (const cid of (s['shapes'] as string[] | undefined) ?? []) {
      const c = objects[cid];
      if (!c || c['type'] === 'text' || isRotated(c)) continue;
      const cb = boxOf(c);
      if (!cb || cb.width <= 0 || cb.height <= 0 || contains(box, cb, TOL)) continue;
      const rc = old ? before[cid] : mainShape(c['shapeRef']);
      const rcb = rc ? boxOf(rc) : null;
      if (!rcb || !contains(refBox, rcb, TOL)) continue;
      found.push({ board: s, child: c });
    }
  }
  if (!found.length) return [];
  const ctx = new LintContext(post, pageId, [
    ...new Set(found.map((f) => f.board['id'])),
  ] as Uuid[]);
  for (const { board, child } of found) {
    if (ctx.hidden(child)) continue;
    const box = boxOf(board)!;
    const copy = !!board['shapeRef'];
    const cons = `${String(child['constraintsH'] ?? 'left')} / ${String(child['constraintsV'] ?? 'top')}`;
    ctx.report(
      'outside-parent',
      'warning',
      child,
      `no longer fits "${String(board['name'])}" (${fmt(box.width)}×${fmt(box.height)}) after its resize (${overhang(box, boxOf(child)!)}): its constraints keep it in place (${cons})${clips(board) ? ', cropped' : ''}`,
      {
        relatedId: String(board['id']) as Uuid,
        fix: copy
          ? 'resize the copy with edit resize {scale:true} (scales the drawing), or give the main’s layers constraintsH/V: scale'
          : 'resize it with edit resize {scale:true}, or give its layers constraintsH/V: scale',
      },
    );
  }
  return ctx.issues;
}

const QUOTED = /"[^"]*"|“[^”]*”/g;
/** A message without the names it quotes (the same issue on another layer). */
const unnamed = (m: string) => m.replace(QUOTED, '"…"');

/**
 * What makes an issue the same one before and after a write: its rule, its
 * layers and its kind (the attribute, else the message without names and
 * amounts), so a rename or a few px more is not a new issue.
 */
const issueKind = (i: LintIssue) =>
  i.attr ??
  unnamed(i.message)
    .replace(/-?\d+(?:\.\d+)?/g, '#')
    .trim();
const keyOf = (i: LintIssue) => `${i.check}|${i.shapeId}|${i.relatedId ?? ''}|${issueKind(i)}`;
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
    const resized = resizeIssues(pre, post, pageId, touched);
    // the resize line says more than the plain clip / outside line on the same pair
    const pair = new Set(resized.map((i) => `${i.shapeId}|${i.relatedId}`));
    const existed = objectsAt(pre, pageId) ?? {};
    for (const i of issuesOn(post, pageId, touched)) {
      if (before.has(keyOf(i)) || pair.has(`${i.shapeId}|${i.relatedId}`)) continue;
      // an artwork crop on layers this write made is the drawing's own (an
      // svg imported as the browser crops it): only a crop of what was there
      if (isArtworkCrop(i) && !(existed[i.shapeId] && i.relatedId && existed[i.relatedId]))
        continue;
      found.push(i);
    }
    found.push(...resized);
  }
  if (!found.length) return [];
  // One line per kind of message + fix (amounts aside), its worst amount:
  // `2 layers "A", "B" sticks out of … (up to 64px below) → fix`.
  const groups = new Map<string, LintIssue[]>();
  for (const i of found) {
    const k = `${i.severity}|${unnamed(i.message).replace(PX, '#')}|${unnamed(i.fix ?? '')}`;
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
    let message = g.some((x) => unnamed(x.message) !== unnamed(worst.message))
      ? worst.message.replace('(', '(up to ')
      : worst.message;
    // the same issue on other boards / layers: the worst one named, a count
    const others = new Set(g.map((x) => (x.message.match(QUOTED) ?? []).join('|'))).size - 1;
    const first = message.match(QUOTED)?.[0];
    if (others > 0 && first) message = message.replace(first, `${first} (+${others} more)`);
    return `${worst.check === 'contrast' ? 'contrast' : 'layout'}: ${who} ${message}${worst.fix ? ` → ${worst.fix}` : ''}`;
  });
  if (sorted.length > MAX_LINES)
    lines.push(`layout: +${sorted.length - MAX_LINES} more (lint lists them)`);
  return lines;
}
