/**
 * Process-wide engine state shared by every tool call:
 *
 * - one `PenpotClient` + `ReplicaStore` per (instance, token): reads and
 *   writes share the decoded file, and a read only refetches when the
 *   file's revision moved (cheap `getRevision` check);
 * - one `Journal` (undo) and the lock directory;
 * - read snapshots: the file as `get_html({editable:true})` served it, so a
 *   later `write_markup` patch is planned against what the agent read and
 *   the per-shape preconditions catch edits made by others in between;
 * - read bases: the revision of the agent's last read of each page, the
 *   default `basedOn` of the other write tools (what others changed since
 *   is checked against what the write touches);
 * - media uploaded in this process (so markup can reference it right away);
 * - engine notices: every file read through the store and every client
 *   warning is noted on the current tool call (`call-notices.ts`).
 *
 * Tests replace the client factory and the directories with
 * `configureRuntime`.
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  applyChanges,
  Journal,
  PenpotClient,
  ReplicaStore,
  entityKey,
  type BaseOf,
  type Change,
  type EntityTouch,
  type ClientWarning,
  type PenpotWriteClient,
  type ReplicaFile,
  type Uuid,
} from '@penpot-tools/penpot-edit';
import {
  catalogWithTeamFonts,
  fetchTeamFonts,
  penpotFontCatalog,
  type FontCatalog,
} from '@penpot-tools/penpot-text';
import type { Page } from '@penpot-tools/converter/types';
import {
  noteClientUsed,
  noteClientWarning,
  noteFileRead,
  type FileNoticeSource,
} from './call-notices.ts';
import { CLIENT_NAME } from './client-name.ts';
import { getStateBaseUrl, requireToken } from './state.ts';

/** What the tools need from a Penpot client. `PenpotClient` implements all of it. */
export type EngineClient = PenpotWriteClient &
  Partial<
    Pick<
      PenpotClient,
      | 'uploadMedia'
      | 'createFile'
      | 'renameFile'
      | 'getFileLibraries'
      | 'rpc'
      | 'getProjectFiles'
      | 'unknownFeatures'
    >
  >;

export interface EngineContext {
  baseUrl: string;
  token: string;
  client: EngineClient;
  store: ReplicaStore;
  /** File id → what the agent read of it, and at which revision (`noteRead`). */
  reads: Map<string, FileReads>;
}

/**
 * What the agent read of one file in this session: the revision each write
 * is checked against, per layer (`readBase`).
 */
export interface FileReads {
  /** The first read of the file: the base of what it never read itself. */
  first: number;
  /** Page id → a read of the whole page. */
  pages: Map<string, number>;
  /** `${pageId}|${shapeId}` → a read of the layer and everything under it. */
  subtrees: Map<string, number>;
  /**
   * `${pageId}|${shapeId}` → our own writes that moved the layer (oldest
   * first): their revision and the layer's ancestors before the move. A
   * subtree read before the first of them showed the layer only if its root
   * was among those ancestors.
   */
  moved: Map<string, OwnMoves>;
  /** Tokens, library colours / typographies, components. */
  library?: number;
}

/** What the runtime hands a client it builds. */
export interface ClientHooks {
  /** Pass as the client's `onWarning`: the warning reaches the current tool call. */
  onWarning: (message: string, warning: ClientWarning) => void;
}

export interface RuntimeConfig {
  /** Build the client for an instance + token. Default: a real `PenpotClient`. */
  createClient?: (baseUrl: string, token: string, hooks: ClientHooks) => EngineClient;
  /** Undo journal directory. Default `~/.config/penpot-tools/journal` (or `PENPOT_JOURNAL_DIR`). */
  journalDir?: string;
  /** Lock directory. Default `~/.config/penpot-tools/locks` (or `PENPOT_LOCK_DIR`). */
  lockDir?: string;
  /**
   * Measure texts (position-data, auto sizes) and resolve team fonts with the
   * instance. Default true. Tests turn it off (no instance to fetch fonts from).
   */
  textMeasurement?: boolean;
  /**
   * Start Penpot's render browser in the background on the session's first
   * call that will want a screenshot (`render/session-prewarm.ts`). Default
   * true with the real client, false with `createClient` (tests: no
   * instance to render with).
   */
  prewarmRender?: boolean;
}

let config: RuntimeConfig = {};
const contexts = new Map<string, EngineContext>();
/** Per context: its client's warnings raised outside any tool call, for the next call using it. */
const warningQueues = new WeakMap<EngineContext, Set<string>>();
let journal: Journal | null = null;

export function configureRuntime(next: RuntimeConfig): void {
  config = next;
  contexts.clear();
  journal = null;
  snapshots.clear();
  patched.clear();
  uploads.clear();
  writeFiles.clear();
  catalogs.clear();
}

function keyOf(baseUrl: string, token: string): string {
  return `${baseUrl}|${createHash('sha256').update(token).digest('hex').slice(0, 16)}`;
}

/**
 * Client + replica store for the configured instance and token. The token
 * and base URL are re-read on every call (the viewer may log in again);
 * the client and its cache are kept per pair.
 */
export async function engine(token?: string): Promise<EngineContext> {
  const tk = token ?? (await requireToken());
  const baseUrl = getStateBaseUrl();
  const key = keyOf(baseUrl, tk);
  let ctx = contexts.get(key);
  if (!ctx) {
    let source: (fileId: string) => FileNoticeSource = () => ({
      unknownFeatures: () => undefined,
      name: () => undefined,
    });
    const queue = new Set<string>();
    const hooks: ClientHooks = {
      onWarning: (message, warning) => noteClientWarning(message, warning, source, queue),
    };
    const client =
      config.createClient?.(baseUrl, tk, hooks) ??
      new PenpotClient({
        baseUrl,
        token: tk,
        clientName: CLIENT_NAME,
        timeoutMs: 60_000,
        onWarning: hooks.onWarning,
      });
    const store = new NoticingStore(client);
    const listUnknown = client.unknownFeatures?.bind(client);
    source = (fileId) => ({
      unknownFeatures: () => listUnknown?.(fileId as Uuid),
      name: () => store.peek(fileId as Uuid)?.name,
    });
    store.source = source;
    ctx = { baseUrl, token: tk, client, store, reads: new Map() };
    contexts.set(key, ctx);
    warningQueues.set(ctx, queue);
  }
  const queue = warningQueues.get(ctx);
  if (queue) noteClientUsed(queue);
  return ctx;
}

/** A replica store that notes every file read on the current tool call. */
class NoticingStore extends ReplicaStore {
  source: ((fileId: string) => FileNoticeSource) | undefined;

  override get(fileId: Uuid, opts?: Parameters<ReplicaStore['get']>[1]): Promise<ReplicaFile> {
    if (this.source) noteFileRead(fileId, this.source(fileId));
    return super.get(fileId, opts);
  }
}

/** Whether tool calls may warm the render browser ({@link RuntimeConfig.prewarmRender}). */
export function renderPrewarmEnabled(): boolean {
  return config.prewarmRender ?? !config.createClient;
}

export function getJournal(): Journal {
  journal ??= new Journal({ dir: config.journalDir ?? process.env['PENPOT_JOURNAL_DIR'] });
  return journal;
}

export function lockOptions(): { dir?: string } {
  const dir = config.lockDir ?? process.env['PENPOT_LOCK_DIR'];
  return dir ? { dir } : {};
}

/** `{ baseUrl, token }` for penpot-text, or undefined when measurement is off. */
export function textOptions(ctx: EngineContext): { baseUrl: string; token: string } | undefined {
  if (config.textMeasurement === false) return undefined;
  return { baseUrl: ctx.baseUrl, token: ctx.token };
}

const catalogs = new Map<string, Promise<FontCatalog>>();

/** Builtin + Google fonts, plus the team's own fonts when they can be read (cached per team). */
export function fontCatalog(ctx: EngineContext, teamId: string | undefined): Promise<FontCatalog> {
  if (!teamId || config.textMeasurement === false) return Promise.resolve(penpotFontCatalog());
  const key = `${keyOf(ctx.baseUrl, ctx.token)}|${teamId}`;
  let p = catalogs.get(key);
  if (!p) {
    p = fetchTeamFonts({ baseUrl: ctx.baseUrl, token: ctx.token, teamId, clientName: CLIENT_NAME })
      .then((fonts) => (fonts.length ? catalogWithTeamFonts(fonts) : penpotFontCatalog()))
      .catch(() => penpotFontCatalog());
    catalogs.set(key, p);
  }
  return p;
}

// ---------------------------------------------------------------------------
// Reads through the replica
// ---------------------------------------------------------------------------

/** The file from the replica cache (revision check; full fetch only when it moved). */
export async function readFile(fileId: string, token?: string): Promise<ReplicaFile> {
  const ctx = await engine(token);
  return ctx.store.get(fileId as Uuid);
}

/** Our own moves of one layer (see {@link FileReads.moved}). */
export interface OwnMoves {
  list: Array<{ revn: number; from: readonly string[] }>;
  /** Older moves were dropped (past {@link MAX_OWN_MOVES}). */
  truncated: boolean;
}

const MAX_OWN_MOVES = 16;

/** What a read showed the agent (see {@link noteRead}). */
export type ReadScope =
  /** a whole page (get_html / get_screenshot of the page) */
  | { page: string }
  /** layers and everything under them (get_html / get_screenshot of a layer) */
  | { pageId: string; subtrees: readonly string[] }
  /** tokens and library assets (get_page_tokens) */
  | { library: true }
  /**
   * no layer's fills, strokes, opacity… (find, lint, get_page_overview): only
   * starts the session's reads of the file
   */
  | { file: true };

/** Subtree reads kept per file (past it the least recently read go). */
const MAX_READ_KEYS = 5000;

/** Keep `map` (insertion-ordered) within `MAX_READ_KEYS`, refreshing `key`. */
function touchKey<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > MAX_READ_KEYS) map.delete(map.keys().next().value!);
}

function bump(map: Map<string, number>, key: string, revn: number): void {
  const prev = map.get(key);
  if (prev !== undefined && prev >= revn) return;
  map.delete(key);
  map.set(key, revn);
  while (map.size > MAX_READ_KEYS) map.delete(map.keys().next().value!);
}

/**
 * The agent read `scope` of the file at `revn`: what it decides about those
 * layers from now on is based on that. A read of one layer moves only that
 * layer's base (and its children's for a subtree), never the page's. Reads
 * only move forward.
 */
export function noteRead(ctx: EngineContext, fileId: string, revn: number, scope: ReadScope): void {
  let r = ctx.reads.get(fileId);
  if (!r) {
    r = { first: revn, pages: new Map(), subtrees: new Map(), moved: new Map() };
    ctx.reads.set(fileId, r);
  }
  if ('page' in scope) bump(r.pages, scope.page, revn);
  else if ('subtrees' in scope)
    for (const id of scope.subtrees) bump(r.subtrees, `${scope.pageId}|${id}`, revn);
  else if ('library' in scope) r.library = Math.max(r.library ?? -1, revn);
}

/**
 * The default `basedOn` of a write: for each layer it relies on, the last
 * read that showed that layer (the page, the layer or a layer above it, as
 * long as nobody else moved it in there since); for tokens and library
 * assets the last `get_page_tokens`; else the first read of the file in this
 * session. Undefined when the agent read nothing of the file (no check, as
 * before).
 */
export function readBase(ctx: EngineContext, fileId: string): BaseOf | undefined {
  const r = ctx.reads.get(fileId);
  if (!r) return undefined;
  // what others changed since a subtree read, once per revision per write
  const since = new Map<number, ReadonlyMap<string, EntityTouch> | null>();
  // our own move brought it under `root` after `revn`: the first of our
  // moves since then started outside `root`
  const movedInByUs = (pageId: string, id: string, root: string, revn: number) => {
    const m = r.moved.get(`${pageId}|${id}`);
    if (!m) return false;
    const first = m.list.find((x) => x.revn > revn);
    if (!first) return false;
    if (m.truncated && first === m.list[0]) return true; // an earlier one may be gone
    return !first.from.includes(root);
  };
  const reparented = (pageId: string, ids: readonly string[], root: string, revn: number) => {
    if (ids.some((id) => movedInByUs(pageId, id, root, revn))) return true;
    let t = since.get(revn);
    if (t === undefined) {
      const c = ctx.store.changesSince(fileId as Uuid, revn);
      t = c.ok ? c.touches : null;
      since.set(revn, t);
    }
    if (!t) return false; // unverifiable: the write is refused for it anyway
    return ids.some((id) => {
      const a = t.get(
        entityKey({ kind: 'shape', pageId: pageId as Uuid, shapeId: id as Uuid }),
      )?.attrs;
      return !!a && (a.has('parentId') || a.has('*'));
    });
  };
  return ({ kind, pageId, shapeId }) => {
    if (kind === 'page') return r.pages.get(shapeId) ?? r.first;
    if (kind !== 'shape') return r.library ?? r.first;
    let b = r.pages.get(pageId) ?? -1;
    if (r.subtrees.size) {
      const objects = ctx.store.peek(fileId as Uuid)?.data.pagesIndex[pageId as Uuid]?.objects as
        | Record<string, { parentId?: string } | undefined>
        | undefined;
      // `below`: the layers between the one written and the subtree's root
      const below: string[] = [];
      let id: string | undefined = shapeId;
      for (let guard = 0; id && guard < 500; guard++) {
        const read = r.subtrees.get(`${pageId}|${id}`);
        // a layer someone else moved under it later was not in that read
        if (read !== undefined && read > b && !reparented(pageId, below, id, read)) b = read;
        below.push(id);
        const parent: string | undefined = objects?.[id]?.parentId;
        id = parent && parent !== id ? parent : undefined;
      }
    }
    return b >= 0 ? b : r.first;
  };
}

/** `(pageId, id)` → the layer's ancestors (parent first) in a file as it was. */
export type AncestorsOf = (pageId: string, id: string) => readonly string[];

/**
 * The ancestors of every layer of `file` as it is now, for
 * {@link noteOwnWrite} after a write whose moves are not known yet (undo):
 * a parent map, so later in-place updates of the replica do not change it.
 */
export function ancestorsSnapshot(file: ReplicaFile | undefined): AncestorsOf {
  const parents = new Map<string, string>();
  for (const pid of file?.data.pages ?? []) {
    const objects = (file!.data.pagesIndex[pid]?.objects ?? {}) as Record<
      string,
      { parentId?: string }
    >;
    for (const [id, o] of Object.entries(objects))
      if (o.parentId && o.parentId !== id) parents.set(`${pid}|${id}`, o.parentId);
  }
  return (pageId, id) => {
    const out: string[] = [];
    let cur = parents.get(`${pageId}|${id}`);
    for (let guard = 0; cur && guard < 500; guard++) {
      out.push(cur);
      cur = parents.get(`${pageId}|${cur}`);
    }
    return out;
  };
}

/**
 * The ancestors, in `file` as it is now, of the layers `changes` move: taken
 * before the write (the replica is updated in place after it).
 */
export function ancestorsOfMoved(
  file: ReplicaFile | undefined,
  changes: readonly Change[],
): AncestorsOf {
  const known = new Map<string, readonly string[]>();
  for (const c of changes as unknown as Array<Record<string, unknown>>) {
    if (c['type'] !== 'mov-objects') continue;
    const pageId = c['pageId'] as string;
    const objects = (file?.data.pagesIndex[pageId as Uuid]?.objects ?? {}) as Record<
      string,
      { parentId?: string } | undefined
    >;
    for (const id of (c['shapes'] as string[] | undefined) ?? []) {
      const out: string[] = [];
      let cur = objects[id]?.parentId;
      for (let guard = 0; cur && guard < 500; guard++) {
        out.push(cur);
        const next: string | undefined = objects[cur]?.parentId;
        cur = next && next !== cur ? next : undefined;
      }
      known.set(`${pageId}|${id}`, out);
    }
  }
  return (pageId, id) => known.get(`${pageId}|${id}`) ?? [];
}

/**
 * Our write `changes` landed at `revn`; `before` gives each layer's
 * ancestors before it. A layer it moved does not take the base of a subtree
 * read made before, unless it was already under that subtree's root (a
 * reorder, a group, a move within what was read: see `readBase`).
 */
export function noteOwnWrite(
  ctx: EngineContext,
  fileId: string,
  revn: number,
  changes: readonly Change[],
  before: AncestorsOf,
): void {
  const r = ctx.reads.get(fileId);
  if (!r) return;
  for (const c of changes as unknown as Array<Record<string, unknown>>) {
    if (c['type'] !== 'mov-objects') continue;
    const pageId = c['pageId'] as string;
    for (const id of (c['shapes'] as string[] | undefined) ?? []) {
      const key = `${pageId}|${id}`;
      const m = r.moved.get(key) ?? { list: [], truncated: false };
      m.list.push({ revn, from: before(pageId, id) });
      if (m.list.length > MAX_OWN_MOVES) {
        m.list.shift();
        m.truncated = true;
      }
      touchKey(r.moved, key, m);
    }
  }
}

/** One page as the converter expects it, read through the replica (callers note what they show). */
export async function loadPage(token: string, fileId: string, pageId: string): Promise<Page> {
  return (await loadPageAt(token, fileId, pageId)).page;
}

/**
 * {@link loadPage} and the revision it was read at, taken together: the
 * replica's page is updated in place by later writes, so ask now, not after.
 */
export async function loadPageAt(
  token: string,
  fileId: string,
  pageId: string,
): Promise<{ page: Page; revn: number }> {
  const ctx = await engine(token);
  const file = await ctx.store.get(fileId as Uuid);
  const page = file.data.pagesIndex[pageId as Uuid] as unknown as Page | undefined;
  if (!page) {
    throw new Error(
      `Page ${pageId} not found in file "${file.name}" (pages: ${file.data.pages
        .map((id) => `${(file.data.pagesIndex[id] as { name?: string } | undefined)?.name} ${id}`)
        .join(', ')}).`,
    );
  }
  return { page, revn: file.revn };
}

// ---------------------------------------------------------------------------
// Read snapshots (what get_html editable served)
// ---------------------------------------------------------------------------

const MAX_SNAPSHOTS = 6;
/** `${fileId}@${revn}` → the file exactly as `get_html({editable:true})` read it. */
const snapshots = new Map<string, ReplicaFile>();
/**
 * Read id (the markup header's `read=`) → that read plus the writes of the
 * `write_markup` patches made FROM that markup, and nothing else.
 */
const patched = new Map<string, ReplicaFile>();

const snapKey = (fileId: string, revn: number) => `${fileId}@${revn}`;

function touch<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > MAX_SNAPSHOTS) map.delete(map.keys().next().value!);
}

/**
 * Keep a copy of `file` at its current revision and return a new read id
 * for the markup served from it (written in its header as `read=`).
 */
export function rememberRead(file: ReplicaFile): string {
  const key = snapKey(file.id, file.revn);
  touch(snapshots, key, snapshots.get(key) ?? structuredClone(file));
  return randomBytes(4).toString('hex');
}

/**
 * What markup read at `revn` was read from: the file at that revision plus
 * the patches written from that same markup (`readId`). Writes by any other
 * tool, markup or session are not in it, so a patch from this markup diffs
 * only its own edits, and the per-shape preconditions refuse what changed
 * since (old → new) instead of reverting it.
 */
export function readSnapshot(
  fileId: string,
  revn: number,
  readId?: string,
): ReplicaFile | undefined {
  const own = readId ? patched.get(readId) : undefined;
  if (own && own.id === fileId) return own;
  return snapshots.get(snapKey(fileId, revn));
}

/**
 * A `write_markup` patch from the markup `readId` (read at `revn`) landed:
 * that markup's snapshot moves forward by the write, so the same markup can
 * be edited and sent again. Nothing else ever advances a snapshot.
 */
export function advanceMarkupSnapshot(
  fileId: string,
  revn: number,
  readId: string,
  base: ReplicaFile,
  changes: readonly Change[],
): void {
  const from = readSnapshot(fileId, revn, readId) ?? base;
  const next = structuredClone(from);
  try {
    applyChanges(next, structuredClone(changes as Change[]));
    touch(patched, readId, next);
  } catch {
    patched.delete(readId);
  }
}

// ---------------------------------------------------------------------------
// Uploaded media and write bookkeeping
// ---------------------------------------------------------------------------

export interface MediaInfo {
  id: string;
  name: string;
  width: number;
  height: number;
  mtype: string;
}

const uploads = new Map<string, Map<string, MediaInfo>>();

export function rememberUpload(fileId: string, media: MediaInfo): void {
  let m = uploads.get(fileId);
  if (!m) uploads.set(fileId, (m = new Map()));
  m.set(media.id, media);
}

export function uploadedMedia(fileId: string): Map<string, MediaInfo> {
  return uploads.get(fileId) ?? new Map();
}

/** writeId → fileId of the writes done by this process (for `undo` without a fileId). */
const writeFiles = new Map<string, string>();

export function rememberWrite(writeId: string, fileId: string): void {
  writeFiles.set(writeId, fileId);
}

export function fileOfWrite(writeId: string): string | undefined {
  return writeFiles.get(writeId);
}
