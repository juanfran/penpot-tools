import type { Comment, CommentThread } from '@penpot-tools/converter/types';
import { CLIENT_NAME } from './client-name.ts';
import { readStateSync } from './state.ts';

const DEFAULT_BASE = 'https://design.penpot.app';

/**
 * Penpot instance to talk to: `PENPOT_BASE_URL`, else the one the viewer
 * logged into (state file), else design.penpot.app. Read on every call so a
 * re-login in the viewer takes effect without restarting the MCP.
 */
export function getPenpotBase(): string {
  const base = process.env['PENPOT_BASE_URL'] ?? readStateSync().baseUrl ?? DEFAULT_BASE;
  return base.replace(/\/+$/, '');
}

function rpcUrl(method: string): string {
  return `${getPenpotBase()}/api/rpc/command/${method}`;
}

async function rpcJson<T>(token: string, method: string, body: unknown): Promise<T> {
  const res = await fetch(rpcUrl(method), {
    method: 'POST',
    headers: {
      Authorization: `Token ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'x-client': CLIENT_NAME,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Penpot ${method} failed (${res.status}): ${text}`);
  }
  return (await res.json()) as T;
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
