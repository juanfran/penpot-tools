/**
 * In-process fake of the Penpot HTTP API, for tool-level tests. It speaks
 * the RPC commands the MCP tools use, keeps one file in memory (applying
 * `add-obj` / `mod-obj` / `del-obj` the way Penpot does), and records every
 * request so a test can assert on what a tool sent.
 *
 * It models Penpot's observable behaviour, not its code:
 *   - `Authorization: Token <token>` is checked; a wrong token gets 401.
 *   - A token configured as `kind: 'mcp'` gets 403 `token-auth-required` on
 *     every command (what Penpot does with MCP-issued tokens).
 *   - `canEdit: false` (Viewer role) answers `update-file` with 404
 *     `object-not-found`, like Penpot's edition check.
 *   - `mod-obj` on a missing shape is a silent no-op, like Penpot.
 *   - The `revn` sent with `update-file` is not checked (Penpot accepts a
 *     stale one); the file's revn is bumped on every update.
 *
 * Answers are JSON. A transit+json `update-file` is recorded raw and answered
 * in transit, without applying it.
 */
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export const ROOT_FRAME_ID = '00000000-0000-0000-0000-000000000000';

export type FakeShape = Record<string, unknown> & {
  id: string;
  type: string;
  name?: string;
  parentId?: string;
  frameId?: string;
  shapes?: string[];
};

export interface FakePage {
  id: string;
  name: string;
  objects: Record<string, FakeShape>;
}

export interface FakeFile {
  id: string;
  name: string;
  revn: number;
  vern: number;
  projectId: string;
  teamId: string;
  pages: string[];
  pagesIndex: Record<string, FakePage>;
}

export interface RecordedRequest {
  /** RPC command name (`update-file`, `get-page`...). */
  command: string;
  httpMethod: string;
  path: string;
  query: Record<string, string>;
  contentType: string;
  headers: Record<string, string>;
  /** Parsed JSON body, multipart fields, or the raw text for anything else. */
  body: unknown;
  status: number;
}

export interface FakeReply {
  status: number;
  body?: unknown;
  /** Defaults to application/json. A list sends the header once per value. */
  contentType?: string | string[];
  /** Extra response headers. */
  headers?: Record<string, string>;
}

export type FakeHandler = (req: RecordedRequest) => FakeReply | undefined;

export interface FakePenpotOptions {
  token?: string;
  /** How Penpot treats the token: personal (default) or an MCP-issued one. */
  tokenKind?: 'personal' | 'mcp';
  /** The profile's edit rights on the file's team (false = Viewer role). */
  canEdit?: boolean;
  fileId?: string;
  pageId?: string;
  /** Shapes added to the page, on top of the root frame. */
  shapes?: FakeShape[];
}

/** A comment thread as the fake stores it (Penpot's `comment_thread` row). */
export interface FakeThread {
  id: string;
  fileId: string;
  pageId: string;
  seqn: number;
  position: { x: number; y: number };
  frameId: string;
  ownerId: string;
  isResolved: boolean;
  createdAt: string;
  mentions: string[];
}

export interface FakeComment {
  id: string;
  threadId: string;
  ownerId: string;
  content: string;
  createdAt: string;
  mentions: string[];
}

export interface FakeProfile {
  id: string;
  email: string;
  fullname: string;
  /** `get-team-members` row flag (false: deactivated account). */
  isActive?: boolean;
}

/**
 * Comments as Penpot's comment RPCs keep them (comments.clj): threads
 * numbered per file, only the author edits or deletes (`validation`
 * `not-allowed`), anyone who can read the file comments.
 */
export interface FakeComments {
  threads: FakeThread[];
  comments: FakeComment[];
  /** The token's profile (`get-profile`). */
  profile: FakeProfile;
  /** `get-team-members` (the profile first). */
  members: FakeProfile[];
  /** A thread by someone (default: another member), with its first comment. */
  addThread(args: {
    content: string;
    position?: { x: number; y: number };
    ownerId?: string;
    pageId?: string;
    resolved?: boolean;
  }): FakeThread;
}

export interface FakePenpot {
  url: string;
  token: string;
  fileId: string;
  pageId: string;
  file: FakeFile;
  comments: FakeComments;
  /** Every request received, in order. */
  requests: RecordedRequest[];
  /** Every change sent through JSON `update-file`, in order. */
  changes: Array<Record<string, unknown>>;
  /** Requests for one command. */
  calls(command: string): RecordedRequest[];
  /** Override a command's answer; return undefined to fall through. */
  on(command: string, handler: FakeHandler): void;
  page(pageId?: string): FakePage;
  close(): Promise<void>;
}

const ANONYMOUS_PROFILE = { id: ROOT_FRAME_ID, fullname: 'Anonymous User' };

function rootFrame(): FakeShape {
  return {
    id: ROOT_FRAME_ID,
    type: 'frame',
    name: 'Root Frame',
    parentId: ROOT_FRAME_ID,
    frameId: ROOT_FRAME_ID,
    x: 0,
    y: 0,
    width: 0.01,
    height: 0.01,
    shapes: [],
  };
}

function makeFile(opts: FakePenpotOptions): FakeFile {
  const fileId = opts.fileId ?? randomUUID();
  const pageId = opts.pageId ?? randomUUID();
  const objects: Record<string, FakeShape> = { [ROOT_FRAME_ID]: rootFrame() };
  for (const shape of opts.shapes ?? []) {
    const parentId = shape.parentId ?? ROOT_FRAME_ID;
    objects[shape.id] = { parentId, frameId: ROOT_FRAME_ID, ...shape };
    objects[parentId]?.shapes?.push(shape.id);
  }
  return {
    id: fileId,
    name: 'Fake file',
    revn: 1,
    vern: 0,
    projectId: randomUUID(),
    teamId: randomUUID(),
    pages: [pageId],
    pagesIndex: { [pageId]: { id: pageId, name: 'Page 1', objects } },
  };
}

function applyChange(file: FakeFile, change: Record<string, unknown>): void {
  const page = file.pagesIndex[String(change['pageId'])];
  if (!page) return;
  const objects = page.objects;
  switch (change['type']) {
    case 'add-obj': {
      const obj = change['obj'] as FakeShape | undefined;
      if (!obj?.id) return;
      const parentId = String(change['parentId'] ?? obj.parentId ?? ROOT_FRAME_ID);
      objects[obj.id] = { ...obj, parentId, frameId: String(change['frameId'] ?? obj.frameId) };
      const parent = objects[parentId];
      if (parent) {
        const shapes = (parent.shapes ??= []);
        const index = typeof change['index'] === 'number' ? change['index'] : shapes.length;
        shapes.splice(index, 0, obj.id);
      }
      return;
    }
    case 'mod-obj': {
      const shape = objects[String(change['id'])];
      if (!shape) return; // Penpot ignores mod-obj on a missing shape.
      for (const op of (change['operations'] as Array<Record<string, unknown>>) ?? []) {
        if (op['type'] === 'set') shape[String(op['attr'])] = op['val'];
      }
      return;
    }
    case 'del-obj': {
      const id = String(change['id']);
      const shape = objects[id];
      if (!shape) return;
      const drop = (sid: string) => {
        for (const child of objects[sid]?.shapes ?? []) drop(child);
        delete objects[sid];
      };
      const parent = shape.parentId ? objects[shape.parentId] : undefined;
      if (parent?.shapes) parent.shapes = parent.shapes.filter((s) => s !== id);
      drop(id);
      return;
    }
    default:
      // reg-objects, mov-objects, token changes...: recorded, not modelled.
      return;
  }
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

async function parseBody(raw: Buffer, contentType: string): Promise<unknown> {
  if (raw.length === 0) return undefined;
  if (contentType.startsWith('application/json')) {
    try {
      return JSON.parse(raw.toString('utf8'));
    } catch {
      return raw.toString('utf8');
    }
  }
  if (contentType.startsWith('multipart/form-data')) {
    const form = await new Response(new Uint8Array(raw), {
      headers: { 'content-type': contentType },
    }).formData();
    const fields: Record<string, unknown> = {};
    for (const [key, value] of form.entries()) {
      fields[key] =
        typeof value === 'string'
          ? value
          : { filename: value.name, type: value.type, size: value.size };
    }
    return fields;
  }
  return raw.toString('utf8');
}

function send(res: ServerResponse, reply: FakeReply): void {
  const contentType = reply.contentType ?? 'application/json';
  const payload =
    reply.body === undefined
      ? ''
      : typeof reply.body === 'string' || Buffer.isBuffer(reply.body)
        ? reply.body
        : JSON.stringify(reply.body);
  // a list sends the header once per value (as some proxies do)
  res.setHeader('content-type', contentType);
  for (const [k, v] of Object.entries(reply.headers ?? {})) res.setHeader(k, v);
  res.writeHead(reply.status);
  res.end(payload);
}

const COMMAND_RE = /^\/api\/(?:rpc\/command|main\/methods)\/([a-z0-9-]+)\/?$/;

export async function startFakePenpot(opts: FakePenpotOptions = {}): Promise<FakePenpot> {
  const token = opts.token ?? `fake-token-${randomUUID()}`;
  const file = makeFile(opts);
  const requests: RecordedRequest[] = [];
  const changes: Array<Record<string, unknown>> = [];
  const overrides = new Map<string, FakeHandler[]>();
  const profile = { id: randomUUID(), email: 'designer@example.test', fullname: 'Fake Designer' };
  let clock = Date.parse('2026-11-01T10:00:00Z');
  const now = () => new Date((clock += 1000)).toISOString();
  const comments: FakeComments = {
    threads: [],
    comments: [],
    profile,
    members: [
      profile,
      { id: randomUUID(), email: 'ana@example.test', fullname: 'Ana García' },
      { id: randomUUID(), email: 'bo@example.test', fullname: 'Bo Chen' },
    ],
    addThread: (a) =>
      newThread(a.ownerId ?? comments.members[1]!.id, {
        pageId: a.pageId ?? file.pages[0]!,
        position: a.position ?? { x: 10, y: 10 },
        frameId: ROOT_FRAME_ID,
        content: a.content,
        resolved: a.resolved,
      }),
  };
  let threadSeqn = 0;
  function newThread(
    ownerId: string,
    a: {
      pageId: string;
      position: { x: number; y: number };
      frameId: string;
      content: string;
      mentions?: string[];
      resolved?: boolean;
    },
  ): FakeThread & { commentId: string } {
    const createdAt = now();
    const thread: FakeThread = {
      id: randomUUID(),
      fileId: file.id,
      pageId: a.pageId,
      // the file's counter: numbers are not reused after a delete (comments.clj)
      seqn: ++threadSeqn,
      position: a.position,
      frameId: a.frameId,
      ownerId,
      isResolved: !!a.resolved,
      createdAt,
      mentions: a.mentions ?? [],
    };
    comments.threads.push(thread);
    const comment: FakeComment = {
      id: randomUUID(),
      threadId: thread.id,
      ownerId,
      content: a.content,
      createdAt,
      mentions: a.mentions ?? [],
    };
    comments.comments.push(comment);
    return { ...thread, commentId: comment.id };
  }
  const fullname = (id: string) => comments.members.find((m) => m.id === id)?.fullname;
  const threadRow = (t: FakeThread) => {
    const cs = comments.comments.filter((c) => c.threadId === t.id);
    return {
      ...t,
      ownerFullname: fullname(t.ownerId),
      content: cs[0]?.content ?? '',
      countComments: cs.length,
      modifiedAt: t.createdAt,
    };
  };
  const notAllowed: FakeReply = {
    status: 400,
    body: { type: 'validation', code: 'not-allowed' },
  };

  const answer = (rec: RecordedRequest, authHeader: string | undefined): FakeReply => {
    for (const handler of overrides.get(rec.command) ?? []) {
      const reply = handler(rec);
      if (reply) return reply;
    }

    const authed = authHeader === `Token ${token}`;
    if (authed && opts.tokenKind === 'mcp') {
      return {
        status: 403,
        body: {
          type: 'authorization',
          code: 'token-auth-required',
          hint: 'access token authentication required for this endpoint',
        },
      };
    }
    if (rec.command === 'get-profile') {
      return { status: 200, body: authed ? profile : ANONYMOUS_PROFILE };
    }
    if (!authed) {
      return {
        status: 401,
        body: {
          type: 'authentication',
          code: 'authentication-required',
          hint: 'authentication required for this endpoint',
        },
      };
    }

    const params = { ...rec.query, ...(rec.body as Record<string, unknown> | undefined) };
    const fileParam = String(params['id'] ?? params['fileId'] ?? params['file-id'] ?? '');
    const notFound: FakeReply = {
      status: 404,
      body: { type: 'not-found', code: 'object-not-found', hint: 'not found' },
    };

    switch (rec.command) {
      case 'get-file': {
        if (fileParam !== file.id) return notFound;
        return {
          status: 200,
          body: {
            id: file.id,
            name: file.name,
            revn: file.revn,
            vern: file.vern,
            projectId: file.projectId,
            features: [],
            data: { id: file.id, pages: file.pages, pagesIndex: file.pagesIndex },
            permissions: {
              type: 'membership',
              isOwner: false,
              isAdmin: false,
              canEdit: opts.canEdit !== false,
              canRead: true,
            },
          },
        };
      }
      case 'get-project-files': {
        if (String(params['projectId'] ?? params['project-id']) !== file.projectId) return notFound;
        const { id, name, revn, vern, projectId } = file;
        return { status: 200, body: [{ id, name, revn, vern, projectId, modifiedAt: now() }] };
      }
      case 'get-page': {
        if (fileParam !== file.id) return notFound;
        const pageId = String(params['pageId'] ?? params['page-id'] ?? file.pages[0]);
        const page = file.pagesIndex[pageId];
        return page ? { status: 200, body: page } : notFound;
      }
      case 'get-team': {
        if (params['file-id'] !== undefined && fileParam !== file.id) return notFound;
        return {
          status: 200,
          body: {
            id: file.teamId,
            name: 'Fake team',
            permissions: {
              type: 'membership',
              isOwner: false,
              isAdmin: false,
              canEdit: opts.canEdit !== false,
            },
          },
        };
      }
      case 'update-file': {
        if (fileParam !== file.id && !rec.contentType.includes('transit')) return notFound;
        if (opts.canEdit === false) return notFound;
        file.revn += 1;
        if (rec.contentType.includes('transit')) {
          return {
            status: 200,
            contentType: 'application/transit+json',
            body: `["^ ","~:revn",${file.revn}]`,
          };
        }
        for (const change of (params['changes'] as Array<Record<string, unknown>>) ?? []) {
          changes.push(change);
          applyChange(file, change);
        }
        return { status: 200, body: { revn: file.revn, lagged: [] } };
      }
      case 'get-comment-threads':
        if (fileParam !== file.id) return notFound;
        return { status: 200, body: comments.threads.map(threadRow) };
      case 'get-comments': {
        const t = comments.threads.find((x) => x.id === params['threadId']);
        if (!t) return notFound;
        const rows = comments.comments
          .filter((c) => c.threadId === t.id)
          .map((c) => ({ ...c, fileId: file.id, ownerFullname: fullname(c.ownerId) }));
        return { status: 200, body: rows };
      }
      case 'create-comment-thread': {
        if (fileParam !== file.id) return notFound;
        const content = String(params['content'] ?? '');
        if (content.length > 750) return { status: 400, body: { type: 'validation' } };
        const t = newThread(profile.id, {
          pageId: String(params['pageId']),
          position: params['position'] as { x: number; y: number },
          frameId: String(params['frameId']),
          content,
          mentions: params['mentions'] as string[],
        });
        return { status: 200, body: { ...t, ownerFullname: profile.fullname } };
      }
      case 'create-comment': {
        const t = comments.threads.find((x) => x.id === params['threadId']);
        if (!t) return notFound;
        const c: FakeComment = {
          id: randomUUID(),
          threadId: t.id,
          ownerId: profile.id,
          content: String(params['content'] ?? ''),
          createdAt: now(),
          mentions: (params['mentions'] as string[]) ?? [],
        };
        comments.comments.push(c);
        return { status: 200, body: { ...c, fileId: file.id } };
      }
      case 'update-comment-thread': {
        const t = comments.threads.find((x) => x.id === params['id']);
        if (!t) return notFound;
        t.isResolved = params['isResolved'] === true;
        return { status: 200, body: null };
      }
      case 'update-comment': {
        const c = comments.comments.find((x) => x.id === params['id']);
        if (!c) return notFound;
        if (c.ownerId !== profile.id) return notAllowed;
        c.content = String(params['content'] ?? '');
        c.mentions = (params['mentions'] as string[]) ?? [];
        return { status: 200, body: null };
      }
      case 'delete-comment': {
        const c = comments.comments.find((x) => x.id === params['id']);
        if (!c) return notFound;
        if (c.ownerId !== profile.id) return notAllowed;
        comments.comments = comments.comments.filter((x) => x !== c);
        return { status: 200, body: null };
      }
      case 'delete-comment-thread': {
        const t = comments.threads.find((x) => x.id === params['id']);
        if (!t) return notFound;
        if (t.ownerId !== profile.id) return notAllowed;
        comments.threads = comments.threads.filter((x) => x !== t);
        comments.comments = comments.comments.filter((x) => x.threadId !== t.id);
        return { status: 200, body: null };
      }
      case 'get-team-members':
        return { status: 200, body: comments.members.map((m) => ({ ...m, name: m.fullname })) };
      case 'upload-file-media-object': {
        if (fileParam !== file.id) return notFound;
        return {
          status: 200,
          body: {
            id: randomUUID(),
            name: String(params['name'] ?? 'image'),
            mtype: 'image/png',
            width: 1,
            height: 1,
          },
        };
      }
      default:
        return {
          status: 400,
          body: { type: 'restriction', code: 'not-implemented-in-fake', command: rec.command },
        };
    }
  };

  const server: Server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://fake');
      const match = COMMAND_RE.exec(url.pathname);
      const contentType = String(req.headers['content-type'] ?? '');
      const raw = await readBody(req);
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        if (k === 'authorization') continue; // never keep the token in records
        headers[k] = Array.isArray(v) ? v.join(', ') : String(v ?? '');
      }
      const rec: RecordedRequest = {
        command: match?.[1] ?? '',
        httpMethod: req.method ?? 'GET',
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        contentType,
        headers,
        body: await parseBody(raw, contentType),
        status: 0,
      };
      // other paths (assets…): only what a test registered with on('', …)
      const other = () => {
        for (const handler of overrides.get('') ?? []) {
          const r = handler(rec);
          if (r) return r;
        }
        return { status: 404, body: '' };
      };
      const reply = match ? answer(rec, req.headers.authorization) : other();
      rec.status = reply.status;
      requests.push(rec);
      send(res, reply);
    })().catch((err: unknown) => {
      send(res, { status: 500, body: { type: 'internal', message: String(err) } });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    token,
    fileId: file.id,
    pageId: file.pages[0]!,
    file,
    comments,
    requests,
    changes,
    calls: (command) => requests.filter((r) => r.command === command),
    on: (command, handler) => {
      overrides.set(command, [...(overrides.get(command) ?? []), handler]);
    },
    page: (pageId) => file.pagesIndex[pageId ?? file.pages[0]!]!,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
