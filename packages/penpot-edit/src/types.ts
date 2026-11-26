/**
 * Contracts shared by every part of the write engine. Keep this file small
 * and stable: the planner, the local applier, the client, the MCP tools and
 * the CLI all meet here.
 */
import type { Change } from '@penpot-tools/penpot-model';
import type { FileData, Page, Shape, Uuid } from '@penpot-tools/converter/types';

/** Decoded Penpot file held in memory. Mutated only through `applyChanges`. */
export interface ReplicaFile {
  id: Uuid;
  name: string;
  revn: number;
  vern: number;
  /** Feature flags the file was read with; sent back on every write. */
  features: string[];
  projectId?: Uuid;
  teamId?: Uuid;
  data: FileData;
  /**
   * Token library decoded from Transit (keeps set/theme/token ids, which the
   * JSON API drops). Null when the file has no tokens.
   */
  tokens: TokensLibModel | null;
}

export interface TokenModel {
  id: Uuid;
  name: string;
  type: string;
  value: unknown;
  description?: string;
}

export interface TokenSetModel {
  id: Uuid;
  /** Full path name, e.g. `Brand/Light`. */
  name: string;
  description?: string;
  tokens: TokenModel[];
}

export interface TokenThemeModel {
  id: Uuid;
  name: string;
  group: string;
  description?: string;
  isSource?: boolean;
  externalId?: string;
  /** Names of enabled sets. */
  sets: string[];
}

export interface TokensLibModel {
  sets: TokenSetModel[];
  themes: TokenThemeModel[];
  /** `group/name` paths of the active themes. */
  activeThemes: string[];
}

/**
 * Snapshot of the attributes of one shape we are about to touch. Before
 * sending, the engine re-reads the shape and compares the hash; a mismatch
 * aborts that shape's part of the plan (section 6 of the plan).
 */
export interface Precondition {
  pageId: Uuid;
  shapeId: Uuid;
  /** Attribute names covered by the hash. Empty = "the shape must still exist / not exist". */
  attrs: string[];
  /** Stable hash of those attrs at read time, or `null` meaning "must not exist". */
  hash: string | null;
}

export interface DiffEntry {
  kind: 'created' | 'modified' | 'deleted' | 'moved';
  id: Uuid;
  name: string;
  /** Layer path from the page root, e.g. `Landing / Hero / CTA`. */
  path: string;
  /** For `modified`: attribute names that changed. */
  attrs?: string[];
}

/** Output of every planner. Pure data: nothing has been sent yet. */
export interface WritePlan {
  changes: Change[];
  /** Changes that undo `changes` when applied in order. */
  inverse: Change[];
  preconditions: Precondition[];
  diff: DiffEntry[];
  /** Everything we could not express in Penpot. Rule 3: never drop data silently. */
  warnings: string[];
  /** Ids the caller may want to report or screenshot (e.g. a created board). */
  rootIds: Uuid[];
}

export interface WriteResult {
  writeId: string;
  fileId: Uuid;
  revn: number;
  plan: WritePlan;
  dryRun: boolean;
  /** Preconditions that failed; their shapes were not written. */
  failedPreconditions: Array<Precondition & { reason: string }>;
  /** Changes the backend refused (Penpot answers with `rejected`). */
  rejected?: unknown;
}

export interface UpdateFileResponse {
  /** Revision after the save. */
  revn: number;
  /** Changes other sessions saved between our `revn` and theirs (Penpot `lagged`). */
  lagged: Array<{ revn: number; changes: Change[]; sessionId?: string }>;
  /** Changes the backend refused, if any (Penpot `rejected`). */
  rejected?: unknown;
}

/**
 * The slice of the Penpot HTTP client the engine needs. Implemented by
 * `client/` (real HTTP) and by test fakes.
 */
export interface PenpotWriteClient {
  /** Full file, JSON data + Transit-decoded tokens. */
  getFile(fileId: Uuid): Promise<ReplicaFile>;
  /** Cheapest available read of the current `revn`/`vern`. */
  getRevision(fileId: Uuid): Promise<{ revn: number; vern: number }>;
  updateFile(args: {
    fileId: Uuid;
    revn: number;
    vern: number;
    features: string[];
    changes: Change[];
    sessionId?: string;
  }): Promise<UpdateFileResponse>;
}

export type { Change, FileData, Page, Shape, Uuid };
