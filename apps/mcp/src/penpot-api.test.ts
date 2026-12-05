import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PenpotApiError, PenpotNetworkError } from '@penpot-tools/penpot-edit';
import { CLIENT_NAME } from './client-name.ts';
import {
  createComment,
  createCommentThread,
  deleteComment,
  deleteCommentThread,
  fetchCommentThreads,
  setThreadResolved,
  updateComment,
} from './penpot-api.ts';

interface Sent {
  url: string;
  method?: string;
  headers: Record<string, string>;
  body?: unknown;
}

let sent: Sent[];
let reply: () => Response | Promise<Response>;

beforeEach(() => {
  sent = [];
  reply = () => new Response('null', { status: 200 });
  vi.stubEnv('PENPOT_BASE_URL', 'https://penpot.test/');
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    sent.push({
      url,
      method: init.method,
      headers: init.headers as Record<string, string>,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    return reply();
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('penpot-api comment calls', () => {
  it('every call carries the token, x-client and JSON, to /api/rpc/command/<method>', async () => {
    reply = () =>
      new Response(JSON.stringify({ id: 't1', seqn: 4, commentId: 'c1' }), { status: 200 });
    const t = await createCommentThread('tok', {
      fileId: 'f',
      pageId: 'p',
      position: { x: 1, y: 2 },
      frameId: 'b',
      content: 'hi',
    });
    expect(t).toEqual({ id: 't1', seqn: 4, commentId: 'c1' });
    expect(sent[0]).toEqual({
      url: 'https://penpot.test/api/rpc/command/create-comment-thread',
      method: 'POST',
      headers: {
        Authorization: 'Token tok',
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'x-client': CLIENT_NAME,
      },
      body: {
        fileId: 'f',
        pageId: 'p',
        position: { x: 1, y: 2 },
        frameId: 'b',
        content: 'hi',
        mentions: [],
      },
    });
  });

  it('sends the RPC bodies comments.clj expects', async () => {
    await createComment('tok', { threadId: 't', content: 'r', mentions: ['u'] });
    await setThreadResolved('tok', 't', true);
    await updateComment('tok', { id: 'c', content: 'e' });
    await deleteComment('tok', 'c');
    await deleteCommentThread('tok', 't');
    expect(sent.map((s) => [s.url.split('/').pop(), s.body])).toEqual([
      ['create-comment', { threadId: 't', content: 'r', mentions: ['u'] }],
      ['update-comment-thread', { id: 't', isResolved: true }],
      ['update-comment', { id: 'c', content: 'e', mentions: [] }],
      ['delete-comment', { id: 'c' }],
      ['delete-comment-thread', { id: 't' }],
    ]);
  });

  it('errors are PenpotApiError (typed body) or PenpotNetworkError', async () => {
    reply = () =>
      new Response(JSON.stringify({ type: 'validation', code: 'not-allowed' }), { status: 400 });
    const err = await updateComment('tok', { id: 'c', content: 'x' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PenpotApiError);
    expect(err).toMatchObject({ method: 'update-comment', status: 400, code: 'not-allowed' });

    reply = () => new Response('gateway down', { status: 502 });
    await expect(fetchCommentThreads('tok', 'f')).rejects.toThrow(/502.*gateway down/);

    reply = () => {
      throw new TypeError('fetch failed');
    };
    await expect(deleteComment('tok', 'c')).rejects.toBeInstanceOf(PenpotNetworkError);
  });
});
