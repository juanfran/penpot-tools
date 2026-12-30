/**
 * The JSON file the viewer and the MCP share: the Penpot login (token,
 * instance, whether agents may edit) and what is open in the viewer. One user
 * per machine: one global state. It holds an access token, so it is written
 * with `writePrivateFile`.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_PENPOT_URL } from './instance.ts';
import { getConfigDir, restrictFileMode, writePrivateFile } from './private-file.ts';

export interface PenpotSelection {
  fileId: string;
  pageId: string;
  shapeId?: string;
  teamId?: string;
}

export interface PenpotState {
  token?: string;
  /** Penpot instance the token belongs to, e.g. `https://design.penpot.app`. */
  baseUrl?: string;
  /** Optional, by hand: what `token` may do (the MCP's `TokenKind`). */
  tokenKind?: string;
  /** Whether the MCP offers its write tools (its connect page). Not set: it does. */
  editing?: boolean;
  selection?: PenpotSelection;
  /** Any change of this file (login, token, selection, shape click). */
  updatedAt?: string;
  /**
   * When the user last opened another file or page: the MCP follows the
   * viewer when this is newer than the agent's last write. A login, a token
   * or a shape click leaves it as it was.
   */
  selectionChangedAt?: string;
}

/** `PENPOT_RANDOM_STATE_FILE` overrides it (tests, sandboxed installs). */
export function getStateFilePath(): string {
  return process.env['PENPOT_RANDOM_STATE_FILE'] ?? join(getConfigDir(), 'state.json');
}

let pending: Promise<unknown> = Promise.resolve();

/**
 * Read-modify-write of the state file, one at a time in call order: two
 * changes sent a few ms apart both land, the later one last. The file is read
 * every time, as another process (the viewer, an MCP) may have written it. A
 * missing or broken file reads as an empty state. `change` returns null when
 * nothing changes.
 */
export function updateStateFile(change: (state: PenpotState) => PenpotState | null): Promise<void> {
  const run = pending.then(async () => {
    const path = getStateFilePath();
    // files written before they were written 0600 are fixed on sight
    await restrictFileMode(path);
    const next = change(await parsed(path));
    if (next) await writePrivateFile(path, JSON.stringify(next, null, 2));
  });
  pending = run.catch(() => {});
  return run;
}

async function parsed(path: string): Promise<PenpotState> {
  try {
    const state = JSON.parse(await readFile(path, 'utf8')) as unknown;
    return state && typeof state === 'object' && !Array.isArray(state) ? state : {};
  } catch {
    return {};
  }
}

/** State after logging in with `token` on `baseUrl`. */
export function withLogin(
  state: PenpotState,
  token: string,
  baseUrl: string,
  now: Date,
): PenpotState {
  const { tokenKind, ...rest } = state;
  // A selection from another instance points at files this one doesn't have.
  const sameInstance = (state.baseUrl ?? DEFAULT_PENPOT_URL) === baseUrl;
  const selection = sameInstance ? state.selection : undefined;
  return {
    ...rest,
    // it describes the token it was written next to
    ...(tokenKind !== undefined && token === state.token ? { tokenKind } : {}),
    token,
    baseUrl,
    selection,
    updatedAt: now.toISOString(),
  };
}
