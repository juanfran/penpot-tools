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
  type Change,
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
import { noteClientWarning, noteFileRead, type FileNoticeSource } from './call-notices.ts';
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
  /** `${fileId}|${pageId}` (or `|*`: every page) → revision of the agent's last read. */
  reads: Map<string, number>;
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
      unknownFeatures: () => [],
      name: () => undefined,
    });
    const hooks: ClientHooks = {
      onWarning: (message, warning) => noteClientWarning(message, warning, source),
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
    source = (fileId) => ({
      unknownFeatures: () => client.unknownFeatures?.(fileId as Uuid) ?? [],
      name: () => store.peek(fileId as Uuid)?.name,
    });
    store.source = source;
    ctx = { baseUrl, token: tk, client, store, reads: new Map() };
    contexts.set(key, ctx);
  }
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

/**
 * The agent read `pageId` of the file (`*`: every page) at `revn`: what it
 * decides from now on is based on that. Reads only move forward.
 */
export function noteRead(ctx: EngineContext, fileId: string, pageId: string, revn: number): void {
  const key = `${fileId}|${pageId}`;
  if ((ctx.reads.get(key) ?? -1) < revn) ctx.reads.set(key, revn);
}

/**
 * The default `basedOn` of a write on `pageId`: the agent's last read of
 * that page (or of every page), else its last read of any page of the file;
 * undefined when it read nothing of the file in this session.
 */
export function readBase(ctx: EngineContext, fileId: string, pageId: string): number | undefined {
  const page = ctx.reads.get(`${fileId}|${pageId}`);
  const all = ctx.reads.get(`${fileId}|*`);
  if (page !== undefined || all !== undefined) return Math.max(page ?? -1, all ?? -1);
  let any: number | undefined;
  for (const [k, v] of ctx.reads) if (k.startsWith(`${fileId}|`)) any = Math.max(any ?? -1, v);
  return any;
}

/** One page as the converter expects it, read through the replica (a read of that page). */
export async function loadPage(token: string, fileId: string, pageId: string): Promise<Page> {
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
  noteRead(ctx, fileId, pageId, file.revn);
  return page;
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
