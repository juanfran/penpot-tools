/**
 * What this MCP session (one server process, one agent) has settled on.
 *
 * The implicit target (calls without `fileId`) follows the most recent
 * intent of two (`tools/target.ts`):
 * - the agent's last real write it targeted (`noteAgentWrite`): written,
 *   not a dry run nor a no-op, not a fan-out (a library's consumers synced);
 *   `create-file` and `undo` count. Reads never count;
 * - the viewer selection's last change (`observeViewer`): the state file's
 *   `selectionChangedAt` (moved only when the user opens another file or
 *   page); from an older viewer without it, when a call saw the file/page
 *   change (dated by `updatedAt` when that is newer). A login, a token, a
 *   shape click or an unreadable state file is not a change.
 * Whichever is more recent wins. An explicit `fileId` is for that call only,
 * except in a session with neither: there the last file a call named is the
 * implicit one (`noteNamed`; nothing else to go by, and it saves the agent
 * its ids on every call).
 * The write is dated when its call resolved its target (`intentNow`), so a
 * viewer change while it is in flight is the newer one. Counted writes:
 * every write tool's (edit, write_markup, components, tokens, library ops
 * incl. link / unlink / publish / unpublish, pages incl. create-file and
 * rename-file, upload_media, undo). Not counted: dry runs, no-ops, the
 * consumers written by sync-consumers, comments (not design writes).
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
/** The last file a call named, and the page it named there. */
let lastNamed: { fileId: string; pageId?: string } | undefined;

/** The selection as read: its layer and team too (an unreadable state file keeps them). */
export interface SeenSelection {
  fileId: string;
  pageId: string;
  shapeId?: string;
  teamId?: string;
}

/** The viewer selection as last seen, and when it last changed. */
let viewerSeen: { key: string; at: number; selection: SeenSelection | undefined } | undefined;
/** A session file found gone (404), said once by the next call. */
let goneFile: string | undefined;
let clock = 0;
const told = new Set<string>();
const said = new Map<string, string>();
/** Files found to exist in this session (the viewer selection's, checked once). */
const exists = new Set<string>();

/** Now, strictly after every earlier tick (two events in one ms stay ordered). */
export function intentNow(): number {
  return tick();
}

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

/**
 * The agent wrote to (or created) this file and page. `at`: when the call
 * resolved its target (`intentNow`), else now.
 */
export function noteAgentWrite(
  fileId: string,
  pageId: string | undefined,
  why: AgentWrite['why'],
  at: number = tick(),
): void {
  // two writes in flight: the one issued last stays the last
  if (lastWrite && lastWrite.fileId !== fileId && lastWrite.at > at) return;
  lastWrite = {
    fileId,
    ...(pageId ? { pageId } : {}),
    why: lastWrite?.fileId === fileId && lastWrite.why === 'created' ? 'created' : why,
    at: Math.max(at, lastWrite?.fileId === fileId ? lastWrite.at : 0),
  };
}

/** A call named this file (and page): see the module comment. */
export function noteNamed(fileId: string, pageId: string | undefined): void {
  const page = pageId ?? (lastNamed?.fileId === fileId ? lastNamed.pageId : undefined);
  lastNamed = { fileId, ...(page ? { pageId: page } : {}) };
}

export function namedFile(): { fileId: string; pageId?: string } | undefined {
  return lastNamed;
}

const stampOf = (iso: string | undefined): number | undefined => {
  const t = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(t) ? t : undefined;
};

/**
 * Sees the viewer selection (read once per call) and returns when it last
 * changed: its `selectionChangedAt`; from an older viewer, the moment a call
 * first saw its file/page differ (its `updatedAt` when newer). The same file
 * and page is never a change by itself. The first sight dates it by those
 * stamps (0 without).
 */
export function observeViewer(
  sel: SeenSelection | undefined,
  stamps: { selectionChangedAt?: string; updatedAt?: string } = {},
): number {
  const key = sel ? `${sel.fileId}|${sel.pageId}` : '';
  const chosen = stampOf(stamps.selectionChangedAt);
  const updated = stampOf(stamps.updatedAt);
  const selection = sel ? { ...sel } : undefined;
  if (!viewerSeen) {
    viewerSeen = { key, at: chosen ?? updated ?? 0, selection };
  } else if (viewerSeen.key === key) {
    // same file and page (a layer click, a login): only a later choice of it moves it
    viewerSeen = {
      key,
      at: chosen !== undefined ? Math.max(viewerSeen.at, chosen) : viewerSeen.at,
      selection,
    };
  } else {
    const stamp = chosen ?? updated;
    viewerSeen = {
      key,
      at: stamp !== undefined && stamp > viewerSeen.at ? stamp : tick(),
      selection,
    };
  }
  return viewerSeen.at;
}

/** The viewer selection as last seen, and when it changed (an unreadable state file keeps it). */
export function lastSeenViewer(): { selection: SeenSelection | undefined; at: number } | undefined {
  return viewerSeen && { selection: viewerSeen.selection, at: viewerSeen.at };
}

/** The last write's page is gone (deleted): forget the page. */
export function forgetPage(fileId: string, pageId: string): void {
  if (lastWrite?.fileId === fileId && lastWrite.pageId === pageId) delete lastWrite.pageId;
  if (lastNamed?.fileId === fileId && lastNamed.pageId === pageId) delete lastNamed.pageId;
}

/** The last write's file is gone (deleted): forget it; the next call says so. */
export function forgetFile(fileId: string): void {
  if (lastWrite?.fileId !== fileId) return;
  lastWrite = undefined;
  goneFile = fileId;
}

/** A 404 for `fileId`: forget the session file when that is the file not found. */
export function fileNotFound(fileId: string | undefined): void {
  if (!fileId) return;
  if (lastNamed?.fileId === fileId) lastNamed = undefined;
  forgetFile(fileId);
}

/** `fileId` is back (restore-file): no "no longer exists" warning for it. */
export function fileRestored(fileId: string): void {
  if (goneFile === fileId) goneFile = undefined;
}

/** The session file found gone since the last call (once). */
export function takeGoneFile(): string | undefined {
  const g = goneFile;
  goneFile = undefined;
  return g;
}

/** Whether `once(key)` was already asked (without asking it). */
export function wasTold(key: string): boolean {
  return told.has(key);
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
  lastNamed = undefined;
  lastWrite = undefined;
  viewerSeen = undefined;
  goneFile = undefined;
  told.clear();
  said.clear();
  exists.clear();
}
