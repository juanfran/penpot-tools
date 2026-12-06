/**
 * Target resolution for write (and engine read) tools. The viewer selection
 * is read ONCE per call and echoed in the response, so a click in the viewer
 * in the middle of a task cannot silently change what a later call edits.
 *
 * Without fileId a call uses, in order: the session's working file (the
 * last fileId passed, or the file `create-file` made: `session.ts`), then
 * the viewer selection (refused when that file no longer exists).
 */
import type { ReplicaFile } from '@penpot-tools/penpot-edit';
import { engine, readFile } from '../runtime.ts';
import {
  forgetFile,
  knownToExist,
  noteExists,
  once,
  rememberFile,
  rememberPage,
  workingFile,
} from '../session.ts';
import { readState, type McpSelection } from '../state.ts';
import { fileStatus } from './files.ts';

export interface Target {
  fileId: string;
  /** Undefined only when the file has to be read to pick its first page. */
  pageId?: string;
  shapeId?: string;
  /** The selection as read for this call (undefined: none). */
  selection?: McpSelection;
  /** Where fileId/pageId came from. */
  from: 'args' | 'selection' | 'markup' | 'session';
  /** `session`: how the file became the session's (`fileId` of an earlier call, or created). */
  why?: 'fileId' | 'created';
}

/** No fileId given and the viewer selection's file no longer exists. */
export class StaleSelectionError extends Error {
  constructor(readonly selection: McpSelection) {
    super(
      `No fileId given and the viewer selection points to file ${selection.fileId}, which no longer exists (deleted). Pass fileId (list_files lists the files), or open another file in the viewer.`,
    );
  }
}

async function assertSelectionExists(sel: McpSelection): Promise<void> {
  if (knownToExist(sel.fileId)) return;
  const status = await engine().then(
    (ctx) => fileStatus(ctx, sel.fileId),
    () => 'unknown' as const,
  );
  if (status === 'missing') {
    forgetFile(sel.fileId);
    throw new StaleSelectionError(sel);
  }
  if (status === 'ok') noteExists(sel.fileId);
}

export async function resolveIds(args: {
  fileId?: string;
  pageId?: string;
  shapeId?: string;
}): Promise<Target> {
  const state = await readState();
  const sel = state.selection;
  if (args.fileId) {
    rememberFile(args.fileId, args.pageId);
    const remembered = workingFile()?.pageId;
    const samePage = sel && sel.fileId === args.fileId;
    const pageId = args.pageId ?? remembered ?? (samePage ? sel.pageId : undefined);
    return {
      fileId: args.fileId,
      ...(pageId ? { pageId } : {}),
      shapeId: args.shapeId,
      selection: sel,
      from: 'args',
    };
  }
  const w = workingFile();
  if (w) {
    if (args.pageId) rememberPage(w.fileId, args.pageId);
    const viewerHere = sel?.fileId === w.fileId ? sel : undefined;
    const pageId = args.pageId ?? w.pageId ?? viewerHere?.pageId;
    const explicit = !!(args.pageId || args.shapeId);
    const shapeId =
      !explicit && viewerHere && viewerHere.pageId === pageId ? viewerHere.shapeId : args.shapeId;
    return {
      fileId: w.fileId,
      ...(pageId ? { pageId } : {}),
      ...(shapeId ? { shapeId } : {}),
      selection: sel,
      from: 'session',
      why: w.why,
    };
  }
  if (!sel) {
    throw new Error(
      'No file given and no viewer selection. Pass fileId (pageId optional: default the first page; list_files lists files), or open a file in the viewer (http://localhost:3000).',
    );
  }
  await assertSelectionExists(sel);
  const explicit = !!(args.pageId || args.shapeId);
  return {
    fileId: sel.fileId,
    pageId: args.pageId ?? sel.pageId,
    shapeId: explicit ? args.shapeId : sel.shapeId,
    selection: sel,
    from: args.pageId || args.shapeId ? 'args' : 'selection',
  };
}

/**
 * File, page and layer for the read tools that work on one page (get_html,
 * get_comments, get_page_overview, get_screenshot, list_assets). An explicit
 * pageId wins. Without one:
 * - a shapeId passed in → the page that holds it (`pageForShapes`);
 * - the session's page of that file, or the viewer's page of the viewer's file;
 * - any other file → its first page. The viewer's page belongs to another
 *   file there, so it is never used.
 * `note` says when the page was picked rather than given, and how to get
 * another one (once per file and session).
 */
export async function resolveReadTarget(
  token: string,
  args: { fileId?: string; pageId?: string; shapeId?: string },
): Promise<{ fileId: string; pageId: string; shapeId?: string; note?: string }> {
  const t = await resolveIds(args);
  const base = { fileId: t.fileId, ...(t.shapeId ? { shapeId: t.shapeId } : {}) };
  if (args.pageId) return { ...base, pageId: args.pageId };
  if (!args.shapeId && t.pageId) return { ...base, pageId: t.pageId };
  const file = await readFile(t.fileId, token);
  if (args.shapeId) {
    const r = pageForShapes(file, undefined, [args.shapeId], t.pageId ?? viewerPageOf(t, file.id));
    return { ...base, pageId: r.pageId, ...(r.note ? { note: r.note } : {}) };
  }
  const first = pageOf(file, undefined);
  const note = firstPageNote(file, t);
  return { ...base, pageId: first, ...(note ? { note } : {}) };
}

const NOTE_PAGES = 10;

/**
 * Says the first page of `file` was read because no pageId was given and
 * neither the session nor the viewer names a page of it, naming up to 10
 * other pages with ids. Undefined for a one-page file, and after the first
 * time in this session for the same file and pages.
 */
export function firstPageNote(file: ReplicaFile, t: Pick<Target, 'selection' | 'from'>) {
  const pages = file.data.pages as string[];
  if (pages.length < 2) return undefined;
  if (!once(`first-page|${file.id}|${pages.join(',')}`)) return undefined;
  const others = pages.slice(1, 1 + NOTE_PAGES).map((p) => `"${pageName(file, p)}" ${p}`);
  const more = pages.length - 1 - others.length;
  const why =
    t.from === 'session'
      ? 'no page of it named in this session'
      : `the viewer shows ${t.selection ? 'another file' : 'no file'}`;
  return (
    `no pageId: read the first page "${pageName(file, pages[0]!)}" of file "${file.name}" ` +
    `(${why}). Other pages: ${others.join(', ')}` +
    `${more ? ` … +${more} more` : ''}. Said once per file.`
  );
}

/** The viewer's page, when the viewer shows this file. */
export function viewerPageOf(t: Pick<Target, 'selection'>, fileId: string): string | undefined {
  return t.selection?.fileId === fileId ? t.selection.pageId : undefined;
}

export function pageOf(file: ReplicaFile, pageId: string | undefined): string {
  if (pageId) {
    if (!file.data.pagesIndex[pageId as never]) {
      throw new Error(`Page ${pageId} not found in file "${file.name}". ${pagesList(file)}`);
    }
    return pageId;
  }
  return file.data.pages[0] as string;
}

/**
 * The page to read `shapeIds` on. An explicit `pageId` wins. Otherwise the
 * pages holding the shape decide: one page → that page; several (a
 * duplicated page keeps the layer ids, as in Penpot) → the viewer's page if
 * it is one of them (`note` says so), else an error asking for `pageId`.
 * Without shape ids: the viewer's page, else the first page.
 */
export function pageForShapes(
  file: ReplicaFile,
  explicitPageId: string | undefined,
  shapeIds: readonly string[],
  viewerPageId?: string,
): { pageId: string; note?: string } {
  if (explicitPageId) return { pageId: pageOf(file, explicitPageId) };
  const viewer =
    viewerPageId && file.data.pagesIndex[viewerPageId as never] ? viewerPageId : undefined;
  const ids = shapeIds.filter((id) => id && id !== ROOT_SHAPE);
  if (!ids.length) return { pageId: viewer ?? (file.data.pages[0] as string) };
  const has = (p: string) =>
    ids.every(
      (id) => !!(file.data.pagesIndex[p as never]?.objects as Record<string, unknown>)?.[id],
    );
  const pages = (file.data.pages as string[]).filter(has);
  if (pages.length === 0) return { pageId: viewer ?? (file.data.pages[0] as string) };
  if (pages.length === 1) return { pageId: pages[0]! };
  const list = pages.map((p) => `"${pageName(file, p)}" ${p}`).join(', ');
  if (viewer && pages.includes(viewer))
    return {
      pageId: viewer,
      note: `layer ${ids[0]} is on ${pages.length} pages (${list}); read on the viewer's page "${pageName(file, viewer)}" — pass pageId for another`,
    };
  throw new Error(
    `Layer ${ids[0]} is on ${pages.length} pages of file "${file.name}" (a duplicated page keeps the layer ids): ${list}. Pass pageId.`,
  );
}

const ROOT_SHAPE = '00000000-0000-0000-0000-000000000000';

export function pageName(file: ReplicaFile, pageId: string): string {
  return String(
    (file.data.pagesIndex[pageId as never] as { name?: string } | undefined)?.name ?? '?',
  );
}

export function pagesList(file: ReplicaFile): string {
  return `Pages: ${file.data.pages.map((p) => `"${pageName(file, p)}" ${p}`).join(', ')}.`;
}

const SOURCE: Record<Target['from'], string> = {
  args: '',
  markup: ' (markup header)',
  selection: ' (viewer selection)',
  session: '',
};

/**
 * One line echoing what the call acted on and where that came from: nothing
 * added for ids the call passed, `(viewer selection)`, `(markup header)`, or
 * `(session file: …)` when an earlier call of this session named the file.
 */
export function targetLine(
  file: ReplicaFile,
  pageId: string,
  t: Pick<Target, 'from' | 'selection' | 'why'>,
  extra = '',
): string {
  const head = `target: file "${file.name}" ${file.id} · page "${pageName(file, pageId)}" ${pageId}${extra}`;
  if (t.from !== 'session') return head + SOURCE[t.from];
  const how = t.why === 'created' ? 'created by create-file' : 'the fileId of an earlier call';
  const viewer =
    t.selection && t.selection.fileId !== file.id ? '; the viewer shows another file' : '';
  return `${head} (session file: ${how}${viewer})`;
}
