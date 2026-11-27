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
 * - media uploaded in this process (so markup can reference it right away).
 *
 * Tests replace the client factory and the directories with
 * `configureRuntime`.
 */
import { createHash } from 'node:crypto';
import {
  applyChanges,
  Journal,
  PenpotClient,
  ReplicaStore,
  type Change,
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
import { getStateBaseUrl, requireToken } from './state.ts';

/** What the tools need from a Penpot client. `PenpotClient` implements all of it. */
export type EngineClient = PenpotWriteClient &
  Partial<
    Pick<
      PenpotClient,
      'uploadMedia' | 'createFile' | 'renameFile' | 'getFileLibraries' | 'rpc' | 'getProjectFiles'
    >
  >;

export interface EngineContext {
  baseUrl: string;
  token: string;
  client: EngineClient;
  store: ReplicaStore;
}

export interface RuntimeConfig {
  /** Build the client for an instance + token. Default: a real `PenpotClient`. */
  createClient?: (baseUrl: string, token: string) => EngineClient;
  /** Undo journal directory. Default `~/.config/penpot-tools/journal` (or `PENPOT_JOURNAL_DIR`). */
  journalDir?: string;
  /** Lock directory. Default `~/.config/penpot-tools/locks` (or `PENPOT_LOCK_DIR`). */
  lockDir?: string;
  /**
   * Measure texts (position-data, auto sizes) and resolve team fonts with the
   * instance. Default true. Tests turn it off (no instance to fetch fonts from).
   */
  textMeasurement?: boolean;
}

let config: RuntimeConfig = {};
const contexts = new Map<string, EngineContext>();
let journal: Journal | null = null;

export function configureRuntime(next: RuntimeConfig): void {
  config = next;
  contexts.clear();
  journal = null;
  snapshots.clear();
  uploads.clear();
  writeFiles.clear();
  catalogs.clear();
}

export const CLIENT_NAME = 'penpot-tools-mcp/0.2.0';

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
    const client =
      config.createClient?.(baseUrl, tk) ??
      new PenpotClient({ baseUrl, token: tk, clientName: CLIENT_NAME, timeoutMs: 60_000 });
    ctx = { baseUrl, token: tk, client, store: new ReplicaStore(client) };
    contexts.set(key, ctx);
  }
  return ctx;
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
    p = fetchTeamFonts({ baseUrl: ctx.baseUrl, token: ctx.token, teamId })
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

/** One page as the converter expects it, read through the replica. */
export async function loadPage(token: string, fileId: string, pageId: string): Promise<Page> {
  const file = await readFile(fileId, token);
  const page = file.data.pagesIndex[pageId as Uuid] as unknown as Page | undefined;
  if (!page) {
    throw new Error(
      `Page ${pageId} not found in file "${file.name}" (pages: ${file.data.pages
        .map((id) => `${(file.data.pagesIndex[id] as { name?: string } | undefined)?.name} ${id}`)
        .join(', ')}).`,
    );
  }
  return page;
}

// ---------------------------------------------------------------------------
// Read snapshots (what get_html editable served)
// ---------------------------------------------------------------------------

const MAX_SNAPSHOTS = 6;
/** `${fileId}@${revn}` → the file as read (advanced by our own later writes). */
const snapshots = new Map<string, ReplicaFile>();

const snapKey = (fileId: string, revn: number) => `${fileId}@${revn}`;

/** Keep a copy of `file` at its current revision (no-op when already kept). */
export function rememberRead(file: ReplicaFile): void {
  const key = snapKey(file.id, file.revn);
  if (snapshots.has(key)) {
    // refresh LRU position
    const f = snapshots.get(key)!;
    snapshots.delete(key);
    snapshots.set(key, f);
    return;
  }
  snapshots.set(key, structuredClone(file));
  while (snapshots.size > MAX_SNAPSHOTS) snapshots.delete(snapshots.keys().next().value!);
}

/** The file as it was read at `revn` (plus our own writes since), if still kept. */
export function readSnapshot(fileId: string, revn: number): ReplicaFile | undefined {
  return snapshots.get(snapKey(fileId, revn));
}

/**
 * After one of our writes landed, apply it to every kept snapshot of that
 * file, so markup read before the write and edited further still diffs only
 * the agent's new edits. A snapshot the changes do not apply to is dropped.
 */
export function advanceSnapshots(fileId: string, changes: readonly Change[]): void {
  for (const [key, file] of snapshots) {
    if (!key.startsWith(`${fileId}@`)) continue;
    try {
      applyChanges(file, structuredClone(changes as Change[]));
    } catch {
      snapshots.delete(key);
    }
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
