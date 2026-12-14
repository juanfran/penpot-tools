/**
 * The plain JSON RPC calls the MCP makes outside the engine's `PenpotClient`:
 * comment threads (read and write) and the profile / team lookups they
 * need. Every request carries the token and the `x-client` header, and goes
 * through the engine's `fetchCommand` (a command a CDN refuses on the rpc
 * route is sent to `/api/main/methods/`); errors
 * are `PenpotApiError` / `PenpotNetworkError`, like the engine's, so
 * `guard()` explains them the same way.
 */
import {
  fetchCommand,
  PenpotApiError,
  PenpotNetworkError,
  sniffImageType,
} from '@penpot-tools/penpot-edit';
import type { Comment, CommentThread, GeomPoint } from '@penpot-tools/converter/types';
import { CLIENT_NAME } from './client-name.ts';
import { readStateSync } from './state.ts';

const DEFAULT_BASE = 'https://design.penpot.app';
const RPC_TIMEOUT_MS = 30_000;

/**
 * Penpot instance to talk to: `PENPOT_BASE_URL`, else the one the viewer
 * logged into (state file), else design.penpot.app. Read on every call so a
 * re-login in the viewer takes effect without restarting the MCP.
 */
export function getPenpotBase(): string {
  const base = process.env['PENPOT_BASE_URL'] ?? readStateSync().baseUrl ?? DEFAULT_BASE;
  return base.replace(/\/+$/, '');
}

async function answer<T>(method: string, res: Response): Promise<T> {
  const text = await res.text().catch(() => '');
  if (!res.ok) {
    let body: Record<string, unknown> | string = text;
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      /* keep the text */
    }
    throw new PenpotApiError(method, res.status, body);
  }
  return (text ? JSON.parse(text) : null) as T;
}

async function rpcJson<T>(token: string, method: string, body: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetchCommand(fetch, getPenpotBase(), method, {
      method: 'POST',
      headers: {
        Authorization: `Token ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'x-client': CLIENT_NAME,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
  } catch (cause) {
    throw new PenpotNetworkError(method, cause);
  }
  return answer<T>(method, res);
}

/**
 * Every comment thread on a file (all pages, resolved included). Each thread
 * carries its first comment as `content`; call `fetchComments` for replies.
 */
export async function fetchCommentThreads(token: string, fileId: string): Promise<CommentThread[]> {
  return rpcJson<CommentThread[]>(token, 'get-comment-threads', { fileId });
}

/** All comments of one thread, oldest first. */
export async function fetchComments(token: string, threadId: string): Promise<Comment[]> {
  return rpcJson<Comment[]>(token, 'get-comments', { threadId });
}

export function imageUrlFor(id: string): string {
  return `${getPenpotBase()}/assets/by-file-media-id/${id}`;
}

/**
 * The type of downloaded bytes: sniffed from the bytes (as upload_media
 * does), else the first value of `Content-Type` (a server that sends the
 * header twice reads `image/png, image/png` through fetch).
 */
export function assetMime(bytes: Uint8Array, contentType: string | null): string {
  const sniffed = sniffImageType(bytes);
  if (sniffed) return sniffed;
  const first = (contentType ?? '').split(',')[0]!.split(';')[0]!.trim().toLowerCase();
  return first === 'image/jpg' ? 'image/jpeg' : first;
}

/**
 * The bytes of a file media object (an image of a file), with the token:
 * Penpot answers `/assets/by-file-media-id/` 404 to an anonymous request
 * (2.19), so a page that loads `imageUrlFor` itself gets no image. A storage
 * redirect (S3) is followed without the token (fetch drops it across origins).
 */
export async function fetchMediaBytes(
  token: string,
  id: string,
  max: number,
  signal?: AbortSignal,
): Promise<{ buffer: Buffer; mimeType: string } | { errorText: string } | { tooBig: number }> {
  let res: Response;
  try {
    res = await fetch(imageUrlFor(encodeURIComponent(id)), {
      headers: { Authorization: `Token ${token}`, 'x-client': CLIENT_NAME },
      ...(signal ? { signal } : {}),
    });
  } catch (err) {
    return { errorText: `Penpot asset fetch failed: ${(err as Error).message}` };
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    return { errorText: `Penpot asset fetch failed (${res.status}): ${text || res.statusText}` };
  }
  const length = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(length) && length > max) {
    await res.body?.cancel().catch(() => {});
    return { tooBig: length };
  }
  const arrayBuffer = await res.arrayBuffer();
  if (arrayBuffer.byteLength > max) return { tooBig: arrayBuffer.byteLength };
  const buffer = Buffer.from(arrayBuffer);
  return { buffer, mimeType: assetMime(buffer, res.headers.get('content-type')) };
}

// ---------------------------------------------------------------------------
// Comment writes (backend/src/app/rpc/commands/comments.clj)
// ---------------------------------------------------------------------------

/** What `create-comment-thread` answers: the thread plus the id of its first comment. */
export interface CreatedThread {
  id: string;
  seqn: number;
  commentId: string;
  position?: GeomPoint;
  frameId?: string;
}

export interface CommentBody {
  /** At most 750 chars; mentions inline as `@[Full Name](profile-id)`. */
  content: string;
  /** Profile ids mentioned in `content` (Penpot emails them). */
  mentions?: string[];
}

/** A new thread pinned at `position` (page coordinates), filed under board `frameId`. */
export function createCommentThread(
  token: string,
  args: CommentBody & { fileId: string; pageId: string; position: GeomPoint; frameId: string },
): Promise<CreatedThread> {
  return rpcJson<CreatedThread>(token, 'create-comment-thread', {
    fileId: args.fileId,
    pageId: args.pageId,
    position: args.position,
    frameId: args.frameId,
    content: args.content,
    mentions: args.mentions ?? [],
  });
}

/** A reply on a thread. */
export function createComment(
  token: string,
  args: CommentBody & { threadId: string },
): Promise<{ id: string }> {
  return rpcJson<{ id: string }>(token, 'create-comment', {
    threadId: args.threadId,
    content: args.content,
    mentions: args.mentions ?? [],
  });
}

/** Resolve or reopen a thread (anyone who can comment). */
export async function setThreadResolved(
  token: string,
  threadId: string,
  resolved: boolean,
): Promise<void> {
  await rpcJson(token, 'update-comment-thread', { id: threadId, isResolved: resolved });
}

/** Replace a comment's text (its author only). */
export async function updateComment(
  token: string,
  args: CommentBody & { id: string },
): Promise<void> {
  await rpcJson(token, 'update-comment', {
    id: args.id,
    content: args.content,
    mentions: args.mentions ?? [],
  });
}

/** Delete one comment (its author only). */
export async function deleteComment(token: string, id: string): Promise<void> {
  await rpcJson(token, 'delete-comment', { id });
}

/** Delete a thread and all its comments (the thread's author only). */
export async function deleteCommentThread(token: string, id: string): Promise<void> {
  await rpcJson(token, 'delete-comment-thread', { id });
}

export interface Profile {
  id: string;
  fullname?: string;
}

/** The token's profile (who comments are posted as). */
export function fetchProfile(token: string): Promise<Profile> {
  return rpcJson<Profile>(token, 'get-profile', {});
}

export interface TeamMember {
  id: string;
  name?: string;
  fullname?: string;
  email?: string;
  isActive?: boolean;
}

/** Members of a team (who can be `@`-mentioned). */
export function fetchTeamMembers(token: string, teamId: string): Promise<TeamMember[]> {
  return rpcJson<TeamMember[]>(token, 'get-team-members', { teamId });
}

/** The team a file belongs to. */
export function fetchFileTeam(token: string, fileId: string): Promise<{ id: string }> {
  return rpcJson<{ id: string }>(token, 'get-team', { fileId });
}

// ---------------------------------------------------------------------------
// Streamed (server-sent events) commands
// ---------------------------------------------------------------------------

/** The events of a `text/event-stream` body, in order. */
export function parseEventStream(text: string): Array<{ event: string; data: unknown }> {
  const out: Array<{ event: string; data: unknown }> = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    let event = 'message';
    const data: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
    }
    if (!data.length) continue;
    const raw = data.join('\n');
    let parsed: unknown = raw;
    try {
      parsed = JSON.parse(raw);
    } catch {
      /* keep the text */
    }
    out.push({ event, data: parsed });
  }
  return out;
}

/**
 * A command Penpot answers as a stream of events (`restore-deleted-team-files`):
 * progress events, then `end` with the result or `error`. Resolves to the
 * `end` data; an `error` event throws `PenpotApiError`, like an error answer.
 */
export async function rpcEventStream<T>(token: string, method: string, body: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetchCommand(fetch, getPenpotBase(), method, {
      method: 'POST',
      headers: {
        Authorization: `Token ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'x-client': CLIENT_NAME,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS * 4),
    });
  } catch (cause) {
    throw new PenpotNetworkError(method, cause);
  }
  if (!res.ok || !(res.headers.get('content-type') ?? '').includes('event-stream'))
    return answer<T>(method, res);
  const events = parseEventStream(await res.text());
  const error = events.find((e) => e.event === 'error');
  if (error) {
    const data =
      error.data && typeof error.data === 'object'
        ? (error.data as Record<string, unknown>)
        : { hint: String(error.data) };
    throw new PenpotApiError(method, 400, data);
  }
  const end = events.find((e) => e.event === 'end');
  if (!end)
    throw new PenpotNetworkError(method, new Error('the event stream ended without a result'));
  return end.data as T;
}
