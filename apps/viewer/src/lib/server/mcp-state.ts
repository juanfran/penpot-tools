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
  updatedAt?: string;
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
 */
export function withSelection(
  state: McpState,
  selection: McpSelection,
  session: McpSession | undefined,
  now: Date,
): McpState | null {
  const token = session?.token ?? state.token;
  const baseUrl = session?.baseUrl ?? state.baseUrl;
  const sessionChanged = token !== state.token || baseUrl !== state.baseUrl;
  if (!sessionChanged && sameSelection(state.selection, selection)) return null;
  const next: McpState = { ...state, selection, updatedAt: now.toISOString() };
  if (token !== undefined) next.token = token;
  if (baseUrl !== undefined) next.baseUrl = baseUrl;
  return next;
}

export const updateMcpLogin = createServerOnlyFn(async (token: string, baseUrl: string) => {
  await writeState(withLogin(await readState(), token, baseUrl, new Date()));
});

export const updateMcpSelection = createServerOnlyFn(
  async (selection: McpSelection, session?: McpSession) => {
    const next = withSelection(await readState(), selection, session, new Date());
    if (next) await writeState(next);
  },
);
