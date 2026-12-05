/**
 * Target resolution for write (and engine read) tools. The viewer selection
 * is read ONCE per call and echoed in the response, so a click in the viewer
 * in the middle of a task cannot silently change what a later call edits.
 */
import type { ReplicaFile } from '@penpot-tools/penpot-edit';
import { readFile } from '../runtime.ts';
import { readState, type McpSelection } from '../state.ts';

export interface Target {
  fileId: string;
  /** Undefined only when the file has to be read to pick its first page. */
  pageId?: string;
  shapeId?: string;
  /** The selection as read for this call (undefined: none). */
  selection?: McpSelection;
  /** Where fileId/pageId came from. */
  from: 'args' | 'selection' | 'markup';
}

export async function resolveIds(args: {
  fileId?: string;
  pageId?: string;
  shapeId?: string;
}): Promise<Target> {
  const state = await readState();
  const sel = state.selection;
  if (args.fileId) {
    const samePage = sel && sel.fileId === args.fileId;
    return {
      fileId: args.fileId,
      pageId: args.pageId ?? (samePage ? sel.pageId : undefined),
      shapeId: args.shapeId,
      selection: sel,
      from: 'args',
    };
  }
  if (!sel) {
    throw new Error(
      'No file given and no viewer selection. Pass fileId (pageId optional: default the first page; list_files lists files), or open a file in the viewer (http://localhost:3000).',
    );
  }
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
 * - the viewer's file → the viewer's page;
 * - any other file → its first page. The viewer's page belongs to another
 *   file there, so it is never used.
 * `note` says when the page was picked rather than given, and how to get
 * another one.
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
    const r = pageForShapes(file, undefined, [args.shapeId], viewerPageOf(t, file.id));
    return { ...base, pageId: r.pageId, ...(r.note ? { note: r.note } : {}) };
  }
  const first = pageOf(file, undefined);
  const note = firstPageNote(file, t.selection);
  return { ...base, pageId: first, ...(note ? { note } : {}) };
}

const NOTE_PAGES = 10;

/**
 * Says the first page of `file` was read because no pageId was given and the
 * viewer shows another file (or none), naming up to 10 other pages with ids.
 * Undefined for a one-page file.
 */
export function firstPageNote(file: ReplicaFile, selection: McpSelection | undefined) {
  const pages = file.data.pages as string[];
  if (pages.length < 2) return undefined;
  const others = pages.slice(1, 1 + NOTE_PAGES).map((p) => `"${pageName(file, p)}" ${p}`);
  const more = pages.length - 1 - others.length;
  return (
    `no pageId: read the first page "${pageName(file, pages[0]!)}" of file "${file.name}" ` +
    `(the viewer shows ${selection ? 'another file' : 'no file'}). Other pages: ${others.join(', ')}` +
    `${more ? ` … +${more} more` : ''}.`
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

/** One line echoing what the call acted on (and the selection, when it was not used). */
export function targetLine(
  file: ReplicaFile,
  pageId: string,
  t: Pick<Target, 'from' | 'selection'>,
  extra = '',
): string {
  const head = `target: file "${file.name}" ${file.id} · page "${pageName(file, pageId)}" ${pageId}${extra}`;
  if (t.from === 'selection') return `${head} (viewer selection)`;
  const sel = t.selection;
  const selNote = sel
    ? ` · viewer selection is ${sel.fileId === file.id ? '' : `file ${sel.fileId} `}${sel.shapeId ? `shape ${sel.shapeId}` : `page ${sel.pageId}`}`
    : '';
  return `${head} (from ${t.from})${selNote}`;
}
