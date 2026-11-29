/**
 * Penpot `update-file` change types, as sent over the JSON API (camelCase
 * keys, kebab-case `type`). The spec is Penpot's own
 * `common/src/app/common/files/changes.cljc` (`schema:change`); this file is
 * our independent TypeScript description of the subset we emit. Nothing here
 * is generated from or copied out of Penpot.
 *
 * Every change we send passes through `validateChanges` (schemas.ts) first.
 */
import type {
  Component,
  LibraryColor,
  Page,
  Shape,
  Typography,
  Uuid,
} from '@penpot-tools/converter/types';

// ---------------------------------------------------------------------------
// mod-obj operations
// ---------------------------------------------------------------------------

/** Set one attribute. `attr` is the camelCase shape key (`fills`, `layoutItemHSizing`). */
export interface SetOperation {
  type: 'set';
  attr: string;
  val: unknown;
  /**
   * When true Penpot does NOT mark the attribute group as `touched` on a
   * component copy. Leave it unset for user-visible overrides on copies,
   * otherwise the next library sync silently reverts them.
   */
  ignoreTouched?: boolean;
  /** When true Penpot skips geometry-touched bookkeeping for this attr. */
  ignoreGeometry?: boolean;
}

/**
 * Set several attributes at once. Penpot decodes `value` with its shape
 * schema (so plain JSON values are fine even over the JSON API), then runs a
 * `set` for every key whose value differs from the current one, with the
 * same `ignoreTouched` / `ignoreGeometry`: touched bookkeeping is identical
 * to one `set` per changed key.
 */
export interface AssignOperation {
  type: 'assign';
  /** camelCase attr → value; `null` removes the attribute. */
  value: Record<string, unknown>;
  ignoreTouched?: boolean;
  ignoreGeometry?: boolean;
}

export interface SetTouchedOperation {
  type: 'set-touched';
  /** Touched groups, e.g. `['fill-group', 'text-content-text']`, or null. */
  touched: string[] | null;
}

export interface SetRemoteSyncedOperation {
  type: 'set-remote-synced';
  remoteSynced?: boolean | null;
}

export type ObjOperation =
  | SetOperation
  | AssignOperation
  | SetTouchedOperation
  | SetRemoteSyncedOperation;

// ---------------------------------------------------------------------------
// Shape changes
// ---------------------------------------------------------------------------

/** Changes that target shapes carry either `pageId` or `componentId` (deleted components). */
interface ContainerRef {
  pageId?: Uuid;
  componentId?: Uuid;
}

export interface AddObjChange extends ContainerRef {
  type: 'add-obj';
  id: Uuid;
  obj: Shape;
  frameId: Uuid;
  parentId?: Uuid | null;
  /** Index in the parent's `shapes` array. Higher = painted later = on top. Omit to append on top. */
  index?: number | null;
  ignoreTouched?: boolean;
}

export interface ModObjChange extends ContainerRef {
  type: 'mod-obj';
  id: Uuid;
  operations: ObjOperation[];
}

export interface DelObjChange extends ContainerRef {
  type: 'del-obj';
  id: Uuid;
  ignoreTouched?: boolean;
}

export interface MovObjectsChange extends ContainerRef {
  type: 'mov-objects';
  parentId: Uuid;
  shapes: Uuid[];
  index?: number | null;
  afterShape?: Uuid | null;
  ignoreTouched?: boolean;
  allowAlteringCopies?: boolean;
}

export interface ReorderChildrenChange extends ContainerRef {
  type: 'reorder-children';
  parentId: Uuid;
  shapes: Uuid[];
  ignoreTouched?: boolean;
  allowAlteringCopies?: boolean;
}

export interface RegObjectsChange extends ContainerRef {
  type: 'reg-objects';
  shapes: Uuid[];
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

export interface AddPageChange {
  type: 'add-page';
  id?: Uuid;
  name?: string;
  page?: Page;
}

export interface ModPageChange {
  type: 'mod-page';
  id: Uuid;
  name?: string;
  /** Hex color; `null` removes the page background. */
  background?: string | null;
  backgroundToken?: string | null;
  pixelGridColor?: string | null;
  pixelGridOpacity?: number | null;
}

export interface DelPageChange {
  type: 'del-page';
  id: Uuid;
}

export interface MovPageChange {
  type: 'mov-page';
  id: Uuid;
  index: number;
}

// ---------------------------------------------------------------------------
// Library: colors, typographies, media, components
// ---------------------------------------------------------------------------

export interface AddColorChange {
  type: 'add-color';
  color: LibraryColor;
}
export interface ModColorChange {
  type: 'mod-color';
  color: LibraryColor;
}
export interface DelColorChange {
  type: 'del-color';
  id: Uuid;
}

export interface AddTypographyChange {
  type: 'add-typography';
  typography: Typography;
}
export interface ModTypographyChange {
  type: 'mod-typography';
  typography: Typography;
}
export interface DelTypographyChange {
  type: 'del-typography';
  id: Uuid;
}

export interface VariantProperty {
  name: string;
  value: string;
}

export interface AddComponentChange {
  type: 'add-component';
  id: Uuid;
  name: string;
  path: string;
  mainInstanceId: Uuid;
  mainInstancePage: Uuid;
  annotation?: string | null;
  variantId?: Uuid;
  variantProperties?: VariantProperty[];
}

/**
 * Penpot drops `annotation`, `variantId` and `variantProperties` that the
 * change does not carry: always send the values to keep. `objects`: absent
 * keeps a deleted component's stored shapes, null drops them, a map
 * replaces them.
 */
export interface ModComponentChange {
  type: 'mod-component';
  id: Uuid;
  name?: string;
  path?: string;
  mainInstanceId?: Uuid;
  mainInstancePage?: Uuid;
  annotation?: string | null;
  variantId?: Uuid | null;
  variantProperties?: VariantProperty[] | null;
  objects?: Record<Uuid, Record<string, unknown>> | null;
  modifiedAt?: string;
}

export interface DelComponentChange {
  type: 'del-component';
  id: Uuid;
  /**
   * Penpot's key is `:skip-undelete?`. The Transit encoder writes it as
   * such; over the JSON API `skipUndelete` would become `:skip-undelete`
   * (no `?`), which Penpot ignores, so `validateChanges({wire:'json'})`
   * rejects it.
   */
  skipUndelete?: boolean;
  delta?: { x: number; y: number };
}

export interface RestoreComponentChange {
  type: 'restore-component';
  id: Uuid;
  pageId: Uuid;
}

// ---------------------------------------------------------------------------
// Tokens (granular — never `set-tokens-lib`, which replaces the whole library)
// ---------------------------------------------------------------------------

/**
 * Standalone token types Penpot accepts (`token-types` in
 * `common/src/app/common/types/token.cljc`). `line-height` is NOT one of
 * them: it only exists inside a composite typography value.
 */
export type TokenType =
  | 'boolean'
  | 'border-radius'
  | 'color'
  | 'dimensions'
  | 'font-family'
  | 'font-size'
  | 'font-weight'
  | 'letter-spacing'
  | 'number'
  | 'opacity'
  | 'other'
  | 'rotation'
  | 'shadow'
  | 'sizing'
  | 'spacing'
  | 'string'
  | 'stroke-width'
  | 'text-case'
  | 'text-decoration'
  | 'typography';

export interface TokenAttrs {
  id: Uuid;
  name: string;
  type: TokenType;
  /** String for scalar tokens; object/array for composite ones (typography, shadow). */
  value: unknown;
  description?: string;
  modifiedAt?: string;
}

export interface TokenSetAttrs {
  id: Uuid;
  name: string;
  description?: string;
  modifiedAt?: string;
  /** Tokens keyed by name. */
  tokens?: Record<string, TokenAttrs>;
}

export interface TokenThemeAttrs {
  id: Uuid;
  name: string;
  group: string;
  description?: string;
  isSource?: boolean;
  externalId?: string;
  modifiedAt?: string;
  /** Names of the sets this theme enables. */
  sets: string[];
}

/** `attrs: null` deletes the token. */
export interface SetTokenChange {
  type: 'set-token';
  setId: Uuid;
  tokenId: Uuid;
  attrs: TokenAttrs | null;
}

/** `attrs: null` deletes the set. */
export interface SetTokenSetChange {
  type: 'set-token-set';
  id: Uuid;
  attrs: TokenSetAttrs | null;
}

/** `attrs: null` deletes the theme. */
export interface SetTokenThemeChange {
  type: 'set-token-theme';
  id: Uuid;
  attrs: TokenThemeAttrs | null;
}

export interface SetTokensStatusChange {
  type: 'set-tokens-status';
  themeIds: Uuid[];
  setIds: Uuid[];
}

export interface SetOwnTokensStatusChange {
  type: 'set-own-tokens-status';
  themeIds: Uuid[] | null;
  setIds: Uuid[] | null;
}

export interface RenameTokenSetGroupChange {
  type: 'rename-token-set-group';
  setGroupPath: string[];
  setGroupFname: string;
}

export interface MoveTokenSetChange {
  type: 'move-token-set' | 'move-token-set-group';
  fromPath: string[];
  toPath: string[];
  /** Set/group to land before; absent or null = at the end. Sent as nil when absent. */
  beforePath?: string[] | null;
  beforeGroup?: boolean | null;
}

export interface SetBaseFontSizeChange {
  type: 'set-base-font-size';
  /** CSS length, e.g. `16px`. */
  baseFontSize: string;
}

export interface SetTokensSourceChange {
  type: 'set-tokens-source';
  fileId: Uuid;
  libraryId: Uuid | null;
}

// ---------------------------------------------------------------------------
// Media, guides, flows, plugin data, misc
// ---------------------------------------------------------------------------

export interface MediaObject {
  id: Uuid;
  name: string;
  width: number;
  height: number;
  mtype: string;
  /** Storage object id returned by the upload. */
  mediaId: Uuid;
  thumbnailId?: Uuid;
}

export interface AddMediaChange {
  type: 'add-media';
  object: MediaObject;
}
export interface ModMediaChange {
  type: 'mod-media';
  object: MediaObject;
}
export interface DelMediaChange {
  type: 'del-media';
  id: Uuid;
}

export interface PurgeComponentChange {
  type: 'purge-component';
  id: Uuid;
}

export interface SetGuideChange {
  type: 'set-guide';
  pageId: Uuid;
  id: Uuid;
  /** `null` removes the guide. */
  params: {
    id: Uuid;
    axis: 'x' | 'y';
    position: number;
    frameId?: Uuid | null;
    color?: string | null;
  } | null;
}

export interface SetFlowChange {
  type: 'set-flow';
  pageId: Uuid;
  id: Uuid;
  /** `null` removes the flow. */
  params: { id: Uuid; name: string; startingFrame: Uuid } | null;
}

export interface SetDefaultGridChange {
  type: 'set-default-grid';
  pageId: Uuid;
  gridType: 'square' | 'column' | 'row';
  params: Record<string, unknown> | null;
}

export interface SetPluginDataChange {
  type: 'set-plugin-data';
  objectType: 'file' | 'page' | 'shape' | 'color' | 'typography' | 'component';
  objectId?: Uuid;
  /** Required when `objectType` is `shape`. */
  pageId?: Uuid;
  namespace: string;
  key: string;
  /** `null` removes the key. */
  value: string | null;
}

export interface FixObjChange extends ContainerRef {
  type: 'fix-obj';
  id: Uuid;
  fix?: string;
}

// ---------------------------------------------------------------------------

export type Change =
  | AddObjChange
  | ModObjChange
  | DelObjChange
  | MovObjectsChange
  | ReorderChildrenChange
  | RegObjectsChange
  | AddPageChange
  | ModPageChange
  | DelPageChange
  | MovPageChange
  | AddColorChange
  | ModColorChange
  | DelColorChange
  | AddTypographyChange
  | ModTypographyChange
  | DelTypographyChange
  | AddComponentChange
  | ModComponentChange
  | DelComponentChange
  | RestoreComponentChange
  | SetTokenChange
  | SetTokenSetChange
  | SetTokenThemeChange
  | SetTokensStatusChange
  | SetOwnTokensStatusChange
  | RenameTokenSetGroupChange
  | MoveTokenSetChange
  | SetBaseFontSizeChange
  | SetTokensSourceChange
  | AddMediaChange
  | ModMediaChange
  | DelMediaChange
  | PurgeComponentChange
  | SetGuideChange
  | SetFlowChange
  | SetDefaultGridChange
  | SetPluginDataChange
  | FixObjChange;

export type ChangeType = Change['type'];

export type { Component, LibraryColor, Page, Shape, Typography, Uuid };

/** Root frame id of every page. */
export const ROOT_ID = '00000000-0000-0000-0000-000000000000' as Uuid;
