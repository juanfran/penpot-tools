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
 * - Whatever other sessions changed is recorded in a per-file foreign change
 *   log (`changelog.ts`), so a write can be checked against the revision its
 *   caller read (`changesSince`, `executeWrite({ basedOn })`).
 */
import type { Change } from '@penpot-tools/penpot-model';
import { applyChanges } from './apply/index.ts';
import {
  applyForeignRow,
  diffReplicas,
  ForeignLog,
  ownWrites,
  type ChangesSince,
  type ForeignEntry,
} from './changelog.ts';
import { entityKey } from './partition.ts';
import { rememberTokenSource, tokensSourceId } from './tokens/source.ts';
import type { PenpotWriteClient, ReplicaFile, UpdateFileResponse, Uuid } from './types.ts';

interface Entry {
  file: ReplicaFile;
  /** Set when the local copy may differ from the backend; next `get` refetches. */
  stale: boolean;
  /**
   * Set when the local copy may lack changes other sessions made after this
   * revision (a lagged row we could not reproduce or attribute): the refetch
   * logs the difference from there, even at the same revision.
   */
  foreignPending?: number;
  /**
   * Set when a write of ours may or may not have landed (a network error):
   * a refetch at another revision cannot tell its changes from others', so
   * the log restarts there instead of blaming them on someone else.
   */
  ownOutcomeUnknown?: boolean;
  fetchedAt: number;
}

export interface ReplicaStoreOptions {
  /**
   * Skip the revision check if the entry was validated less than this many
   * ms ago. Default 0 (always check). Writes always check.
   */
  maxAgeMs?: number;
}

export interface ReplicaGetOptions {
  force?: boolean;
  skipRevisionCheck?: boolean;
  revalidate?: boolean;
  tokenSource?: boolean;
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
  private readonly logs = new Map<Uuid, ForeignLog>();
  /**
   * Per file, the layers our own writes created or moved to another parent
   * (entity keys), until someone else moves, creates or deletes them: a
   * delete does not count them as layers others put in what it deletes.
   */
  private readonly placed = new Map<Uuid, Set<string>>();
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

  /**
   * Current replica: revision check, refetch only if the revn moved. A file
   * whose tokens come from a linked library (`data.tokensSource`) gets that
   * library's token library attached (`tokenSources`), checked the same way;
   * `tokenSource: false` skips it. `revalidate`: ask the backend even where
   * a recent check would do (`maxAgeMs`, or a subclass that remembers them).
   */
  async get(fileId: Uuid, opts: ReplicaGetOptions = {}): Promise<ReplicaFile> {
    const file = await this.getOwn(fileId, opts);
    return opts.tokenSource === false ? file : this.attachTokenSource(file, opts);
  }

  private async getOwn(
    fileId: Uuid,
    opts: Pick<ReplicaGetOptions, 'force' | 'skipRevisionCheck' | 'revalidate'>,
  ): Promise<ReplicaFile> {
    const entry = this.entries.get(fileId);
    if (entry && !entry.stale && !opts.force) {
      const fresh =
        !opts.revalidate && this.opts.maxAgeMs && Date.now() - entry.fetchedAt < this.opts.maxAgeMs;
      if (opts.skipRevisionCheck || fresh) return entry.file;
      const { revn } = await this.client.getRevision(fileId);
      if (revn === entry.file.revn) {
        entry.fetchedAt = Date.now();
        return entry.file;
      }
    }
    return this.refetch(fileId);
  }

  /**
   * Keep `file.tokenSources` current for its tokens source: the library is
   * read through this store (one revision check while it does not move; its
   * own source is not followed). A library that cannot be read is recorded
   * with the error: readers then say the tokens are unknown.
   */
  private async attachTokenSource(
    file: ReplicaFile,
    opts: Pick<ReplicaGetOptions, 'skipRevisionCheck' | 'revalidate'>,
  ): Promise<ReplicaFile> {
    const id = tokensSourceId(file);
    if (!id) return file;
    const known = file.tokenSources?.[id];
    try {
      const lib = await this.getOwn(id, {
        skipRevisionCheck: opts.skipRevisionCheck,
        revalidate: opts.revalidate,
      });
      if (!known || known.error || known.revn !== lib.revn) rememberTokenSource(file, lib);
    } catch (err) {
      rememberTokenSource(file, {
        fileId: id,
        ...(known?.name ? { name: known.name } : {}),
        tokens: null,
        error: (err as Error).message,
      });
    }
    return file;
  }

  /** The cached copy may differ from the backend: the next `get` refetches it. */
  isStale(fileId: Uuid): boolean {
    return !!this.entries.get(fileId)?.stale;
  }

  /** Fetch the whole file (deduplicating concurrent requests). */
  async refetch(fileId: Uuid): Promise<ReplicaFile> {
    const running = this.inflight.get(fileId);
    if (running) return running;
    const p = (async () => {
      try {
        this.fetches++;
        const prev = this.entries.get(fileId);
        const file = await this.client.getFile(fileId);
        // Our own write may have been installed while this fetch ran: keep
        // the newer copy, and compare against what we hold now.
        const cur = this.entries.get(fileId);
        if (cur && cur !== prev && !cur.stale && cur.file.revn > file.revn) return cur.file;
        // other files' token libraries it knew (derived): `get` refreshes its source's
        if (cur?.file.tokenSources) file.tokenSources = cur.file.tokenSources;
        this.logRefetch(fileId, cur, file);
        this.entries.set(fileId, { file, stale: false, fetchedAt: Date.now() });
        return file;
      } finally {
        this.inflight.delete(fileId);
      }
    })();
    this.inflight.set(fileId, p);
    return p;
  }

  /**
   * What other sessions changed since `revn` (a revision a caller read),
   * entity by entity, up to the cached revision. Not ok when this store
   * cannot tell: it never read the file, the revision is older than what it
   * logged, or ahead of the file.
   */
  changesSince(fileId: Uuid, revn: number): ChangesSince {
    const entry = this.entries.get(fileId);
    const log = this.logs.get(fileId);
    if (!entry || !log)
      return { ok: false, reason: 'this server has not read the file at that revision' };
    return log.since(revn, entry.file.revn);
  }

  /** Layers our own writes put where they are (see `placed`). */
  placedByUs(fileId: Uuid): ReadonlySet<string> {
    return this.placed.get(fileId) ?? new Set();
  }

  /** Add a foreign entry; what it re-parents is no longer ours to vouch for. */
  private logForeign(fileId: Uuid, log: ForeignLog, entry: ForeignEntry): void {
    log.add(entry);
    const placed = this.placed.get(fileId);
    if (!placed?.size) return;
    for (const [key, t] of entry.touches)
      if (t.attrs.has('parentId') || t.attrs.has('*')) placed.delete(key);
  }

  /** Log what a refetch shows that the previous copy did not have. */
  private logRefetch(fileId: Uuid, prev: Entry | undefined, file: ReplicaFile): void {
    const log = this.logs.get(fileId);
    if (!prev || !log) {
      this.logs.set(fileId, new ForeignLog(file.revn));
      return;
    }
    // A restored version, a revision behind ours, or a write of ours that
    // may have landed: nothing before is comparable.
    if (
      file.vern !== prev.file.vern ||
      file.revn < prev.file.revn ||
      (prev.ownOutcomeUnknown && file.revn !== prev.file.revn)
    ) {
      log.reset(file.revn);
      return;
    }
    // Same revision: only our own local approximations can differ.
    const pending = prev.foreignPending;
    if (file.revn === prev.file.revn && pending === undefined) return;
    const fromRevn = Math.min(pending ?? prev.file.revn, prev.file.revn);
    try {
      this.logForeign(fileId, log, {
        fromRevn,
        revn: file.revn,
        touches: diffReplicas(prev.file, file),
      });
    } catch {
      log.reset(file.revn);
    }
  }

  /** Replace the cached copy (e.g. a file just created by us). */
  set(file: ReplicaFile): void {
    this.entries.set(file.id, { file, stale: false, fetchedAt: Date.now() });
    this.logs.set(file.id, new ForeignLog(file.revn));
  }

  /**
   * The cached copy may differ from the backend: the next `get` refetches.
   * `ownOutcomeUnknown`: a write of ours may have landed (see `Entry`).
   */
  invalidate(fileId: Uuid, opts: { ownOutcomeUnknown?: boolean } = {}): void {
    const e = this.entries.get(fileId);
    if (!e) return;
    e.stale = true;
    if (opts.ownOutcomeUnknown) e.ownOutcomeUnknown = true;
  }

  forget(fileId: Uuid): void {
    this.entries.delete(fileId);
    this.logs.delete(fileId);
    this.placed.delete(fileId);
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
    const log = this.logs.get(fileId);
    for (const [i, l] of ordered.entries()) {
      const foreign = !opts.ownSessionId || l.sessionId !== opts.ownSessionId;
      try {
        const from = entry.file.revn;
        if (foreign) {
          const row = applyForeignRow(entry.file, l.changes ?? []);
          // what it changed up to a failure is logged too: the copy has it
          if (log)
            this.logForeign(fileId, log, { fromRevn: from, revn: l.revn, touches: row.touches });
          if (row.error !== undefined) throw row.error;
          if (row.report?.approximate.length) entry.stale = true;
          // their asset edits carry the server's `modifiedAt` stamps, not ours
          if (stampsServerDates(l.changes ?? [])) entry.stale = true;
          if (!row.complete) {
            // applied, but we cannot say what it changed: the refetch will
            entry.stale = true;
            entry.foreignPending ??= from;
          }
        } else {
          const changes = l.changes ?? [];
          const report = applyChanges(entry.file, changes);
          if (report.approximate.length) entry.stale = true;
          log?.supersede(ownWrites(changes, fileId));
        }
      } catch (err) {
        // An unsupported change type, or a change in a form we do not expect
        // (lagged rows come from other clients): the copy is no longer
        // trustworthy, refetch on the next `get`. Never fail the caller: the
        // write itself already landed.
        void err;
        entry.stale = true;
        if (foreign) entry.foreignPending ??= entry.file.revn;
        // A row of ours not (fully) replayed would look like someone else's
        // in the refetch: restart the log there instead.
        if (ordered.slice(i).some((x) => opts.ownSessionId && x.sessionId === opts.ownSessionId))
          entry.ownOutcomeUnknown = true;
        result.needsRefetch = true;
        return result;
      }
      entry.file.revn = l.revn;
      result.applied++;
      if (foreign) {
        for (const id of touchedIds(l.changes ?? [])) result.foreignTouched.add(id);
      }
    }
    result.revn = entry.file.revn;
    return result;
  }

  /**
   * Our accepted write `changes`: the layers it creates, and those it moves
   * to another parent (read on the replica before it is updated), are ours.
   * Restarts the set past `MAX_PLACED` (a delete is then refused more often,
   * never less).
   */
  private notePlaced(fileId: Uuid, changes: readonly Change[]): void {
    const pre = this.entries.get(fileId)?.file;
    let placed = this.placed.get(fileId);
    for (const c of changes as unknown as Array<Record<string, unknown>>) {
      const pageId = c['pageId'] as Uuid;
      const key = (id: string) => entityKey({ kind: 'shape', pageId, shapeId: id as Uuid });
      const ids: string[] = [];
      if (c['type'] === 'add-obj' && typeof c['id'] === 'string') ids.push(c['id']);
      else if (c['type'] === 'mov-objects') {
        const objects = pre?.data.pagesIndex[pageId]?.objects as
          | Record<string, { parentId?: string } | undefined>
          | undefined;
        for (const id of (c['shapes'] as string[] | undefined) ?? [])
          if (objects?.[id]?.parentId !== c['parentId']) ids.push(id);
      }
      if (!ids.length) continue;
      if (!placed) this.placed.set(fileId, (placed = new Set()));
      for (const id of ids) placed.add(key(id));
    }
    if (placed && placed.size > MAX_PLACED) placed.clear();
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
    this.notePlaced(fileId, args.changes);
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

    if (foreign.length === 0 || response.unlisted || !entry || entry.file.revn !== baseRevn) {
      const file = args.post;
      file.revn = newRevn;
      // Others' rows we do not replay here: the refetch logs them.
      const missed = foreign.length > 0 || !!response.unlisted;
      this.entries.set(fileId, {
        file,
        stale: !!args.approximate || missed,
        ...(missed ? { foreignPending: baseRevn } : {}),
        fetchedAt: Date.now(),
      });
      const log = this.logs.get(fileId);
      if (log) log.supersede(ownWrites(args.changes, fileId));
      else this.logs.set(fileId, new ForeignLog(baseRevn));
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
    // A replay that stopped leaves the copy behind (refetched next): the
    // write itself is at the server's revision all the same.
    r.revn = Math.max(entry.file.revn, newRevn);
    if (args.approximate) this.invalidate(fileId);
    return r;
  }
}

/** Layers kept in `ReplicaStore.placed` per file; past it the set restarts. */
const MAX_PLACED = 50_000;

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

/** `mod-component` fields that do not make the backend stamp a new `modifiedAt`. */
const UNSTAMPED_COMPONENT_KEYS = new Set([
  'type',
  'id',
  'modifiedAt',
  'annotation',
  'variantId',
  'variantProperties',
]);

/**
 * Changes after which the server's file has `modifiedAt` stamps our local
 * apply cannot know (Penpot's `touch` of colours, typographies and
 * components, at its own clock). The stamp the backend gives a component
 * whose main a `mod-obj` changes (`process-touched-change`) is left out:
 * nothing copies a component's `modifiedAt` into other data, and what
 * compares it (the library notice) reads the server's file, so a refetch
 * after every main edit would buy nothing.
 */
export function stampsServerDates(changes: readonly Change[]): boolean {
  return (changes as unknown as Array<Record<string, unknown>>).some((c) => {
    switch (c['type']) {
      case 'add-color':
      case 'mod-color':
      case 'add-typography':
      case 'mod-typography':
      case 'add-component':
      case 'restore-component':
        return true;
      case 'mod-component':
        return Object.keys(c).some((k) => !UNSTAMPED_COMPONENT_KEYS.has(k));
      default:
        return false;
    }
  });
}
