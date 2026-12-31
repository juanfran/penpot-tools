/**
 * `planTokens`: edit the token library with granular changes only
 * (`set-token`, `set-token-set`, `set-token-theme`, `set-tokens-status`,
 * `move-token-set`; never `set-tokens-lib`, which replaces the library).
 *
 * Mirrors the editor (`workspace/tokens/library_edit.cljs`,
 * `common/logic/tokens.cljc`, `remapping.cljs`):
 *   - the first token of a file with no sets goes into a new active `Global`
 *     set (and the hidden theme, for legacy readers);
 *   - renaming a token renames its applications on shapes and the `{refs}` in
 *     other tokens (Penpot's "remap");
 *   - activating a theme deactivates the other themes of its group; toggling
 *     a set by hand deactivates every theme;
 *   - editing a theme re-syncs the active sets;
 *   - after anything that can change resolved values, the values of applied
 *     tokens are written into the shapes again (Penpot's propagation).
 */
import type { Change } from '@penpot-tools/penpot-model';
import { TOKEN_NAME_RE } from '@penpot-tools/penpot-model';
import type { FontCatalog } from '@penpot-tools/penpot-text';
import {
  emptyTokensLib,
  getOwnTokensStatus,
  getTokensStatus,
  HIDDEN_THEME_ID,
  HIDDEN_THEME_NAME,
  isHiddenTheme,
  normalizeSetName,
} from '../apply/tokens.ts';
import type {
  ReplicaFile,
  TokenModel,
  TokenSetModel,
  TokensLibModel,
  TokenSourceLib,
  TokensStatusModel,
  TokenThemeModel,
  Uuid,
} from '../types.ts';
import { DTCG_TO_TOKEN_TYPE, isTokenType, type TokenType } from './attributes.ts';
import { readDtcg, type DtcgReadOptions } from './dtcg.ts';
import { missingTokenWarning, propagateInto } from './apply.ts';
import { changesTokenLibrary } from './resync.ts';
import { PlanBuilder, type TokenWritePlan } from './plan.ts';
import {
  effectiveTokensLib,
  hasOwnTokens,
  tokenSourceLabel,
  tokenSourceProblem,
  tokensSourceId,
} from './source.ts';
import { ALL_NOOP } from '../noop.ts';
import { didYouMeanNames, tokenHint } from '../suggest.ts';
import {
  baseFontSizeOf,
  findReferences,
  normalizeTokenValue,
  renameReferences,
  resolveTokenList,
  tokensInScope,
} from './resolve.ts';
import {
  activateTheme,
  deactivateTheme,
  effectiveStatus,
  findTheme,
  sameStatus,
  setSetActive,
  statusFromLegacyLib,
  syncStatusWithLib,
  themePathOf,
} from './status.ts';

// ---------------------------------------------------------------------------
// Ops
// ---------------------------------------------------------------------------

/** A set by id or full name (`Brand/Light`). */
export type SetRef = string;
/** A theme by id or `group/name` (`/name` or `name` for no group). */
export type ThemeRef = string;

export interface TokenInput {
  name: string;
  /** Penpot type (`color`, `border-radius`…) or DTCG type (`borderRadius`, `fontSizes`…). */
  type: string;
  value: unknown;
  description?: string;
}

export type TokenOp =
  | ({ op: 'create-token'; set?: SetRef } & TokenInput)
  | {
      op: 'update-token';
      set?: SetRef;
      name: string;
      value?: unknown;
      type?: string;
      description?: string;
      newName?: string;
    }
  | { op: 'rename-token'; set?: SetRef; name: string; newName: string; remap?: boolean }
  | { op: 'delete-token'; set?: SetRef; name: string; unapply?: boolean }
  | {
      op: 'create-set';
      name: string;
      description?: string;
      tokens?: TokenInput[];
      /** Activate it (Penpot semantics: toggling a set deactivates the themes). Default: only when it is the first set. */
      active?: boolean;
    }
  | { op: 'rename-set'; set: SetRef; newName: string }
  | { op: 'update-set'; set: SetRef; description: string }
  | { op: 'delete-set'; set: SetRef }
  | { op: 'move-set'; set: SetRef; before?: SetRef | null; beforeGroup?: string | null }
  | { op: 'rename-set-group'; path: string; newName: string }
  | { op: 'delete-set-group'; path: string }
  | {
      op: 'create-theme';
      name: string;
      group?: string;
      sets?: SetRef[];
      description?: string;
      active?: boolean;
    }
  | {
      op: 'update-theme';
      theme: ThemeRef;
      name?: string;
      group?: string;
      sets?: SetRef[];
      addSets?: SetRef[];
      removeSets?: SetRef[];
      description?: string;
    }
  | { op: 'delete-theme'; theme: ThemeRef }
  | { op: 'activate-theme'; theme: ThemeRef }
  | { op: 'deactivate-theme'; theme: ThemeRef }
  | { op: 'activate-set'; set: SetRef }
  | { op: 'deactivate-set'; set: SetRef }
  | {
      op: 'set-source';
      /**
       * A linked library (id or name) whose tokens this file uses from now
       * on, or null: the file's own tokens again.
       */
      library: string | null;
    }
  | ({
      op: 'import-dtcg';
      json: unknown;
      /**
       * Default (unset): apply the document's `$metadata` active themes / sets,
       * if any. `true`: the same, and without `$metadata` switch every imported
       * set on as the editor's set toggle does (themes go off). `false`: leave
       * the active themes / sets as they are.
       */
      activate?: boolean;
    } & DtcgReadOptions);

/**
 * How the caller's own interface spells the remedies `import-dtcg` warnings
 * suggest (the MCP's op fields by default; the CLI passes its flags).
 */
export interface TokenHints {
  /** Switch the imported sets on by hand: `activate: true`. */
  activate: string;
  /** Add sets to a theme: `update-theme {theme, addSets}`. */
  addToTheme: string;
  /** Turn a theme back on: `activate-theme`. */
  activateTheme: string;
  /** Edit the tokens of library `id` (the tokens source), and use the file's own tokens again. */
  editSource?: (id: string) => string;
}

export const MCP_TOKEN_HINTS: TokenHints = {
  activate: 'activate: true',
  addToTheme: 'update-theme {theme, addSets}',
  activateTheme: 'activate-theme',
  editSource: (id) =>
    `they are edited in that file (tokens with fileId:"${id}"), or the file uses its own tokens again with set-source {library: null}`,
};

export interface PlanTokensOptions {
  /** Re-write applied token values into shapes after value / activation changes. Default true. */
  propagate?: boolean;
  /** Wording of the remedies warnings suggest (default `MCP_TOKEN_HINTS`). */
  hints?: TokenHints;
  catalog?: FontCatalog;
  /**
   * Index of the first op in the caller's whole batch (messages say `op #N`,
   * 0-based like `$N`). Given, every message is labelled even for one op.
   */
  firstOpIndex?: number;
  /**
   * The libraries linked to the file (`set-source` picks one by id or name).
   * The token library of the one it names must be known to the file
   * (`rememberTokenSource`) before planning.
   */
  linkedLibraries?: ReadonlyArray<{ id: Uuid; name: string }>;
  /** Libraries the file uses only through another linked one (not a source until linked directly). */
  indirectLibraries?: ReadonlyArray<{ id: Uuid; name: string }>;
}

export function planTokens(
  file: ReplicaFile,
  ops: TokenOp | TokenOp[],
  opts: PlanTokensOptions = {},
): TokenWritePlan {
  const b = new PlanBuilder(file);
  const list = Array.isArray(ops) ? ops : [ops];
  let valuesMayChange = false;
  const base = opts.firstOpIndex;
  list.forEach((op, i) => {
    b.label = base !== undefined || list.length > 1 ? `op #${(base ?? 0) + i} (${op.op})` : '';
    let may = false;
    const noop = b.track((base ?? 0) + i, opLabel(op), () => {
      may = runOp(b, op, opts.hints ?? MCP_TOKEN_HINTS, opts);
    });
    if (may && !noop) valuesMayChange = true;
  });
  b.label = '';
  if (valuesMayChange && opts.propagate !== false) {
    propagateInto(b, opts.catalog ? { catalog: opts.catalog } : {});
  }
  // a batch's caller (`firstOpIndex`) names its no-ops itself
  if (base === undefined && b.changes.length === 0 && b.noopOps.length === list.length)
    b.warn(ALL_NOOP);
  const plan = b.finish();
  // A token value and the layers re-synced to it go together: if one of the
  // layers changed since the read, writing the rest would leave the token
  // saying one value and that layer showing another. Refuse it whole.
  if (changesTokenLibrary(plan.changes) && plan.changes.some((c) => c.type === 'mod-obj'))
    plan.atomic = true;
  return plan;
}

/** `update-token color.bg`, `activate-theme Light`: the op and what it names. */
function opLabel(op: TokenOp): string {
  const o = op as unknown as Record<string, unknown>;
  const what = [o['name'], o['set'], o['theme'], o['path'], o['library']].find(
    (x) => typeof x === 'string',
  );
  return what ? `${op.op} ${String(what)}` : op.op;
}

// ---------------------------------------------------------------------------
// Library access on the working copy
// ---------------------------------------------------------------------------

/**
 * The token library the ops read: the file's own, or its tokens source's
 * (only the active themes / sets can change then: {@link checkEditable}).
 */
function lib(b: PlanBuilder): TokensLibModel {
  return effectiveTokensLib(b.work) ?? emptyTokensLib();
}

/** Ops that only change which themes / sets are active, or the source itself. */
const STATUS_OPS = new Set([
  'activate-theme',
  'deactivate-theme',
  'activate-set',
  'deactivate-set',
  'set-source',
]);

/**
 * Penpot `check-editable-tokens!`: a file whose tokens come from a linked
 * library cannot create, edit, delete or import tokens, sets or themes;
 * it can still switch its active themes and sets. A source that cannot be
 * read cannot be switched in either.
 */
function checkEditable(b: PlanBuilder, op: TokenOp, hints: TokenHints = MCP_TOKEN_HINTS): void {
  const sourceId = tokensSourceId(b.work);
  if (!sourceId || op.op === 'set-source') return;
  const where = tokenSourceLabel(b.work);
  if (!STATUS_OPS.has(op.op))
    b.fail(
      `this file takes its tokens from ${where} (its tokens source): ${(hints.editSource ?? MCP_TOKEN_HINTS.editSource!)(sourceId)}. Here only the active themes and sets can change.`,
    );
  const problem = tokenSourceProblem(b.work);
  if (problem) b.fail(`the file's tokens cannot be read: ${problem}`);
}

function findSet(b: PlanBuilder, ref: SetRef): TokenSetModel | undefined {
  const l = lib(b);
  return l.sets.find((s) => s.id === ref) ?? l.sets.find((s) => s.name === normalizeSetName(ref));
}

function needSet(b: PlanBuilder, ref: SetRef): TokenSetModel {
  const s = findSet(b, ref);
  if (!s)
    b.fail(
      `token set "${ref}" not found (sets: ${
        lib(b)
          .sets.map((x) => x.name)
          .join(', ') || 'none'
      })`,
    );
  return s;
}

function needTheme(b: PlanBuilder, ref: ThemeRef): TokenThemeModel {
  const t = findTheme(lib(b), ref);
  if (t && !isHiddenTheme(t)) return t;
  const themes = lib(b).themes.filter((x) => !isHiddenTheme(x));
  const path = (x: TokenThemeModel) => (x.group ? `${x.group}/${x.name}` : x.name);
  const same = themes.filter((x) => x.name === ref);
  b.fail(
    same.length > 1
      ? `theme "${ref}" is in several groups: use one of ${same.map((x) => `"${path(x)}"`).join(', ')}`
      : `theme "${ref}" not found (themes, as "Group/Name": ${themes.map((x) => `"${path(x)}"`).join(', ') || 'none'})`,
  );
}

/** The token `name`, in `set` or (when not given) in the only set that has it. */
function findToken(
  b: PlanBuilder,
  name: string,
  set?: SetRef,
): { set: TokenSetModel; token: TokenModel } {
  if (set) {
    const s = needSet(b, set);
    const token = s.tokens.find((t) => t.name === name);
    if (!token)
      b.fail(
        `token "${name}" not found in set "${s.name}"${didYouMeanNames(
          name,
          s.tokens.map((t) => t.name),
        )}`,
      );
    return { set: s, token };
  }
  const owners = lib(b).sets.filter((s) => s.tokens.some((t) => t.name === name));
  if (owners.length === 0) b.fail(`token "${name}" not found${tokenHint(b.work, name)}`);
  if (owners.length > 1) {
    b.fail(
      `token "${name}" exists in several sets (${owners.map((s) => s.name).join(', ')}); say which with "set"`,
    );
  }
  return { set: owners[0]!, token: owners[0]!.tokens.find((t) => t.name === name)! };
}

function status(b: PlanBuilder): TokensStatusModel {
  return effectiveStatus(b.work);
}

function emitStatus(b: PlanBuilder, next: TokensStatusModel): boolean {
  if (
    sameStatus(status(b), next) &&
    b.work.data &&
    (b.work.data as unknown as { tokensStatus?: unknown }).tokensStatus
  ) {
    return false;
  }
  b.emit({
    type: 'set-tokens-status',
    themeIds: [...next.activeThemeIds],
    setIds: [...next.activeSetIds],
  } as unknown as Change);
  return true;
}

function tokenAttrs(t: TokenModel): Record<string, unknown> {
  return {
    id: t.id,
    name: t.name,
    type: t.type,
    value: t.value,
    description: t.description ?? '',
  };
}

function setToken(b: PlanBuilder, set: TokenSetModel, t: TokenModel | null, tokenId: Uuid): void {
  b.emit({
    type: 'set-token',
    setId: set.id,
    tokenId,
    attrs: t ? tokenAttrs(t) : null,
  } as unknown as Change);
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function normalizeType(b: PlanBuilder, type: string): TokenType {
  const t = isTokenType(type) ? type : DTCG_TO_TOKEN_TYPE[type];
  if (!t) b.fail(`unknown token type "${type}"`);
  return t;
}

function checkName(b: PlanBuilder, set: TokenSetModel, name: string, exceptId?: Uuid): void {
  if (!name || name.length > 255 || !TOKEN_NAME_RE.test(name)) {
    b.fail(
      `invalid token name "${name}": letters, digits, "_", "-", "$" and dots between groups (e.g. color.primary); no leading "$" or trailing dot`,
    );
  }
  for (const t of set.tokens) {
    if (t.id === exceptId) continue;
    if (t.name === name) b.fail(`set "${set.name}" already has a token "${name}"`);
    if (t.name.startsWith(`${name}.`) || name.startsWith(`${t.name}.`)) {
      const why = `"${name}" collides with token "${t.name}" in set "${set.name}" (a token cannot also be a group)`;
      const group = t.name.startsWith(`${name}.`) ? name : t.name;
      const taken = (n: string) =>
        set.tokens.some((x) => x.name === n || x.name.startsWith(`${n}.`));
      const own = ['default', 'base', 'main'].map((x) => `${group}.${x}`).find((n) => !taken(n));
      b.fail(
        group === name
          ? `${why}: name it "${own}"`
          : `${why}: name it "${group}-${name.slice(group.length + 1)}", or first {op:"rename-token", set:"${set.name}", name:"${group}", newName:"${own}"}`,
      );
    }
  }
}

/** Value checks Penpot's token form makes. Missing references are warnings, the rest errors. */
function checkValue(
  b: PlanBuilder,
  set: TokenSetModel,
  name: string,
  type: TokenType,
  value: unknown,
): void {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
    b.fail(`token "${name}" needs a value`);
  }
  if (findReferences(value).includes(name)) b.fail(`token "${name}" references itself`);
  if (type === 'typography' && value && typeof value === 'object' && !Array.isArray(value)) {
    const v = value as Record<string, unknown>;
    if (Object.keys(v).length === 0) b.fail(`typography "${name}" is empty`);
    if (v['lineHeight'] !== undefined && v['fontSize'] === undefined) {
      b.fail(`typography "${name}": a line height needs a font size in the same typography`);
    }
  }
  // Resolve like the editor's form: every set, this one last, the draft on top.
  const scope = tokensInScope(b.work, { scope: 'all', editSetId: set.id });
  const map = resolveTokenList([...scope, { name, type, value, setId: set.id }], {
    baseFontSize: baseFontSizeOf(b.work),
  });
  const r = map.get(name)!;
  for (const e of r.errors) {
    if (
      e.startsWith('missing reference') ||
      (e.startsWith('references {') && !e.includes('circular'))
    ) {
      b.warn(`token "${name}": ${e}`);
    } else b.fail(`token "${name}": ${e}`);
  }
}

function warnIfInactive(b: PlanBuilder, set: TokenSetModel, what: string): void {
  if (!status(b).activeSetIds.includes(set.id)) b.noteInactiveSet(set.id, set.name, what);
}

// ---------------------------------------------------------------------------
// Op runners. Return true when resolved values may have changed.
// ---------------------------------------------------------------------------

function runOp(
  b: PlanBuilder,
  op: TokenOp,
  hints: TokenHints,
  opts: PlanTokensOptions = {},
): boolean {
  checkEditable(b, op, hints);
  switch (op.op) {
    case 'set-source':
      return setSource(b, op.library, opts.linkedLibraries, opts.indirectLibraries);
    case 'create-token':
      createToken(b, op, op.set);
      return true;
    case 'update-token':
      return updateToken(b, op);
    case 'rename-token':
      renameToken(b, op.name, op.newName, op.set, op.remap !== false);
      return true;
    case 'delete-token':
      deleteToken(b, op.name, op.set, op.unapply === true);
      return true;
    case 'create-set':
      createSet(b, op);
      return (op.tokens?.length ?? 0) > 0;
    case 'rename-set':
      renameSet(b, needSet(b, op.set), op.newName);
      return false;
    case 'update-set':
      updateSetDescription(b, needSet(b, op.set), op.description);
      return false;
    case 'delete-set': {
      const s = needSet(b, op.set);
      b.guard('token-set', s.id, s.id, ['name']);
      b.emit({ type: 'set-token-set', id: s.id, attrs: null } as unknown as Change);
      return true;
    }
    case 'move-set':
      moveSet(b, needSet(b, op.set), op.before ?? null, op.beforeGroup ?? null);
      return true;
    case 'rename-set-group':
      renameSetGroup(b, op.path, op.newName);
      return false;
    case 'delete-set-group': {
      const prefix = normalizeSetName(op.path);
      const sets = lib(b).sets.filter((s) => s.name.startsWith(`${prefix}/`));
      if (sets.length === 0) b.fail(`no sets in group "${op.path}"`);
      for (const s of sets) {
        b.guard('token-set', s.id, s.id, ['name']);
        b.emit({ type: 'set-token-set', id: s.id, attrs: null } as unknown as Change);
      }
      return true;
    }
    case 'create-theme':
      return createTheme(b, op);
    case 'update-theme':
      return updateTheme(b, op);
    case 'delete-theme': {
      const t = needTheme(b, op.theme);
      b.guard('token-theme', '' as Uuid, t.id);
      b.emit({ type: 'set-token-theme', id: t.id, attrs: null } as unknown as Change);
      return true;
    }
    case 'activate-theme': {
      const t = needTheme(b, op.theme);
      return emitStatus(b, activateTheme(status(b), lib(b), t.id));
    }
    case 'deactivate-theme': {
      const t = needTheme(b, op.theme);
      return emitStatus(b, deactivateTheme(status(b), lib(b), t.id));
    }
    case 'activate-set':
    case 'deactivate-set': {
      const s = needSet(b, op.set);
      const before = status(b);
      const next = setSetActive(before, lib(b), s.id, op.op === 'activate-set');
      if (before.activeThemeIds.length && next.activeThemeIds.length === 0) {
        b.warn(`toggling set "${s.name}" by hand deactivated the active themes (Penpot behaviour)`);
      }
      return emitStatus(b, next);
    }
    case 'import-dtcg':
      importDtcg(b, op, hints);
      return true;
    default:
      // A typo or an apply/unapply op (those go through planApplyToken) must
      // not plan nothing silently.
      return b.fail(`unknown token op "${String((op as { op?: unknown }).op)}"`);
  }
}

// ---------------------------------------------------------------------------
// Tokens source (Penpot `generate-set-tokens-source`, logic/tokens.cljc)
// ---------------------------------------------------------------------------

const EMPTY_STATUS: TokensStatusModel = { activeThemeIds: [], activeSetIds: [] };

/** Penpot `own-tokens-status`: `status` keeping only what the file's own library has. */
function ownStatus(b: PlanBuilder, st: TokensStatusModel | undefined): TokensStatusModel {
  const own = b.work.tokens;
  return st && own ? syncStatusWithLib(st, own) : { ...EMPTY_STATUS };
}

function libLabel(l: { id: string; name: string }): string {
  return `"${l.name}" ${l.id}`;
}

/**
 * Make `library` (a linked library, by id or name) the file's tokens
 * source, or the file itself again (null). The file gets the library's
 * active themes / sets; its own are kept aside (`ownTokensStatus`) and come
 * back when it returns to its own tokens.
 */
function setSource(
  b: PlanBuilder,
  want: string | null,
  linked: ReadonlyArray<{ id: Uuid; name: string }> | undefined,
  indirect: ReadonlyArray<{ id: Uuid; name: string }> = [],
): boolean {
  const file = b.work;
  let targetId: Uuid | null = null;
  if (want !== null && want !== undefined && want !== '' && want !== file.id) {
    const list = linked ?? [];
    const byId = list.find((l) => l.id === want);
    const byName = byId ? [] : list.filter((l) => l.name === want);
    if (byName.length > 1)
      b.fail(
        `library "${want}" names ${byName.length} linked libraries: pass its id (${byName.map(libLabel).join(', ')})`,
      );
    const hit = byId ?? byName[0];
    const through = hit ? undefined : indirect.find((l) => l.id === want || l.name === want);
    if (through)
      b.fail(
        `library ${libLabel(through)} is used by this file only through another linked library: library {op:"link", library:"${through.id}"} links it directly, then it can be the tokens source (Penpot offers only directly linked libraries)`,
      );
    if (!hit)
      b.fail(
        `library "${want}" is not linked to this file (linked: ${list.map(libLabel).join(', ') || 'none'}): library {op:"link"} links it first`,
      );
    targetId = hit.id;
  }
  const current = tokensSourceId(file);
  // already there: nothing to change (recorded as a no-op)
  if (targetId === current) return false;
  const toOwn = targetId === null;
  const fromOwn = current === null;
  let target: TokenSourceLib | undefined;
  if (!toOwn) {
    target = file.tokenSources?.[targetId!];
    const name = linked?.find((l) => l.id === targetId)?.name ?? target?.name ?? targetId!;
    if (!target) b.fail(`internal: the tokens of library "${name}" were not read`);
    if (target.error) b.fail(`library "${name}" cannot be read: ${target.error}`);
    if (target.tokensSource)
      b.fail(
        `library "${name}" takes its tokens from another library (${target.tokensSource}), so it cannot be a tokens source: use that library, or make "${name}" use its own tokens first`,
      );
    if (!hasOwnTokens(target.tokens))
      b.fail(`library "${name}" has no tokens of its own to use as the tokens source`);
  }
  // where the tokens come from and what is active, as read: a switch made
  // meanwhile by someone else refuses this one
  b.guard('file', '' as Uuid, file.id, ['tokensSource', 'tokensStatus', 'ownTokensStatus']);
  const current_ = getTokensStatus(file);
  const kept = getOwnTokensStatus(file);
  const status: TokensStatusModel = toOwn
    ? ownStatus(b, kept ?? current_)
    : (target!.status ?? (target!.tokens ? statusFromLegacyLib(target!.tokens) : EMPTY_STATUS));
  const kept2: TokensStatusModel | undefined = toOwn
    ? undefined
    : fromOwn
      ? ownStatus(b, current_)
      : kept;
  b.missingCause = toOwn
    ? "not in this file's own tokens, its tokens source again"
    : `not in library "${target!.name ?? targetId}", the new tokens source`;
  b.missingRemedy = toOwn
    ? 'create the token in this file'
    : `add it to the library (tokens with fileId:"${targetId}")`;
  b.emit({ type: 'set-tokens-source', fileId: file.id, libraryId: targetId } as unknown as Change);
  b.emit({
    type: 'set-tokens-status',
    themeIds: [...status.activeThemeIds],
    setIds: [...status.activeSetIds],
  } as unknown as Change);
  if (kept2 !== kept)
    b.emit({
      type: 'set-own-tokens-status',
      themeIds: kept2 ? [...kept2.activeThemeIds] : null,
      setIds: kept2 ? [...kept2.activeSetIds] : null,
    } as unknown as Change);
  const label = (id: Uuid | null) => {
    if (id === null) return 'this file';
    const name = linked?.find((l) => l.id === id)?.name ?? file.tokenSources?.[id]?.name;
    return name ? `library "${name}" ${id}` : `library ${id}`;
  };
  const libNow = toOwn ? (file.tokens ?? emptyTokensLib()) : target!.tokens!;
  b.warn(
    `tokens source: ${label(current)} → ${label(targetId)}; active now: ${statusNames(libNow, status)} (${
      toOwn
        ? kept
          ? "the file's own, kept aside while a library was the source"
          : "the file's own"
        : "copied from the library; the file's own are kept aside and come back with set-source {library: null}"
    })`,
  );
  return true;
}

/** `theme Mode/Light · sets light` for messages. */
function statusNames(l: TokensLibModel, st: TokensStatusModel): string {
  const themes = l.themes
    .filter((t) => !isHiddenTheme(t) && st.activeThemeIds.includes(t.id))
    .map((t) => (t.group ? `${t.group}/${t.name}` : t.name));
  const sets = l.sets.filter((x) => st.activeSetIds.includes(x.id)).map((x) => x.name);
  return `theme ${themes.join(', ') || '(none)'} · sets ${sets.join(', ') || '(none)'}`;
}

function createToken(b: PlanBuilder, input: TokenInput, setRef?: SetRef): void {
  let set: TokenSetModel;
  if (setRef) {
    const found = findSet(b, setRef);
    if (!found && /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(setRef))
      b.fail(`token set ${setRef} not found`);
    // A set named here that does not exist yet is created (inactive unless it is the first).
    set = found ?? createSet(b, { op: 'create-set', name: setRef });
  } else {
    const sets = lib(b).sets;
    if (sets.length === 0) set = createSet(b, { op: 'create-set', name: 'Global' });
    else if (sets.length === 1) set = sets[0]!;
    else
      b.fail(
        `say which set the token "${input.name}" goes in ("set"); sets: ${sets.map((s) => s.name).join(', ')}`,
      );
  }
  const type = normalizeType(b, input.type);
  checkName(b, set, input.name);
  const value = normalizeTokenValue(type, input.value);
  checkValue(b, set, input.name, type, value);
  const token: TokenModel = {
    id: b.newId(),
    name: input.name,
    type,
    value,
    description: input.description ?? '',
  };
  setToken(b, set, token, token.id);
  warnIfInactive(b, findSet(b, set.id)!, `token "${input.name}"`);
}

function updateToken(b: PlanBuilder, op: Extract<TokenOp, { op: 'update-token' }>): boolean {
  const { set, token } = findToken(b, op.name, op.set);
  b.guard('token', set.id, token.id);
  const type = op.type ? normalizeType(b, op.type) : (token.type as TokenType);
  const value = op.value !== undefined ? normalizeTokenValue(type, op.value) : token.value;
  if (op.value !== undefined || op.type) checkValue(b, set, op.name, type, value);
  const next: TokenModel = {
    ...token,
    type,
    value,
    ...(op.description !== undefined ? { description: op.description } : {}),
  };
  setToken(b, set, next, token.id);
  if (op.newName && op.newName !== op.name) renameToken(b, op.name, op.newName, set.id, true);
  return op.value !== undefined || !!op.type || !!op.newName;
}

function renameToken(
  b: PlanBuilder,
  from: string,
  to: string,
  setRef: SetRef | undefined,
  remap: boolean,
): void {
  const { set, token } = findToken(b, from, setRef);
  b.guard('token', set.id, token.id);
  checkName(b, set, to, token.id);
  setToken(b, set, { ...token, name: to }, token.id);
  if (!remap) return;
  const stillThere = lib(b).sets.some((s) => s.tokens.some((t) => t.name === from));
  if (stillThere) {
    b.warn(
      `another set still has a token "${from}"; its applications and references were renamed to "${to}" too (as Penpot's remap does)`,
    );
  }
  // Applications on shapes (attributes that had the old name keep their place).
  let shapes = 0;
  for (const pageId of b.work.data.pages) {
    for (const [id, s] of Object.entries(b.scan(pageId))) {
      const applied = s['appliedTokens'] as Record<string, string> | undefined;
      if (!applied || !Object.values(applied).includes(from)) continue;
      const next = Object.fromEntries(
        Object.entries(applied).map(([k, v]) => [k, v === from ? to : v]),
      );
      b.mod(pageId, id as Uuid, { appliedTokens: next }, { ignoreTouched: true });
      shapes++;
    }
  }
  // `{from}` references in every token of every set.
  let refs = 0;
  for (const s of lib(b).sets) {
    for (const t of s.tokens) {
      if (!findReferences(t.value).includes(from)) continue;
      b.guard('token', s.id, t.id);
      setToken(b, s, { ...t, value: renameReferences(t.value, from, to) }, t.id);
      refs++;
    }
  }
  if (shapes || refs)
    b.warn(`renamed "${from}" → "${to}" on ${shapes} shape(s) and in ${refs} token reference(s)`);
}

function deleteToken(
  b: PlanBuilder,
  name: string,
  setRef: SetRef | undefined,
  unapply: boolean,
): void {
  const { set, token } = findToken(b, name, setRef);
  b.guard('token', set.id, token.id);
  setToken(b, set, null, token.id);
  let users = 0;
  const layers: Array<{ id: Uuid; name: string }> = [];
  for (const pageId of b.work.data.pages) {
    for (const [id, s] of Object.entries(b.scan(pageId))) {
      const applied = s['appliedTokens'] as Record<string, string> | undefined;
      if (!applied || !Object.values(applied).includes(name)) continue;
      users++;
      layers.push({ id: id as Uuid, name: String(s['name'] ?? id) });
      if (unapply) {
        const next = Object.fromEntries(Object.entries(applied).filter(([, v]) => v !== name));
        b.mod(pageId, id as Uuid, { appliedTokens: Object.keys(next).length ? next : null });
      }
    }
  }
  const referencing = lib(b)
    .sets.flatMap((s) => s.tokens)
    .filter((t) => findReferences(t.value).includes(name));
  if (users && !unapply) {
    const gone = !lib(b).sets.some((x) => x.tokens.some((t) => t.name === name));
    b.warn(
      gone
        ? `${missingTokenWarning(name, layers)} (Penpot keeps the links; delete-token with unapply: true removes them)`
        : `${users} shape(s) still have "${name}" applied (Penpot keeps it; pass unapply: true to remove it)`,
    );
  }
  if (referencing.length) {
    b.warn(
      `tokens ${referencing.map((t) => `"${t.name}"`).join(', ')} reference the deleted "${name}" and will not resolve`,
    );
  }
}

function createSet(b: PlanBuilder, op: Extract<TokenOp, { op: 'create-set' }>): TokenSetModel {
  const name = normalizeSetName(op.name);
  if (!name) b.fail(`invalid set name "${op.name}"`);
  if (findSet(b, name)) b.fail(`token set "${name}" already exists`);
  const first = lib(b).sets.length === 0;
  const id = b.newId();
  b.emit({
    type: 'set-token-set',
    id,
    attrs: { id, name, description: op.description ?? '' },
  } as unknown as Change);
  if (first) {
    // Penpot `create-token-with-set`: the hidden theme enables it (legacy) and the status activates it.
    const hidden = lib(b).themes.find((t) => t.id === HIDDEN_THEME_ID);
    b.emit({
      type: 'set-token-theme',
      id: HIDDEN_THEME_ID,
      attrs: {
        id: HIDDEN_THEME_ID,
        name: HIDDEN_THEME_NAME,
        group: '',
        description: hidden?.description ?? '',
        isSource: false,
        externalId: hidden?.externalId ?? '',
        sets: [...new Set([...(hidden?.sets ?? []), name])],
      },
    } as unknown as Change);
  }
  if (first && op.active !== false) {
    emitStatus(b, { activeThemeIds: [], activeSetIds: [id] });
  } else if (op.active === true) {
    const before = status(b);
    const next = setSetActive(before, lib(b), id, true);
    if (before.activeThemeIds.length && next.activeThemeIds.length === 0) {
      b.warn(`activating set "${name}" by hand deactivated the active themes (Penpot behaviour)`);
    }
    emitStatus(b, next);
  }
  for (const t of op.tokens ?? []) createToken(b, t, id);
  return findSet(b, id)!;
}

/** Path elements of the next sibling of `name` inside its parent group (for `beforePath`). */
function nextSibling(l: TokensLibModel, name: string): { path: string[]; group: boolean } | null {
  const parts = name.split('/');
  const parent = parts.slice(0, -1);
  const prefix = parent.length ? `${parent.join('/')}/` : '';
  const children: Array<{ key: string; group: boolean }> = [];
  for (const s of l.sets) {
    if (!s.name.startsWith(prefix)) continue;
    const rest = s.name.slice(prefix.length).split('/');
    const key = rest[0]!;
    const group = rest.length > 1;
    if (!children.some((c) => c.key === key && c.group === group)) children.push({ key, group });
  }
  const i = children.findIndex((c) => c.key === parts[parts.length - 1] && !c.group);
  const next = i >= 0 ? children[i + 1] : undefined;
  return next ? { path: [...parent, next.key], group: next.group } : null;
}

function renameSet(b: PlanBuilder, set: TokenSetModel, newName: string): void {
  const to = normalizeSetName(newName);
  if (!to) b.fail(`invalid set name "${newName}"`);
  if (to === set.name) return;
  if (findSet(b, to)) b.fail(`token set "${to}" already exists`);
  b.guard('token-set', set.id, set.id, ['name']);
  const from = set.name.split('/');
  const toPath = to.split('/');
  const sameGroup = from.slice(0, -1).join('/') === toPath.slice(0, -1).join('/');
  const before = sameGroup ? nextSibling(lib(b), set.name) : null;
  b.emit({
    type: 'move-token-set',
    fromPath: from,
    toPath,
    beforePath: before?.path ?? null,
    beforeGroup: before ? before.group : null,
  } as unknown as Change);
}

function updateSetDescription(b: PlanBuilder, set: TokenSetModel, description: string): void {
  if ((set.description ?? '') === description) return;
  b.guard('token-set', set.id, set.id, ['name', 'description']);
  // set-token-set replaces the set: send its tokens too.
  b.emit({
    type: 'set-token-set',
    id: set.id,
    attrs: {
      id: set.id,
      name: set.name,
      description,
      tokens: Object.fromEntries(set.tokens.map((t) => [t.name, tokenAttrs(t)])),
    },
  } as unknown as Change);
}

function moveSet(
  b: PlanBuilder,
  set: TokenSetModel,
  before: SetRef | null,
  beforeGroup: string | null,
): void {
  const path = set.name.split('/');
  let beforePath: string[] | null = null;
  let isGroup: boolean | null = null;
  if (before) {
    const target = needSet(b, before);
    beforePath = target.name.split('/');
    isGroup = false;
  } else if (beforeGroup) {
    beforePath = normalizeSetName(beforeGroup).split('/');
    isGroup = true;
  }
  if (beforePath && beforePath.slice(0, -1).join('/') !== path.slice(0, -1).join('/')) {
    b.fail('move-set reorders a set inside its group; use rename-set to move it to another group');
  }
  b.guard('token-set', set.id, set.id, ['name']);
  b.emit({
    type: 'move-token-set',
    fromPath: path,
    toPath: path,
    beforePath,
    beforeGroup: isGroup,
  } as unknown as Change);
}

function renameSetGroup(b: PlanBuilder, path: string, newName: string): void {
  const from = normalizeSetName(path);
  const name = normalizeSetName(newName);
  if (!name || name.includes('/')) b.fail(`invalid group name "${newName}"`);
  const parent = from.split('/').slice(0, -1);
  const to = [...parent, name].join('/');
  const sets = lib(b).sets.filter((s) => s.name.startsWith(`${from}/`));
  if (sets.length === 0) b.fail(`no sets in group "${path}"`);
  if (lib(b).sets.some((s) => s.name.startsWith(`${to}/`) || s.name === to))
    b.fail(`"${to}" already exists`);
  // The sibling after the group, so the renamed group keeps its place.
  const l = lib(b);
  const prefix = parent.length ? `${parent.join('/')}/` : '';
  const keys: Array<{ key: string; group: boolean }> = [];
  for (const s of l.sets) {
    if (!s.name.startsWith(prefix)) continue;
    const rest = s.name.slice(prefix.length).split('/');
    const k = { key: rest[0]!, group: rest.length > 1 };
    if (!keys.some((x) => x.key === k.key && x.group === k.group)) keys.push(k);
  }
  const idx = keys.findIndex((k) => k.key === from.split('/').pop() && k.group);
  const next = keys[idx + 1];
  sets.forEach((s, i) => {
    b.guard('token-set', s.id, s.id, ['name']);
    const toPath = `${to}${s.name.slice(from.length)}`.split('/');
    const before = i === 0 && next ? { path: [...parent, next.key], group: next.group } : null;
    b.emit({
      type: 'move-token-set',
      fromPath: s.name.split('/'),
      toPath,
      beforePath: before?.path ?? null,
      beforeGroup: before ? before.group : null,
    } as unknown as Change);
  });
}

function themeSets(b: PlanBuilder, refs: SetRef[]): string[] {
  return [...new Set(refs.map((r) => needSet(b, r).name))];
}

/**
 * A new theme's `externalId`, sent with it as the editor does: Penpot's
 * `make-token-theme` fills a missing one with a random uuid of its own, which
 * our copy of the theme would lack (the undo journal then reads the stored
 * theme as changed since).
 */
function newExternalId(b: PlanBuilder): string {
  return String(b.newId());
}

function themeAttrs(t: TokenThemeModel): Record<string, unknown> {
  const a: Record<string, unknown> = {
    id: t.id,
    name: t.name,
    group: t.group ?? '',
    description: t.description ?? '',
    isSource: t.isSource ?? false,
    sets: [...t.sets],
  };
  if (t.externalId !== undefined) a['externalId'] = t.externalId;
  return a;
}

function checkThemeName(b: PlanBuilder, group: string, name: string, exceptId?: Uuid): void {
  if (!name.trim()) b.fail('a theme needs a name');
  if (name === HIDDEN_THEME_NAME) b.fail(`"${name}" is reserved`);
  const dup = lib(b).themes.find(
    (t) => (t.group ?? '') === group && t.name === name && t.id !== exceptId,
  );
  if (dup) b.fail(`theme "${themePathOf(dup)}" already exists`);
}

function createTheme(b: PlanBuilder, op: Extract<TokenOp, { op: 'create-theme' }>): boolean {
  const group = op.group ?? '';
  checkThemeName(b, group, op.name);
  const t: TokenThemeModel = {
    id: b.newId(),
    name: op.name,
    group,
    description: op.description ?? '',
    isSource: false,
    externalId: newExternalId(b),
    sets: themeSets(b, op.sets ?? []),
  };
  b.emit({ type: 'set-token-theme', id: t.id, attrs: themeAttrs(t) } as unknown as Change);
  if (op.active) return emitStatus(b, activateTheme(status(b), lib(b), t.id));
  return false;
}

function updateTheme(b: PlanBuilder, op: Extract<TokenOp, { op: 'update-theme' }>): boolean {
  const cur = needTheme(b, op.theme);
  b.guard('token-theme', '' as Uuid, cur.id);
  let sets = op.sets ? themeSets(b, op.sets) : [...cur.sets];
  if (op.addSets) sets = [...new Set([...sets, ...themeSets(b, op.addSets)])];
  if (op.removeSets) {
    const rm = new Set(themeSets(b, op.removeSets));
    sets = sets.filter((s) => !rm.has(s));
  }
  const next: TokenThemeModel = {
    ...cur,
    name: op.name ?? cur.name,
    group: op.group ?? cur.group ?? '',
    description: op.description ?? cur.description ?? '',
    sets,
  };
  if (next.name !== cur.name || next.group !== cur.group)
    checkThemeName(b, next.group, next.name, cur.id);
  // Nothing changes (set order carries no meaning): write nothing.
  const key = (t: TokenThemeModel) =>
    JSON.stringify({ ...themeAttrs(t), sets: [...t.sets].sort() });
  if (key(next) === key(cur)) return false;
  b.emit({ type: 'set-token-theme', id: cur.id, attrs: themeAttrs(next) } as unknown as Change);
  // Penpot `generate-update-token-theme`: re-sync the active sets.
  const st = status(b);
  const synced = syncStatusWithLib(st, lib(b));
  if (!sameStatus(st, synced)) return emitStatus(b, synced);
  return false;
}

function importDtcg(
  b: PlanBuilder,
  op: Extract<TokenOp, { op: 'import-dtcg' }>,
  hints: TokenHints,
): void {
  const doc = readDtcg(op.json, {
    ...(op.format ? { format: op.format } : {}),
    ...(op.setName ? { setName: op.setName } : {}),
  });
  for (const w of doc.warnings) b.warn(w);
  let created = 0;
  let updated = 0;
  /** Every set of the document, as it is in the library now (activated by `activate: true`). */
  const imported: TokenSetModel[] = [];
  for (const s of doc.sets) {
    const existing = findSet(b, s.name);
    const set = existing ?? createSet(b, { op: 'create-set', name: s.name, active: false });
    imported.push(set);
    for (const t of s.tokens) {
      const cur = findSet(b, set.id)!.tokens.find((x) => x.name === t.name);
      if (cur) {
        if (
          cur.type === t.type &&
          JSON.stringify(cur.value) === JSON.stringify(t.value) &&
          (cur.description ?? '') === (t.description ?? '')
        )
          continue;
        updateToken(b, {
          op: 'update-token',
          set: set.id,
          name: t.name,
          type: t.type,
          value: t.value,
          ...(t.description !== undefined ? { description: t.description } : {}),
        });
        updated++;
      } else {
        createToken(
          b,
          {
            name: t.name,
            type: t.type,
            value: t.value,
            ...(t.description ? { description: t.description } : {}),
          },
          set.id,
        );
        created++;
      }
    }
  }
  for (const t of doc.themes) {
    const cur = lib(b).themes.find(
      (x) => (x.group ?? '') === t.group && x.name === t.name && !isHiddenTheme(x),
    );
    if (cur) {
      updateTheme(b, {
        op: 'update-theme',
        theme: cur.id,
        sets: t.sets,
        ...(t.description !== undefined ? { description: t.description } : {}),
      });
    } else {
      const theme: TokenThemeModel = {
        id: b.newId(),
        name: t.name,
        group: t.group,
        description: t.description ?? '',
        isSource: t.isSource ?? false,
        sets: t.sets,
        externalId: t.externalId || newExternalId(b),
      };
      checkThemeName(b, theme.group, theme.name);
      b.emit({
        type: 'set-token-theme',
        id: theme.id,
        attrs: themeAttrs(theme),
      } as unknown as Change);
    }
  }
  const before = status(b);
  const themeNames = (ids: readonly Uuid[]) =>
    ids
      .map((id) => lib(b).themes.find((t) => t.id === id))
      .filter((t): t is TokenThemeModel => !!t)
      .map((t) => `"${t.group ? `${t.group}/` : ''}${t.name}"`)
      .join(', ');
  const setNames = (ids: readonly Uuid[]) =>
    ids.map((id) => `"${findSet(b, id)?.name ?? id}"`).join(', ');
  const themesOff = (st: TokensStatusModel, what: string) => {
    if (!before.activeThemeIds.length || st.activeThemeIds.length) return;
    const kept = before.activeSetIds.filter((id) => st.activeSetIds.includes(id));
    b.warn(
      `${what}: as Penpot's set toggle, that turned off the active theme(s) ${themeNames(before.activeThemeIds)}${kept.length ? ` (the sets they had on stay on: ${setNames(kept)})` : ''}. To keep a theme in charge instead, add the set(s) to it (${hints.addToTheme}) and turn it back on (${hints.activateTheme})`,
    );
  };
  const fromMetadata = doc.activeThemes.length > 0 || doc.activeSets.length > 0;
  if (op.activate !== false && fromMetadata) {
    let st: TokensStatusModel = before;
    const themes = doc.activeThemes
      .map((p) => findTheme(lib(b), p))
      .filter((t): t is TokenThemeModel => !!t);
    if (themes.length) {
      for (const t of themes) st = activateTheme(st, lib(b), t.id);
    } else {
      const ids = doc.activeSets.map((n) => findSet(b, n)?.id).filter((x): x is Uuid => !!x);
      st = { activeThemeIds: [], activeSetIds: ids };
      themesOff(st, `the document's activeSets (${setNames(ids)}) were switched on by hand`);
    }
    emitStatus(b, st);
  } else if (op.activate === true) {
    // No $metadata to follow: activate the imported sets the way the editor's
    // set toggle does (`set-set-active`): each one on, every theme off, the
    // sets that were on stay on.
    let st: TokensStatusModel = before;
    for (const s of imported) st = setSetActive(st, lib(b), s.id, true);
    if (!sameStatus(before, st)) {
      emitStatus(b, st);
      themesOff(
        st,
        `activate: set(s) ${setNames(imported.map((s) => s.id).filter((id) => !before.activeSetIds.includes(id)))} switched on by hand`,
      );
    }
  } else if (op.activate === undefined) {
    const off = imported.filter((s) => !before.activeSetIds.includes(s.id));
    for (const s of off) b.forgetInactiveSet(s.id);
    if (off.length)
      b.warn(
        before.activeThemeIds.length
          ? `set(s) ${setNames(off.map((s) => s.id))} left inactive: the active theme(s) ${themeNames(before.activeThemeIds)} decide which sets are on. ${hints.activate} switches them on by hand (and turns the themes off, as Penpot's set toggle), or add them to a theme (${hints.addToTheme})`
          : `set(s) ${setNames(off.map((s) => s.id))} left inactive (the document has no $metadata active sets): ${hints.activate} switches them on`,
      );
  }
  b.warn(
    `imported ${doc.sets.length} set(s), ${created} new and ${updated} updated token(s), ${doc.themes.length} theme(s)`,
  );
}
