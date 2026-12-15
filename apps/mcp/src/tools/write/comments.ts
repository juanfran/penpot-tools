/**
 * `comments`: write Penpot comment threads (create pinned on a layer or a
 * point, reply, resolve / reopen, edit, delete), the write side of
 * `get_comments`.
 *
 * Comments are not file changes: they go through the comment RPCs, not
 * `update-file`. What a call sends is journaled as comment steps under a
 * writeId (`comments-undo.ts`), so `undo({writeId})` takes it back like any
 * other write.
 *
 * Every op is resolved before anything is sent (threads by number or id,
 * comments by `#7.2`, ownership, mentions, the pin), so a refusal sends
 * nothing; ops then run in order, and a failure part way says which ops
 * were sent.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  pinAt,
  pinOnShape,
  type CommentAnchor,
  type PinPlacement,
} from '@penpot-tools/converter/comments';
import type { Comment, CommentThread, Page } from '@penpot-tools/converter/types';
import { ROOT_ID, type ReplicaFile } from '@penpot-tools/penpot-edit';
import { UUID_RE } from '@penpot-tools/penpot-model';
import {
  createComment,
  createCommentThread,
  deleteComment,
  deleteCommentThread,
  fetchComments,
  fetchCommentThreads,
  fetchFileTeam,
  fetchProfile,
  fetchTeamMembers,
  setThreadResolved,
  updateComment,
  type Profile,
  type TeamMember,
} from '../../penpot-api.ts';
import { engine, loadPage } from '../../runtime.ts';
import { changedSince } from '../../session.ts';
import { requireWriteToken } from '../../state.ts';
import { selectOne } from '../engine-read.ts';
import { errorText, guard, ok, fail } from '../result.ts';
import {
  pageForShapes,
  pageName,
  pageOf,
  resolveIds,
  targetLine,
  viewerPageOf,
} from '../target.ts';
import { assertOps, opNames, OpsInputError } from './op-specs.ts';
import { opSchema, WRITE_ANNOTATIONS, writeCommon } from './schemas.ts';
import { excerpt, journalComments, sortByDate, type CommentStep } from './comments-undo.ts';

const COMMENT_OPS = opNames('comments');
/** Penpot's limit on a comment's content (`comment-max-length`). */
export const COMMENT_MAX_LENGTH = 750;
/** Penpot's inline mention markup. */
const MENTION_MARKUP_RE = /@\[[^\]]*\]\([^)]*\)/;
/** Threads whose comments are fetched at once when looking a comment up by id. */
const LOOKUP_CONCURRENCY = 6;

type Op = { op: string } & Record<string, unknown>;

/** Comment id → thread id of comments this process wrote (to find them by id without a scan). */
const knownComments = new Map<string, string>();

export function registerCommentsTool(server: McpServer): void {
  server.registerTool(
    'comments',
    {
      title: 'Comment threads',
      description:
        "Comment threads people read (posted as the token's profile): create (pinned on a layer by shapeId/selector, or at x,y), reply, resolve, reopen, edit/delete own. Refs as get_comments prints them. undo({writeId}) reverts. Fields: penpot://ops/comments.",
      inputSchema: {
        ops: z.array(opSchema(COMMENT_OPS)).min(1).max(50),
        fileId: writeCommon.fileId,
        pageId: writeCommon.pageId,
        dryRun: writeCommon.dryRun,
      },
      annotations: { ...WRITE_ANNOTATIONS, destructiveHint: true, title: 'Comments' },
    },
    guard('comments', async (args) => {
      assertOps('comments', args.ops);
      const ops = args.ops as Op[];
      checkCreateTargets(ops);
      const ids = await resolveIds({ fileId: args.fileId, pageId: args.pageId });
      // Penpot lets anyone who can read a file comment on it (Viewer role
      // included): only tokens that must never write are refused.
      const token = await requireWriteToken();
      const ctx = await engine(token);
      const file = await ctx.store.get(ids.fileId as never);
      const session = new CommentSession(token, file, ids, args.pageId);
      const steps: Step[] = [];
      for (const [i, op] of ops.entries()) steps.push(await session.prepare(op, i, steps));
      const pageId = steps.find((s) => s.pageId)?.pageId ?? pageOf(file, ids.pageId);
      const profile = await session.profile();
      const head = [
        `comments: ${args.dryRun ? 'dry run, nothing sent' : `${ops.length} op${ops.length > 1 ? 's' : ''}`} · as "${profile.fullname ?? profile.id}"`,
      ];
      // said once per session, again when the target changes
      const target = targetLine(file, pageId, ids);
      if (changedSince('target', target)) head.push(target);
      if (args.dryRun) {
        return ok(
          [...head, ...steps.map((s) => `op #${s.index} ${s.op}: would ${s.plan}`)].join('\n'),
        );
      }
      const done: string[] = [];
      const inverse: CommentStep[] = [];
      const journal = async () =>
        inverse.length
          ? footer(
              await journalComments({
                fileId: file.id,
                revn: file.revn,
                inverse,
                label: 'comments',
              }),
            )
          : 'nothing sent: nothing to undo.';
      for (const s of steps) {
        try {
          const r = await s.run();
          done.push(`op #${s.index} ${s.op}: ${r.line}`);
          if (r.inverse) inverse.push(r.inverse);
        } catch (err) {
          const why = errorText(err, 'comments').replace(/^comments: /, '');
          if (!done.length) return fail(`comments: op #${s.index} ${s.op}: ${why}`);
          return ok(
            [
              ...head,
              ...done,
              `op #${s.index} ${s.op}: FAILED: ${why}`,
              `stopped: ops before #${s.index} were sent; #${s.index} and later were not.`,
              await journal(),
            ].join('\n'),
          );
        }
      }
      const warnings = steps.flatMap((s) => s.warnings.map((w) => `warning: op #${s.index}: ${w}`));
      return ok([...head, ...done, ...warnings, await journal()].join('\n'));
    }),
  );
}

export function footer(writeId: string): string {
  return `writeId ${writeId} · to take back: undo({writeId: "${writeId}"}) (a deleted comment comes back as a new one)`;
}

/** `create` needs a layer, or both x and y. */
function checkCreateTargets(ops: Op[]): void {
  const errs: string[] = [];
  ops.forEach((o, i) => {
    if (o.op !== 'create') return;
    const layer = o['shapeId'] !== undefined || o['selector'] !== undefined;
    const hasX = o['x'] !== undefined;
    const hasY = o['y'] !== undefined;
    if (hasX !== hasY)
      errs.push(
        `op #${i} create: give both x and y (${layer ? "px from the layer's top-left" : 'page coordinates'})`,
      );
    else if (!layer && !hasX)
      errs.push(`op #${i} create: needs shapeId or selector (a layer), or x and y (a page point)`);
  });
  if (errs.length) throw new OpsInputError(errs);
}

interface Step {
  index: number;
  op: string;
  /** What it would do (dry run). */
  plan: string;
  /** Page of the thread it acts on (the `target:` line names the first). */
  pageId?: string;
  warnings: string[];
  /** Created thread (for `$N`). */
  created?: { seqn?: number; id?: string };
  /** `inverse`: what undoes it (`comments-undo.ts`); none when nothing was sent. */
  run(): Promise<{ line: string; inverse?: CommentStep }>;
}

interface ThreadRef {
  thread: CommentThread;
}

const q = (s: string) => JSON.stringify(s);

/** Everything the ops of one call read, fetched once. */
class CommentSession {
  private threads?: Promise<CommentThread[]>;
  private readonly comments = new Map<string, Promise<Comment[]>>();
  private me?: Promise<Profile>;
  private members?: Promise<TeamMember[]>;
  private readonly pages = new Map<string, Promise<Page>>();
  /** Comments per thread as the ops of this call leave them (to number them). */
  private readonly counts = new Map<string, number>();
  /** Resolved state per thread as the ops of this call leave it. */
  private readonly resolved = new Map<string, boolean>();
  /** A comment's content after the earlier edit ops of this call, by id. */
  private readonly contents = new Map<string, string>();

  constructor(
    private readonly token: string,
    private readonly file: ReplicaFile,
    private readonly ids: Awaited<ReturnType<typeof resolveIds>>,
    private readonly pageArg: string | undefined,
  ) {}

  profile(): Promise<Profile> {
    return (this.me ??= fetchProfile(this.token));
  }

  private allThreads(): Promise<CommentThread[]> {
    return (this.threads ??= fetchCommentThreads(this.token, this.file.id));
  }

  /** A thread's comments, oldest first (the order get_comments numbers them). */
  private threadComments(threadId: string): Promise<Comment[]> {
    let p = this.comments.get(threadId);
    if (!p) {
      p = fetchComments(this.token, threadId).then(sortByDate);
      this.comments.set(threadId, p);
    }
    return p;
  }

  private page(pageId: string): Promise<Page> {
    let p = this.pages.get(pageId);
    if (!p) this.pages.set(pageId, (p = loadPage(this.token, this.file.id, pageId)));
    return p;
  }

  private async thread(
    ref: unknown,
    i: number,
    steps: readonly Step[],
  ): Promise<ThreadRef | { pending: Step }> {
    const raw = String(ref).trim();
    const dollar = /^\$(\d+)$/.exec(raw);
    if (dollar) {
      const n = Number(dollar[1]);
      const step = steps[n];
      if (!step || n >= i || step.op !== 'create')
        throw new Error(
          `op #${i}: thread "${raw}" must name an earlier create op of this call (ops count from 0: "$0" is the first)`,
        );
      return { pending: step };
    }
    const threads = await this.allThreads();
    const num = /^#?(\d+)$/.exec(raw);
    const found = num
      ? threads.find((t) => t.seqn === Number(num[1]))
      : UUID_RE.test(raw)
        ? threads.find((t) => t.id === raw)
        : undefined;
    if (!num && !UUID_RE.test(raw))
      throw new Error(`op #${i}: thread ${q(raw)} is not a thread number (7, "#7"), id or "$N"`);
    if (!found)
      throw new Error(
        `op #${i}: no thread ${num ? `#${num[1]}` : raw} in file "${this.file.name}" (get_comments lists them)`,
      );
    return { thread: found };
  }

  /** `#7.2` / `#7` (first comment) / a comment id → the comment, its thread and its number. */
  private async comment(
    ref: string,
    i: number,
  ): Promise<{ thread: CommentThread; comment: Comment; n: number }> {
    const raw = ref.trim();
    // the short id get_comments prints (`…042ebe37`: its last 8 hex), checked
    // first: one of only digits is not thread #04293817
    const short = /^…?([0-9a-f]{8})$/i.exec(raw)?.[1]?.toLowerCase();
    const m = short ? null : /^#?(\d+)(?:\.(\d+))?$/.exec(raw);
    if (m) {
      const { thread } = (await this.thread(m[1], i, [])) as ThreadRef;
      const list = await this.threadComments(thread.id);
      const n = Number(m[2] ?? 1);
      const comment = list[n - 1];
      if (!comment)
        throw new Error(
          `op #${i}: thread #${thread.seqn} has ${list.length} comment${list.length === 1 ? '' : 's'}; no #${thread.seqn}.${n}`,
        );
      return { thread, comment, n };
    }
    if (!UUID_RE.test(raw) && !short)
      throw new Error(
        `op #${i}: comment ${q(raw)} is not "#7.2" (thread 7, 2nd comment), a comment id or its short id`,
      );
    const hit = (c: Comment) => (short ? c.id.toLowerCase().endsWith(short) : c.id === raw);
    const threads = await this.allThreads();
    const known = short ? undefined : knownComments.get(raw);
    const order = known
      ? [...threads.filter((t) => t.id === known), ...threads.filter((t) => t.id !== known)]
      : threads;
    const found: Array<{ thread: CommentThread; comment: Comment; n: number }> = [];
    // a few threads at a time (one request each); a full id stops at the first hit
    for (let k = 0; k < order.length && !(found.length && !short); k += LOOKUP_CONCURRENCY) {
      const batch = order.slice(k, k + LOOKUP_CONCURRENCY);
      const lists = await Promise.all(batch.map((t) => this.threadComments(t.id)));
      for (const [j, list] of lists.entries())
        list.forEach((c, at) => {
          if (hit(c)) found.push({ thread: batch[j]!, comment: c, n: at + 1 });
        });
    }
    if (found.length > 1)
      throw new Error(
        `op #${i}: short id ${raw} matches ${found.map((f) => `#${f.thread.seqn}.${f.n}`).join(', ')}: pass the full id`,
      );
    if (!found.length) throw new Error(`op #${i}: no comment ${raw} in file "${this.file.name}"`);
    return found[0]!;
  }

  private async mine(ownerId: string, what: string, i: number): Promise<void> {
    const me = await this.profile();
    if (ownerId !== me.id)
      throw new Error(
        `op #${i}: ${what} was written by someone else: Penpot lets only its author edit or delete it`,
      );
  }

  /**
   * The comment body: text with `mentions` turned into Penpot's `@[Name](id)`
   * markup. `warnings` gets a note when the text has `@word`s but no mention
   * (nobody is notified).
   */
  private async body(
    text: unknown,
    mentions: unknown,
    i: number,
    warnings: string[],
  ): Promise<{ content: string; mentions: string[]; names: string[] }> {
    let content = String(text ?? '').trim();
    if (!content) throw new Error(`op #${i}: text is empty`);
    if (MENTION_MARKUP_RE.test(content))
      throw new Error(
        `op #${i}: write mentions as mentions: ["Name"] and "@Name" in text, not @[…](…)`,
      );
    const wanted = Array.isArray(mentions) ? (mentions as string[]) : [];
    const ids: string[] = [];
    const names: string[] = [];
    if (wanted.length) {
      const members = await this.teamMembers();
      for (const raw of wanted) {
        const w = raw.trim().replace(/^@/, '');
        const m = matchMember(members, w);
        if (!m.member)
          throw new Error(
            `op #${i}: mention ${q(w)} ${m.why}. Team members: ${members
              .slice(0, 20)
              .map((x) => memberName(x))
              .join(', ')}${members.length > 20 ? ' …' : ''}`,
          );
        if (ids.includes(m.member.id)) continue;
        const name = memberName(m.member);
        content = placeMention(
          content,
          [name, w],
          `@[${name.replace(/[[\]]/g, '')}](${m.member.id})`,
        );
        ids.push(m.member.id);
        names.push(name);
      }
    } else if (/(^|[\s(])@[\p{L}\p{N}]/u.test(content)) {
      warnings.push(
        'the text has "@…" but no mentions: nobody is notified (mentions: ["Name"] makes it a Penpot mention)',
      );
    }
    if (content.length > COMMENT_MAX_LENGTH)
      throw new Error(
        `op #${i}: text is ${content.length} chars${wanted.length ? ' with mentions' : ''}; Penpot keeps at most ${COMMENT_MAX_LENGTH}`,
      );
    return { content, mentions: ids, names };
  }

  /** Active members of the file's team (who can be mentioned). */
  private teamMembers(): Promise<TeamMember[]> {
    return (this.members ??= fetchFileTeam(this.token, this.file.id)
      .then((t) => fetchTeamMembers(this.token, t.id))
      .then((ms) => ms.filter((m) => m.isActive !== false)));
  }

  /** Comments in a thread after the earlier ops of this call; `delta` updates it. */
  private count(key: string, thread: CommentThread | undefined, delta = 0): number {
    const n = (this.counts.get(key) ?? Math.max(1, thread?.countComments ?? 1)) + delta;
    this.counts.set(key, n);
    return n;
  }

  async prepare(op: Op, i: number, steps: readonly Step[]): Promise<Step> {
    const base = { index: i, op: op.op, warnings: [] as string[] };
    const token = this.token;
    const threadOf = async () => {
      const ref = await this.thread(op['thread'], i, steps);
      if (!('pending' in ref)) {
        const t = ref.thread;
        return {
          label: `#${t.seqn}`,
          pageId: t.pageId as string | undefined,
          key: t.id,
          name: () => `#${t.seqn}`,
          get: () => t,
          thread: t,
        };
      }
      const step = ref.pending;
      const get = (): CommentThread => {
        const c = step.created;
        if (!c?.id) throw new Error(`thread $${step.index} was not created`);
        return { id: c.id, seqn: c.seqn ?? 0, countComments: 1 } as CommentThread;
      };
      return {
        label: `$${step.index}`,
        pageId: step.pageId,
        key: `$${step.index}`,
        name: () => `#${get().seqn}`,
        get,
        thread: undefined,
      };
    };
    switch (op.op) {
      case 'create':
        return this.prepareCreate(op, i, base);
      case 'reply': {
        const t = await threadOf();
        const body = await this.body(op['text'], op['mentions'], i, base.warnings);
        const tag = mentionTag(body.names);
        const n = this.count(t.key, t.thread, 1);
        return {
          ...base,
          pageId: t.pageId,
          plan: `reply on thread ${t.label} (comment ${t.label}.${n})${tag}`,
          run: async () => {
            const thread = t.get();
            const c = await createComment(token, { threadId: thread.id, ...body });
            knownComments.set(c.id, thread.id);
            return {
              line: `comment #${thread.seqn}.${n} ${c.id} on thread #${thread.seqn}${tag}`,
              inverse: {
                op: 'delete',
                threadId: thread.id,
                seqn: thread.seqn,
                commentId: c.id,
                content: body.content,
              },
            };
          },
        };
      }
      case 'resolve':
      case 'reopen': {
        const t = await threadOf();
        const resolved = op.op === 'resolve';
        // the state after the earlier ops of this call (a created thread starts open)
        const key = t.key;
        const before = this.resolved.get(key) ?? !!t.thread?.isResolved;
        this.resolved.set(key, resolved);
        const already = before === resolved;
        return {
          ...base,
          pageId: t.pageId,
          plan: already
            ? `leave thread ${t.label} (already ${state(resolved)})`
            : `${op.op} thread ${t.label}`,
          run: async () => {
            if (already)
              return { line: `thread ${t.name()} already ${state(resolved)}: nothing sent` };
            const thread = t.get();
            await setThreadResolved(token, thread.id, resolved);
            return {
              line: `thread ${t.name()} ${state(resolved)}`,
              inverse: {
                op: resolved ? 'reopen' : 'resolve',
                threadId: thread.id,
                seqn: thread.seqn,
              },
            };
          },
        };
      }
      case 'edit': {
        const c = await this.comment(String(op['comment']), i);
        await this.mine(c.comment.ownerId, `comment #${c.thread.seqn}.${c.n}`, i);
        const body = await this.body(op['text'], op['mentions'], i, base.warnings);
        const ref = `#${c.thread.seqn}.${c.n}`;
        const prevContent = this.contents.get(c.comment.id) ?? c.comment.content;
        const was = excerpt(previousBody(prevContent).text);
        this.contents.set(c.comment.id, body.content);
        return {
          ...base,
          pageId: c.thread.pageId,
          plan: `edit comment ${ref} (currently "${was}")${mentionTag(body.names)}`,
          run: async () => {
            await updateComment(token, { id: c.comment.id, ...body });
            return {
              line: `comment ${ref} ${c.comment.id} edited (was "${was}")${mentionTag(body.names)}`,
              inverse: {
                op: 'edit',
                threadId: c.thread.id,
                seqn: c.thread.seqn,
                commentId: c.comment.id,
                from: body.content,
                to: prevContent,
              },
            };
          },
        };
      }
      case 'delete': {
        const c = await this.comment(String(op['comment']), i);
        const ref = `#${c.thread.seqn}.${c.n}`;
        if (c.n === 1)
          throw new Error(
            `op #${i}: ${ref} is the first comment of thread #${c.thread.seqn}: delete-thread removes the thread`,
          );
        await this.mine(c.comment.ownerId, `comment ${ref}`, i);
        this.count(c.thread.id, c.thread, -1);
        const content = this.contents.get(c.comment.id) ?? c.comment.content;
        const was = excerpt(previousBody(content).text);
        return {
          ...base,
          pageId: c.thread.pageId,
          plan: `delete comment ${ref} ${c.comment.id} ("${was}")`,
          run: async () => {
            await deleteComment(token, c.comment.id);
            return {
              line: `comment ${ref} ${c.comment.id} deleted (was "${was}")`,
              inverse: {
                op: 'restore',
                threadId: c.thread.id,
                seqn: c.thread.seqn,
                commentId: c.comment.id,
                content,
              },
            };
          },
        };
      }
      case 'delete-thread': {
        const t = await threadOf();
        if (t.thread) await this.mine(t.thread.ownerId, `thread #${t.thread.seqn}`, i);
        const n = this.count(t.key, t.thread);
        const many = `${n} comment${n === 1 ? '' : 's'}`;
        return {
          ...base,
          pageId: t.pageId,
          plan: `delete thread ${t.label} (${many})`,
          run: async () => {
            const thread = t.get();
            // what undo posts again: the thread and its comments as they are now
            const [row, list] = await Promise.all([
              fetchCommentThreads(token, this.file.id).then((ts) =>
                ts.find((x) => x.id === thread.id),
              ),
              fetchComments(token, thread.id),
            ]);
            await deleteCommentThread(token, thread.id);
            return {
              line: `thread ${t.name()} deleted with its ${many}`,
              ...(row && {
                inverse: {
                  op: 'restore-thread' as const,
                  threadId: thread.id,
                  seqn: row.seqn,
                  pageId: row.pageId,
                  position: row.position,
                  frameId: row.frameId ?? ROOT_ID,
                  resolved: row.isResolved,
                  comments: sortByDate(list).map((c) => ({
                    id: c.id,
                    content: c.content,
                    ownerId: c.ownerId,
                    ...(c.ownerFullname ? { ownerName: c.ownerFullname } : {}),
                  })),
                },
              }),
            };
          },
        };
      }
      default:
        throw new Error(`op #${i}: unknown op ${op.op}`);
    }
  }

  private async prepareCreate(
    op: Op,
    i: number,
    base: { index: number; op: string; warnings: string[] },
  ): Promise<Step> {
    const file = this.file;
    let shapeId = op['shapeId'] as string | undefined;
    let pageId: string;
    if (op['selector'] !== undefined) {
      const hit = await selectOne({
        fileId: file.id,
        pageId: this.pageArg,
        selector: op['selector'] as Record<string, unknown>,
      });
      shapeId = hit.shapeId;
      pageId = hit.pageId;
    } else if (shapeId) {
      pageId = pageForShapes(
        file,
        this.pageArg,
        [shapeId],
        this.ids.pageId ?? viewerPageOf(this.ids, file.id),
      ).pageId;
    } else {
      pageId = pageOf(file, this.ids.pageId);
    }
    const page = await this.page(pageId);
    const x = op['x'] as number | undefined;
    const y = op['y'] as number | undefined;
    // `at` with x/y, or without a layer: the point given wins
    if (op['at'] !== undefined && x !== undefined)
      base.warnings.push(
        `at ignored: ${shapeId ? "x/y (px from the layer's top-left) place the pin" : 'without a layer x/y are the page point of the pin'}`,
      );
    let pin;
    if (shapeId) {
      if (shapeId === ROOT_ID)
        throw new Error(`op #${i}: pin a layer, not the page root (or give x and y)`);
      if (!page.objects[shapeId])
        throw new Error(`op #${i}: layer ${shapeId} is not on page "${pageName(file, pageId)}"`);
      pin = pinOnShape(
        page,
        shapeId,
        x !== undefined && y !== undefined
          ? { offset: { x, y } }
          : { at: op['at'] as PinPlacement | undefined },
      );
      if (!pin) throw new Error(`op #${i}: layer ${shapeId} has no geometry to pin a comment on`);
      if (!pin.onTarget)
        base.warnings.push(
          `layer "${page.objects[shapeId]!.name}" does not show at the pin (hidden, covered or clipped): get_comments maps it to ${describeAnchor(pin.anchor)}`,
        );
    } else {
      pin = pinAt(page, { x: x!, y: y! });
    }
    const body = await this.body(op['text'], op['mentions'], i, base.warnings);
    const board =
      pin.frameId === ROOT_ID
        ? 'the canvas'
        : `board "${page.objects[pin.frameId]?.name ?? pin.frameId}"`;
    const where = `pin (${pin.position.x}, ${pin.position.y}) on ${describeAnchor(pin.anchor)}, filed under ${board}`;
    const tag = mentionTag(body.names);
    const step: Step = {
      ...base,
      pageId,
      plan: `create a thread on page "${pageName(file, pageId)}" · ${where}${tag}`,
      run: async () => {
        const t = await createCommentThread(this.token, {
          fileId: file.id,
          pageId,
          position: pin.position,
          frameId: pin.frameId,
          ...body,
        });
        step.created = { id: t.id, seqn: t.seqn };
        if (t.commentId) knownComments.set(t.commentId, t.id);
        return {
          line: `thread #${t.seqn} ${t.id} · comment #${t.seqn}.1 · page "${pageName(file, pageId)}" · ${where}${tag}`,
          inverse: {
            op: 'delete-thread',
            threadId: t.id,
            seqn: t.seqn,
            resolved: false,
            comments: [{ id: t.commentId, content: body.content }],
          },
        };
      },
    };
    return step;
  }
}

const state = (resolved: boolean) => (resolved ? 'resolved' : 'open');

const mentionTag = (names: string[]) =>
  names.length ? ` · mentions ${names.map((n) => `@${n}`).join(' ')}` : '';

/** A comment's content as `edit` fields that write it back: `@Name` in text + `mentions` ids. */
export function previousBody(content: string): { text: string; mentions: string[] } {
  const mentions = [...content.matchAll(/@\[[^\]]*\]\(([^)]*)\)/g)].map((m) => m[1]!);
  return {
    text: content.replace(/@\[([^\]]*)\]\([^)]*\)/g, '@$1'),
    mentions: [...new Set(mentions)],
  };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Put `markup` where the text says `@<name>`: the longest of `names` (the
 * member's full name, then what was passed in `mentions`) found
 * case-insensitively and followed by a non-word character, matched on the
 * original string. Not found: `markup` goes first.
 */
export function placeMention(content: string, names: readonly string[], markup: string): string {
  const candidates = [...new Set(names.filter(Boolean))].sort((a, b) => b.length - a.length);
  for (const name of candidates) {
    const m = new RegExp(`@${escapeRe(name)}(?![\\p{L}\\p{N}_])`, 'iu').exec(content);
    if (m) return content.slice(0, m.index) + markup + content.slice(m.index + m[0].length);
  }
  return `${markup} ${content}`;
}

function describeAnchor(a: CommentAnchor): string {
  if (a.kind === 'shape' && a.path) return `"${a.path}"`;
  return a.nearBoards?.length ? `the canvas next to "${a.nearBoards[0]!.name}"` : 'the canvas';
}

function memberName(m: TeamMember): string {
  return m.fullname || m.name || m.email || m.id;
}

/** A team member by id, email, or whole name (case-insensitive), else a unique name prefix. */
export function matchMember(
  members: readonly TeamMember[],
  wanted: string,
): { member?: TeamMember; why?: string } {
  const w = wanted.trim().replace(/^@/, '').toLowerCase();
  const exact = members.filter(
    (m) =>
      m.id.toLowerCase() === w ||
      m.email?.toLowerCase() === w ||
      m.fullname?.toLowerCase() === w ||
      m.name?.toLowerCase() === w,
  );
  if (exact.length === 1) return { member: exact[0] };
  if (exact.length > 1) return { why: `matches ${exact.length} team members; use an email or id` };
  const prefix = members.filter((m) => memberName(m).toLowerCase().startsWith(w));
  if (prefix.length === 1) return { member: prefix[0] };
  return {
    why: prefix.length
      ? `matches ${prefix.length} team members; use the whole name, an email or id`
      : "is not a member of the file's team",
  };
}
