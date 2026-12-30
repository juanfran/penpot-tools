import { createServerOnlyFn } from '@tanstack/react-start';
import {
  updateStateFile,
  withLogin,
  type PenpotSelection,
  type PenpotState,
} from '@penpot-tools/local-state';

/** The viewer session the selection was made in: its token and instance. */
export interface McpSession {
  token: string | null;
  baseUrl: string;
}

function sameSelection(a: PenpotSelection | undefined, b: PenpotSelection): boolean {
  return (
    !!a &&
    a.fileId === b.fileId &&
    a.pageId === b.pageId &&
    a.shapeId === b.shapeId &&
    a.teamId === b.teamId
  );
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
  state: PenpotState,
  requested: PenpotSelection,
  session: McpSession | undefined,
  now: Date,
): PenpotState | null {
  const token = session?.token ?? state.token;
  const baseUrl = session?.baseUrl ?? state.baseUrl;
  const sessionChanged = token !== state.token || baseUrl !== state.baseUrl;
  const prev = state.selection;
  const samePlace = !!prev && prev.fileId === requested.fileId && prev.pageId === requested.pageId;
  const keepTeam =
    requested.teamId === undefined && prev?.teamId && prev.fileId === requested.fileId;
  const selection: PenpotSelection = keepTeam ? { ...requested, teamId: prev.teamId } : requested;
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
  await updateStateFile((state) => withLogin(state, token, baseUrl, new Date()));
});

export const updateMcpSelection = createServerOnlyFn(
  async (selection: PenpotSelection, session?: McpSession) => {
    await updateStateFile((state) => withSelection(state, selection, session, new Date()));
  },
);
