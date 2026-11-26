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

export interface SetTouchedOperation {
  type: 'set-touched';
  /** Touched groups, e.g. `['fill-group', 'text-content-text']`, or null. */
  touched: string[] | null;
}

export interface SetRemoteSyncedOperation {
  type: 'set-remote-synced';
  remoteSynced?: boolean | null;
}

export type ObjOperation = SetOperation | SetTouchedOperation | SetRemoteSyncedOperation;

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
  background?: string | null;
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
  variantId?: Uuid;
  variantProperties?: VariantProperty[];
}

export interface ModComponentChange {
  type: 'mod-component';
  id: Uuid;
  name?: string;
  path?: string;
  variantId?: Uuid;
  variantProperties?: VariantProperty[];
}

export interface DelComponentChange {
  type: 'del-component';
  id: Uuid;
  skipUndelete?: boolean;
}

export interface RestoreComponentChange {
  type: 'restore-component';
  id: Uuid;
  pageId: Uuid;
}

// ---------------------------------------------------------------------------
// Tokens (granular — never `set-tokens-lib`, which replaces the whole library)
// ---------------------------------------------------------------------------

export type TokenType =
  | 'color'
  | 'border-radius'
  | 'spacing'
  | 'sizing'
  | 'dimensions'
  | 'opacity'
  | 'rotation'
  | 'stroke-width'
  | 'number'
  | 'font-size'
  | 'font-family'
  | 'font-weight'
  | 'letter-spacing'
  | 'line-height'
  | 'text-case'
  | 'text-decoration'
  | 'typography'
  | 'shadow';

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
  | SetTokensStatusChange;

export type ChangeType = Change['type'];

export type { Component, LibraryColor, Page, Shape, Typography, Uuid };

/** Root frame id of every page. */
export const ROOT_ID = '00000000-0000-0000-0000-000000000000' as Uuid;
