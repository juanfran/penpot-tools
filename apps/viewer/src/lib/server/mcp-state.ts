import { createServerOnlyFn } from '@tanstack/react-start';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_PENPOT_URL } from '../penpot-instance';
import { getConfigDir, restrictFileMode, writePrivateFile } from './private-file';

export interface McpSelection {
  fileId: string;
  pageId: string;
  shapeId?: string;
  teamId?: string;
}

export interface McpState {
  token?: string;
  /** Penpot instance the token belongs to, e.g. `https://design.penpot.app`. */
  baseUrl?: string;
  selection?: McpSelection;
  /** Any change of this file (login, token, selection, shape click). */
  updatedAt?: string;
  /**
   * When the user last opened another file or page: the MCP follows the
   * viewer when this is newer than the agent's last write. A login, a token
   * or a shape click leaves it as it was.
   */
  selectionChangedAt?: string;
}

/** The viewer session the selection was made in: its token and instance. */
export interface McpSession {
  token: string | null;
  baseUrl: string;
}

/**
 * Single JSON file shared between the viewer (writer) and the MCP server (reader).
 * Mono-user app: one global state, no namespacing per user.
 *
 * It holds a Penpot access token, so it is written 0600 in a 0700 directory
 * (see `writePrivateFile`).
 *
 * Override path with PENPOT_RANDOM_STATE_FILE for tests / sandboxed installs.
 */
export function getStateFilePath(): string {
  return process.env['PENPOT_RANDOM_STATE_FILE'] ?? join(getConfigDir(), 'state.json');
}

let cache: McpState | null = null;

export async function readState(): Promise<McpState> {
  if (cache) return cache;
  const path = getStateFilePath();
  try {
    const raw = await readFile(path, 'utf8');
    cache = JSON.parse(raw) as McpState;
    // Files written before the viewer wrote them 0600 are fixed on sight.
    await restrictFileMode(path);
  } catch {
    cache = {};
  }
  return cache;
}

export async function writeState(next: McpState): Promise<void> {
  await writePrivateFile(getStateFilePath(), JSON.stringify(next, null, 2));
  cache = next;
}

let pending: Promise<unknown> = Promise.resolve();

/**
 * Read-modify-write of the state, one at a time in call order: two
 * selections sent a few ms apart (a layer chosen, then cleared) both land,
 * the later one last. `change` returns null when nothing changes.
 */
export function updateState(change: (state: McpState) => McpState | null): Promise<void> {
  const run = pending.then(async () => {
    const next = change(await readState());
    if (next) await writeState(next);
  });
  pending = run.catch(() => {});
  return run;
}

/** Test hook: forget the in-memory copy so the next read hits the disk. */
export function _resetStateCache(): void {
  cache = null;
}

function sameSelection(a: McpSelection | undefined, b: McpSelection): boolean {
  return (
    !!a &&
    a.fileId === b.fileId &&
    a.pageId === b.pageId &&
    a.shapeId === b.shapeId &&
    a.teamId === b.teamId
  );
}

/** State after logging in with `token` on `baseUrl`. */
export function withLogin(state: McpState, token: string, baseUrl: string, now: Date): McpState {
  // A selection from another instance points at files this one doesn't have.
  const sameInstance = (state.baseUrl ?? DEFAULT_PENPOT_URL) === baseUrl;
  const selection = sameInstance ? state.selection : undefined;
  return { ...state, token, baseUrl, selection, updatedAt: now.toISOString() };
}

/**
 * State after opening `selection` in a viewer session, or null when nothing
 * changes. The session's instance and token are recorded with it: the
 * selection's ids only exist on that instance, so the MCP must not pair them
 * with a token or base URL left over from another login.
 *
 * The layer is what the UI shows (none after a reload). A team left out
 * (a route without it) keeps the stored one of the same file.
 * `selectionChangedAt` moves only when the file or page changes; on the same
 * page a state without it (an older viewer) stays without it, so an old
 * layer click is never taken for a choice of page.
 */
export function withSelection(
  state: McpState,
  requested: McpSelection,
  session: McpSession | undefined,
  now: Date,
): McpState | null {
  const token = session?.token ?? state.token;
  const baseUrl = session?.baseUrl ?? state.baseUrl;
  const sessionChanged = token !== state.token || baseUrl !== state.baseUrl;
  const prev = state.selection;
  const samePlace = !!prev && prev.fileId === requested.fileId && prev.pageId === requested.pageId;
  const keepTeam =
    requested.teamId === undefined && prev?.teamId && prev.fileId === requested.fileId;
  const selection: McpSelection = keepTeam ? { ...requested, teamId: prev.teamId } : requested;
  if (!sessionChanged && sameSelection(prev, selection)) return null;
  const changedAt = samePlace ? state.selectionChangedAt : now.toISOString();
  const { selectionChangedAt: _, ...rest } = state;
  return {
    ...rest,
    selection,
    updatedAt: now.toISOString(),
    ...(changedAt ? { selectionChangedAt: changedAt } : {}),
    ...(token !== undefined ? { token } : {}),
    ...(baseUrl !== undefined ? { baseUrl } : {}),
  };
}

export const updateMcpLogin = createServerOnlyFn(async (token: string, baseUrl: string) => {
  await updateState((state) => withLogin(state, token, baseUrl, new Date()));
});

export const updateMcpSelection = createServerOnlyFn(
  async (selection: McpSelection, session?: McpSession) => {
    await updateState((state) => withSelection(state, selection, session, new Date()));
  },
);
