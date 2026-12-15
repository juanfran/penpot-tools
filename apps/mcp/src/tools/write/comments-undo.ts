/**
 * Undo for `comments` calls. Comment threads are not file data (Penpot's
 * comment RPCs, not `update-file`), so the engine's plan / inverse /
 * preconditions do not apply; this module is their counterpart:
 *
 * - every op a `comments` call sends yields an inverse `CommentStep`, and the
 *   call's steps go to the same undo journal (`<journal>/<fileId>.jsonl`,
 *   `PENPOT_JOURNAL_DIR`) under a `writeId`, with empty `changes`;
 * - `undo({writeId})` finds such an entry (`commentSteps`) and runs its steps
 *   newest first (`runCommentSteps`), each checking first that what it
 *   undoes is as the write left it ("preconditions": a thread's comments and
 *   resolved state, a comment's text). A part someone changed since is
 *   refused with old → new and the rest still runs ("partly undone");
 * - what an undo sends is journaled the same way, so undoing it redoes;
 * - a thread or comment an undo posts again gets new ids: the entry records
 *   them (`recreated`, old id → new id), and every later undo of the file
 *   follows them, so undoing in reverse order (create, delete, undo the
 *   delete, undo the create) removes the thread that came back.
 *
 * Penpot cannot restore a deleted comment or thread: undoing a delete posts
 * it again as a new comment (new id and date, the token's profile as author,
 * at the end of its thread; a thread at its old pin). Comments other people
 * wrote in a deleted thread are not reposted under the token's name: the
 * result quotes them instead.
 */
import { randomUUID } from 'node:crypto';
import type { Comment, CommentThread } from '@penpot-tools/converter/types';
import { ROOT_ID, type JournalEntry, type Uuid } from '@penpot-tools/penpot-edit';
import {
  createComment,
  createCommentThread,
  deleteComment,
  deleteCommentThread,
  fetchComments,
  fetchCommentThreads,
  setThreadResolved,
  updateComment,
  type Profile,
} from '../../penpot-api.ts';
import { getJournal, rememberWrite } from '../../runtime.ts';
import { errorText } from '../result.ts';

/** A comment as a step expects or restores it (`content` as Penpot stores it, mention markup included). */
export interface StepComment {
  id: string;
  content: string;
  ownerId?: string;
  ownerName?: string;
}

/**
 * One inverse action. `seqn` is the thread's number when it was journaled
 * (to name it when it is gone); ids are the ones the write left.
 */
export type CommentStep =
  /** Undo a create: the thread must still hold exactly `comments`, in that resolved state. */
  | {
      op: 'delete-thread';
      threadId: string;
      seqn: number;
      resolved: boolean;
      comments: StepComment[];
    }
  /** Undo a reply: the comment must still read `content`. */
  | { op: 'delete'; threadId: string; seqn: number; commentId: string; content: string }
  /** Undo a reopen / resolve. */
  | { op: 'resolve' | 'reopen'; threadId: string; seqn: number }
  /** Undo an edit: the comment must still read `from`; it goes back to `to`. */
  | { op: 'edit'; threadId: string; seqn: number; commentId: string; from: string; to: string }
  /** Undo a delete: post `content` again as a new reply (`commentId`: the deleted one). */
  | { op: 'restore'; threadId: string; seqn: number; commentId: string; content: string }
  /** Undo a delete-thread: a new thread at the same pin with its comments and resolved state. */
  | {
      op: 'restore-thread';
      threadId: string;
      seqn: number;
      pageId: string;
      position: { x: number; y: number };
      frameId: string;
      resolved: boolean;
      comments: StepComment[];
    };

/** A journal entry of a `comments` call or of its undo: no file changes, its inverse as steps. */
export interface CommentsJournalEntry extends JournalEntry {
  /** The inverse, in the order an undo runs it. */
  comments: CommentStep[];
  /** Threads and comments this write posted again: deleted id → new id. */
  recreated?: Record<string, string>;
}

/**
 * Every id an undo of the file posted again (deleted id → new id), from its
 * journal entries, to resolve a thread or comment a later undo names by an
 * id that no longer exists.
 */
export function recreatedIds(entries: readonly JournalEntry[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of entries) {
    const r = (e as Partial<CommentsJournalEntry>).recreated;
    if (r && typeof r === 'object') for (const [from, to] of Object.entries(r)) out.set(from, to);
  }
  return out;
}

export function commentSteps(entry: JournalEntry | undefined): CommentStep[] | undefined {
  const steps = (entry as Partial<CommentsJournalEntry> | undefined)?.comments;
  return Array.isArray(steps) ? steps : undefined;
}

/**
 * Journal the inverse of what a call sent (`inverse` in the order the ops
 * ran; the undo runs it backwards). Returns the writeId.
 */
export async function journalComments(args: {
  fileId: string;
  revn: number;
  inverse: readonly CommentStep[];
  label: string;
  undoOf?: string;
  recreated?: Record<string, string>;
}): Promise<string> {
  const writeId = randomUUID();
  const entry: CommentsJournalEntry = {
    writeId,
    fileId: args.fileId as Uuid,
    timestamp: new Date().toISOString(),
    baseRevn: args.revn,
    revn: args.revn,
    changes: [],
    inverse: [],
    postconditions: [],
    label: args.label,
    ...(args.undoOf ? { undoOf: args.undoOf } : {}),
    ...(args.recreated && Object.keys(args.recreated).length ? { recreated: args.recreated } : {}),
    comments: [...args.inverse].reverse(),
  };
  await getJournal().append(entry);
  rememberWrite(writeId, args.fileId);
  return writeId;
}

export interface StepsResult {
  /** What was sent (or would be, dry run), one line each. */
  lines: string[];
  /** Parts not undone, and why. */
  refused: string[];
  /** What the caller should know about parts that ran (restored as new, skipped authors). */
  notes: string[];
  /** The inverse of what was sent, in the order it was sent. */
  inverse: CommentStep[];
  /** Threads and comments posted again: deleted id → new id (none on a dry run). */
  recreated: Record<string, string>;
}

const q = (s: string) => `"${excerpt(s)}"`;

/** One line, at most 60 chars, of a comment's text (mentions as `@Name`). */
export function excerpt(text: string): string {
  const one = text
    .replace(/@\[([^\]]*)\]\([^)]*\)/g, '@$1')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/"/g, "'");
  return one.length > 60 ? `${one.slice(0, 59)}…` : one;
}

const state = (resolved: boolean) => (resolved ? 'resolved' : 'open');

/** Profile ids mentioned in a stored content (`@[Name](id)`). */
function mentionIds(content: string): string[] {
  return [...new Set([...content.matchAll(/@\[[^\]]*\]\(([^)]*)\)/g)].map((m) => m[1]!))];
}

/** Oldest first (the order get_comments numbers them). */
export const sortByDate = (cs: readonly Comment[]): Comment[] =>
  [...cs].sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')));

/**
 * Run `steps` in order against the file's current comments: each checks the
 * state it undoes, refuses with old → new when someone changed it, else
 * sends (unless `dryRun`). Threads and comments are read once and kept as
 * the steps leave them; ids a step recreates are mapped for the later ones.
 */
export async function runCommentSteps(args: {
  token: string;
  fileId: string;
  steps: readonly CommentStep[];
  me: Profile;
  dryRun?: boolean;
  /** `changed after write W` in refusals. */
  writeId: string;
  /** Ids earlier undos posted again (deleted id → new id; {@link recreatedIds}). */
  recreated?: ReadonlyMap<string, string>;
}): Promise<StepsResult> {
  const { token, fileId, me, dryRun } = args;
  const threads = new Map<string, CommentThread>(
    (await fetchCommentThreads(token, fileId)).map((t) => [t.id, t]),
  );
  const comments = new Map<string, Comment[]>();
  const listOf = async (threadId: string): Promise<Comment[]> => {
    let cs = comments.get(threadId);
    if (!cs) comments.set(threadId, (cs = sortByDate(await fetchComments(token, threadId))));
    return cs;
  };
  const ids = new Map<string, string>(args.recreated ?? []);
  // follow the chain: a thread posted again, deleted and posted again…
  const id = (x: string) => {
    let cur = x;
    for (let n = 0; n < 100 && ids.has(cur); n++) cur = ids.get(cur)!;
    return cur;
  };
  const recreated: Record<string, string> = {};
  const map = (from: string, to: string) => {
    ids.set(from, to);
    if (!dryRun) recreated[from] = to;
  };
  let fresh = 0;
  const newId = () => `(new ${++fresh})`;
  const out: StepsResult = { lines: [], refused: [], notes: [], inverse: [], recreated };
  const changed = (what: string) =>
    out.refused.push(`changed after write ${args.writeId}: ${what}`);
  const ref = (t: CommentThread, cs: readonly Comment[], c: { id: string }) =>
    `#${t.seqn}.${cs.findIndex((x) => x.id === c.id) + 1}`;
  const now = new Date().toISOString();

  const followed = new Set<string>();
  for (const step of args.steps) {
    const t = threads.get(id(step.threadId));
    if (t && t.id !== step.threadId && step.op !== 'restore-thread' && !followed.has(t.id)) {
      followed.add(t.id);
      out.notes.push(
        `thread #${step.seqn} was deleted and posted again as #${t.seqn}: this undo acts on #${t.seqn}`,
      );
    }
    if (!t && step.op !== 'restore-thread') {
      changed(`thread #${step.seqn} was deleted since: ${describe(step)} not undone`);
      continue;
    }
    try {
      switch (step.op) {
        case 'delete-thread': {
          const cs = await listOf(t!.id);
          const diffs: string[] = [];
          if (t!.isResolved !== step.resolved)
            diffs.push(`${state(step.resolved)} → ${state(t!.isResolved)}`);
          for (const e of step.comments) {
            const c = cs.find((x) => x.id === id(e.id));
            if (!c) diffs.push(`a comment was deleted (${q(e.content)})`);
            else if (c.content !== e.content)
              diffs.push(`${ref(t!, cs, c)} edited: ${q(e.content)} → ${q(c.content)}`);
          }
          const known = new Set(step.comments.map((e) => id(e.id)));
          for (const c of cs.filter((x) => !known.has(x.id)))
            diffs.push(
              `${ref(t!, cs, c)} added by ${c.ownerFullname ?? c.ownerId} (${q(c.content)})`,
            );
          if (diffs.length) {
            changed(`thread #${t!.seqn}: ${diffs.join('; ')}: not deleted`);
            break;
          }
          if (!dryRun) await deleteCommentThread(token, t!.id);
          threads.delete(t!.id);
          out.inverse.push({
            op: 'restore-thread',
            threadId: t!.id,
            seqn: t!.seqn,
            pageId: t!.pageId,
            position: t!.position,
            frameId: t!.frameId ?? ROOT_ID,
            resolved: t!.isResolved,
            comments: cs.map((c) => ({
              id: c.id,
              content: c.content,
              ownerId: c.ownerId,
              ...(c.ownerFullname ? { ownerName: c.ownerFullname } : {}),
            })),
          });
          out.lines.push(
            `thread #${t!.seqn} ${t!.id} deleted with its ${cs.length} comment${cs.length === 1 ? '' : 's'} (${q(cs[0]?.content ?? '')})`,
          );
          break;
        }
        case 'delete': {
          const cs = await listOf(t!.id);
          const c = cs.find((x) => x.id === id(step.commentId));
          if (!c) {
            changed(`comment ${q(step.content)} on thread #${t!.seqn} was deleted since`);
            break;
          }
          if (c.content !== step.content) {
            changed(
              `comment ${ref(t!, cs, c)} was edited since: ${q(step.content)} → ${q(c.content)}: not deleted`,
            );
            break;
          }
          const at = ref(t!, cs, c);
          if (!dryRun) await deleteComment(token, c.id);
          cs.splice(cs.indexOf(c), 1);
          out.inverse.push({
            op: 'restore',
            threadId: t!.id,
            seqn: t!.seqn,
            commentId: c.id,
            content: c.content,
          });
          out.lines.push(`comment ${at} ${c.id} deleted (${q(c.content)})`);
          break;
        }
        case 'resolve':
        case 'reopen': {
          const resolved = step.op === 'resolve';
          if (t!.isResolved === resolved) {
            out.lines.push(
              `thread #${t!.seqn} already ${state(resolved)} (changed since the write): nothing sent`,
            );
            break;
          }
          if (!dryRun) await setThreadResolved(token, t!.id, resolved);
          t!.isResolved = resolved;
          out.inverse.push({
            op: resolved ? 'reopen' : 'resolve',
            threadId: t!.id,
            seqn: t!.seqn,
          });
          out.lines.push(`thread #${t!.seqn} ${state(resolved)}`);
          break;
        }
        case 'edit': {
          const cs = await listOf(t!.id);
          const c = cs.find((x) => x.id === id(step.commentId));
          if (!c) {
            changed(`comment ${q(step.from)} on thread #${t!.seqn} was deleted since: not edited`);
            break;
          }
          if (c.content !== step.from) {
            changed(
              `comment ${ref(t!, cs, c)} was edited since: ${q(step.from)} → ${q(c.content)}: not edited back`,
            );
            break;
          }
          if (!dryRun)
            await updateComment(token, {
              id: c.id,
              content: step.to,
              mentions: mentionIds(step.to),
            });
          c.content = step.to;
          out.inverse.push({
            ...step,
            commentId: c.id,
            threadId: t!.id,
            from: step.to,
            to: step.from,
          });
          out.lines.push(
            `comment ${ref(t!, cs, c)} ${c.id} edited back to ${q(step.to)} (was ${q(step.from)})`,
          );
          break;
        }
        case 'restore': {
          const cs = await listOf(t!.id);
          const made = dryRun
            ? { id: newId() }
            : await createComment(token, {
                threadId: t!.id,
                content: step.content,
                mentions: mentionIds(step.content),
              });
          map(step.commentId, made.id);
          cs.push({
            id: made.id,
            threadId: t!.id,
            ownerId: me.id,
            content: step.content,
            createdAt: now,
            modifiedAt: now,
          } as Comment);
          out.inverse.push({
            op: 'delete',
            threadId: t!.id,
            seqn: t!.seqn,
            commentId: made.id,
            content: step.content,
          });
          out.lines.push(
            `comment #${t!.seqn}.${cs.length} ${made.id} posted again (${q(step.content)})`,
          );
          out.notes.push(
            `comment ${q(step.content)} came back as a new comment (Penpot cannot restore a deleted one): new id ${made.id}, dated now, at the end of thread #${t!.seqn}`,
          );
          break;
        }
        case 'restore-thread': {
          const first = step.comments[0];
          if (!first) break;
          const made = dryRun
            ? { id: newId(), seqn: 0, commentId: newId() }
            : await createCommentThread(token, {
                fileId,
                pageId: step.pageId,
                position: step.position,
                frameId: step.frameId,
                content: first.content,
                mentions: mentionIds(first.content),
              });
          map(step.threadId, made.id);
          map(first.id, made.commentId);
          const label = dryRun ? `a new thread` : `thread #${made.seqn} ${made.id}`;
          const kept: StepComment[] = [{ id: made.commentId, content: first.content }];
          const skipped: StepComment[] = [];
          if (first.ownerId && first.ownerId !== me.id)
            out.notes.push(
              `thread #${step.seqn}'s first comment was written by ${first.ownerName ?? first.ownerId}: the new thread posts it as "${me.fullname ?? me.id}"`,
            );
          for (const c of step.comments.slice(1)) {
            if (c.ownerId && c.ownerId !== me.id) {
              skipped.push(c);
              continue;
            }
            const r = dryRun
              ? { id: newId() }
              : await createComment(token, {
                  threadId: made.id,
                  content: c.content,
                  mentions: mentionIds(c.content),
                });
            map(c.id, r.id);
            kept.push({ id: r.id, content: c.content });
          }
          if (step.resolved && !dryRun) await setThreadResolved(token, made.id, true);
          const row = {
            id: made.id,
            seqn: made.seqn,
            pageId: step.pageId,
            position: step.position,
            frameId: step.frameId,
            isResolved: step.resolved,
          } as CommentThread;
          threads.set(made.id, row);
          comments.set(
            made.id,
            kept.map(
              (c) =>
                ({
                  id: c.id,
                  threadId: made.id,
                  ownerId: me.id,
                  content: c.content,
                  createdAt: now,
                  modifiedAt: now,
                }) as Comment,
            ),
          );
          out.inverse.push({
            op: 'delete-thread',
            threadId: made.id,
            seqn: made.seqn,
            resolved: step.resolved,
            comments: kept,
          });
          out.lines.push(
            `thread #${step.seqn} posted again as ${label} at (${step.position.x}, ${step.position.y}) with ${kept.length} comment${kept.length === 1 ? '' : 's'}${step.resolved ? ', resolved' : ''} (${q(first.content)})`,
          );
          out.notes.push(
            `thread #${step.seqn} came back as a new thread (Penpot cannot restore a deleted one): new number and ids, comments dated now, posted as "${me.fullname ?? me.id}"`,
          );
          if (skipped.length)
            out.notes.push(
              `not posted again: ${skipped.length} comment${skipped.length === 1 ? '' : 's'} of thread #${step.seqn} by other people (they would appear as written by "${me.fullname ?? me.id}"): ${skipped
                .map((c) => `${c.ownerName ?? c.ownerId}: "${c.content.replace(/"/g, "'")}"`)
                .join('; ')}`,
            );
          break;
        }
      }
    } catch (err) {
      out.refused.push(
        `${describe(step)}: failed: ${errorText(err, 'comments').replace(/^comments: /, '')}`,
      );
    }
  }
  return out;
}

function describe(step: CommentStep): string {
  switch (step.op) {
    case 'delete-thread':
      return `deleting thread #${step.seqn}`;
    case 'delete':
      return `deleting comment ${q(step.content)} on thread #${step.seqn}`;
    case 'resolve':
    case 'reopen':
      return `${step.op === 'resolve' ? 'resolving' : 'reopening'} thread #${step.seqn}`;
    case 'edit':
      return `editing back comment ${q(step.from)} on thread #${step.seqn}`;
    case 'restore':
      return `posting comment ${q(step.content)} again on thread #${step.seqn}`;
    case 'restore-thread':
      return `posting thread #${step.seqn} again`;
  }
}

/**
 * `undo({writeId})` of a journaled `comments` call (or of its undo): run its
 * steps, journal what was sent as a new write (undo it to redo), and answer
 * as the engine undo does: undone / partly undone / not undone.
 */
export async function undoCommentsWrite(args: {
  token: string;
  me: Profile;
  fileId: string;
  revn: number;
  writeId: string;
  steps: readonly CommentStep[];
  /** The `target:` line. */
  target: string;
  dryRun?: boolean;
}): Promise<{ text: string; isError: boolean }> {
  const { writeId } = args;
  const warnings: string[] = [];
  const entries = await getJournal()
    .list(args.fileId as Uuid)
    .catch(() => []);
  if (entries.some((e) => e.undoOf === writeId))
    warnings.push(`write ${writeId} was already undone once`);
  const res = await runCommentSteps({
    token: args.token,
    fileId: args.fileId,
    steps: args.steps,
    me: args.me,
    dryRun: args.dryRun,
    writeId,
    recreated: recreatedIds(entries),
  });
  warnings.push(...res.refused, ...res.notes);
  const sent = res.inverse.length;
  let status: string;
  if (args.dryRun) status = 'dry-run (comments: nothing sent)';
  else if (!sent)
    status = res.refused.length
      ? 'not undone (refused, nothing sent: see warnings)'
      : 'nothing to undo (already as before the write)';
  else {
    const redo = await journalComments({
      fileId: args.fileId,
      revn: args.revn,
      inverse: res.inverse,
      label: `undo ${writeId}`,
      undoOf: writeId,
      recreated: res.recreated,
    });
    status = `${res.refused.length ? `partly undone (${res.refused.length} part(s) not undone, see warnings)` : 'undone'} · writeId ${redo} (undo it to redo)`;
  }
  const lines = [
    `undo ${writeId}: ${status} · comment threads (not file data: the file's revn is unchanged)`,
    args.target,
  ];
  if (res.lines.length) {
    lines.push(`${args.dryRun ? 'would send' : 'sent'} (${res.lines.length}):`);
    for (const l of res.lines) lines.push(`- ${l}`);
  }
  if (warnings.length) {
    lines.push(`warnings (${warnings.length}):`);
    for (const w of warnings) lines.push(`- ${w}`);
  }
  return { text: lines.join('\n'), isError: !args.dryRun && !sent && res.refused.length > 0 };
}
