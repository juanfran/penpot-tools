/**
 * Target resolution for write (and engine read) tools. The viewer selection
 * is read ONCE per call and echoed in the response, so a click in the viewer
 * in the middle of a task cannot silently change what a later call edits.
 */
import type { ReplicaFile } from '@penpot-tools/penpot-edit';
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
      'No file given and no viewer selection. Pass fileId (and pageId), or open a file in the viewer (http://localhost:3000).',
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

export function pageOf(file: ReplicaFile, pageId: string | undefined): string {
  if (pageId) {
    if (!file.data.pagesIndex[pageId as never]) {
      throw new Error(`Page ${pageId} not found in file "${file.name}". ${pagesList(file)}`);
    }
    return pageId;
  }
  return file.data.pages[0] as string;
}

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
