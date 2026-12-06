/**
 * What this MCP session (one server process, one agent) has settled on:
 *
 * - the working file (and page): the last `fileId` (`pageId`) a call passed,
 *   or the file `pages create-file` made. Calls without `fileId` use it
 *   before the viewer selection, so a click in the viewer (or a stale
 *   selection) never redirects a session that already named its file;
 * - which one-time notes were already told (`once`): the comments safety
 *   preamble, the "no pageId" note of a file…
 *
 * Reset with the runtime (`configureRuntime`, tests).
 */

export interface WorkingFile {
  fileId: string;
  /** The last pageId passed with (or for) this file. */
  pageId?: string;
  /** How it became the working file. */
  why: 'fileId' | 'created';
}

let working: WorkingFile | undefined;
const told = new Set<string>();
/** Files found to exist in this session (the viewer selection's, checked once). */
const exists = new Set<string>();

export function knownToExist(fileId: string): boolean {
  return exists.has(fileId);
}

export function noteExists(fileId: string): void {
  exists.add(fileId);
}

export function workingFile(): WorkingFile | undefined {
  return working;
}

/** A call named this file (and page): later calls without fileId use it. */
export function rememberFile(fileId: string, pageId?: string, why: WorkingFile['why'] = 'fileId') {
  if (working?.fileId === fileId) {
    if (pageId) working.pageId = pageId;
    if (why === 'created') working.why = why;
    return;
  }
  working = { fileId, ...(pageId ? { pageId } : {}), why };
}

/** A page of the working file named without fileId. */
export function rememberPage(fileId: string, pageId: string): void {
  if (working?.fileId === fileId) working.pageId = pageId;
}

/** The working file is gone (deleted): forget it. */
export function forgetFile(fileId: string): void {
  if (working?.fileId === fileId) working = undefined;
}

/** True the first time `key` is asked in this session. */
export function once(key: string): boolean {
  if (told.has(key)) return false;
  told.add(key);
  return true;
}

export function resetSession(): void {
  working = undefined;
  told.clear();
  exists.clear();
}
