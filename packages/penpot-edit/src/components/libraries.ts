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
