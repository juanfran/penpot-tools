/**
 * In-memory cache of decoded files, one {@link ReplicaFile} per file id,
 * valid for one `revn`.
 *
 * - `get` asks the backend for the current revision (cheap) and refetches
 *   the whole file only when it moved.
 * - After our own write, `commitWrite` installs the result without
 *   refetching. The backend's `lagged` list (every change stored after the
 *   revn we sent, ours included) tells whether someone else wrote in between;
 *   if so those changes are applied locally in revision order
 *   (`ingestLagged`), and only if one cannot be reproduced do we fall back to
 *   a refetch on the next `get`.
 */
import type { Change } from '@penpot-tools/penpot-model';
import { applyChanges } from './apply/index.ts';
import type { PenpotWriteClient, ReplicaFile, UpdateFileResponse, Uuid } from './types.ts';

interface Entry {
  file: ReplicaFile;
  /** Set when the local copy may differ from the backend; next `get` refetches. */
  stale: boolean;
  fetchedAt: number;
}

export interface ReplicaStoreOptions {
  /**
   * Skip the revision check if the entry was validated less than this many
   * ms ago. Default 0 (always check). Writes always check.
   */
  maxAgeMs?: number;
}

export type LaggedEntry = UpdateFileResponse['lagged'][number];

export interface IngestResult {
  /** Entries applied locally. */
  applied: number;
  /** True when an entry could not be applied; the file is marked stale. */
  needsRefetch: boolean;
  /** Ids (shapes, sets…) touched by entries from other sessions. */
  foreignTouched: Set<string>;
  revn: number;
}

export class ReplicaStore {
  private readonly entries = new Map<Uuid, Entry>();
  private readonly inflight = new Map<Uuid, Promise<ReplicaFile>>();
  /** Refetches done, for tests and diagnostics. */
  fetches = 0;

  constructor(
    readonly client: PenpotWriteClient,
    private readonly opts: ReplicaStoreOptions = {},
  ) {}

  /** Cached copy without any network call, or undefined. Do not mutate it. */
  peek(fileId: Uuid): ReplicaFile | undefined {
    return this.entries.get(fileId)?.file;
  }

  /** Current replica: revision check, refetch only if the revn moved. */
  async get(
    fileId: Uuid,
    opts: { force?: boolean; skipRevisionCheck?: boolean } = {},
  ): Promise<ReplicaFile> {
    const entry = this.entries.get(fileId);
    if (entry && !entry.stale && !opts.force) {
      const fresh = this.opts.maxAgeMs && Date.now() - entry.fetchedAt < this.opts.maxAgeMs;
      if (opts.skipRevisionCheck || fresh) return entry.file;
      const { revn } = await this.client.getRevision(fileId);
      if (revn === entry.file.revn) {
        entry.fetchedAt = Date.now();
        return entry.file;
      }
    }
    return this.refetch(fileId);
  }

  /** Fetch the whole file (deduplicating concurrent requests). */
  async refetch(fileId: Uuid): Promise<ReplicaFile> {
    const running = this.inflight.get(fileId);
    if (running) return running;
    const p = (async () => {
      try {
        this.fetches++;
        const file = await this.client.getFile(fileId);
        this.entries.set(fileId, { file, stale: false, fetchedAt: Date.now() });
        return file;
      } finally {
        this.inflight.delete(fileId);
      }
    })();
    this.inflight.set(fileId, p);
    return p;
  }

  /** Replace the cached copy (e.g. a file just created by us). */
  set(file: ReplicaFile): void {
    this.entries.set(file.id, { file, stale: false, fetchedAt: Date.now() });
  }

  invalidate(fileId: Uuid): void {
    const e = this.entries.get(fileId);
    if (e) e.stale = true;
  }

  forget(fileId: Uuid): void {
    this.entries.delete(fileId);
  }

  /**
   * Apply changes other sessions saved after our revn, in revision order.
   * Entries at or below the cached revn are ignored. Mutates the cached
   * replica; on an entry we cannot reproduce, marks it stale instead.
   */
  ingestLagged(
    fileId: Uuid,
    lagged: readonly LaggedEntry[],
    opts: { ownSessionId?: string } = {},
  ): IngestResult {
    const entry = this.entries.get(fileId);
    const result: IngestResult = {
      applied: 0,
      needsRefetch: false,
      foreignTouched: new Set(),
      revn: entry?.file.revn ?? 0,
    };
    if (!entry) return { ...result, needsRefetch: true };
    const ordered = [...lagged]
      .filter((l) => l.revn > entry.file.revn)
      .sort((a, b) => a.revn - b.revn);
    for (const l of ordered) {
      try {
        const report = applyChanges(entry.file, l.changes ?? []);
        if (report.approximate.length) entry.stale = true;
      } catch (err) {
        // An unsupported change type, or a change in a form we do not expect
        // (lagged rows come from other clients): the copy is no longer
        // trustworthy, refetch on the next `get`. Never fail the caller: the
        // write itself already landed.
        void err;
        entry.stale = true;
        result.needsRefetch = true;
        return result;
      }
      entry.file.revn = l.revn;
      result.applied++;
      if (!opts.ownSessionId || l.sessionId !== opts.ownSessionId) {
        for (const id of touchedIds(l.changes ?? [])) result.foreignTouched.add(id);
      }
    }
    result.revn = entry.file.revn;
    return result;
  }

  /**
   * Install the result of our own accepted write. `post` is the replica with
   * our changes applied locally (from `simulate`); it is used as is when the
   * backend saw no other writer in between, otherwise the lagged list is
   * replayed on the pre-write replica.
   */
  commitWrite(args: {
    fileId: Uuid;
    baseRevn: number;
    sessionId: string;
    changes: readonly Change[];
    post: ReplicaFile;
    response: UpdateFileResponse;
    approximate?: boolean;
  }): IngestResult {
    const { fileId, baseRevn, sessionId, response } = args;
    const lagged = (response.lagged ?? []).filter((l) => l.revn > baseRevn);
    const maxLagged = lagged.reduce((m, l) => Math.max(m, l.revn), 0);
    const newRevn = Math.max(maxLagged, response.revn ?? 0, baseRevn + 1);
    // Our own row: our session id, or (a client that does not report
    // sessions) the revision the response says we saved at. Everything else
    // is another session's (repairs included) and must be ingested.
    const isOwn = (l: LaggedEntry) =>
      l.sessionId === sessionId || (l.sessionId === undefined && l.revn === response.revn);
    const foreign = lagged.filter((l) => !isOwn(l));
    const entry = this.entries.get(fileId);

    if (foreign.length === 0 || !entry || entry.file.revn !== baseRevn) {
      const file = args.post;
      file.revn = newRevn;
      this.entries.set(fileId, {
        file,
        stale:
          !!args.approximate || (foreign.length > 0 && (!entry || entry.file.revn !== baseRevn)),
        fetchedAt: Date.now(),
      });
      return {
        applied: lagged.length,
        needsRefetch: false,
        foreignTouched: new Set(),
        revn: newRevn,
      };
    }
    // Someone else wrote between our read and our write: their rows in
    // revision order, then ours once — our own typed changes, not the
    // server's echo of them (dropped from the list).
    const ownRevn = lagged.find(isOwn)?.revn ?? newRevn;
    const replay: LaggedEntry[] = [
      ...foreign,
      { revn: ownRevn, changes: [...args.changes], sessionId },
    ].sort((a, b) => a.revn - b.revn);
    const r = this.ingestLagged(fileId, replay, { ownSessionId: sessionId });
    if (!r.needsRefetch && entry.file.revn < newRevn) entry.file.revn = newRevn;
    r.revn = entry.file.revn;
    if (args.approximate) this.invalidate(fileId);
    return r;
  }
}

/** Ids a list of changes touches (shape ids, parents, pages, library ids). */
export function touchedIds(changes: readonly Change[]): Set<string> {
  const out = new Set<string>();
  for (const c of changes as unknown as Record<string, unknown>[]) {
    for (const k of ['id', 'parentId', 'setId', 'tokenId']) {
      const v = c[k];
      if (typeof v === 'string') out.add(v);
    }
    if (Array.isArray(c['shapes'])) for (const s of c['shapes'] as string[]) out.add(s);
    for (const k of ['color', 'typography', 'page']) {
      const v = (c[k] as Record<string, unknown> | undefined)?.['id'];
      if (typeof v === 'string') out.add(v);
    }
  }
  return out;
}
