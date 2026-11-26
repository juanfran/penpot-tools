/**
 * In-memory {@link PenpotWriteClient} backed by our own applier, for tests
 * of tools and planners. It behaves like the backend where it matters to a
 * caller: accepts an old `revn` (and reports what others saved meanwhile in
 * `lagged`), refuses a `revn` from the future, bumps `revn` per write, and
 * can be told to reject the next write or to simulate another editor.
 */
import { randomUUID } from 'node:crypto';
import type { Change } from '@penpot-tools/penpot-model';
import { applyChanges } from '../apply/index.ts';
import type { PenpotWriteClient, ReplicaFile, UpdateFileResponse, Uuid } from '../types.ts';

interface Revision {
  revn: number;
  changes: Change[];
  sessionId: string;
}

export interface FakeClientCall {
  method: 'getFile' | 'getRevision' | 'updateFile';
  fileId: Uuid;
  args?: unknown;
}

export class FakePenpotClient implements PenpotWriteClient {
  private readonly files = new Map<Uuid, ReplicaFile>();
  private readonly history = new Map<Uuid, Revision[]>();
  private rejectNext: unknown = undefined;
  readonly calls: FakeClientCall[] = [];
  /** Session id used by `externalEdit` (another editor). */
  readonly otherSession = randomUUID();

  constructor(files: ReplicaFile[] = []) {
    for (const f of files) this.addFile(f);
  }

  addFile(file: ReplicaFile): void {
    this.files.set(file.id, structuredClone(file));
    this.history.set(file.id, []);
  }

  /** The "server" copy (do not mutate). */
  server(fileId: Uuid): ReplicaFile {
    const f = this.files.get(fileId);
    if (!f) throw new Error(`fake client: file ${fileId} not found`);
    return f;
  }

  /** Make the next `updateFile` answer with `rejected`. */
  rejectNextWrite(
    rejected: unknown = { error: { type: 'validation', code: 'fake-rejection' } },
  ): void {
    this.rejectNext = rejected;
  }

  /** Apply changes as if another session saved them. */
  externalEdit(fileId: Uuid, changes: Change[]): number {
    return this.commit(fileId, changes, this.otherSession);
  }

  private commit(fileId: Uuid, changes: Change[], sessionId: string): number {
    const f = this.server(fileId);
    applyChanges(f, structuredClone(changes));
    f.revn += 1;
    this.history.get(fileId)!.push({ revn: f.revn, changes: structuredClone(changes), sessionId });
    return f.revn;
  }

  async getFile(fileId: Uuid): Promise<ReplicaFile> {
    this.calls.push({ method: 'getFile', fileId });
    return structuredClone(this.server(fileId));
  }

  async getRevision(fileId: Uuid): Promise<{ revn: number; vern: number }> {
    this.calls.push({ method: 'getRevision', fileId });
    const f = this.server(fileId);
    return { revn: f.revn, vern: f.vern };
  }

  async updateFile(
    args: Parameters<PenpotWriteClient['updateFile']>[0],
  ): Promise<UpdateFileResponse> {
    this.calls.push({ method: 'updateFile', fileId: args.fileId, args: structuredClone(args) });
    const f = this.server(args.fileId);
    if (args.revn > f.revn) {
      throw Object.assign(new Error(`revn-conflict: incoming ${args.revn} > stored ${f.revn}`), {
        code: 'revn-conflict',
      });
    }
    if (this.rejectNext !== undefined) {
      const rejected = this.rejectNext;
      this.rejectNext = undefined;
      return { revn: f.revn, lagged: [], rejected };
    }
    const sessionId = args.sessionId ?? randomUUID();
    const revn = this.commit(args.fileId, args.changes, sessionId);
    // Like the real client: the new revn, and only what *others* saved after ours.
    const lagged = this.history
      .get(args.fileId)!
      .filter((r) => r.revn > args.revn && r.sessionId !== sessionId)
      .map((r) => ({ revn: r.revn, changes: structuredClone(r.changes), sessionId: r.sessionId }));
    return { revn, lagged };
  }
}
