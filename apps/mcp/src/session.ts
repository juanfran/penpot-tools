/**
 * What this MCP session (one server process, one agent) has settled on.
 *
 * The implicit target (calls without `fileId`) follows the most recent
 * intent of two (`tools/target.ts`):
 * - the agent's last real write it targeted (`noteAgentWrite`): written,
 *   not a dry run nor a no-op, not a fan-out (a library's consumers synced);
 *   `create-file` and `undo` count. Reads never count;
 * - the viewer selection's last change (`observeViewer`): the state file's
 *   `updatedAt`, else the moment a call saw its file/page change.
 * Whichever is more recent wins. An explicit `fileId` is for that call only.
 *
 * Also: which one-time notes were already told (`once`), files known to
 * exist. Reset with the runtime (`configureRuntime`, tests).
 */

export interface AgentWrite {
  fileId: string;
  /** The page of that write (it existed then). */
  pageId?: string;
  /** How it became the session's file (last written to, or created). */
  why: 'written' | 'created';
  /** When (ms, strictly increasing within the session). */
  at: number;
}

let lastWrite: AgentWrite | undefined;
/** The viewer selection as last seen, and when it last changed. */
let viewerSeen: { key: string; at: number } | undefined;
/** A session file found gone (404), said once by the next call. */
let goneFile: string | undefined;
let clock = 0;
const told = new Set<string>();
const said = new Map<string, string>();
/** Files found to exist in this session (the viewer selection's, checked once). */
const exists = new Set<string>();

/** Now, strictly after every earlier tick (two events in one ms stay ordered). */
function tick(): number {
  clock = Math.max(Date.now(), clock + 0.001);
  return clock;
}

export function knownToExist(fileId: string): boolean {
  return exists.has(fileId);
}

export function noteExists(fileId: string): void {
  exists.add(fileId);
}

export function agentWrite(): AgentWrite | undefined {
  return lastWrite;
}

/** The agent wrote to (or created) this file and page. */
export function noteAgentWrite(
  fileId: string,
  pageId: string | undefined,
  why: AgentWrite['why'],
): void {
  lastWrite = {
    fileId,
    ...(pageId ? { pageId } : {}),
    why: lastWrite?.fileId === fileId && lastWrite.why === 'created' ? 'created' : why,
    at: tick(),
  };
}

/**
 * Sees the viewer selection (read once per call) and returns when it last
 * changed: its `updatedAt` when the state file has one, else the moment a
 * call first saw its file/page differ. The first sight is not a change
 * (time 0 without `updatedAt`).
 */
export function observeViewer(
  sel: { fileId: string; pageId?: string } | undefined,
  updatedAt?: string,
): number {
  const key = sel ? `${sel.fileId}|${sel.pageId ?? ''}` : '';
  const parsed = updatedAt ? Date.parse(updatedAt) : Number.NaN;
  const stamp = Number.isFinite(parsed) ? parsed : undefined;
  if (!viewerSeen) viewerSeen = { key, at: stamp ?? 0 };
  else if (viewerSeen.key !== key)
    viewerSeen = { key, at: stamp !== undefined && stamp > viewerSeen.at ? stamp : tick() };
  else if (stamp !== undefined && stamp > viewerSeen.at) viewerSeen.at = stamp;
  return viewerSeen.at;
}

/** The last write's page is gone (deleted): forget the page. */
export function forgetPage(fileId: string, pageId: string): void {
  if (lastWrite?.fileId === fileId && lastWrite.pageId === pageId) delete lastWrite.pageId;
}

/** The last write's file is gone (deleted): forget it; the next call says so. */
export function forgetFile(fileId: string): void {
  if (lastWrite?.fileId !== fileId) return;
  lastWrite = undefined;
  goneFile = fileId;
}

/** A 404 for `fileId`: forget the session file when that is the file not found. */
export function fileNotFound(fileId: string | undefined): void {
  if (fileId) forgetFile(fileId);
}

/** The session file found gone since the last call (once). */
export function takeGoneFile(): string | undefined {
  const g = goneFile;
  goneFile = undefined;
  return g;
}

/** True the first time `key` is asked in this session. */
export function once(key: string): boolean {
  if (told.has(key)) return false;
  told.add(key);
  return true;
}

/**
 * True when `key` is not the last one said in `slot`: a note said once per
 * state and said again whenever the state changes.
 */
export function changedSince(slot: string, key: string | undefined): boolean {
  if (key === undefined) {
    said.delete(slot);
    return false;
  }
  if (said.get(slot) === key) return false;
  said.set(slot, key);
  return true;
}

export function resetSession(): void {
  lastWrite = undefined;
  viewerSeen = undefined;
  goneFile = undefined;
  told.clear();
  said.clear();
  exists.clear();
}
