/**
 * Target resolution for write (and engine read) tools. The viewer selection
 * is read ONCE per call and echoed in the response, so a click in the viewer
 * in the middle of a task cannot change what that call edits.
 *
 * - An explicit `fileId` wins for that call, and only for that call.
 * - Without one, the most recent intent wins (`session.ts`): the agent's
 *   last real write (its file and page) when it came after the viewer
 *   selection's last change, else the viewer selection (refused when its
 *   file no longer exists). A call whose implicit file is not the viewer's
 *   says so, once per change of either side.
 * - Neither a write nor a selection: the last file a call named.
 * - No `pageId`: the more recent of the last write's page (dropped, with a
 *   note, when it no longer exists) and the viewer's page of that file; else
 *   none (the caller picks the first page). A `pageId` without `fileId` that
 *   the implicit file does not have is looked up in the other side's file.
 */
import { ROOT_ID, type ReplicaFile } from '@penpot-tools/penpot-edit';
import { noteCallTarget, noteCallWarning, sourceText } from '../call-notices.ts';
import { engine, readFile } from '../runtime.ts';
import {
  agentWrite,
  changedSince,
  forgetPage,
  knownToExist,
  noteExists,
  intentNow,
  lastSeenViewer,
  namedFile,
  noteNamed,
  observeViewer,
  once,
  takeGoneFile,
  type AgentWrite,
} from '../session.ts';
import { readStateChecked, type McpSelection } from '../state.ts';
import { fileStatus } from './files.ts';
import { parseMarkupHeader } from './markup-header.ts';

export interface Target {
  fileId: string;
  /** Undefined only when the file has to be read to pick its first page. */
  pageId?: string;
  shapeId?: string;
  /** The selection as read for this call (undefined: none). */
  selection?: McpSelection;
  /** Where fileId came from. */
  from: 'args' | 'selection' | 'markup' | 'session';
  /** `session`: how the file became the session's (last written to, or created). */
  why?: AgentWrite['why'] | 'read';
  /** Notes for the agent: the implicit file is not the viewer's, a fallback, … */
  note?: string;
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
  if (status === 'missing') throw new StaleSelectionError(sel);
  if (status === 'ok') noteExists(sel.fileId);
}

/**
 * The viewer selection for this call, and when it last changed (seen by the
 * session). An unreadable state file (being rewritten, corrupt) is no change:
 * the selection last seen stands.
 */
export async function viewerNow(): Promise<{ selection?: McpSelection; at: number }> {
  const { state, unreadable } = await readStateChecked();
  if (unreadable) {
    const seen = lastSeenViewer();
    return { ...(seen?.selection ? { selection: seen.selection } : {}), at: seen?.at ?? 0 };
  }
  return {
    ...(state.selection ? { selection: state.selection } : {}),
    at: observeViewer(state.selection, state),
  };
}

/** The agent's last write is the more recent intent (calls without fileId use its file). */
export function writeWins(
  w: AgentWrite | undefined,
  sel: McpSelection | undefined,
  viewerAt: number,
): boolean {
  return !!w && (!sel || w.at > viewerAt);
}

const hasPage = (file: ReplicaFile, pageId: string) => !!file.data.pagesIndex[pageId as never];

/**
 * The page to use in `fileId` when the call names none: the more recent of
 * the last write's page there (if it still exists) and the viewer's page there.
 */
async function implicitPage(
  fileId: string,
  sel: McpSelection | undefined,
  viewerAt: number,
): Promise<{ pageId?: string; note?: string }> {
  const w = agentWrite();
  const written = w?.fileId === fileId ? w.pageId : undefined;
  const viewer = sel?.fileId === fileId ? sel.pageId : undefined;
  if (viewer && (!written || viewerAt >= w!.at)) return { pageId: viewer };
  if (!written) return {};
  const file = await readFile(fileId).catch(() => undefined);
  if (!file || hasPage(file, written)) return { pageId: written };
  forgetPage(fileId, written);
  return {
    ...(viewer ? { pageId: viewer } : {}),
    note: `page ${written} of this session's last write no longer exists: ${viewer ? `used the viewer's page ${viewer}` : 'read the first page'} (pass pageId for another).`,
  };
}

/** The call's target; its note goes with the call's warnings. */
export async function resolveIds(args: {
  fileId?: string;
  pageId?: string;
  shapeId?: string;
}): Promise<Target> {
  const t = await resolveTarget(args);
  if (t.note) noteCallWarning(t.note);
  return t;
}

async function resolveTarget(args: {
  fileId?: string;
  pageId?: string;
  shapeId?: string;
}): Promise<Target> {
  const t = await resolve(args);
  noteCallTarget({
    // after the viewer was seen: a write of this call is newer than what it saw
    at: intentNow(),
    fileId: t.fileId,
    from: t.from,
    ...(t.why ? { why: t.why } : {}),
    ...(t.selection ? { selection: t.selection } : {}),
  });
  return t;
}

type Side = Pick<Target, 'fileId' | 'from' | 'why'>;

async function resolve(args: { fileId?: string; pageId?: string; shapeId?: string }) {
  const { selection: sel, at: viewerAt } = await viewerNow();
  const notes: string[] = [];
  const gone = takeGoneFile();
  if (gone)
    notes.push(
      `file ${gone} (this session's last write) no longer exists: calls without fileId follow the viewer selection.`,
    );
  const done = (t: Target): Target => {
    const note = [...notes, t.note].filter(Boolean).join(' ');
    return { ...t, ...(note ? { note } : { note: undefined }) };
  };
  if (args.fileId) {
    noteNamed(args.fileId, args.pageId);
    const p = args.pageId
      ? { pageId: args.pageId }
      : await implicitPage(args.fileId, sel, viewerAt);
    if (p.note) notes.push(p.note);
    return done({
      fileId: args.fileId,
      ...(p.pageId ? { pageId: p.pageId } : {}),
      shapeId: args.shapeId,
      selection: sel,
      from: 'args',
    });
  }
  const w = agentWrite();
  const session = writeWins(w, sel, viewerAt);
  const mine = session ? w : undefined;
  const named = namedFile();
  if (!session && !sel && named) {
    const pageId = args.pageId ?? named.pageId;
    return done({
      fileId: named.fileId,
      from: 'session',
      why: 'read',
      ...(pageId ? { pageId } : {}),
      shapeId: args.shapeId,
    });
  }
  if (!session && !sel) {
    throw new Error(
      'No file given and no viewer selection. Pass fileId (pageId optional: default the first page; list_files lists files).',
    );
  }
  const primary: Side = session
    ? { fileId: mine!.fileId, from: 'session', why: mine!.why }
    : { fileId: sel!.fileId, from: 'selection' };
  if (!session) await assertSelectionExists(sel!);
  // the other side's file, for a pageId the implicit file does not have
  const other: Side | undefined = session
    ? sel && sel.fileId !== mine!.fileId
      ? { fileId: sel.fileId, from: 'selection' }
      : undefined
    : w && w.fileId !== sel!.fileId
      ? { fileId: w.fileId, from: 'session', why: w.why }
      : undefined;
  if (args.pageId) {
    const elsewhere = await pageElsewhere(primary, other, args.pageId, sel);
    if (elsewhere) return done(elsewhere);
  }
  const p = args.pageId
    ? { pageId: args.pageId }
    : session
      ? await implicitPage(mine!.fileId, sel, viewerAt)
      : { pageId: sel!.pageId };
  if (p.note) notes.push(p.note);
  const explicit = !!(args.pageId || args.shapeId);
  const viewerHere = sel?.fileId === primary.fileId && sel.pageId === p.pageId ? sel : undefined;
  const shapeId = explicit ? args.shapeId : viewerHere?.shapeId;
  // the implicit file is not the viewer's: said once per change of either side
  const differs = mine && sel && sel.fileId !== mine.fileId;
  if (changedSince('differs', differs ? `${mine.fileId}|${sel.fileId}` : undefined))
    notes.push(
      `calls without fileId use file ${mine!.fileId} (this session's last write came after the viewer's last change); the viewer shows file ${sel!.fileId}: pass fileId for it (a new viewer selection takes over).`,
    );
  if (
    !session &&
    w &&
    w.fileId !== sel!.fileId &&
    changedSince('follow', `${w.fileId}|${sel!.fileId}|${viewerAt}`)
  )
    notes.push(
      `the viewer selection changed to file ${sel!.fileId} after this session's last write to file ${w.fileId}: following the viewer (pass fileId=${w.fileId} to work there).`,
    );
  return done({
    ...primary,
    ...(p.pageId ? { pageId: p.pageId } : {}),
    ...(shapeId ? { shapeId } : {}),
    selection: sel,
  });
}

/**
 * The file a call's layer ids belong to (short ones are looked up in it
 * before the tool runs, `short-ids.ts`): the one the call will act on, or
 * undefined when it cannot be told or read (the tool then says why).
 */
export async function fileOfIds(args: {
  fileId?: string;
  pageId?: string;
  markup?: string;
}): Promise<ReplicaFile | undefined> {
  const read = (id: string | undefined) =>
    id ? readFile(id).catch(() => undefined) : Promise.resolve(undefined);
  const given = args.fileId ?? parseMarkupHeader(args.markup ?? '').fileId;
  if (given) return read(given);
  const { selection, at } = await viewerNow();
  const w = agentWrite();
  const sides = writeWins(w, selection, at)
    ? [w!.fileId, selection?.fileId]
    : [selection?.fileId ?? namedFile()?.fileId, w?.fileId];
  const file = await read(sides[0]);
  if (!args.pageId || !file || hasPage(file, args.pageId)) return file;
  const other = await read(sides[1]);
  return other && hasPage(other, args.pageId) ? other : file;
}

/** `args` and its ops that give `pageId` something else than an id or `$N`: a page name. */
export function namingPages(args: unknown): Array<{ pageId: string }> {
  const a = args as { ops?: unknown } | undefined;
  return [a, ...(Array.isArray(a?.ops) ? (a.ops as unknown[]) : [])].filter(
    (x): x is { pageId: string } => {
      const v = (x as { pageId?: unknown } | null)?.pageId;
      return typeof v === 'string' && !/^\$|^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(v);
    },
  );
}

/** Each page name of {@link namingPages} that exactly one page of `file` has, replaced by its id. */
export function resolvePageNames(named: Array<{ pageId: string }>, file: ReplicaFile): void {
  for (const x of named) {
    const pages = file.data.pages.filter((p) => pageName(file, p) === x.pageId);
    if (pages.length === 1) x.pageId = pages[0]!;
  }
}

const sideName = (s: Side, file?: ReplicaFile) =>
  `${s.from === 'session' ? 'the session file' : "the viewer's file"}${file ? ` "${file.name}"` : ''} ${s.fileId}`;

/**
 * A `pageId` given without `fileId` that the implicit file does not have:
 * the other side's file when it has it (a target on it), else an error
 * naming both files.
 */
async function pageElsewhere(
  primary: Side,
  other: Side | undefined,
  pageId: string,
  sel: McpSelection | undefined,
): Promise<Target | undefined> {
  const file = await readFile(primary.fileId).catch(() => undefined);
  if (!file || hasPage(file, pageId)) return undefined;
  const alt = other ? await readFile(other.fileId).catch(() => undefined) : undefined;
  if (other && alt && hasPage(alt, pageId))
    return {
      ...other,
      pageId,
      selection: sel,
      note: `page ${pageId} is not in ${sideName(primary, file)}; it is in ${sideName(other, alt)}: used that one (pass fileId to be explicit).`,
    };
  throw new Error(
    `Page ${pageId} is not in ${sideName(primary, file)}${other ? ` nor in ${sideName(other, alt)}` : ''}. Pass fileId with it. ${pagesList(file)}`,
  );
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
  // the target note goes with the call's warnings: told even when the read then fails
  const t = await resolveIds(args);
  return readPage(token, args, t);
}

async function readPage(
  token: string,
  args: { fileId?: string; pageId?: string; shapeId?: string },
  t: Target,
): Promise<{ fileId: string; pageId: string; shapeId?: string; note?: string }> {
  const base = { fileId: t.fileId, ...(t.shapeId ? { shapeId: t.shapeId } : {}) };
  if (t.pageId && (args.pageId || !args.shapeId)) return { ...base, pageId: t.pageId };
  const file = await readFile(t.fileId, token);
  if (args.shapeId) {
    const r = pageForShapes(file, undefined, [args.shapeId], viewerPageOf(t, file.id));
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
  const ids = shapeIds.filter((id) => id && id !== ROOT_ID);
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
 * `(session file: …)` when the file is the one this session last wrote to.
 */
export function targetLine(
  file: ReplicaFile,
  pageId: string,
  t: Pick<Target, 'from' | 'selection' | 'why'>,
  extra = '',
): string {
  const head = `target: file "${file.name}" ${file.id} · page "${pageName(file, pageId)}" ${pageId}${extra}`;
  if (t.from !== 'session') return head + SOURCE[t.from];
  const viewer =
    t.selection && t.selection.fileId !== file.id ? '; the viewer shows another file' : '';
  return `${head} (${sourceText(t)}${viewer})`;
}
