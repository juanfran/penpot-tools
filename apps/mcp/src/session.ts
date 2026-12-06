/**
 * What this MCP session (one server process, one agent) has settled on:
 *
 * - the working file (and page): the file (page) the agent last WROTE to,
 *   or the file `pages create-file` made. Reads never change it. Calls
 *   without `fileId` use it before the viewer selection, so a click in the
 *   viewer never redirects a session that is writing to its file — unless
 *   the user moved the viewer to another file since that write (fresher
 *   intent): then the viewer wins (`tools/target.ts`);
 * - which one-time notes were already told (`once`): the comments safety
 *   preamble, the "no pageId" note of a file…
 *
 * Reset with the runtime (`configureRuntime`, tests).
 */

export interface WorkingFile {
  fileId: string;
  /** The page of the last write (it existed then). */
  pageId?: string;
  /** How it became the working file. */
  why: 'written' | 'created';
  /** The viewer's file and page when it became the working file (to tell when the user moved). */
  viewerFile?: string;
  viewerPage?: string;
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

/**
 * A write landed on (or create-file made) this file and page: later calls
 * without fileId use it. `viewer` is the viewer selection at that moment.
 */
export function rememberWorkingFile(
  fileId: string,
  pageId: string | undefined,
  why: WorkingFile['why'],
  viewer?: { fileId: string; pageId?: string },
): void {
  working = {
    fileId,
    ...(pageId ? { pageId } : {}),
    why: working?.fileId === fileId && working.why === 'created' ? 'created' : why,
    ...(viewer ? { viewerFile: viewer.fileId } : {}),
    ...(viewer?.pageId ? { viewerPage: viewer.pageId } : {}),
  };
}

/** The working file's remembered page is gone (deleted): forget the page. */
export function forgetPage(fileId: string, pageId: string): void {
  if (working?.fileId === fileId && working.pageId === pageId) delete working.pageId;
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
