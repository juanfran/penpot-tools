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
  /** Shared as a library (other files may use its components). */
  isShared?: boolean;
  /** Data migrations Penpot applied to it: they name the format of its data (`isPenpot221File`). */
  migrations?: string[];
  data: FileData;
  /**
   * Token library decoded from Transit (keeps set/theme/token ids, which the
   * JSON API drops). Null when the file has no tokens. This is the file's
   * OWN library: when `data.tokensSource` names a linked library, the file
   * uses that library's tokens instead (`effectiveTokensLib`).
   */
  tokens: TokensLibModel | null;
  /**
   * Token libraries of other files this replica knows, by file id: the one
   * `data.tokensSource` names (kept current by `ReplicaStore.get`) and any a
   * caller added before planning a source switch (`rememberTokenSource`).
   * Derived from other files: never sent, diffed or journaled.
   */
  tokenSources?: Record<string, TokenSourceLib>;
}

/** The token library of a file another file uses as its tokens source. */
export interface TokenSourceLib {
  fileId: Uuid;
  name?: string;
  /** Its revision when it was read. */
  revn?: number;
  /** Its own token library; null when it has none (or could not be read: `error`). */
  tokens: TokensLibModel | null;
  /** Its own active themes / sets (`data.tokensStatus`), when it has them. */
  status?: TokensStatusModel;
  /** The library's own external tokens source, when it takes its tokens from yet another file. */
  tokensSource?: Uuid;
  /** Why it could not be read: its tokens are unknown. */
  error?: string;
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
 * Which themes / sets are active, by id. Penpot keeps this outside the
 * library, in `file.data.tokensStatus` (the JSON API returns it with ids),
 * and `set-tokens-status` writes it. Read it with `getTokensStatus(file)`.
 */
export interface TokensStatusModel {
  activeThemeIds: Uuid[];
  activeSetIds: Uuid[];
}

/**
 * Snapshot of the attributes of one shape we are about to touch. Before
 * sending, the engine re-reads the shape and compares the hash; a mismatch
 * aborts that shape's part of the plan (section 6 of the plan).
 */
export interface Precondition {
  pageId: Uuid;
  shapeId: Uuid;
  /**
   * Attribute names covered by the hash, or attribute paths (`pluginDataAttr`:
   * one plugin data key). Empty = "the shape must still exist / not exist".
   */
  attrs: string[];
  /** Stable hash of those attrs at read time, or `null` meaning "must not exist". */
  hash: string | null;
  /**
   * What `shapeId` names. Default `shape` (then `pageId` is its page). For
   * the other kinds `shapeId` is the entity id and `pageId` is the page id
   * (`page`), the token set id (`token`) or empty. `file`: the file's own
   * attributes (its plugin data), `shapeId` the file id.
   */
  kind?: PreconditionKind;
  /** The hashed values in short form, so a failure can say old vs new. */
  snapshot?: Record<string, unknown>;
}

export type PreconditionKind =
  | 'shape'
  | 'page'
  /** A ruler guide of a page (`container` = the page): guides are written one by one. */
  | 'guide'
  | 'color'
  | 'typography'
  | 'component'
  | 'token'
  | 'token-set'
  | 'token-theme'
  | 'file';

export interface DiffEntry {
  kind: 'created' | 'modified' | 'deleted' | 'moved';
  id: Uuid;
  name: string;
  /** Layer path from the page root, e.g. `Landing / Hero / CTA`. */
  path: string;
  /** For `modified`: attribute names that changed. */
  attrs?: string[];
  /** Page of the layer (shape ids are per page: a duplicated page keeps them). */
  pageId?: Uuid;
  /** Its parent's id (where it is, or was for a deleted layer): folds subtrees by id. */
  parentId?: Uuid;
}

/**
 * A label a planner attaches to a layer's diff entry (e.g. what a variant
 * switch kept: `kept overrides: "Label" (text)`). Planners' diffs are
 * recomputed by `executeWrite`; notes survive that.
 */
export interface DiffNote {
  id: Uuid;
  pageId?: Uuid;
  note: string;
}

/**
 * Something a plan does on purpose that the data-loss checks (`simulate`
 * hazards) would otherwise refuse as accidental.
 *
 * - `drop-component-fields`: a `mod-component` of `componentId` that does
 *   not carry these fields removes them on purpose (Penpot's mod-component
 *   drops what it does not carry), e.g. a variant restored as a plain
 *   component once its variant set is gone.
 */
export type PlanIntent = {
  kind: 'drop-component-fields';
  componentId: Uuid;
  fields: Array<'annotation' | 'variantId' | 'variantProperties'>;
};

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
  /**
   * All-or-nothing: when any precondition fails, refuse the whole plan
   * instead of dropping the failing shapes' changes.
   */
  atomic?: boolean;
  /**
   * Set when the engine synced component copies with mains this plan
   * changes (what the editor does after editing a main): how many copy
   * heads, and which components.
   */
  componentSync?: { copies: number; components: string[] };
  /**
   * Copy heads the plan itself syncs from their mains (a library sync:
   * `planLibrarySync`). `executeWrite` reports each one as one diff entry
   * (`synced from "<component>"` + attrs) instead of one per layer, and
   * counts them in `componentSync`.
   */
  copySync?: {
    copies: Array<{ pageId: Uuid; copyId: Uuid; componentId: Uuid; attrs: string[] }>;
    components: Array<{ id: Uuid; name: string }>;
  };
  /**
   * Set when the engine re-laid out flex / grid boards after the plan (what
   * the editor does after an edit): how many boards and layers it moved.
   */
  /** `renderer`: set when the layout followed the editor's CLJS (SVG renderer) layout. */
  layout?: { boards: number; layers: number; renderer?: 'svg' };
  /** Data removals the plan intends (see {@link PlanIntent}); honoured by the hazard check. */
  intents?: PlanIntent[];
  /** Labels for diff entries (see {@link DiffNote}); appended to their `attrs`. */
  diffNotes?: DiffNote[];
  /**
   * Subtrees whose texts `executeWrite` measures again (fixed ones too,
   * position-data replaced) and whose boards it re-lays out, with the
   * layout pass's text measurer (the `remeasure` edit op).
   */
  remeasure?: Array<{ pageId: Uuid; ids: Uuid[] }>;
  /** Boards the plan gives their first layout: `executeWrite` warns of the children it moves. */
  layoutStarts?: { pageId: Uuid; ids: Uuid[] };
}

export interface WriteResult {
  writeId: string;
  fileId: Uuid;
  revn: number;
  plan: WritePlan;
  dryRun: boolean;
  /**
   * Preconditions that failed; their shapes were not written. `since`: the
   * change was made after the caller's read (`basedOn`), not only after
   * planning.
   */
  failedPreconditions: Array<Precondition & { reason: string; since?: number }>;
  /** Changes the backend refused (Penpot answers with `rejected`). */
  rejected?: unknown;
  /**
   * `written`: sent and accepted. `dry-run`: applied to a copy only.
   * `noop`: nothing left to send. `refused`: not sent (preconditions or
   * validation, see `warnings`). `rejected`: the backend refused it.
   */
  status?: 'written' | 'dry-run' | 'noop' | 'refused' | 'rejected';
  /** Everything worth telling the caller beyond `plan.warnings`. */
  warnings?: string[];
  /**
   * With `basedOn`: the revision checked from, and the revisions other
   * sessions saved since (`others`, first–last; absent when none), or why
   * it could not be checked (`unknown`, the write was refused).
   */
  since?: {
    revn: number;
    others?: [number, number];
    unknown?: string;
    /** With `unknown`: the entities whose read could not be checked. */
    unchecked?: Array<{ kind: PreconditionKind; pageId: Uuid; id: Uuid; what: string }>;
  };
  /** dryRun only: the replica with the plan applied, for previews. */
  preview?: ReplicaFile;
}

export interface UpdateFileResponse {
  /** Revision after the save. */
  revn: number;
  /** Changes other sessions saved between our `revn` and theirs (Penpot `lagged`). */
  lagged: Array<{ revn: number; changes: Change[]; sessionId?: string }>;
  /**
   * Revisions (first, last) other sessions saved between our `revn` and
   * theirs that `lagged` cannot list: Penpot ≥ 2.21 does not send them.
   */
  unlisted?: [number, number];
  /** The backend gave images new media ids while saving: our copy has the old ones. */
  relinked?: boolean;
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
  /**
   * Which renderer (and so which layout) the editor runs for this user in
   * the team (`client/editor-renderer.ts`). Optional: without it writes lay
   * out with the WASM rules.
   */
  editorRenderer?(teamId?: Uuid): Promise<{ renderer: 'wasm' | 'svg'; reason: string }>;
}

export type { Change, FileData, Page, Shape, Uuid };
