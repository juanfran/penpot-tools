/**
 * Process-wide engine state shared by every tool call:
 *
 * - one `PenpotClient` + `ReplicaStore` per (instance, token): reads and
 *   writes share the decoded file, and a read only refetches when the
 *   file's revision moved (cheap `getRevision` check, once per tool call);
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
  shareFile,
  fileLibraries,
  Journal,
  PenpotClient,
  ReplicaStore,
  type BaseOf,
  type Change,
  type ClientWarning,
  type PenpotWriteClient,
  type ReplicaFile,
  type TextMeasurer,
  type Uuid,
  penpotTextMeasurer,
  writeRenderer,
} from '@penpot-tools/penpot-edit';
import {
  catalogWithTeamFonts,
  fetchTeamFonts,
  penpotFontCatalog,
  type FontCatalog,
} from '@penpot-tools/penpot-text';
import type { Page } from '@penpot-tools/converter/types';
import {
  currentCall,
  noteCallWarning,
  noteClientUsed,
  noteClientWarning,
  noteFileRead,
  type FileNoticeSource,
} from './call-notices.ts';
import { CLIENT_NAME } from './client-name.ts';
import { resetSession } from './session.ts';
import { getPenpotBase, requireToken } from './state.ts';

/** What the tools need from a Penpot client. `PenpotClient` implements all of it. */
export type EngineClient = PenpotWriteClient &
  Pick<
    PenpotClient,
    | 'uploadMedia'
    | 'uploadFontVariant'
    | 'getFontVariants'
    | 'createFile'
    | 'renameFile'
    | 'getFileSnapshot'
    | 'getFileLibraries'
    | 'rpc'
    | 'unknownFeatures'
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
  /**
   * `${pageId}|${shapeId}` → the last read that showed this layer (it was in
   * what that read returned, at the time of the read), or the write of ours
   * that created it.
   */
  shown: Map<string, number>;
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
  /**
   * Cut the layer ids in answers (`short-ids.ts`). Default true. The test
   * server turns it off, so its tests compare ids as the file has them.
   */
  shortIds?: boolean;
}

let config: RuntimeConfig = {};
/** `warnings`: the client's, raised outside any tool call, for the next call using it. */
const contexts = new Map<string, { ctx: EngineContext; warnings: Set<string> }>();
let journal: Journal | null = null;

export function configureRuntime(next: RuntimeConfig): void {
  config = next;
  contexts.clear();
  journal = null;
  snapshots.clear();
  resetSession();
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
  const baseUrl = getPenpotBase();
  const key = keyOf(baseUrl, tk);
  let known = contexts.get(key);
  if (!known) {
    const source = (fileId: string): FileNoticeSource => ({
      unknownFeatures: () => client.unknownFeatures(fileId as Uuid),
      name: () => store.peek(fileId as Uuid)?.name,
      file: () => store.peek(fileId as Uuid),
    });
    const warnings = new Set<string>();
    const hooks: ClientHooks = {
      onWarning: (message, warning) => noteClientWarning(message, warning, source, warnings),
    };
    const client: EngineClient =
      config.createClient?.(baseUrl, tk, hooks) ??
      new PenpotClient({
        baseUrl,
        token: tk,
        clientName: CLIENT_NAME,
        timeoutMs: 60_000,
        onWarning: hooks.onWarning,
      });
    const store = new NoticingStore(client);
    store.source = source;
    known = { ctx: { baseUrl, token: tk, client, store, reads: new Map() }, warnings };
    contexts.set(key, known);
  }
  noteClientUsed(known.warnings);
  return known.ctx;
}

/**
 * A replica store that notes every file read on the current tool call, and
 * asks the backend for a file's revision once per call: a call that reads
 * the file many times (`get_html` measuring parts) works on one state of it
 * and pays one round trip. A copy marked stale is still refetched, and a
 * write asks again under its lock (`revalidate`).
 */
class NoticingStore extends ReplicaStore {
  source: ((fileId: string) => FileNoticeSource) | undefined;

  /** Tool call → file (with or without its tokens source) → its checked read. */
  private readonly checked = new WeakMap<object, Map<string, Promise<ReplicaFile>>>();

  /**
   * A write that leaves the copy to be read again (a path or a component
   * Penpot computes itself) has it read now, while the agent thinks, instead
   * of in its next call, which waits for this read if it is still running.
   */
  override commitWrite(
    ...args: Parameters<ReplicaStore['commitWrite']>
  ): ReturnType<ReplicaStore['commitWrite']> {
    const result = super.commitWrite(...args);
    const { fileId } = args[0];
    // the next call reads it again if this one fails
    if (this.isStale(fileId)) void this.refetch(fileId).catch(() => undefined);
    return result;
  }

  override async get(
    fileId: Uuid,
    opts: Parameters<ReplicaStore['get']>[1] = {},
  ): Promise<ReplicaFile> {
    if (this.source) noteFileRead(fileId, this.source(fileId));
    const call = currentCall();
    if (!call) return super.get(fileId, opts);
    let reads = this.checked.get(call);
    if (!reads) this.checked.set(call, (reads = new Map()));
    const whole = fileId;
    const own = `${fileId}|own`;
    const key = opts.tokenSource === false ? own : whole;
    if (!opts.force && !opts.revalidate) {
      // a read that also checked the tokens source covers one that skips it
      const earlier = reads.get(whole) ?? reads.get(key);
      if (earlier) {
        await earlier;
        return super.get(fileId, { ...opts, skipRevisionCheck: true });
      }
    }
    const read = super.get(fileId, opts);
    reads.set(key, read);
    read.catch(() => {
      if (reads.get(key) === read) reads.delete(key);
    });
    return read;
  }
}

/** Whether tool calls may warm the render browser ({@link RuntimeConfig.prewarmRender}). */
export function renderPrewarmEnabled(): boolean {
  return config.prewarmRender ?? !config.createClient;
}

/** Whether answers show layer ids cut ({@link RuntimeConfig.shortIds}). */
export function shortIdsEnabled(): boolean {
  return config.shortIds ?? true;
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

/**
 * `textOptions` plus the renderer the user's editor runs (`writeRenderer`),
 * for the markup paths that measure texts themselves (import, patch).
 */
export async function markupTextOptions(
  ctx: EngineContext,
  teamId: string | undefined,
): Promise<{ baseUrl: string; token: string; renderer: 'wasm' | 'svg' } | undefined> {
  const t = textOptions(ctx);
  return t && { ...t, renderer: await writeRenderer(ctx.client, teamId as Uuid | undefined) };
}

/** Per team; undefined when the team's fonts could not be read. */
const catalogs = new Map<string, Promise<FontCatalog | undefined>>();

/**
 * Builtin + Google fonts, plus the team's own fonts (cached per team). When
 * those cannot be read the call says so and the next one asks again.
 */
export async function fontCatalog(
  ctx: EngineContext,
  teamId: string | undefined,
): Promise<FontCatalog> {
  if (!teamId || config.textMeasurement === false) return penpotFontCatalog();
  const key = `${keyOf(ctx.baseUrl, ctx.token)}|${teamId}`;
  let p = catalogs.get(key);
  if (!p) {
    p = fetchTeamFonts({ baseUrl: ctx.baseUrl, token: ctx.token, teamId, clientName: CLIENT_NAME })
      .then((fonts) => (fonts.length ? catalogWithTeamFonts(fonts) : penpotFontCatalog()))
      .catch(() => {
        catalogs.delete(key);
        return undefined;
      });
    catalogs.set(key, p);
  }
  const catalog = await p;
  if (catalog) return catalog;
  noteCallWarning(
    "the team's own fonts could not be read: texts in one of them were measured with a fallback font, so their size may be off.",
  );
  return penpotFontCatalog();
}

/**
 * `textOptions` with the team's font catalog: texts in a team font are
 * measured with it, not with the fallback (every measurer a write builds).
 */
export async function teamTextOptions(
  ctx: EngineContext,
  teamId: string | undefined,
): Promise<{ baseUrl: string; token: string; catalog: FontCatalog } | undefined> {
  const t = textOptions(ctx);
  return t && { ...t, catalog: await fontCatalog(ctx, teamId) };
}

/** `executeWrite`'s `layout`: texts the layout pass resizes are measured with the team's fonts. */
export async function layoutPassOptions(
  ctx: EngineContext,
  teamId: string | undefined,
): Promise<{ measureText?: TextMeasurer }> {
  const t = await teamTextOptions(ctx, teamId);
  return t ? { measureText: penpotTextMeasurer(t) } : {};
}

/** After a font upload: the team's catalog is read again on next use. */
export function forgetFontCatalog(teamId: string): void {
  for (const key of catalogs.keys()) if (key.endsWith(`|${teamId}`)) catalogs.delete(key);
}

// ---------------------------------------------------------------------------
// Reads through the replica
// ---------------------------------------------------------------------------

/** The file from the replica cache (revision check; full fetch only when it moved). */
export async function readFile(fileId: string, token?: string): Promise<ReplicaFile> {
  const ctx = await engine(token);
  return ctx.store.get(fileId as Uuid);
}

/**
 * Replicas of the libraries `fileId` uses, through the replica cache; a
 * library that cannot be read is left out (`skipped` hears which and why).
 * `direct`: only the ones linked directly, not those used through another.
 */
export async function linkedLibraries(
  ctx: EngineContext,
  fileId: string,
  opts: {
    direct?: boolean;
    skipped?: (lib: { id: string; name: string }, err: Error) => void;
  } = {},
): Promise<ReplicaFile[]> {
  const linked = await fileLibraries(ctx.client, fileId as Uuid);
  const files = await Promise.all(
    linked
      .filter((l) => !opts.direct || !l.indirect)
      .map((l) =>
        ctx.store.get(l.id).catch((err: unknown) => {
          opts.skipped?.(l, err as Error);
          return undefined;
        }),
      ),
  );
  return files.filter((f): f is ReplicaFile => !!f);
}

/** What a read showed the agent (see {@link noteRead}). */
export type ReadScope =
  /** a whole page (get_html / get_screenshot of the page) */
  | { page: string }
  /**
   * these layers (get_html / get_screenshot of a layer: it and everything
   * under it, listed when the read is made: {@link layersUnder})
   */
  | { pageId: string; layers: readonly string[] }
  /** tokens and library assets (get_page_tokens) */
  | { library: true }
  /**
   * no layer's fills, strokes, opacity… (find, lint, get_page_overview): only
   * starts the session's reads of the file
   */
  | { file: true };

/** Layers whose last read is kept per file (past it the least recently read go). */
const MAX_SHOWN = 50_000;

/** `key` read at `revn` (reads only move forward), made the most recent entry. */
function bump(map: Map<string, number>, key: string, revn: number): void {
  const prev = map.get(key);
  map.delete(key);
  map.set(key, prev !== undefined && prev > revn ? prev : revn);
}

/**
 * Past `max`, keep the `max` most recent entries: one rebuild, linear (not
 * one eviction per entry, which is quadratic on a Map with many deletes).
 */
function cap(map: Map<string, number>, max: number): void {
  if (map.size <= max) return;
  const keep = [...map].slice(map.size - max);
  map.clear();
  for (const [k, v] of keep) map.set(k, v);
}

/**
 * `roots` and every layer under them in `objects`, as they are now: what a
 * read of those layers shows. Call it when the read is made (the replica is
 * updated in place by later writes).
 */
export function layersUnder(
  objects: Record<string, { shapes?: readonly string[] } | undefined> | undefined,
  roots: readonly string[],
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const stack = [...roots];
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    for (const c of objects?.[id]?.shapes ?? []) stack.push(c);
  }
  return out;
}

function readsOf(ctx: EngineContext, fileId: string, revn: number): FileReads {
  let r = ctx.reads.get(fileId);
  if (!r) {
    r = { first: revn, pages: new Map(), shown: new Map() };
    ctx.reads.set(fileId, r);
  }
  return r;
}

/**
 * The agent read `scope` of the file at `revn`: what it decides about those
 * layers from now on is based on that. A read vouches only for the layers it
 * showed, never for the page. Reads only move forward.
 */
export function noteRead(ctx: EngineContext, fileId: string, revn: number, scope: ReadScope): void {
  const r = readsOf(ctx, fileId, revn);
  if ('page' in scope) bump(r.pages, scope.page, revn);
  else if ('layers' in scope) {
    // one read past the cap keeps its root and the first layers under it;
    // they go in last, so the cap keeps them
    const layers = scope.layers.slice(0, MAX_SHOWN);
    for (let i = layers.length - 1; i >= 0; i--)
      bump(r.shown, `${scope.pageId}|${layers[i]!}`, revn);
    cap(r.shown, MAX_SHOWN);
  } else if ('library' in scope) r.library = Math.max(r.library ?? -1, revn);
}

/**
 * The default `basedOn` of a write: for each layer it relies on, the last
 * read that showed that layer (a read of it, of a layer it was under at the
 * time, or of its page) or the write of ours that created it; for tokens and
 * library assets the last `get_page_tokens`; else the first read of the file
 * in this session. Undefined when the agent read nothing of the file (no
 * check). Where a layer is now does not matter: only what each
 * read showed.
 */
export function readBase(ctx: EngineContext, fileId: string): BaseOf | undefined {
  const r = ctx.reads.get(fileId);
  if (!r) return undefined;
  return ({ kind, pageId, shapeId }) => {
    if (kind === 'page') return r.pages.get(shapeId) ?? r.first;
    if (kind !== 'shape') return r.library ?? r.first;
    const b = Math.max(r.pages.get(pageId) ?? -1, r.shown.get(`${pageId}|${shapeId}`) ?? -1);
    return b >= 0 ? b : r.first;
  };
}

/**
 * Our write `changes` landed at `revn`: the layers it created are known as
 * of that revision (what others change on them later is still checked).
 */
export function noteOwnWrite(
  ctx: EngineContext,
  fileId: string,
  revn: number,
  changes: readonly Change[],
): void {
  const r = ctx.reads.get(fileId);
  if (!r) return;
  for (const c of changes as unknown as Array<Record<string, unknown>>)
    if (c['type'] === 'add-obj' && typeof c['id'] === 'string')
      bump(r.shown, `${c['pageId'] as string}|${c['id']}`, revn);
  cap(r.shown, MAX_SHOWN);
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

/**
 * The renderer the user's editor runs for this file's team (`writeRenderer`):
 * reads draw gradients as it does, writes store them for it.
 */
export async function fileRenderer(token: string, fileId: string): Promise<'wasm' | 'svg'> {
  const ctx = await engine(token);
  const file = await ctx.store.get(fileId as Uuid);
  return writeRenderer(ctx.client, file.teamId as Uuid | undefined);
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
  touch(snapshots, key, snapshots.get(key) ?? shareFile(file));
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
  const next = shareFile(from);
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

export function rememberUpload(fileId: string, media: MediaInfo): MediaInfo {
  let m = uploads.get(fileId);
  if (!m) uploads.set(fileId, (m = new Map()));
  const { id, name, width, height, mtype } = media;
  const info = { id, name, width, height, mtype };
  m.set(id, info);
  return info;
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
