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
  /** Defaults to application/json. */
  contentType?: string;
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

export interface FakePenpot {
  url: string;
  token: string;
  fileId: string;
  pageId: string;
  file: FakeFile;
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
      : typeof reply.body === 'string'
        ? reply.body
        : JSON.stringify(reply.body);
  res.writeHead(reply.status, { 'content-type': contentType });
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
      case 'get-comments':
        return { status: 200, body: [] };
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
      const reply = match ? answer(rec, req.headers.authorization) : { status: 404, body: '' };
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
