/**
 * The web page where the user connects Penpot, served from their own computer:
 * the token goes from their browser to the state file without passing through
 * the agent's chat or a config file edited by hand.
 *
 * It listens on 127.0.0.1 only, on a port and a path nobody can guess, and
 * answers only requests that name that address (`Host`, so a web page cannot
 * reach it by pointing a domain of its own here) and, to save, that come from
 * the page itself (`Origin`). The saved token is never sent to the page.
 */
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  checkLogin,
  DEFAULT_PENPOT_URL,
  LoginError,
  normalizePenpotUrl,
  updateStateFile,
  withLogin,
} from '@penpot-tools/local-state';
import { CLIENT_NAME } from '../client-name.ts';
import { editingAllowed, fixedMode } from '../editing.ts';
import { readState } from '../state.ts';
import { connectPage } from './page.ts';

export interface Connected {
  baseUrl: string;
  name?: string;
  editing: boolean;
}

export interface ConnectServer {
  url: string;
  close(): Promise<void>;
}

const IDLE_MS = 30 * 60_000;
const MAX_BODY = 16 * 1024;

/** What the form cannot take, in the user's words. */
class FormError extends Error {
  constructor(
    message: string,
    readonly field: 'address' | 'token',
  ) {
    super(message);
  }
}

function currentBaseUrl(saved: string | undefined): { baseUrl: string; fixed: boolean } {
  const fromEnv = process.env['PENPOT_BASE_URL'];
  try {
    if (fromEnv) return { baseUrl: normalizePenpotUrl(fromEnv), fixed: true };
    if (saved) return { baseUrl: normalizePenpotUrl(saved), fixed: false };
  } catch {
    /* not an address: ask for one */
  }
  return { baseUrl: DEFAULT_PENPOT_URL, fixed: false };
}

/** Try what the form sent and save it. Throws {@link FormError}. */
async function connect(form: Record<string, unknown>): Promise<Connected> {
  const state = await readState();
  const current = currentBaseUrl(state.baseUrl);
  let baseUrl = current.baseUrl;
  if (!current.fixed) {
    try {
      baseUrl = normalizePenpotUrl(String(form['baseUrl'] ?? ''));
    } catch {
      throw new FormError(
        'That doesn’t look like a web address. Copy it from the browser tab where you use Penpot.',
        'address',
      );
    }
  }
  const sent = String(form['token'] ?? '').trim();
  const token = sent || (baseUrl === current.baseUrl ? state.token : undefined);
  if (!token) throw new FormError('Paste an access token first.', 'token');
  // a header takes no spaces, line breaks or accents: not a token, and not one to send
  if (!/^[\x21-\x7e]+$/.test(token)) {
    throw new FormError('That isn’t a Penpot token. Copy it again from Penpot.', 'token');
  }
  let name: string | undefined;
  try {
    name = (await checkLogin(baseUrl, token, { 'x-client': CLIENT_NAME })).fullname;
  } catch (err) {
    throw err instanceof LoginError ? explained(err, baseUrl) : err;
  }
  const mode = fixedMode();
  const editing = mode ? mode === 'read-write' : form['editing'] === true;
  await updateStateFile((s) => ({
    ...withLogin(s, token, baseUrl, new Date()),
    ...(mode ? {} : { editing }),
  }));
  return { baseUrl, editing, ...(name ? { name } : {}) };
}

function explained(err: LoginError, baseUrl: string): FormError {
  switch (err.problem) {
    case 'unreachable':
      return new FormError(
        `Nothing answers at ${baseUrl}. Check the address (including http:// if yours has it) and your connection.`,
        'address',
      );
    case 'not-penpot':
      return new FormError(
        `${baseUrl} answers, but not like Penpot does. Check the address.`,
        'address',
      );
    case 'mcp-key':
      return new FormError(
        'That is Penpot’s MCP key. This needs an access token: the other list on the same page.',
        'token',
      );
    case 'token-rejected':
      return new FormError(
        `Penpot (${baseUrl}) doesn’t accept that token. Copy it again, or create a new one: it may have expired or been deleted.`,
        'token',
      );
  }
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function send(res: ServerResponse, status: number, type: string, body: string, csp = ''): void {
  res.writeHead(status, {
    'Content-Type': `${type}; charset=utf-8`,
    'Content-Security-Policy': `default-src 'none'; ${csp}base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

/**
 * Start the page. It closes by itself after `idleMs` without a request, and
 * does not keep the process alive.
 */
export async function startConnectServer(opts: {
  onConnected: (c: Connected) => void;
  onClose?: () => void;
  idleMs?: number;
}): Promise<ConnectServer> {
  const path = `/${randomBytes(24).toString('base64url')}`;
  let hosts: string[] = [];

  const server = createServer((req, res) => {
    idle.refresh();
    void handle(req, res).catch(() => {
      if (!res.headersSent)
        send(res, 500, 'application/json', failure('Something went wrong here. Try again.'));
      else res.end();
    });
  });
  const close = () =>
    new Promise<void>((resolve) => {
      clearTimeout(idle);
      server.close(() => resolve());
      server.closeIdleConnections();
    });
  const idle = setTimeout(() => void close(), opts.idleMs ?? IDLE_MS);
  idle.unref();
  if (opts.onClose) server.once('close', opts.onClose);

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const host = req.headers.host ?? '';
    if (!hosts.includes(host) || req.url !== path) {
      return send(res, 404, 'text/plain', 'Not found');
    }
    if (req.method === 'GET') {
      const state = await readState();
      const { baseUrl, fixed } = currentBaseUrl(state.baseUrl);
      const nonce = randomBytes(16).toString('base64');
      const page = connectPage({
        action: path,
        nonce,
        baseUrl,
        baseUrlFixed: fixed,
        hasToken: !!state.token,
        // the first time it is the user who gives it, not a box already ticked
        editing: fixedMode() || state.token ? await editingAllowed() : false,
        editingFixed: !!fixedMode(),
      });
      const csp = `script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src data:; connect-src 'self'; `;
      return send(res, 200, 'text/html', page, csp);
    }
    if (req.method !== 'POST') return send(res, 405, 'text/plain', 'Method not allowed');
    if (
      req.headers.origin !== `http://${host}` ||
      !/^application\/json\b/.test(req.headers['content-type'] ?? '')
    ) {
      return send(res, 403, 'text/plain', 'Forbidden');
    }
    const form = await readJson(req);
    if (!form)
      return send(res, 400, 'application/json', failure('Something went wrong here. Try again.'));
    try {
      const connected = await connect(form);
      res.once('finish', () => opts.onConnected(connected));
      send(res, 200, 'application/json', JSON.stringify({ ok: true, ...connected }));
    } catch (err) {
      if (err instanceof FormError)
        return send(res, 200, 'application/json', failure(err.message, err.field));
      const why = err instanceof Error ? err.message : String(err);
      send(res, 200, 'application/json', failure(`It could not be saved on this computer: ${why}`));
    }
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  server.unref();
  const { port } = server.address() as AddressInfo;
  hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  return { url: `http://127.0.0.1:${port}${path}`, close };
}

const failure = (message: string, field?: string) =>
  JSON.stringify({ ok: false, message, ...(field ? { field } : {}) });
