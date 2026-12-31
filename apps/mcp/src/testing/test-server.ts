/**
 * Tool-level test harness: the real server (`createServer`) connected to an
 * in-memory MCP client. Files are served by `TestPenpotClient` (penpot-edit's
 * `FakePenpotClient`, backed by the real local applier); a fake Penpot HTTP
 * server answers the side calls (profile, team permissions, comments).
 * Journal and lock files go to a temp dir. `spawnStdioServer` runs
 * `src/index.ts` as a child process to test the entry point as shipped.
 */
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  isPenpot221File,
  PenpotApiError,
  type ReplicaFile,
  type Uuid,
} from '@penpot-tools/penpot-edit';
import { FakePenpotClient, makeFile } from '@penpot-tools/penpot-edit/testing';
import { startFakePenpot, type FakePenpot, type FakePenpotOptions } from './fake-penpot.ts';
import { createServer, type CreateServerOptions } from '../server.ts';
import { configureRuntime, type ClientHooks } from '../runtime.ts';
import type { McpSelection, McpState } from '../state.ts';

/** Ids of the files each client serves (FakePenpotClient keeps its map private). */
const served = new WeakMap<object, Set<string>>();

const notFound = (method: string, fileId?: string) => {
  const err = new PenpotApiError(method, 404, {
    type: 'not-found',
    code: 'object-not-found',
    hint: 'database object not found',
  });
  err.fileId = fileId;
  return err;
};

export interface FakeTeam {
  id: string;
  name: string;
  isDefault?: boolean;
  canEdit?: boolean;
}

export interface FakeProject {
  id: string;
  name: string;
  teamId: string;
  isDefault?: boolean;
  deletedAt?: string;
  isPinned?: boolean;
}

/**
 * FakePenpotClient plus the extra calls the tools use (media, files, the
 * listing RPCs). A file it does not serve answers 404 `object-not-found`,
 * like Penpot.
 */
export class TestPenpotClient extends FakePenpotClient {
  /** Teams and projects `rpc` lists; files are listed by their `projectId`. */
  teams: FakeTeam[] = [];
  projects: FakeProject[] = [];
  readonly uploads: Array<{ fileId: string; name: string; mime?: string; bytes: number }> = [];
  /** `clone-file-media-object` calls: source media id, target file, the clone's id. */
  readonly clonedMedia: Array<{ id: string; fileId: string; clone: string }> = [];
  /** Delay every updateFile (concurrency tests). */
  writeDelayMs = 0;
  /** In-flight updateFile calls, and the maximum seen. */
  inflight = 0;
  maxInflight = 0;
  /** File id → what `unknownFeatures` answers (features penpot-tools does not know). */
  readonly unknownFeatureMap = new Map<string, string[]>();
  /** The runtime's warning hook (`PenpotClient`'s `onWarning`): call it to raise one. */
  onWarning: ClientHooks['onWarning'] | undefined;

  /** Team custom fonts (`get-font-variants`). */
  fontVariants: Array<{
    /** The variant's id (given one on first read when missing). */
    id?: string;
    teamId: string;
    fontId: string;
    fontFamily: string;
    fontWeight: number | string;
    fontStyle: string;
  }> = [];
  /** Consumer file id → library id → its sync date (`link`, `update-file-library-sync-status`). */
  readonly libraryLinks = new Map<string, Map<string, string>>();
  /** Shared libraries (`set-file-shared`; `link` shares the library too). */
  readonly shared = new Set<string>();
  /** `update-file-library-sync-status` calls, in order. */
  readonly syncMarks: Array<{ fileId: string; libraryId: string }> = [];
  /** Deleted files (`delete-file`): the file as it was, until `restoreFromTrash`. */
  readonly trash = new Map<string, ReplicaFile>();
  /** When each trashed file was deleted (ms): Penpot's `willBeDeletedAt` is it + 7 days. */
  readonly trashedAt = new Map<string, number>();
  /**
   * Penpot's `delete-object` job: when set, it runs this many ms after
   * `delete-file`: a shared library is absorbed (its consumers unlinked) and
   * unshared, and the file is marked deleted again even if it was restored
   * meanwhile. Undefined: no job (the file just stays in the trash).
   */
  deleteJobMs: number | undefined;
  /** File id → saved versions, newest last, each with the file as it was. */
  readonly versions = new Map<
    string,
    Array<{
      id: string;
      label: string;
      createdBy: string;
      revn: number;
      createdAt: string;
      lockedBy?: string | null;
      file: ReplicaFile;
    }>
  >();

  /** `restore-deleted-team-files`: the trashed file is served again. */
  restoreFromTrash(fileId: string): void {
    const f = this.trash.get(fileId);
    if (!f) throw notFound('restore-deleted-team-files', fileId);
    this.trash.delete(fileId);
    this.trashedAt.delete(fileId);
    this.addFile(f);
    // Penpot's restore also clears the deletion of the file's project
    const p = this.projects.find((x) => x.id === f.projectId);
    if (p) delete p.deletedAt;
  }

  private trashFile(id: string, withProject = false): void {
    this.trash.set(id, structuredClone(this.server(id as Uuid)));
    if (!withProject) this.trashedAt.set(id, Date.now());
    this.removeFile(id);
  }

  private snapshot(fileId: string, label: string, createdBy: string) {
    const file = structuredClone(this.server(fileId as Uuid));
    const list = this.versions.get(fileId) ?? [];
    const v = {
      id: randomUUID(),
      label,
      createdBy,
      revn: file.revn,
      createdAt: new Date(Date.now() + list.length).toISOString(),
      file,
    };
    list.push(v);
    this.versions.set(fileId, list);
    return v;
  }

  /** Link `libraryId` to `fileId` (Penpot `link-file-to-library`: synced now). */
  link(fileId: string, libraryId: string, syncedAt = new Date().toISOString()): void {
    this.shared.add(libraryId);
    let m = this.libraryLinks.get(fileId);
    if (!m) this.libraryLinks.set(fileId, (m = new Map()));
    m.set(libraryId, syncedAt);
  }

  /** Consumer file id → libraries it uses only through another linked library (Penpot `isIndirect`). */
  readonly indirectLinks = new Map<string, Set<string>>();

  async getFileLibraries(fileId: Uuid): Promise<Array<Record<string, unknown>>> {
    if (!this.has(fileId)) throw notFound('get-file-libraries', fileId);
    const indirect = [...(this.indirectLinks.get(fileId) ?? [])]
      .filter((id) => !this.libraryLinks.get(fileId)?.has(id))
      .map((id) => ({
        id,
        name: this.server(id as Uuid).name,
        revn: this.server(id as Uuid).revn,
        isShared: true,
        isIndirect: true,
      }));
    return [
      ...indirect,
      ...[...(this.libraryLinks.get(fileId) ?? [])].map(([id, syncedAt]) => {
        const f = this.server(id as Uuid);
        return {
          id,
          name: f.name,
          revn: f.revn,
          isShared: true,
          isIndirect: false,
          modifiedAt: '2026-11-20T10:30:00.000Z',
          syncedAt,
        };
      }),
    ];
  }

  unknownFeatures(fileId: Uuid): string[] {
    return this.unknownFeatureMap.get(fileId) ?? [];
  }

  override async updateFile(args: Parameters<FakePenpotClient['updateFile']>[0]) {
    this.inflight++;
    this.maxInflight = Math.max(this.maxInflight, this.inflight);
    try {
      if (this.writeDelayMs) await new Promise((r) => setTimeout(r, this.writeDelayMs));
      return await super.updateFile(args);
    } finally {
      this.inflight--;
    }
  }

  override addFile(file: ReplicaFile): void {
    super.addFile(file);
    let ids = served.get(this);
    if (!ids) served.set(this, (ids = new Set()));
    ids.add(file.id);
  }

  /** The file is deleted: every call on it answers 404 from now on. */
  removeFile(fileId: string): void {
    served.get(this)?.delete(fileId);
  }

  private has(fileId: string): boolean {
    return served.get(this)?.has(fileId) ?? false;
  }

  override async getFile(fileId: Uuid) {
    if (!this.has(fileId)) throw notFound('get-file', fileId);
    return super.getFile(fileId);
  }

  override async getRevision(fileId: Uuid) {
    if (!this.has(fileId)) throw notFound('get-file', fileId);
    return super.getRevision(fileId);
  }

  /** The listing commands (`get-teams`, `get-projects`, …) and `get-file-info`. */
  async rpc<T = unknown>(method: string, body: Record<string, unknown> = {}): Promise<T> {
    const files = () =>
      [...(served.get(this) ?? [])].map((id) => {
        const f = this.server(id as Uuid);
        return {
          id: f.id,
          name: f.name,
          projectId: f.projectId,
          revn: f.revn,
          vern: f.vern,
          modifiedAt: '2026-11-20T10:30:00.000Z',
        };
      });
    const projectFiles = (projectId: unknown) => files().filter((f) => f.projectId === projectId);
    const answer = (): unknown => {
      switch (method) {
        case 'get-font-variants':
          return this.fontVariants
            .filter((v) => v.teamId === body['teamId'])
            .map((v) => ((v.id ??= randomUUID()), v));
        case 'delete-font': {
          const gone = this.fontVariants.filter(
            (v) => v.teamId === body['teamId'] && v.fontId === body['id'],
          );
          if (!gone.length) throw notFound(method);
          this.fontVariants = this.fontVariants.filter((v) => !gone.includes(v));
          return null;
        }
        case 'delete-font-variant': {
          const v = this.fontVariants.find(
            (x) => x.teamId === body['teamId'] && x.id === body['id'],
          );
          if (!v) throw notFound(method);
          this.fontVariants = this.fontVariants.filter((x) => x !== v);
          return null;
        }
        case 'clone-file-media-object': {
          const fileId = String(body['fileId']);
          if (!this.has(fileId)) throw notFound(method, fileId);
          const clone = randomUUID();
          this.clonedMedia.push({ id: String(body['id']), fileId, clone });
          return { id: clone, fileId, isLocal: body['isLocal'] };
        }
        case 'get-file-info':
          if (!this.has(String(body['id']))) throw notFound(method, String(body['id']));
          return { id: body['id'], deletedAt: null };
        case 'get-teams':
          return this.teams.map(({ canEdit, ...t }) => ({
            ...t,
            permissions: { canEdit: canEdit ?? true },
          }));
        case 'get-projects':
          return this.projects
            .filter((p) => p.teamId === body['teamId'])
            .map((p) => ({ ...p, count: projectFiles(p.id).length }));
        case 'get-project': {
          const p = this.projects.find((x) => x.id === body['id']);
          if (!p) throw notFound(method);
          // Penpot's get-project reads the project row: no per-profile pin
          const { isPinned: _pin, ...row } = p;
          void _pin;
          return { ...row, count: projectFiles(p.id).length };
        }
        case 'get-project-files':
          return projectFiles(body['projectId']);
        case 'get-library-file-references':
          return [...this.libraryLinks]
            .filter(([, libs]) => libs.has(String(body['fileId'])))
            .map(([id]) => ({ id, name: this.server(id as Uuid).name }));
        case 'set-file-shared':
          if (body['isShared']) this.shared.add(String(body['id']));
          else {
            this.shared.delete(String(body['id']));
            for (const libs of this.libraryLinks.values()) libs.delete(String(body['id']));
          }
          return null;
        case 'get-team-shared-files':
          return [...this.shared].map((id) => ({ id, name: this.server(id as Uuid).name }));
        case 'link-file-to-library':
          if (!this.shared.has(String(body['libraryId']))) throw notFound(method);
          this.link(String(body['fileId']), String(body['libraryId']));
          return [];
        case 'unlink-file-from-library':
          this.libraryLinks.get(String(body['fileId']))?.delete(String(body['libraryId']));
          return null;
        case 'update-file-library-sync-status': {
          const fileId = String(body['fileId']);
          const libraryId = String(body['libraryId']);
          if (!this.libraryLinks.get(fileId)?.has(libraryId)) throw notFound(method);
          this.syncMarks.push({ fileId, libraryId });
          this.link(fileId, libraryId);
          return null;
        }
        case 'delete-file': {
          const id = String(body['id']);
          if (!this.has(id)) throw notFound(method, id);
          this.trashFile(id);
          if (this.deleteJobMs !== undefined)
            setTimeout(() => {
              if (this.shared.delete(id))
                for (const libs of this.libraryLinks.values()) libs.delete(id);
              if (this.has(id)) this.trashFile(id);
            }, this.deleteJobMs).unref();
          return null;
        }
        case 'get-team-deleted-files':
          return [...this.trash.values()]
            .filter((f) => f.teamId === body['teamId'])
            .map((f) => ({
              id: f.id,
              name: f.name,
              projectId: f.projectId,
              teamId: f.teamId,
              // none on a file deleted with its project until the job runs
              ...(this.trashedAt.has(f.id)
                ? {
                    willBeDeletedAt: new Date(
                      this.trashedAt.get(f.id)! + 7 * 86_400_000,
                    ).toISOString(),
                  }
                : {}),
            }));
        case 'duplicate-file': {
          const id = String(body['fileId']);
          if (!this.has(id)) throw notFound(method, id);
          const copy = structuredClone(this.server(id as Uuid));
          copy.id = randomUUID() as Uuid;
          // Penpot keeps the name when none is sent (the dashboard sends "… (copy)")
          copy.name = String(body['name'] ?? copy.name);
          copy.revn = 0;
          this.addFile(copy);
          return { id: copy.id, name: copy.name, projectId: copy.projectId };
        }
        case 'move-files': {
          const pid = String(body['projectId']);
          if (!this.projects.some((p) => p.id === pid)) throw notFound(method);
          for (const id of body['ids'] as string[]) {
            if (this.server(id as Uuid).projectId === pid)
              throw new PenpotApiError(method, 400, {
                type: 'validation',
                code: 'cant-move-to-same-project',
              });
            this.server(id as Uuid).projectId = pid as Uuid;
          }
          return null;
        }
        case 'get-file-snapshots':
          if (!this.has(String(body['fileId']))) throw notFound(method);
          return (this.versions.get(String(body['fileId'])) ?? []).map(({ file: _f, ...v }) => ({
            ...v,
            ...(v.createdBy === 'user' ? {} : { deletedAt: '2026-12-13T10:00:00.000Z' }),
          }));
        case 'create-file-snapshot': {
          const { file: _f, ...v } = this.snapshot(
            String(body['fileId']),
            String(body['label'] ?? 'Version'),
            'user',
          );
          return v;
        }
        case 'restore-file-snapshot': {
          const fileId = String(body['fileId']);
          const v = this.versions.get(fileId)?.find((x) => x.id === body['id']);
          if (!v)
            throw new PenpotApiError(method, 404, {
              type: 'not-found',
              code: 'snapshot-not-found',
            });
          const live = this.server(fileId as Uuid);
          // 2.21 keeps no copy (files_snapshot.clj `::restore-file-snapshot`)
          if (!isPenpot221File(live)) this.snapshot(fileId, 'Automatic backup', 'system');
          live.data = structuredClone(v.file.data);
          live.revn += 1;
          return null;
        }
        case 'lock-file-snapshot':
        case 'unlock-file-snapshot': {
          const v = this.versions.get(String(body['fileId']))?.find((x) => x.id === body['id']);
          if (!v) throw notFound(method);
          const lock = method === 'lock-file-snapshot';
          if (lock === !!v.lockedBy)
            throw new PenpotApiError(method, 400, {
              type: 'validation',
              code: lock ? 'snapshot-already-locked' : 'snapshot-not-locked',
            });
          v.lockedBy = lock ? 'profile-1' : null;
          return null;
        }
        case 'update-file-snapshot': {
          const v = this.versions.get(String(body['fileId']))?.find((x) => x.id === body['id']);
          if (!v) throw notFound(method);
          v.label = String(body['label']);
          return null;
        }
        case 'delete-file-snapshot': {
          const list = this.versions.get(String(body['fileId'])) ?? [];
          const i = list.findIndex((x) => x.id === body['id']);
          if (i < 0) throw notFound(method);
          list.splice(i, 1);
          return null;
        }
        case 'create-project': {
          const p = {
            id: randomUUID(),
            name: String(body['name']),
            teamId: String(body['teamId']),
          };
          this.projects.push(p);
          return p;
        }
        case 'rename-project':
        case 'update-team': {
          const list: Array<{ id: string; name: string }> =
            method === 'rename-project' ? this.projects : this.teams;
          const row = list.find((x) => x.id === body['id']);
          if (!row) throw notFound(method);
          row.name = String(body['name']);
          return null;
        }
        case 'update-project-pin': {
          const p = this.projects.find((x) => x.id === body['id']);
          if (!p || p.teamId !== body['teamId']) throw notFound(method);
          p.isPinned = body['isPinned'] === true;
          return null;
        }
        case 'delete-project': {
          const p = this.projects.find((x) => x.id === body['id']);
          if (!p) throw notFound(method);
          if (p.isDefault)
            throw new PenpotApiError(method, 400, {
              type: 'validation',
              code: 'non-deletable-project',
            });
          // Penpot keeps it, marked, until its purge
          const deletedAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
          p.deletedAt = deletedAt;
          const ids = projectFiles(p.id).map((f) => f.id);
          for (const id of ids) this.trashFile(id, true);
          if (this.deleteJobMs !== undefined)
            setTimeout(() => {
              p.deletedAt = deletedAt;
              for (const id of ids) if (this.has(id)) this.trashFile(id);
            }, this.deleteJobMs).unref();
          return null;
        }
        case 'create-team': {
          const t = { id: randomUUID(), name: String(body['name']) };
          this.teams.push(t);
          this.projects.push({ id: randomUUID(), name: 'Drafts', teamId: t.id, isDefault: true });
          return t;
        }
        case 'delete-team': {
          const t = this.teams.find((x) => x.id === body['id']);
          if (!t) throw notFound(method);
          if (t.isDefault)
            throw new PenpotApiError(method, 400, {
              type: 'validation',
              code: 'non-deletable-team',
            });
          this.teams = this.teams.filter((x) => x !== t);
          for (const p of this.projects.filter((x) => x.teamId === t.id))
            for (const f of projectFiles(p.id)) this.removeFile(f.id);
          this.projects = this.projects.filter((x) => x.teamId !== t.id);
          return null;
        }
        case 'get-team-members':
          return this.teams.some((x) => x.id === body['teamId']) ? [{ id: 'profile-1' }] : [];
        case 'get-team-recent-files': {
          const mine = new Set(
            this.projects.filter((p) => p.teamId === body['teamId']).map((p) => p.id),
          );
          return files().filter((f) => f.projectId && mine.has(f.projectId));
        }
        default:
          throw new PenpotApiError(method, 400, { type: 'restriction', code: 'method-not-found' });
      }
    };
    return answer() as T;
  }

  async getFontVariants(teamId: Uuid) {
    return this.fontVariants
      .filter((v) => v.teamId === teamId)
      .map((v) => ((v.id ??= randomUUID()), { ...v }) as never);
  }

  /** `uploadFontVariant` calls: what was sent, without the bytes (their sizes instead). */
  readonly fontUploads: Array<Record<string, unknown>> = [];

  async uploadFontVariant(args: {
    teamId: Uuid;
    fontId: Uuid;
    fontFamily: string;
    fontWeight: number;
    fontStyle: 'normal' | 'italic';
    files: Readonly<Record<string, Uint8Array>>;
  }) {
    const sizes = Object.fromEntries(Object.entries(args.files).map(([k, v]) => [k, v.length]));
    this.fontUploads.push({ ...args, files: sizes });
    const row = {
      id: randomUUID() as string,
      teamId: args.teamId,
      fontId: args.fontId,
      fontFamily: args.fontFamily,
      fontWeight: args.fontWeight,
      fontStyle: args.fontStyle,
    };
    this.fontVariants.push(row);
    return { ...row } as never;
  }

  async uploadMedia(fileId: Uuid, bytes: Uint8Array, name: string, mime?: string) {
    this.uploads.push({ fileId, name, mime, bytes: bytes.length });
    return { id: randomUUID() as Uuid, name, width: 64, height: 32, mtype: mime ?? 'image/png' };
  }

  async createFile(projectId: Uuid, name: string) {
    const f = makeFile();
    f.name = name;
    f.projectId = projectId;
    // a file belongs to its project's team (as in Penpot)
    const teamId = this.projects.find((p) => p.id === projectId)?.teamId;
    if (teamId) f.teamId = teamId as Uuid;
    this.addFile(f);
    return {
      id: f.id,
      name,
      revn: 0,
      vern: 0,
      projectId,
      fileFeatures: [],
    };
  }

  async renameFile(fileId: Uuid, name: string) {
    this.server(fileId).name = name;
    return { id: fileId, name };
  }
}

export interface ToolResult {
  isError: boolean;
  /** Every text block, joined with blank lines. */
  text: string;
  content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
}

export interface TestServer {
  client: Client;
  server: McpServer;
  /** Fake Penpot HTTP server (profile, team, comments). */
  penpot: FakePenpot;
  /** The engine's Penpot: files live here. */
  penpotClient: TestPenpotClient;
  stateFile: string;
  journalDir: string;
  callTool(name: string, args?: Record<string, unknown>): Promise<ToolResult>;
  listToolNames(): Promise<string[]>;
  writeState(state: McpState): Promise<void>;
  close(): Promise<void>;
}

export interface TestServerOptions {
  mode?: CreateServerOptions['mode'];
  /** Files served by the engine client. The first one is selected by default. */
  files?: ReplicaFile[];
  /** Options for the fake HTTP Penpot (its file id defaults to the first file's). */
  penpot?: FakePenpotOptions;
  /** Selection written to state.json. Defaults to the first file's first page. `null` = none. */
  selection?: Partial<McpSelection> | null;
  tokenVia?: 'env' | 'state-file';
  env?: Record<string, string | undefined>;
  /** Cut layer ids in answers, as the real server does (default: whole, to compare them). */
  shortIds?: boolean;
}

const MANAGED_ENV = [
  'PENPOT_BASE_URL',
  'PENPOT_TOKEN',
  'PENPOT_TOKEN_KIND',
  'PENPOT_RANDOM_STATE_FILE',
  'PENPOT_MCP_MODE',
] as const;

function applyEnv(vars: Record<string, string | undefined>): () => void {
  const saved = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(vars)) {
    saved.set(k, process.env[k]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return () => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
}

function toResult(raw: unknown): ToolResult {
  const r = raw as { isError?: boolean; content?: ToolResult['content'] };
  const content = r.content ?? [];
  return {
    isError: r.isError === true,
    text: content
      .filter((c) => c.type === 'text')
      .map((c) => c.text ?? '')
      .join('\n\n'),
    content,
  };
}

export async function createTestServer(opts: TestServerOptions = {}): Promise<TestServer> {
  const files = opts.files?.length ? opts.files : [makeFile()];
  const first = files[0]!;
  const penpotClient = new TestPenpotClient(files);
  const penpot = await startFakePenpot({
    fileId: first.id,
    pageId: first.data.pages[0],
    ...opts.penpot,
  });
  const dir = await mkdtemp(join(tmpdir(), 'penpot-mcp-test-'));
  const stateFile = join(dir, 'state.json');
  const journalDir = join(dir, 'journal');

  const tokenVia = opts.tokenVia ?? 'env';
  const selection =
    opts.selection === null
      ? undefined
      : { fileId: first.id, pageId: first.data.pages[0]!, ...opts.selection };
  const writeState = (state: McpState) =>
    writeFile(stateFile, JSON.stringify(state, null, 2), { mode: 0o600 });
  await writeState({
    baseUrl: penpot.url,
    selection: selection as McpSelection | undefined,
    ...(tokenVia === 'state-file' ? { token: penpot.token } : {}),
  });

  const restoreEnv = applyEnv({
    ...Object.fromEntries(MANAGED_ENV.map((k) => [k, undefined])),
    PENPOT_BASE_URL: penpot.url,
    PENPOT_RANDOM_STATE_FILE: stateFile,
    PENPOT_TOKEN: tokenVia === 'env' ? penpot.token : undefined,
    ...opts.env,
  });

  const server = createServer({
    mode: opts.mode ?? 'read-write',
    runtime: {
      createClient: (_baseUrl, _token, hooks) => {
        penpotClient.onWarning = hooks.onWarning;
        return penpotClient;
      },
      journalDir,
      lockDir: join(dir, 'locks'),
      textMeasurement: false,
      shortIds: opts.shortIds ?? false,
    },
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'penpot-tools-test-client', version: '0.0.0' });
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  return {
    client,
    server,
    penpot,
    penpotClient,
    stateFile,
    journalDir,
    callTool: async (name, args = {}) => toResult(await client.callTool({ name, arguments: args })),
    listToolNames: async () => (await client.listTools()).tools.map((t) => t.name).sort(),
    writeState,
    close: async () => {
      await client.close().catch(() => undefined);
      await server.close().catch(() => undefined);
      configureRuntime({});
      restoreEnv();
      await penpot.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

const MCP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export interface StdioTestServer {
  client: Client;
  callTool(name: string, args?: Record<string, unknown>): Promise<ToolResult>;
  listToolNames(): Promise<string[]>;
  close(): Promise<void>;
}

/**
 * Run the real entry point (`bin/mcp.mjs`) as a child process
 * over stdio, with `env` on top of a minimal environment. Slower to
 * boot, but exercises the bundle and `index.ts` exactly as an MCP client would.
 */
export async function spawnStdioServer(env: Record<string, string>): Promise<StdioTestServer> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(MCP_ROOT, 'bin', 'mcp.mjs')],
    cwd: MCP_ROOT,
    env: {
      PATH: process.env['PATH'] ?? '',
      HOME: process.env['HOME'] ?? '',
      ...env,
    },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'penpot-tools-test-client', version: '0.0.0' });
  await client.connect(transport);
  return {
    client,
    callTool: async (name, args = {}) => toResult(await client.callTool({ name, arguments: args })),
    listToolNames: async () => (await client.listTools()).tools.map((t) => t.name).sort(),
    close: () => client.close(),
  };
}
