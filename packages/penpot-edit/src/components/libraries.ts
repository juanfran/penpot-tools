/**
 * Shared-library plumbing for the component planners. The planners are
 * pure; these helpers do the I/O a caller needs around them: load the
 * libraries a file links (so copies of library components can be planned),
 * share a file as a library, link/unlink it.
 */
import type { ReplicaFile, Uuid } from '../types.ts';

/** The slice of `PenpotClient` these helpers use. */
export interface LibraryClient {
  getFile(fileId: Uuid): Promise<ReplicaFile>;
  getFileLibraries(fileId: Uuid): Promise<Array<Record<string, unknown>>>;
  rpc<T = unknown>(method: string, body?: unknown): Promise<T>;
}

/** Replicas of every library linked to `fileId` (what `libraries` arguments expect). */
export async function loadLinkedLibraries(
  client: LibraryClient,
  fileId: Uuid,
): Promise<ReplicaFile[]> {
  const libs = await client.getFileLibraries(fileId);
  return Promise.all(libs.map((l) => client.getFile(String(l['id']) as Uuid)));
}

/** Mark a file as a shared library (Penpot `set-file-shared`). */
export async function setFileShared(
  client: LibraryClient,
  fileId: Uuid,
  shared = true,
): Promise<void> {
  await client.rpc('set-file-shared', { id: fileId, isShared: shared });
}

/** Link a shared library to a file (Penpot `link-file-to-library`). */
export async function linkLibrary(
  client: LibraryClient,
  fileId: Uuid,
  libraryId: Uuid,
): Promise<void> {
  await client.rpc('link-file-to-library', { fileId, libraryId });
}

/** Unlink a library (Penpot `unlink-file-from-library`). Copies keep their links and show as missing. */
export async function unlinkLibrary(
  client: LibraryClient,
  fileId: Uuid,
  libraryId: Uuid,
): Promise<void> {
  await client.rpc('unlink-file-from-library', { fileId, libraryId });
}

// ---------------------------------------------------------------------------
// Library sync status (the editor's "library updated" notice)
// ---------------------------------------------------------------------------

/** A library a file uses, as `get-file-libraries` lists it. */
export interface LinkedLibrary {
  id: Uuid;
  name: string;
  revn: number;
  isShared: boolean;
  /** Used through another library, not linked directly (Penpot ≥ 2.20 says so). */
  indirect: boolean;
  /** The library file's `modified-at`, as the backend stores it. */
  modifiedAt?: string;
  /** When this file last synced from it (the editor's sync, ours, or the link). */
  syncedAt?: string;
}

const str = (v: unknown) => (v === undefined || v === null ? undefined : String(v));

/** The libraries `fileId` uses (direct and indirect), with its sync date for each. */
export async function fileLibraries(
  client: Pick<LibraryClient, 'getFileLibraries'>,
  fileId: Uuid,
): Promise<LinkedLibrary[]> {
  const rows = await client.getFileLibraries(fileId);
  return rows.map((r) => {
    const out: LinkedLibrary = {
      id: String(r['id']) as Uuid,
      name: String(r['name'] ?? r['id']),
      revn: Number(r['revn'] ?? 0),
      isShared: r['isShared'] === true,
      indirect: r['isIndirect'] === true,
    };
    const m = str(r['modifiedAt']);
    const s = str(r['syncedAt']);
    if (m) out.modifiedAt = m;
    if (s) out.syncedAt = s;
    return out;
  });
}

/** Files that link `libraryId` directly (Penpot `get-library-file-references`). */
export async function libraryFileReferences(
  client: Pick<LibraryClient, 'rpc'>,
  libraryId: Uuid,
): Promise<Array<{ id: Uuid; name: string }>> {
  const rows = await client.rpc<Array<Record<string, unknown>> | null>(
    'get-library-file-references',
    { fileId: libraryId },
  );
  return (rows ?? []).map((r) => ({
    id: String(r['id']) as Uuid,
    name: String(r['name'] ?? r['id']),
  }));
}

/**
 * Record that `fileId` is synced with `libraryId` now (Penpot
 * `update-file-library-sync-status`, what the editor sends once its sync is
 * saved): the library-update notice then only offers what changes after
 * this. Needs edit rights on both files.
 */
export async function markLibrarySynced(
  client: Pick<LibraryClient, 'rpc'>,
  fileId: Uuid,
  libraryId: Uuid,
): Promise<void> {
  await client.rpc('update-file-library-sync-status', { fileId, libraryId });
}

/**
 * `fn` over `items` with at most `limit` running at once, results in input
 * order. A rejection rejects the whole map once the running calls settle.
 */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return out;
}
