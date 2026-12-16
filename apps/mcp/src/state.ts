import { readFileSync, statSync, type Stats } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { proxyPage, proxyRefusal } from '@penpot-tools/penpot-edit';
import { CLIENT_NAME } from './client-name.ts';

export interface McpSelection {
  fileId: string;
  pageId: string;
  shapeId?: string;
  teamId?: string;
}

export interface McpState {
  token?: string;
  /** Penpot instance the viewer logged into, e.g. `https://design.penpot.app`. */
  baseUrl?: string;
  /** Optional declaration of what `token` may do (see `TokenKind`). */
  tokenKind?: string;
  selection?: McpSelection;
  /** Any change of the file (login, token, selection, shape click). */
  updatedAt?: string;
  /** When the user last opened another file or page (the viewer writes it; older viewers do not). */
  selectionChangedAt?: string;
}

export function getStateFilePath(): string {
  return (
    process.env['PENPOT_RANDOM_STATE_FILE'] ??
    join(homedir(), '.config', 'penpot-tools', 'state.json')
  );
}

// ---------------------------------------------------------------------------
// State file
// ---------------------------------------------------------------------------

let warnedLoosePath: string | null = null;

/**
 * The state file holds a Penpot access token. The viewer writes it 0600; an
 * older viewer (or a hand-made file) may have left it readable by other
 * users. The MCP only reads, so it warns once on stderr (stdout is the MCP
 * protocol channel) instead of changing someone else's file.
 */
function warnIfShared(path: string, st: Stats): void {
  if (process.platform === 'win32' || warnedLoosePath === path) return;
  const mode = st.mode & 0o777;
  if ((mode & 0o077) === 0) return;
  warnedLoosePath = path;
  process.stderr.write(
    `[penpot-tools-mcp] Warning: ${path} has mode ${mode.toString(8).padStart(4, '0')}, so ` +
      `other users on this machine can read the Penpot access token in it. Run ` +
      `\`chmod 600 ${path}\` (the viewer also fixes it the next time it saves).\n`,
  );
}

/** Test hook: let `warnIfShared` warn again. */
export function _resetStateWarnings(): void {
  warnedLoosePath = null;
}

/**
 * The last state read whole from each path. A file that exists but cannot be
 * read or is not JSON (the viewer rewriting it, corrupt) reads as that: its
 * token, instance and selection stand until the file reads again.
 */
const lastReadable = new Map<string, McpState>();

/**
 * The state parsed from each path, by the file's stat then: a call reads the
 * state many times, and an unchanged file is not read again. Only a file
 * that had not changed for {@link SETTLED_MS} when it was read is kept: a
 * file system whose timestamps are coarse can change it again within the
 * same mtime, so a recent one is read every time.
 */
const parsedByStat = new Map<string, { key: string; state: McpState }>();
const SETTLED_MS = 2_000;
const statKey = (st: Stats) => `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;

function unchanged(path: string, st: Stats): McpState | undefined {
  const hit = parsedByStat.get(path);
  return hit?.key === statKey(st) ? hit.state : undefined;
}

/** Parse what was read (`st`: the stat taken before reading it). */
function readFrom(path: string, st: Stats, raw: string): { state: McpState; unreadable: boolean } {
  warnIfShared(path, st);
  const state = parsed(path, raw);
  if (!state) {
    parsedByStat.delete(path);
    return failed(path, undefined);
  }
  if (Date.now() - st.mtimeMs > SETTLED_MS) parsedByStat.set(path, { key: statKey(st), state });
  else parsedByStat.delete(path);
  return { state, unreadable: false };
}

function parsed(path: string, raw: string): McpState | undefined {
  try {
    const state = JSON.parse(raw) as unknown;
    if (!state || typeof state !== 'object' || Array.isArray(state)) return undefined;
    lastReadable.set(path, state as McpState);
    return state as McpState;
  } catch {
    return undefined;
  }
}

/** A read failed: missing (empty state) or unreadable (the last state read stands). */
function failed(path: string, err: unknown): { state: McpState; unreadable: boolean } {
  parsedByStat.delete(path);
  if ((err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
    lastReadable.delete(path);
    return { state: {}, unreadable: false };
  }
  return { state: lastReadable.get(path) ?? {}, unreadable: true };
}

export async function readState(): Promise<McpState> {
  return (await readStateChecked()).state;
}

/**
 * The state, and whether it could not be read: a file that exists but is
 * unreadable or not JSON (being rewritten, corrupt) gives the last state read
 * from it. A missing file is readable (empty state).
 */
export async function readStateChecked(): Promise<{ state: McpState; unreadable: boolean }> {
  const path = getStateFilePath();
  try {
    const st = await stat(path);
    const known = unchanged(path, st);
    if (known) return { state: known, unreadable: false };
    return readFrom(path, st, await readFile(path, 'utf8'));
  } catch (err) {
    return failed(path, err);
  }
}

/** Sync read for callers that build URLs synchronously (see `getPenpotBase`). */
export function readStateSync(): McpState {
  const path = getStateFilePath();
  try {
    const st = statSync(path);
    return unchanged(path, st) ?? readFrom(path, st, readFileSync(path, 'utf8')).state;
  } catch (err) {
    return failed(path, err).state;
  }
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

/**
 * What a Penpot access token can do. Penpot (2.x) has two kinds of access
 * token, plus team roles:
 *
 * - `personal`: created in Your account → Access tokens. Acts as the profile
 *   on every RPC command; what it can write is decided by the profile's role
 *   in each team (Viewer role → no edits; Penpot answers `update-file` with
 *   404 `object-not-found`).
 * - `mcp`: the token Penpot's own MCP integration issues (`type = 'mcp'`).
 *   Penpot only accepts it on MCP-specific commands; `get-file`, `get-page`,
 *   `update-file`... answer 403 `token-auth-required`, so it is useless here.
 * - `read-only`: not a Penpot token type: a declaration that this token must
 *   never be used to write (e.g. a personal token of a Viewer-only account).
 *   Writes are refused before any request is sent.
 *
 * Tokens also carry a `perms` list, but it only grants extra operator
 * permissions (`error-reports:read`); it cannot narrow a token.
 */
export type TokenKind = 'personal' | 'mcp' | 'read-only';

const TOKEN_KINDS: readonly TokenKind[] = ['personal', 'mcp', 'read-only'];

export type TokenSource = 'env' | 'state-file';

export interface ResolvedToken {
  token: string;
  source: TokenSource;
  /** Declared through `PENPOT_TOKEN_KIND` (env token) or `tokenKind` (state file). */
  declaredKind?: TokenKind;
}

function parseKind(raw: string | undefined, origin: string): TokenKind | undefined {
  const value = raw?.trim().toLowerCase();
  if (!value || value === 'auto') return undefined;
  if ((TOKEN_KINDS as readonly string[]).includes(value)) return value as TokenKind;
  throw new Error(`Invalid ${origin}="${raw}". Expected one of: auto, ${TOKEN_KINDS.join(', ')}.`);
}

/** The token every tool uses and where it came from. Null when there is none. */
export async function resolveToken(): Promise<ResolvedToken | null> {
  const fromEnv = process.env['PENPOT_TOKEN'];
  if (fromEnv) {
    return {
      token: fromEnv,
      source: 'env',
      declaredKind: parseKind(process.env['PENPOT_TOKEN_KIND'], 'PENPOT_TOKEN_KIND'),
    };
  }
  const state = await readState();
  if (!state.token) return null;
  return {
    token: state.token,
    source: 'state-file',
    declaredKind: parseKind(state.tokenKind, `tokenKind in ${getStateFilePath()}`),
  };
}

/** Kinds learnt from Penpot's answers, per token, for this process. */
const detectedKinds = new Map<string, TokenKind>();

function effectiveKind(resolved: ResolvedToken): TokenKind | undefined {
  return resolved.declaredKind ?? detectedKinds.get(resolved.token);
}

function tokenOrigin(resolved: ResolvedToken): string {
  return resolved.source === 'env' ? 'PENPOT_TOKEN' : `the viewer login (${getStateFilePath()})`;
}

const MCP_TOKEN_HELP =
  "it is a Penpot MCP token (issued by Penpot's own MCP integration). Penpot only accepts " +
  'those on its MCP-specific commands, so it cannot read or write files through this server. ' +
  'Create a personal access token in Penpot (Your account → Access tokens) and use that instead.';

export async function requireToken(): Promise<string> {
  const resolved = await resolveToken();
  if (!resolved) {
    throw new Error(
      'No Penpot token available. Open the viewer at http://localhost:3000 and log in, ' +
        'or set PENPOT_TOKEN in the MCP environment.',
    );
  }
  if (effectiveKind(resolved) === 'mcp') {
    throw new PenpotAccessError(
      'mcp-token',
      `The token from ${tokenOrigin(resolved)}: ${MCP_TOKEN_HELP}`,
    );
  }
  return resolved.token;
}

/**
 * Like `requireToken`, for tools that write. Refuses up front when the token
 * is declared or known to be unable to write, and, given a `fileId`, when
 * the token's profile has no edit rights on that file's team (one cheap
 * `get-team` call, cached).
 */
export async function requireWriteToken(fileId?: string): Promise<string> {
  const token = await requireToken();
  const resolved = (await resolveToken())!;
  if (effectiveKind(resolved) === 'read-only') {
    const how =
      resolved.source === 'env'
        ? 'PENPOT_TOKEN_KIND=read-only'
        : `"tokenKind": "read-only" in ${getStateFilePath()}`;
    throw new PenpotAccessError(
      'read-only-token',
      `Write refused: the Penpot token is declared read-only (${how}). Use a personal access ` +
        'token whose profile can edit the file, or set PENPOT_MCP_MODE=read-only so write tools ' +
        'are not offered at all.',
    );
  }
  if (fileId) {
    const perms = await getFileEditPermission(token, fileId);
    if (perms && !perms.canEdit) {
      throw new PenpotAccessError(
        'no-edit-permission',
        `Write refused: the token's Penpot profile cannot edit file ${fileId} (its role in team ` +
          `"${perms.teamName ?? perms.teamId ?? '?'}" is Viewer). Ask a team admin for the Editor ` +
          'role, or use a token of a profile that has it.',
      );
    }
  }
  return token;
}

/** Penpot base URL: `PENPOT_BASE_URL`, else the viewer login, else design.penpot.app. */
export function getStateBaseUrl(): string {
  const base =
    process.env['PENPOT_BASE_URL'] ?? readStateSync().baseUrl ?? 'https://design.penpot.app';
  return base.replace(/\/+$/, '');
}

const PROBE_TIMEOUT_MS = 10_000;
const ANONYMOUS_PROFILE_ID = '00000000-0000-0000-0000-000000000000';

interface ProbeOptions {
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
}

async function getJson(
  token: string,
  path: string,
  opts: ProbeOptions,
): Promise<{ status: number; body: unknown } | { error: string }> {
  const base = (opts.baseUrl ?? getStateBaseUrl()).replace(/\/+$/, '');
  const fetchFn = opts.fetch ?? globalThis.fetch;
  try {
    const res = await fetchFn(`${base}${path}`, {
      headers: {
        Authorization: `Token ${token}`,
        Accept: 'application/json',
        'x-client': CLIENT_NAME,
      },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    const text = await res.text().catch(() => '');
    let body: unknown = text;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      /* keep text */
    }
    return { status: res.status, body };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

export interface FileEditPermission {
  canEdit: boolean;
  teamId?: string;
  teamName?: string;
}

const editPermCache = new Map<string, { at: number; value: FileEditPermission | null }>();
const EDIT_PERM_TTL_MS = 5 * 60_000;

/**
 * Whether the token's profile can edit `fileId`, from `get-team?file-id=`
 * (team role; much cheaper than `get-file`). Null when Penpot did not say
 * (unreachable, unknown file...): the write then goes ahead and Penpot's own
 * answer decides.
 */
export async function getFileEditPermission(
  token: string,
  fileId: string,
  opts: ProbeOptions = {},
): Promise<FileEditPermission | null> {
  const key = `${token}\u0000${fileId}`;
  const hit = editPermCache.get(key);
  if (hit && Date.now() - hit.at < EDIT_PERM_TTL_MS) return hit.value;
  const res = await getJson(
    token,
    `/api/main/methods/get-team?file-id=${encodeURIComponent(fileId)}`,
    opts,
  );
  let value: FileEditPermission | null = null;
  if ('status' in res && res.status === 200 && res.body && typeof res.body === 'object') {
    const team = res.body as { id?: string; name?: string; permissions?: { canEdit?: boolean } };
    if (typeof team.permissions?.canEdit === 'boolean') {
      value = { canEdit: team.permissions.canEdit, teamId: team.id, teamName: team.name };
    }
  } else if ('status' in res) {
    noteTokenAnswer(token, res.status, res.body);
  }
  editPermCache.set(key, { at: Date.now(), value });
  return value;
}

export interface TokenInfo {
  source: TokenSource;
  baseUrl: string;
  /** Best knowledge of the kind: declared, else detected, else `unknown`. */
  kind: TokenKind | 'unknown';
  kindFrom: 'declared' | 'detected' | 'unknown';
  /** Whether the token is accepted at all (null: could not tell). */
  valid: boolean | null;
  profile?: { id: string; email?: string; fullname?: string };
  /** False when the kind rules writes out; null while it depends on the file. */
  canWrite: boolean | null;
  /** Set when `fileId` was given and Penpot answered. */
  file?: FileEditPermission & { fileId: string };
  /** Human-readable explanation of a problem, if any. */
  problem?: string;
}

/**
 * Describe the configured token without revealing it: where it comes from,
 * what kind it is, which profile it acts as, and (given a `fileId`) whether
 * it can edit that file. Probes `get-profile` unless `probe: false`.
 */
export async function getTokenInfo(
  opts: ProbeOptions & { probe?: boolean; fileId?: string } = {},
): Promise<TokenInfo | null> {
  const resolved = await resolveToken();
  if (!resolved) return null;
  const baseUrl = (opts.baseUrl ?? getStateBaseUrl()).replace(/\/+$/, '');
  const info: TokenInfo = {
    source: resolved.source,
    baseUrl,
    kind: effectiveKind(resolved) ?? 'unknown',
    kindFrom: resolved.declaredKind
      ? 'declared'
      : detectedKinds.has(resolved.token)
        ? 'detected'
        : 'unknown',
    valid: null,
    canWrite: null,
  };

  if (opts.probe !== false) {
    const res = await getJson(resolved.token, '/api/main/methods/get-profile', {
      ...opts,
      baseUrl,
    });
    if ('error' in res) {
      info.problem = `Could not reach Penpot at ${baseUrl}: ${res.error}`;
    } else if (res.status === 200) {
      const profile = res.body as { id?: string; email?: string; fullname?: string } | null;
      if (!profile?.id || profile.id === ANONYMOUS_PROFILE_ID) {
        // Penpot answers an unknown, expired or revoked token with the anonymous profile.
        info.valid = false;
        info.problem = `${baseUrl} does not accept the token (unknown, expired or revoked).`;
      } else {
        info.valid = true;
        info.profile = { id: profile.id, email: profile.email, fullname: profile.fullname };
        if (!resolved.declaredKind) detectedKinds.set(resolved.token, 'personal');
      }
    } else {
      const explained = explainPenpotError({
        method: 'get-profile',
        status: res.status,
        body: res.body,
      });
      noteTokenAnswer(resolved.token, res.status, res.body);
      info.valid =
        explained.reason === 'mcp-token'
          ? true
          : explained.reason === 'invalid-token'
            ? false
            : null;
      info.problem = explained.message;
    }
    const kind = effectiveKind(resolved);
    if (kind) {
      info.kind = kind;
      info.kindFrom = resolved.declaredKind ? 'declared' : 'detected';
    }
  }

  if (info.kind === 'mcp' || info.kind === 'read-only' || info.valid === false) {
    info.canWrite = false;
  }

  if (opts.fileId && info.canWrite !== false) {
    const perms = await getFileEditPermission(resolved.token, opts.fileId, { ...opts, baseUrl });
    if (perms) {
      info.file = { ...perms, fileId: opts.fileId };
      info.canWrite = perms.canEdit;
    }
  }
  return info;
}

// ---------------------------------------------------------------------------
// Penpot error answers
// ---------------------------------------------------------------------------

export type PenpotAccessReason =
  | 'mcp-token'
  | 'read-only-token'
  | 'invalid-token'
  | 'missing-perms'
  | 'client-header'
  | 'blocked-by-proxy'
  | 'no-edit-permission'
  | 'not-found'
  | 'other';

/** A Penpot request (or a local pre-check) refused for lack of access. */
export class PenpotAccessError extends Error {
  readonly reason: PenpotAccessReason;
  constructor(reason: PenpotAccessReason, message: string) {
    super(message);
    this.name = 'PenpotAccessError';
    this.reason = reason;
  }
}

function isEmptyBody(body: unknown): boolean {
  return (
    body === undefined ||
    body === null ||
    (typeof body === 'string' && body.trim() === '') ||
    (typeof body === 'object' && Object.values(body).every((v) => v === undefined))
  );
}

function errorCode(body: unknown): { type?: string; code?: string; required?: unknown } {
  if (body && typeof body === 'object') return body as { type?: string; code?: string };
  if (typeof body === 'string') {
    try {
      return JSON.parse(body) as { type?: string; code?: string };
    } catch {
      return {};
    }
  }
  return {};
}

const WRITE_METHODS = /^(update-file|upload-file-media-object|create-|delete-|rename-|set-|move-)/;

/**
 * Turn a Penpot 401/403/404 into a message an agent (and its user) can act
 * on. `body` is the parsed JSON or the raw text of the answer.
 */
export function explainPenpotError(args: { method: string; status: number; body: unknown }): {
  reason: PenpotAccessReason;
  message: string;
} {
  const { method, status } = args;
  const { type, code, required } = errorCode(args.body);
  const write = WRITE_METHODS.test(method);
  const prefix = `Penpot refused ${method} (HTTP ${status}${code ? ` ${code}` : ''})`;

  if (status === 403 && code === 'token-auth-required') {
    return { reason: 'mcp-token', message: `${prefix}: ${MCP_TOKEN_HELP}` };
  }
  if (status === 403 && code === 'missing-perms') {
    const list = Array.isArray(required) ? required.join(', ') : String(required ?? '?');
    return {
      reason: 'missing-perms',
      message: `${prefix}: the token lacks the permission(s) ${list}.`,
    };
  }
  const page = status === 403 ? proxyPage(args.body) : undefined;
  if (page) {
    return { reason: 'blocked-by-proxy', message: `${prefix}: ${proxyRefusal(page.title)}` };
  }
  // Penpot's client-header check answers 403 with an empty body.
  if (status === 403 && !type && !code && isEmptyBody(args.body)) {
    return {
      reason: 'client-header',
      message:
        `${prefix} before checking the token: this instance requires the \`x-client\` header ` +
        '(client-header-check flag). Update penpot-tools, or ask the admin to disable the flag.',
    };
  }
  if (status === 401 || (status === 403 && type === 'authentication')) {
    return {
      reason: 'invalid-token',
      message:
        `${prefix}: the access token is not accepted (unknown, expired or revoked, or access ` +
        'tokens are disabled on this instance). Create a new personal access token and log in ' +
        'again in the viewer, or update PENPOT_TOKEN.',
    };
  }
  if (status === 404 && code === 'object-not-found' && write) {
    return {
      reason: 'no-edit-permission',
      message:
        `${prefix}: the file does not exist, or the token's profile cannot edit it (Viewer role ` +
        "in its team, or not a member). Penpot doesn't say which; check the file id and the " +
        "profile's role in the team.",
    };
  }
  if (status === 404 && code === 'object-not-found') {
    return {
      reason: 'not-found',
      message: `${prefix}: not found, or the token's profile has no access to it.`,
    };
  }
  if (status === 403) {
    return {
      reason: 'other',
      message: `${prefix}: ${typeof args.body === 'string' ? args.body : JSON.stringify(args.body)}`,
    };
  }
  return { reason: 'other', message: `${prefix}.` };
}

/** Remember what an error answer revealed about the token, so later calls fail fast. */
export function noteTokenAnswer(token: string, status: number, body: unknown): void {
  if (status === 403 && errorCode(body).code === 'token-auth-required') {
    detectedKinds.set(token, 'mcp');
  }
}

/** Test hook. */
export function _resetTokenCaches(): void {
  detectedKinds.clear();
  editPermCache.clear();
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

export async function requireSelection(): Promise<McpSelection> {
  const state = await readState();
  if (!state.selection) {
    throw new Error(
      'No active selection. Open a page in the viewer (http://localhost:3000) — ' +
        'the file/page you have open in dev mode is what these tools operate on — ' +
        'or pass fileId/pageId (list_files lists the files).',
    );
  }
  return state.selection;
}
