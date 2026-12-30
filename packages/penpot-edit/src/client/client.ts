/**
 * HTTP client for Penpot's RPC API (`/api/rpc/command/<method>`). The only
 * way the write engine talks to Penpot.
 *
 * Wire choices, each measured or read from the backend (see README):
 *   - `get-file` is read ONCE, in Transit, and decoded with `JSON_COMPAT`:
 *     identical to the JSON API's `data` (checked on a 12 MB file), ~2× less
 *     server time, and it keeps the token library ids the JSON API drops.
 *   - writes go as Transit, typed by `encodeUpdateFileBody` (penpot-model
 *     wire.ts): several `update-file` slots are `::sm/any` and get no
 *     decoding, so over JSON they silently store strings (mod-obj `set`
 *     values, mov-objects `shapes`, add-page `page`). `wire: 'json'` keeps
 *     the JSON body as a fallback.
 *   - Penpot ≥ 2.21 saves with `update-file-v2`, older ones with
 *     `update-file` (save-command.ts).
 *   - feature flags are negotiated per file (features.ts).
 *   - every request carries `x-client: penpot-tools/<version>` (Penpot's
 *     `client-header-check` middleware 403s requests without it when that
 *     flag is on; audit uses the part before `/`).
 *   - a command a CDN refuses on `/api/rpc/command/` is sent to
 *     `/api/main/methods/` (routes.ts; design.penpot.app challenges
 *     `get-profile`).
 */
import { randomUUID } from 'node:crypto';
import {
  assertValidChanges,
  JSON_COMPAT,
  parse as parseTransit,
  stringify as stringifyTransit,
  type Change,
  encodeUpdateFileBody,
  encodeUpdateFileV2Body,
  noteStoredShapeAttrs,
  toCamel,
  toKebab,
  type DecodeOptions,
  type ShapeType,
  type ValidateOptions,
} from '@penpot-tools/penpot-model';
import type { FileData, Page, Uuid } from '@penpot-tools/converter/types';
import type { PenpotWriteClient, ReplicaFile, UpdateFileResponse } from '../types.ts';
import { PenpotApiError, PenpotNetworkError, type PenpotErrorBody } from './errors.ts';
import { assertDecodedFileData } from './file-data.ts';
import { fetchCommand } from './routes.ts';
import { featuresFromError, isKnownFeature, KNOWN_FEATURES, NEVER_DECLARE } from './features.ts';
import {
  commandAfter,
  isContractRefusal,
  OVERRIDES_MIGRATION,
  PenpotTooNewError,
  PenpotUpgradedError,
  type SaveCommand,
  type SaveV2Result,
} from './save-command.ts';
import { sniffImageType, type ImageType } from './media.ts';
import { dtcgFromFile, tokensLibFromTransit } from './tokens.ts';
import {
  parsePenpotFlags,
  resolveEditorRenderer,
  flagOn,
  type ResolvedRenderer,
} from './editor-renderer.ts';

export const CLIENT_VERSION = '0.1.0';
export const DEFAULT_CLIENT_NAME = `penpot-tools/${CLIENT_VERSION}`;

/** Session id Penpot uses for its own auto-repair commits (files_update.clj). */
export const REPAIR_SESSION_ID = 'a11c0de5-0000-4000-8000-000000000001';
/** How long a failed read behind `editorRenderer` (config.js, profile, team) is trusted before it is retried. */
const RENDERER_RETRY_MS = 10_000;
/** An older answer of `editorRenderer` is not served while it is read again. */
const RENDERER_STALE_MS = 10 * 60_000;

/** What a {@link PenpotClientOptions.onWarning} notice is about. */
export type ClientWarning =
  | { kind: 'unknown-feature'; fileId: Uuid; feature: string }
  | { kind: 'no-partial-saves' };

export interface PenpotClientOptions {
  /** Instance root, e.g. `http://localhost:3450` or `https://design.penpot.app`. */
  baseUrl: string;
  /** Personal access token. */
  token: string;
  /** Injected for tests. Defaults to the global `fetch`. */
  fetch?: typeof fetch;
  /** `x-client` value. Default `penpot-tools/<version>`. */
  clientName?: string;
  /** Features declared before any negotiation. Default {@link KNOWN_FEATURES}. */
  features?: readonly string[];
  /** Retries after `feature-not-supported` (default 3). */
  maxFeatureRetries?: number;
  /** Per-request timeout in ms (default: none). */
  timeoutMs?: number;
  /**
   * Non-fatal notices (e.g. the team uses a feature we do not know), with
   * a typed {@link ClientWarning} so a caller can group or deduplicate them.
   * Each fires once per client: for an unknown feature on later reads, ask
   * {@link PenpotClient.unknownFeatures}.
   */
  onWarning?: (message: string, warning: ClientWarning) => void;
  /** Encoding of `update-file` bodies (default `transit`; see {@link UpdateFileArgs.wire}). */
  wire?: 'transit' | 'json';
  /**
   * Whether the backend keeps the valid prefix of a multi-commit save
   * (Penpot ≥ 2.20). Default: probed once, only when a save with `commits`
   * fails (see {@link PenpotClient.supportsPartialSaves}).
   */
  partialSaves?: boolean;
}

export interface RpcOptions {
  /** Send `body` Transit-encoded (build it with `kw()` / `uuid()` / `Set`). Default JSON. */
  transit?: boolean;
  /** Response format. Default `json` (or `transit` when `transit` is set). */
  accept?: 'json' | 'transit';
  /** Decode options for a Transit response. Default {@link JSON_COMPAT}. */
  decode?: DecodeOptions;
  headers?: Record<string, string>;
  /** Body already encoded (sent as is, with the `transit` content type when `transit` is set). */
  rawBody?: string;
}

interface RawResponse<T> {
  status: number;
  headers: Headers;
  data: T;
}

/** A group of changes Penpot accepts or rejects as a unit (`changes-with-metadata`). */
export interface Commit {
  changes: Change[];
  /** Generated when missing. */
  commitId?: Uuid;
  /** Free-form origin keyword for Penpot's logs, e.g. `penpot-tools`. */
  hintOrigin?: string;
}

export interface UpdateFileArgs {
  fileId: Uuid;
  revn: number;
  vern: number;
  /** Declared features; empty → the file's negotiated set. */
  features: string[];
  changes: Change[];
  sessionId?: string;
  /**
   * Send the changes as separate commits. Penpot then saves the longest
   * prefix of commits that applies and validates, and reports the rest in
   * `rejected` instead of failing the whole request. When given, `changes`
   * must be empty.
   */
  commits?: Commit[];
  /** Options for the local validation, or `false` to skip it. */
  validate?: ValidateOptions | false;
  /**
   * `transit` (default): typed with `encodeUpdateFileBody`, every change
   * type works. `json`: the plain JSON body (only `mod-obj` attrs are
   * kebab-cased); mov-objects / reorder-children, typed `set` values,
   * add-page with a page and set-token-set with tokens do not survive it.
   */
  wire?: 'transit' | 'json';
  /**
   * Type of an existing shape, used to type `mod-obj` `content`. Default:
   * the types seen in this client's last `getFile` of the file, then
   * inferred from the value.
   */
  shapeType?: (id: string) => ShapeType | undefined;
}

/** Commits Penpot did not save: the first one that failed and every later one. */
export interface RejectedCommits {
  commitIds: Uuid[];
  failedCommitId: Uuid;
  /** The data the failed commit touches was already invalid before it. */
  preexistingDamage?: boolean;
  error: { type: string; code?: string | null; hint?: string | null; details?: unknown[] };
}

export interface LaggedEntry {
  id: Uuid;
  revn: number;
  fileId: Uuid;
  sessionId: string;
  changes: Change[];
}

export interface PenpotUpdateResult extends UpdateFileResponse {
  /** Revision after the save (= `previousRevn` when nothing was saved). */
  revn: number;
  /** What Penpot answers as `revn`: the stored revision before this request. */
  previousRevn: number;
  vern: number;
  sessionId: string;
  /** Something was written. False only when the first commit was rejected. */
  saved: boolean;
  /** Changes stored by other sessions after the `revn` we sent, server order (repairs included). */
  lagged: LaggedEntry[];
  /** Raw `lagged` as Penpot sent it, our own revision(s) included. */
  allLagged: LaggedEntry[];
  /** Penpot auto-repaired pre-existing damage while saving (extra revision). */
  repaired: boolean;
  /** Commit ids saved (only with `commits`). */
  acceptedCommitIds: Uuid[];
  rejected?: RejectedCommits;
  /**
   * The backend has no partial saves (Penpot < 2.20): the commits were sent
   * one request each after the atomic save failed, to give the same
   * `acceptedCommitIds` / `rejected` answer. Not atomic against other
   * sessions writing at the same time.
   */
  emulatedCommits?: boolean;
}

export interface ProjectFile {
  id: Uuid;
  name: string;
  revn: number;
  vern: number;
  projectId: Uuid;
  teamId?: Uuid;
  isShared?: boolean;
  createdAt?: string;
  modifiedAt?: string;
  thumbnailId?: Uuid | null;
}

export interface CreatedFile {
  id: Uuid;
  name: string;
  revn: number;
  vern: number;
  projectId: Uuid;
  teamId?: Uuid;
  /** Features Penpot stored on the file. */
  fileFeatures: string[];
}

export interface UploadedMedia {
  id: Uuid;
  name: string;
  width: number;
  height: number;
  mtype: string;
  mediaId?: Uuid;
  thumbnailId?: Uuid | null;
  [key: string]: unknown;
}

/** Chunk size of font uploads (Penpot's dashboard: 10 MiB). */
const FONT_CHUNK_BYTES = 10 * 1024 * 1024;

export interface FontVariant {
  id: Uuid;
  fontId: Uuid;
  fontFamily: string;
  fontWeight: number | string;
  fontStyle: string;
  [key: string]: unknown;
}

export interface GetFileOptions {
  /**
   * Also fill `data.tokensLib` with Penpot's DTCG export (`get-file-tokens`,
   * one more request). Without it `data.tokensLib` is absent: use
   * `file.tokens` (with ids) and `data.tokensStatus`.
   */
  dtcg?: boolean;
}

interface FileInfo {
  features?: string[];
  fileFeatures?: string[];
  projectId?: Uuid;
  teamId?: Uuid;
  revn?: number;
  vern?: number;
  etag?: string;
  /** Migrations the file had when it was read. */
  migrations?: string[];
  /** Shape id → type, from the last read plus what we added since. */
  shapeTypes?: Map<string, ShapeType>;
  /** Page id → the shape ids `shapeTypes` holds for it (a deleted page drops them). */
  shapePages?: Map<string, Set<string>>;
  /** Unknown features the backend demanded for this file (`feature-not-supported`). */
  demanded?: Set<string>;
}

interface EditorProfile {
  props?: Record<string, unknown>;
}

export class PenpotClient implements PenpotWriteClient {
  readonly baseUrl: string;
  readonly clientName: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;
  private readonly initialFeatures: readonly string[];
  private readonly maxFeatureRetries: number;
  private readonly timeoutMs: number | undefined;
  private readonly warn: (m: string, w: ClientWarning) => void;
  private readonly wire: 'transit' | 'json';
  private readonly files = new Map<Uuid, FileInfo>();
  /** Features learned from any negotiation, used as the start for files never seen. */
  private readonly learned = new Set<string>();
  /** Team id → unknown features its files made us declare. */
  private readonly teamUnknown = new Map<Uuid, Set<string>>();
  /** Partial-save support: forced by the options, else probed once on demand. */
  private partialSavesProbe: Promise<boolean> | undefined;
  /** What this instance saves with, once it refused the other command. */
  private saveCommand: SaveCommand | undefined;
  /** `get-file-tokens` exists (Penpot ≥ 2.20); learned from its first 404. */
  private fileTokensRpc = true;
  /** The instance's `penpotFlags` (kept once read). */
  private flagsProbe:
    | {
        at: number;
        ok: boolean | undefined;
        p: Promise<{ ok: boolean; value: string | undefined }>;
      }
    | undefined;
  /** Team id ('' = none, or the team does not decide) → the editor renderer, with when it was resolved. */
  private readonly rendererCache = new Map<
    string,
    { at: number; ttl: number; p: Promise<ResolvedRenderer> }
  >();
  /** `get-profile` sent beside the first `/js/config.js`, for the read that follows it. */
  private profileAhead: Promise<EditorProfile | undefined> | undefined;

  constructor(opts: PenpotClientOptions) {
    if (!opts.baseUrl) throw new Error('PenpotClient: baseUrl is required');
    if (!opts.token) throw new Error('PenpotClient: token is required');
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.token = opts.token;
    this.fetchImpl = opts.fetch ?? globalThis.fetch.bind(globalThis);
    this.clientName = opts.clientName ?? DEFAULT_CLIENT_NAME;
    this.initialFeatures = (opts.features ?? KNOWN_FEATURES).filter((f) => !NEVER_DECLARE.has(f));
    this.maxFeatureRetries = opts.maxFeatureRetries ?? 3;
    this.timeoutMs = opts.timeoutMs;
    this.warn = opts.onWarning ?? (() => {});
    this.wire = opts.wire ?? 'transit';
    if (opts.partialSaves !== undefined)
      this.partialSavesProbe = Promise.resolve(opts.partialSaves);
  }

  // -------------------------------------------------------------------------
  // Low level
  // -------------------------------------------------------------------------

  /** Call any RPC command. Throws {@link PenpotApiError} on an error answer. */
  async rpc<T = unknown>(method: string, body: unknown = {}, opts: RpcOptions = {}): Promise<T> {
    return (await this.request<T>(method, body, opts)).data;
  }

  private headers(
    contentType: string | undefined,
    accept: string,
    extra?: Record<string, string>,
  ): Headers {
    const h = new Headers(extra);
    h.set('Authorization', `Token ${this.token}`);
    h.set('x-client', this.clientName);
    h.set('Accept', accept);
    if (contentType) h.set('Content-Type', contentType);
    return h;
  }

  private async request<T>(
    method: string,
    body: unknown,
    opts: RpcOptions & { form?: FormData; allowNotModified?: boolean } = {},
  ): Promise<RawResponse<T>> {
    const transitIn = opts.transit === true;
    const accept =
      (opts.accept ?? (transitIn ? 'transit' : 'json')) === 'transit'
        ? 'application/transit+json'
        : 'application/json';
    const contentType = opts.form
      ? undefined
      : transitIn
        ? 'application/transit+json'
        : 'application/json';
    const payload =
      opts.form ??
      opts.rawBody ??
      (transitIn ? stringifyTransit(body) : JSON.stringify(body ?? {}));
    let res: Response;
    try {
      res = await fetchCommand(this.fetchImpl, this.baseUrl, method, {
        method: 'POST',
        headers: this.headers(contentType, accept, opts.headers),
        body: payload,
        signal: this.timeoutMs ? AbortSignal.timeout(this.timeoutMs) : undefined,
      });
    } catch (cause) {
      throw new PenpotNetworkError(method, cause);
    }
    if (res.status === 304 && opts.allowNotModified) {
      return { status: 304, headers: res.headers, data: undefined as T };
    }
    const text = await res.text();
    const isTransit = (res.headers.get('content-type') ?? '').includes('transit');
    if (!res.ok) {
      const err = new PenpotApiError(method, res.status, decodeErrorBody(text, isTransit));
      const b = (body ?? {}) as { fileId?: unknown; id?: unknown };
      const fid =
        typeof b.fileId === 'string' ? b.fileId : method.includes('file') ? b.id : undefined;
      if (typeof fid === 'string') err.fileId = fid;
      throw err;
    }
    let data: unknown;
    if (text.length === 0) data = null;
    else if (isTransit) data = parseTransit(text, opts.decode ?? JSON_COMPAT);
    else data = JSON.parse(text);
    return { status: res.status, headers: res.headers, data: data as T };
  }

  private info(fileId: Uuid): FileInfo {
    let i = this.files.get(fileId);
    if (!i) {
      i = {};
      this.files.set(fileId, i);
    }
    return i;
  }

  /** Features this client declares for `fileId` (negotiated, else the default set). */
  featuresFor(fileId: Uuid): string[] {
    return [
      ...(this.files.get(fileId)?.features ?? new Set([...this.initialFeatures, ...this.learned])),
    ];
  }

  /** Features stored on the file itself, as of the last read (not what we declare). */
  fileFeatures(fileId: Uuid): string[] | undefined {
    return this.files.get(fileId)?.fileFeatures;
  }

  /**
   * Features of `fileId` or of its team that penpot-tools does not know
   * ({@link isKnownFeature}): stored on the file, or demanded by the backend
   * for it or for another file of its team. Such a feature (a newer Penpot)
   * may store data the engine neither reads nor preserves. Empty until the
   * file was read; sorted.
   */
  unknownFeatures(fileId: Uuid): string[] {
    const info = this.files.get(fileId);
    if (!info) return [];
    const out = new Set<string>();
    for (const f of info.fileFeatures ?? []) if (!isKnownFeature(f)) out.add(f);
    for (const f of info.demanded ?? []) out.add(f);
    for (const f of (info.teamId && this.teamUnknown.get(info.teamId)) || []) out.add(f);
    return [...out].sort();
  }

  /**
   * Run `call` with the file's declared features; on `feature-not-supported`
   * add the features the backend named and retry. The result is cached per
   * file and reused for writes.
   */
  private async negotiate<T>(
    fileId: Uuid,
    start: string[],
    call: (features: string[]) => Promise<T>,
  ): Promise<T> {
    let features = start.length ? [...new Set(start)] : this.featuresFor(fileId);
    for (let attempt = 0; ; attempt++) {
      try {
        const out = await call(features);
        this.info(fileId).features = features;
        return out;
      } catch (e) {
        if (
          !(e instanceof PenpotApiError) ||
          e.code !== 'feature-not-supported' ||
          attempt >= this.maxFeatureRetries
        ) {
          throw e;
        }
        const named = featuresFromError(e.body as PenpotErrorBody | undefined).filter(
          (f) => !features.includes(f) && !NEVER_DECLARE.has(f),
        );
        if (named.length === 0) throw e;
        for (const f of named) {
          this.learned.add(f);
          if (!isKnownFeature(f)) {
            (this.info(fileId).demanded ??= new Set()).add(f);
            this.warn(
              `Penpot team of file ${fileId} uses feature "${f}", unknown to penpot-tools ${CLIENT_VERSION}; ` +
                'declared it to keep working, but data that depends on it may not be handled.',
              { kind: 'unknown-feature', fileId, feature: f },
            );
          }
        }
        features = [...features, ...named];
      }
    }
  }

  // -------------------------------------------------------------------------
  // Files
  // -------------------------------------------------------------------------

  /** Full file: JSON-shaped `data` + token library with ids. One Transit request. */
  async getFile(fileId: Uuid, opts: GetFileOptions = {}): Promise<ReplicaFile> {
    const file = await this.fetchFile(fileId, undefined);
    if (!file) throw new Error('unreachable: unconditional get-file answered 304');
    if (opts.dtcg) {
      const dtcg = this.fileTokensRpc
        ? await this.getFileTokensDtcg(fileId, file)
        : dtcgFromFile(file);
      if (dtcg) (file.data as unknown as Record<string, unknown>)['tokensLib'] = dtcg;
    }
    return file;
  }

  /**
   * Like {@link getFile}, but sends the ETag of the last read: returns
   * `null` (in a few ms, nothing downloaded) when the file has not changed
   * since. Penpot's ETag covers revn, vern, modified-at and permissions.
   */
  async getFileIfChanged(fileId: Uuid): Promise<ReplicaFile | null> {
    const etag = this.files.get(fileId)?.etag;
    return this.fetchFile(fileId, etag);
  }

  /** ETag of the last `getFile` of this file, if any. */
  lastEtag(fileId: Uuid): string | undefined {
    return this.files.get(fileId)?.etag;
  }

  private async fetchFile(fileId: Uuid, etag: string | undefined): Promise<ReplicaFile | null> {
    const res = await this.negotiate(fileId, [], (features) =>
      this.request<Record<string, unknown>>(
        'get-file',
        { id: fileId, features },
        {
          accept: 'transit',
          allowNotModified: etag !== undefined,
          headers: etag ? { 'If-None-Match': etag } : {},
        },
      ),
    );
    const info = this.info(fileId);
    if (res.status === 304) return null;
    const raw = res.data;
    const data = (raw['data'] ?? {}) as Record<string, unknown>;
    assertDecodedFileData(fileId, data);
    // undeclared attributes old files carry: copies of these shapes keep them
    noteStoredShapeAttrs(data);
    const tokens = tokensLibFromTransit(data['tokensLib']);
    delete data['tokensLib'];
    const file: ReplicaFile = {
      id: String(raw['id']) as Uuid,
      name: String(raw['name'] ?? ''),
      revn: Number(raw['revn'] ?? 0),
      vern: Number(raw['vern'] ?? 0),
      features: this.featuresFor(fileId),
      data: data as unknown as FileData,
      tokens,
    };
    if (typeof raw['projectId'] === 'string') file.projectId = raw['projectId'] as Uuid;
    if (typeof raw['teamId'] === 'string') file.teamId = raw['teamId'] as Uuid;
    if (raw['isShared'] === true) file.isShared = true;
    info.fileFeatures = Array.isArray(raw['features']) ? (raw['features'] as string[]) : undefined;
    if (Array.isArray(raw['migrations'])) file.migrations = raw['migrations'] as string[];
    info.migrations = file.migrations;
    info.projectId = file.projectId ?? info.projectId;
    info.teamId = file.teamId ?? info.teamId;
    if (info.teamId && info.demanded?.size) {
      let team = this.teamUnknown.get(info.teamId);
      if (!team) this.teamUnknown.set(info.teamId, (team = new Set()));
      for (const f of info.demanded) team.add(f);
    }
    info.revn = file.revn;
    info.vern = file.vern;
    info.etag = res.headers.get('etag') ?? undefined;
    info.shapePages = new Map();
    info.shapeTypes = collectShapeTypes(file.data, info.shapePages);
    return file;
  }

  /**
   * Current `revn`/`vern` without downloading the file. Penpot has no
   * per-file metadata command (`get-file-info` only returns id/deleted-at,
   * `get-file-stats` and `get-file-summary` load the whole file server
   * side), so:
   *   1. project known (from any earlier read) → `get-project-files`, one
   *      SQL query, ~3 ms;
   *   2. else, ETag known → conditional `get-file` (304 = unchanged);
   *   3. else a full `get-file` (and the project is known from then on).
   */
  async getRevision(fileId: Uuid): Promise<{ revn: number; vern: number }> {
    const info = this.files.get(fileId);
    if (info?.projectId) {
      const files = await this.getProjectFiles(info.projectId);
      const f = files.find((x) => x.id === fileId);
      if (f) return { revn: f.revn, vern: f.vern };
      // Moved to another project or deleted: let get-file say which.
    }
    if (info?.etag && info.revn !== undefined && info.vern !== undefined) {
      const known = { revn: info.revn, vern: info.vern };
      const file = await this.getFileIfChanged(fileId);
      return file ? { revn: file.revn, vern: file.vern } : known;
    }
    const file = await this.getFile(fileId);
    return { revn: file.revn, vern: file.vern };
  }

  /**
   * Save changes. They are validated locally first (throws
   * `InvalidChangesError`, nothing sent). Penpot semantics:
   *   - a `revn` older than the stored one is accepted (like two editors
   *     at once); `lagged` then lists what others saved meanwhile;
   *   - a `revn` newer than stored → `revn-conflict`; a different `vern`
   *     → `vern-conflict` (409). Both throw {@link PenpotApiError};
   *   - with `commits`, Penpot keeps the longest valid prefix and reports
   *     the rest in `rejected` (no throw);
   *   - `changes` are all or nothing: one that fails throws, nothing saved.
   *
   * Penpot ≥ 2.21 saves with `update-file-v2` (save-command.ts), which does
   * not say what others saved meanwhile: `unlisted` then has the revisions.
   */
  async updateFile(args: UpdateFileArgs): Promise<PenpotUpdateResult> {
    const sessionId = args.sessionId ?? randomUUID();
    const commits = args.commits?.map((c) => ({
      ...c,
      commitId: c.commitId ?? (randomUUID() as Uuid),
    }));
    if (commits && args.changes.length > 0) {
      throw new Error('updateFile: pass either `changes` or `commits`, not both');
    }
    const all = commits ? commits.flatMap((c) => c.changes) : args.changes;
    const wire = args.wire ?? this.wire;
    const info = this.info(args.fileId);
    const shapeType = args.shapeType ?? ((id: string) => info.shapeTypes?.get(id));
    if (args.validate !== false) {
      assertValidChanges(all, { shapeType, ...args.validate, wire });
    }

    const send = (revn: number, body: { changes: Change[] } | { commits: Commit[] }) =>
      this.negotiate(args.fileId, args.features, (features) =>
        this.sendUpdate(
          wire,
          { fileId: args.fileId, sessionId, revn, vern: args.vern, features },
          body,
          shapeType,
        ),
      );

    let raw: RawUpdate;
    let emulated = false;
    try {
      raw = await send(args.revn, commits ? { commits } : { changes: args.changes });
    } catch (e) {
      // Penpot ≥ 2.20 answers a failing commit with `rejected`; older
      // backends fail the whole request. Emulate the prefix save there.
      if (!commits || !isCommitFailure(e) || (await this.supportsPartialSaves())) throw e;
      raw = await this.saveCommitsOneByOne(args.revn, commits, e, send);
      emulated = true;
    }

    const allLagged = raw.lagged ?? [];
    const rejected = raw.rejected ?? undefined;
    const rejectedIds = new Set(rejected?.commitIds ?? []);
    const acceptedCommitIds = (commits ?? [])
      .map((c) => c.commitId)
      .filter((id) => !rejectedIds.has(id));
    const saved = rejected === undefined || acceptedCommitIds.length > 0;
    const previousRevn = raw.revn;
    const unlisted: [number, number] | undefined =
      raw.unlisted && raw.revn > args.revn ? [args.revn + 1, raw.revn] : undefined;
    const maxLagged = allLagged.reduce((m, l) => Math.max(m, l.revn), previousRevn);
    const revn = saved ? Math.max(maxLagged, previousRevn + 1) : previousRevn;

    info.revn = revn;
    info.vern = args.vern;
    info.etag = undefined;
    if (saved && info.shapeTypes) {
      const rejectedSet = new Set(rejected?.commitIds ?? []);
      const savedChanges = commits
        ? commits.filter((c) => !rejectedSet.has(c.commitId)).flatMap((c) => c.changes)
        : args.changes;
      // what others saved meanwhile, then ours
      for (const l of allLagged)
        if (l.sessionId !== sessionId)
          trackShapeTypes(info.shapeTypes, l.changes ?? [], info.shapePages);
      trackShapeTypes(info.shapeTypes, savedChanges, info.shapePages);
    }

    const result: PenpotUpdateResult = {
      revn,
      previousRevn,
      vern: args.vern,
      sessionId,
      saved,
      lagged: allLagged.filter((l) => l.sessionId !== sessionId),
      allLagged,
      repaired: allLagged.some((l) => l.sessionId === REPAIR_SESSION_ID),
      acceptedCommitIds,
    };
    if (rejected) result.rejected = rejected;
    if (emulated) result.emulatedCommits = true;
    if (unlisted) result.unlisted = unlisted;
    if (raw.relinked) result.relinked = true;
    return result;
  }

  /**
   * Which renderer (and layout) the editor runs for this token's user in
   * `teamId` (`editor-renderer.ts`): the instance flags, the profile's
   * renderer setting and, only when they leave it to the team (no renderer
   * switch, no instance-wide `feature-render-wasm`), the team's
   * `render-wasm/v1`. Cached for a minute (the setting can change; the call
   * that finds it older gets it at once and reads it again for the next, up
   * to {@link RENDERER_STALE_MS}), per team only when the team decides; the instance flags are read once per client
   * (they change only with a redeploy). A read that fails counts as Penpot's
   * default for what it lacks and is cached for {@link RENDERER_RETRY_MS}
   * only, so it is retried soon without one per write.
   */
  async editorRenderer(teamId?: Uuid): Promise<ResolvedRenderer> {
    // with the default flags the profile decides: ask for both at once
    if (!this.flagsProbe) this.profileAhead = this.editorProfile();
    const flags = await this.instanceFlags();
    const switchOn = flagOn(flags.value, 'render-switch');
    const teamDecides = !switchOn && !flagOn(flags.value, 'feature-render-wasm');
    const key = teamDecides ? (teamId ?? '') : '';
    const hit = this.rendererCache.get(key);
    const age = hit ? Date.now() - hit.at : Infinity;
    if (hit && age < hit.ttl) return hit.p;
    let failed = !flags.ok;
    const entry = { at: Date.now(), ttl: 60_000, p: Promise.resolve(resolveEditorRenderer({})) };
    entry.p = (async () => {
      const ahead = this.profileAhead;
      this.profileAhead = undefined;
      const profile = switchOn ? await (ahead ?? this.editorProfile()) : undefined;
      if (switchOn && !profile) failed = true;
      let teamFeatures: string[] | undefined;
      if (teamId && teamDecides) {
        const team = await this.rpc<{ features?: string[] }>('get-team', { id: teamId }).catch(
          () => {
            failed = true;
            return undefined;
          },
        );
        teamFeatures = team?.features;
      }
      if (failed) entry.ttl = RENDERER_RETRY_MS;
      return resolveEditorRenderer({
        flags: flags.value,
        profileRenderer: profile?.props?.['renderer'],
        teamFeatures,
      });
    })();
    this.rendererCache.set(key, entry);
    return hit && hit.ttl > RENDERER_RETRY_MS && age < RENDERER_STALE_MS ? hit.p : entry.p;
  }

  /** The profile behind the token, or undefined when it cannot be read. */
  private editorProfile(): Promise<EditorProfile | undefined> {
    return this.rpc<EditorProfile>('get-profile').catch(() => undefined);
  }

  /** The instance's `penpotFlags` from `/js/config.js`, kept once read (a failed read is retried after {@link RENDERER_RETRY_MS}). */
  private async instanceFlags(): Promise<{ ok: boolean; value: string | undefined }> {
    const cur = this.flagsProbe;
    if (cur && (cur.ok !== false || Date.now() - cur.at < RENDERER_RETRY_MS)) return cur.p;
    const probe = {
      at: Date.now(),
      ok: undefined as boolean | undefined,
      p: this.fetchImpl(`${this.baseUrl}/js/config.js`)
        .then(async (r) =>
          r.ok
            ? { ok: true, value: parsePenpotFlags(await r.text()) }
            : { ok: false, value: undefined },
        )
        .catch(() => ({ ok: false, value: undefined })),
    };
    this.flagsProbe = probe;
    const res = await probe.p;
    probe.ok = res.ok;
    return res;
  }

  /**
   * Whether the backend keeps the valid prefix of a multi-commit save and
   * reports the rest as `rejected` (Penpot ≥ 2.20, together with
   * `commit-id`). Probed once without writing anything: an `update-file` on
   * a random file id with a malformed `commit-id`. Backends that know the
   * key fail its schema (`params-validation`); older ones ignore it and
   * answer `object-not-found`.
   */
  async supportsPartialSaves(): Promise<boolean> {
    this.partialSavesProbe ??= this.rpc('update-file', {
      id: randomUUID(),
      sessionId: randomUUID(),
      revn: 0,
      vern: 0,
      changesWithMetadata: [{ changes: [], commitId: 'penpot-tools-probe' }],
    }).then(
      () => true,
      (e: unknown) => {
        if (!(e instanceof PenpotApiError)) return true;
        if (e.code === 'params-validation') return true;
        if (e.status === 404) {
          this.warn(
            'Penpot backend has no partial saves (< 2.20): multi-commit writes are sent one commit per request when one fails.',
            { kind: 'no-partial-saves' },
          );
          return false;
        }
        return true;
      },
    );
    return this.partialSavesProbe;
  }

  /**
   * Save with the instance's command: the one it did not refuse before, else
   * the one the file's migrations tell. A refusal of the command saved
   * nothing, so the same changes go once more with the other one.
   */
  private async sendUpdate(...args: SendArgs): Promise<RawUpdate> {
    const [, { fileId }] = args;
    const info = this.info(fileId);
    const converted = info.migrations?.includes(OVERRIDES_MIGRATION);
    const send = async (command: SaveCommand) => {
      if (command === 'update-file') return this.sendV1(...args);
      if (converted === false) {
        info.etag = undefined;
        throw new PenpotUpgradedError(fileId);
      }
      return this.sendV2(...args);
    };
    const command = this.saveCommand ?? (converted ? 'update-file-v2' : 'update-file');
    try {
      return await send(command);
    } catch (e) {
      const next = commandAfter(command, e);
      if (!next) throw isContractRefusal(command, e) ? new PenpotTooNewError(this.baseUrl, e) : e;
      this.saveCommand = next;
      return await send(next).catch((again: unknown) => {
        throw isContractRefusal(next, again) ? new PenpotTooNewError(this.baseUrl, again) : again;
      });
    }
  }

  private async sendV2(...[wire, head, body, shapeType]: SendArgs): Promise<RawUpdate> {
    const commits: Commit[] = 'commits' in body ? body.commits : [{ changes: body.changes }];
    const params = {
      id: head.fileId,
      sessionId: head.sessionId,
      revn: head.revn,
      vern: head.vern,
      features: head.features,
      commits: commits.map((c) => ({
        commitId: c.commitId ?? randomUUID(),
        baseRevn: head.revn,
        changes: c.changes,
      })),
    };
    const res =
      wire === 'transit'
        ? await this.rpc<SaveV2Result>('update-file-v2', undefined, {
            transit: true,
            rawBody: encodeUpdateFileV2Body(params, { shapeType }),
            accept: 'json',
          })
        : await this.rpc<SaveV2Result>('update-file-v2', {
            ...params,
            commits: params.commits.map((c) => ({
              ...c,
              undoGroup: null,
              tags: [],
              changes: c.changes.map(toJsonWire),
            })),
          });
    const { rejected, repair } = res;
    if (rejected && !('commits' in body)) {
      throw new PenpotApiError('update-file-v2', 400, {
        ...rejected.error,
        code: rejected.error.code ?? undefined,
        hint: rejected.error.hint ?? undefined,
        ...(rejected.preexistingDamage ? { preexistingDamage: true } : {}),
      });
    }
    if (!rejected && !res.written?.length)
      throw new Error('Penpot update-file-v2 did not say it saved anything: read the file again');
    return {
      revn: res.revn,
      unlisted: true,
      ...(res.mediaRelinked ? { relinked: true } : {}),
      lagged: repair
        ? [
            {
              id: repair.id,
              revn: repair.revn,
              fileId: head.fileId,
              sessionId: REPAIR_SESSION_ID,
              changes: repair.changes,
            },
          ]
        : [],
      ...(rejected ? { rejected: { ...rejected, failedCommitId: rejected.commitIds[0]! } } : {}),
    };
  }

  private sendV1(...[wire, head, body, shapeType]: SendArgs): Promise<RawUpdate> {
    const commits = 'commits' in body ? body.commits : undefined;
    if (wire === 'transit') {
      const text = encodeUpdateFileBody(
        {
          id: head.fileId,
          sessionId: head.sessionId,
          revn: head.revn,
          vern: head.vern,
          features: head.features,
          ...(commits
            ? { changesWithMetadata: commits }
            : { changes: (body as { changes: Change[] }).changes }),
        },
        { shapeType },
      );
      return this.rpc<RawUpdate>('update-file', undefined, {
        transit: true,
        rawBody: text,
        accept: 'json',
      });
    }
    const json: Record<string, unknown> = {
      id: head.fileId,
      revn: head.revn,
      vern: head.vern,
      sessionId: head.sessionId,
      features: head.features,
    };
    if (commits) {
      json['changesWithMetadata'] = commits.map((c) => ({
        changes: c.changes.map(toJsonWire),
        commitId: c.commitId,
        ...(c.hintOrigin ? { hintOrigin: c.hintOrigin } : {}),
      }));
    } else json['changes'] = (body as { changes: Change[] }).changes.map(toJsonWire);
    return this.rpc<RawUpdate>('update-file', json);
  }

  /**
   * Partial save on a backend without it: one request per commit, in order,
   * until one fails; that one and the rest are `rejected`, shaped like
   * Penpot's own answer. `atomicError` is the failure of the all-in-one try
   * (used when a single commit was sent).
   */
  private async saveCommitsOneByOne(
    revn: number,
    commits: Array<Commit & { commitId: Uuid }>,
    atomicError: PenpotApiError,
    send: (revn: number, body: { commits: Commit[] }) => Promise<RawUpdate>,
  ): Promise<RawUpdate> {
    const reject = (i: number, e: PenpotApiError): RejectedCommits => ({
      commitIds: commits.slice(i).map((c) => c.commitId),
      failedCommitId: commits[i]!.commitId,
      error: errorOf(e),
    });
    if (commits.length === 1) return { revn, lagged: [], rejected: reject(0, atomicError) };
    const lagged = new Map<string, LaggedEntry>();
    let previousRevn: number | undefined;
    let current = revn;
    for (let i = 0; i < commits.length; i++) {
      let r: RawUpdate;
      try {
        r = await send(current, { commits: [commits[i]!] });
      } catch (e) {
        if (!isCommitFailure(e)) throw e;
        return {
          revn: previousRevn ?? revn,
          lagged: [...lagged.values()].sort((a, b) => a.revn - b.revn),
          rejected: reject(i, e),
        };
      }
      previousRevn ??= r.revn;
      for (const l of r.lagged ?? []) lagged.set(l.id, l);
      current = Math.max(r.revn + 1, ...(r.lagged ?? []).map((l) => l.revn));
    }
    // Every commit applied alone: the atomic failure came from their combination.
    return {
      revn: previousRevn ?? revn,
      lagged: [...lagged.values()].sort((a, b) => a.revn - b.revn),
    };
  }

  /** One page (pointers resolved). With `objectId`, only that shape and its children. */
  async getPage(fileId: Uuid, pageId: Uuid, opts: { objectId?: Uuid } = {}): Promise<Page> {
    const body: Record<string, unknown> = { fileId, pageId };
    if (opts.objectId) body['objectId'] = opts.objectId;
    return this.negotiate(fileId, [], (features) =>
      this.rpc<Page>('get-page', { ...body, features }),
    );
  }

  /**
   * DTCG export of the file's tokens, or null when it has none. Penpot ≥ 2.20
   * answers it (`get-file-tokens`); older backends lack that command, so the
   * export is built here from the file's token library and `tokensStatus`
   * (same document shape; theme `id` is the external id when there is one).
   * `file` saves the extra read on those backends.
   */
  async getFileTokensDtcg(
    fileId: Uuid,
    file?: ReplicaFile,
  ): Promise<Record<string, unknown> | null> {
    if (this.fileTokensRpc) {
      try {
        return await this.rpc<Record<string, unknown> | null>('get-file-tokens', { fileId });
      } catch (e) {
        // Unknown command: 404 with no code (a missing file is `object-not-found`).
        if (!(e instanceof PenpotApiError) || e.status !== 404 || e.code) throw e;
        this.fileTokensRpc = false;
      }
    }
    return dtcgFromFile(file ?? (await this.getFile(fileId)));
  }

  /** Files of a project with their `revn`/`vern` (one SQL query server side). */
  async getProjectFiles(projectId: Uuid): Promise<ProjectFile[]> {
    const files = await this.rpc<ProjectFile[]>('get-project-files', { projectId });
    for (const f of files) {
      const info = this.info(f.id);
      info.projectId = f.projectId ?? projectId;
      if (f.teamId) info.teamId = f.teamId;
      info.revn = f.revn;
      info.vern = f.vern;
    }
    return files;
  }

  /**
   * Create an empty file. No features are declared: the file gets the
   * team's, and nothing is enabled on the team as a side effect.
   */
  async createFile(projectId: Uuid, name: string): Promise<CreatedFile> {
    const f = await this.rpc<Record<string, unknown>>('create-file', { name, projectId });
    const out: CreatedFile = {
      id: String(f['id']) as Uuid,
      name: String(f['name']),
      revn: Number(f['revn'] ?? 0),
      vern: Number(f['vern'] ?? 0),
      projectId: (f['projectId'] as Uuid | undefined) ?? projectId,
      fileFeatures: Array.isArray(f['features']) ? (f['features'] as string[]) : [],
    };
    if (typeof f['teamId'] === 'string') out.teamId = f['teamId'] as Uuid;
    const info = this.info(out.id);
    info.projectId = out.projectId;
    info.teamId = out.teamId;
    info.revn = out.revn;
    info.vern = out.vern;
    info.fileFeatures = out.fileFeatures;
    return out;
  }

  async renameFile(fileId: Uuid, name: string): Promise<{ id: Uuid; name: string }> {
    return this.rpc('rename-file', { id: fileId, name });
  }

  /** Soft delete (Penpot keeps it in the trash for the team's retention period). */
  async deleteFile(fileId: Uuid): Promise<void> {
    await this.rpc('delete-file', { id: fileId });
    this.files.delete(fileId);
  }

  /** Libraries linked to the file. */
  async getFileLibraries(fileId: Uuid): Promise<Array<Record<string, unknown>>> {
    return this.rpc('get-file-libraries', { fileId });
  }

  /** Custom fonts uploaded to the team. */
  async getFontVariants(teamId: Uuid): Promise<FontVariant[]> {
    return this.rpc('get-font-variants', { teamId });
  }

  /**
   * Add a font variant to a team (Penpot's dashboard upload, 2.18+): each
   * file goes up through a chunked upload session (`create-upload-session`,
   * `upload-chunk`), then `create-font-variant` names them by type. Variants
   * of one family share `fontId` (Penpot refuses a `fontId` of another
   * team); Penpot generates the formats not sent.
   */
  async uploadFontVariant(args: {
    teamId: Uuid;
    fontId: Uuid;
    fontFamily: string;
    fontWeight: number;
    fontStyle: 'normal' | 'italic';
    /** Font type (`font/ttf`, `font/otf`, `font/woff`, `font/woff2`) → its bytes. */
    files: Readonly<Record<string, Uint8Array>>;
  }): Promise<FontVariant> {
    const uploads: Record<string, string> = {};
    for (const [mtype, bytes] of Object.entries(args.files)) {
      const total = Math.max(1, Math.ceil(bytes.length / FONT_CHUNK_BYTES));
      const { sessionId } = await this.rpc<{ sessionId: string }>('create-upload-session', {
        totalChunks: total,
      });
      for (let i = 0; i < total; i++) {
        const chunk = bytes.subarray(i * FONT_CHUNK_BYTES, (i + 1) * FONT_CHUNK_BYTES);
        const form = new FormData();
        form.set('session-id', sessionId);
        form.set('index', String(i));
        form.set(
          'content',
          new Blob([chunk as Uint8Array<ArrayBuffer>], { type: mtype }),
          `chunk-${i}`,
        );
        await this.request('upload-chunk', undefined, { form });
      }
      uploads[mtype] = sessionId;
    }
    // a Map: transit writes its keys as strings (`font/ttf` would be a keyword as an object key)
    return this.rpc<FontVariant>(
      'create-font-variant',
      {
        teamId: args.teamId,
        fontId: args.fontId,
        fontFamily: args.fontFamily,
        fontWeight: args.fontWeight,
        fontStyle: args.fontStyle,
        uploads: new Map(Object.entries(uploads)),
      },
      { transit: true },
    );
  }

  /**
   * Upload an image as file media. The type comes from the bytes, not the
   * name; a declared `mime` that disagrees is an error.
   */
  async uploadMedia(
    fileId: Uuid,
    bytes: Uint8Array,
    name: string,
    mime?: string,
  ): Promise<UploadedMedia> {
    const detected = sniffImageType(bytes);
    if (!detected) {
      throw new Error(
        `uploadMedia: ${name} is not a PNG, JPEG, GIF, WebP or SVG image (checked its bytes)`,
      );
    }
    const declared = mime?.toLowerCase().split(';')[0]?.trim();
    if (declared && normalizeMime(declared) !== detected) {
      throw new Error(
        `uploadMedia: ${name} was declared ${declared} but its bytes are ${detected}`,
      );
    }
    const form = new FormData();
    form.set('file-id', fileId);
    form.set('name', name);
    form.set('is-local', 'true');
    form.set('content', new Blob([bytes as Uint8Array<ArrayBuffer>], { type: detected }), name);
    return (await this.request<UploadedMedia>('upload-file-media-object', undefined, { form }))
      .data;
  }
}

/**
 * JSON fallback: Penpot kebab-cases JSON map *keys* but `mod-obj`'s `attr`
 * is a value, so `appliedTokens` would create a bogus `:appliedTokens`.
 */
function toJsonWire(c: Change): Change {
  if (c.type !== 'mod-obj') return c;
  return {
    ...c,
    operations: c.operations.map((op) =>
      op.type === 'set' ? { ...op, attr: toKebab(op.attr) } : op,
    ),
  };
}

/**
 * Keep the per-file shape types the validator and the wire read in step with
 * saved changes: shapes added (`add-obj`, `add-page`), retyped (`mod-obj` set
 * `type`: group ↔ bool, flatten to path, and their undo) or deleted. A later
 * write in the same session validates against the types Penpot now stores.
 */
function trackShapeTypes(
  types: Map<string, ShapeType>,
  changes: readonly Change[],
  pages?: Map<string, Set<string>>,
): void {
  const onPage = (pageId: unknown, id: string) => {
    if (!pages || typeof pageId !== 'string') return;
    const set = pages.get(pageId) ?? new Set<string>();
    set.add(id);
    pages.set(pageId, set);
  };
  for (const c of changes as unknown as Array<Record<string, unknown>>) {
    switch (c['type']) {
      case 'add-obj': {
        const obj = c['obj'] as { type?: unknown } | undefined;
        if (typeof obj?.type === 'string') {
          types.set(c['id'] as string, obj.type as ShapeType);
          onPage(c['pageId'], c['id'] as string);
        }
        break;
      }
      case 'add-page': {
        const page = c['page'] as
          | { id?: unknown; objects?: Record<string, { type?: unknown }> }
          | undefined;
        const pageId = page?.id ?? c['id'];
        for (const [id, o] of Object.entries(page?.objects ?? {}))
          if (typeof o?.type === 'string') {
            types.set(id, o.type as ShapeType);
            onPage(pageId, id);
          }
        break;
      }
      case 'del-page':
        for (const id of pages?.get(c['id'] as string) ?? []) types.delete(id);
        pages?.delete(c['id'] as string);
        break;
      case 'mod-obj':
        for (const op of (c['operations'] as Array<Record<string, unknown>> | undefined) ?? []) {
          if (op['type'] !== 'set' || typeof op['attr'] !== 'string') continue;
          if (toCamel(op['attr']) === 'type' && typeof op['val'] === 'string')
            types.set(c['id'] as string, op['val'].replace(/^:/, '') as ShapeType);
        }
        break;
      case 'del-obj':
        types.delete(c['id'] as string);
        break;
    }
  }
}

/** Shape id → type for every page and component of a file. */
function collectShapeTypes(
  data: FileData,
  pages?: Map<string, Set<string>>,
): Map<string, ShapeType> {
  const out = new Map<string, ShapeType>();
  const add = (objects: Record<string, { type?: unknown }> | undefined, ids?: Set<string>) => {
    for (const [id, o] of Object.entries(objects ?? {})) {
      if (typeof o?.type === 'string') {
        out.set(id, o.type as ShapeType);
        ids?.add(id);
      }
    }
  };
  for (const [pageId, page] of Object.entries(data.pagesIndex ?? {})) {
    const ids = new Set<string>();
    add(page.objects as never, ids);
    pages?.set(pageId, ids);
  }
  for (const comp of Object.values(
    (data as { components?: Record<string, { objects?: unknown }> }).components ?? {},
  )) {
    add(comp.objects as never);
  }
  return out;
}

type RawUpdate = {
  revn: number;
  lagged?: LaggedEntry[];
  rejected?: RejectedCommits;
  /** `lagged` does not have what others saved (`update-file-v2`). */
  unlisted?: true;
  relinked?: boolean;
};

type SendArgs = [
  wire: 'transit' | 'json',
  head: { fileId: Uuid; sessionId: string; revn: number; vern: number; features: string[] },
  body: { changes: Change[] } | { commits: Commit[] },
  shapeType: (id: string) => ShapeType | undefined,
];

/** Codes Penpot raises before applying any change: never a commit's fault. */
const NOT_A_COMMIT_FAILURE = new Set([
  'revn-conflict',
  'vern-conflict',
  'feature-not-supported',
  'params-validation',
  'file-feature-mismatch',
]);

/** A failure caused by the changes themselves (what Penpot ≥ 2.20 turns into `rejected`). */
function isCommitFailure(e: unknown): e is PenpotApiError {
  if (!(e instanceof PenpotApiError)) return false;
  if (e.code && NOT_A_COMMIT_FAILURE.has(e.code)) return false;
  if (e.type === 'authentication' || e.type === 'authorization' || e.type === 'not-found')
    return false;
  // 500 only with a Penpot error body (not a proxy page or a restart).
  return e.status === 400 || (e.status === 500 && e.type !== undefined);
}

function errorOf(e: PenpotApiError): RejectedCommits['error'] {
  const body = typeof e.body === 'object' && e.body !== null ? e.body : {};
  const out: RejectedCommits['error'] = { type: e.type ?? 'unknown', code: e.code ?? null };
  out.hint = e.hint ?? null;
  if (Array.isArray(body['details'])) out.details = body['details'] as unknown[];
  return out;
}

function normalizeMime(m: string): ImageType | string {
  if (m === 'image/jpg') return 'image/jpeg';
  if (m === 'image/svg') return 'image/svg+xml';
  return m;
}

function decodeErrorBody(text: string, transit: boolean): PenpotErrorBody | string | undefined {
  if (!text) return undefined;
  try {
    const v = transit ? parseTransit(text, JSON_COMPAT) : JSON.parse(text);
    return v !== null && typeof v === 'object' ? (v as PenpotErrorBody) : text;
  } catch {
    return text;
  }
}
