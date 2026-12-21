/**
 * Granular token changes against {@link TokensLibModel}: set-token,
 * set-token-set, set-token-theme, set-tokens-status (+ move-token-set, which
 * the inverse uses to restore set order). Spec: `process-change` for those
 * types in Penpot's `files/changes.cljc`, the `TokensLib` / `TokenSet` /
 * `TokenTheme` types in `types/tokens_lib.cljc` and `types/tokens_status.cljc`.
 *
 * Penpot keeps sets in an ordered tree (`G-group` / `S-set` keys) and themes
 * in an ordered `group → name` map; the model keeps both flat, in tree order.
 * We rebuild the tree, apply the same ordered-map operations and flatten it.
 */
import { randomUUID } from 'node:crypto';
import type {
  SetTokenChange,
  SetTokenSetChange,
  SetTokensStatusChange,
  SetTokenThemeChange,
} from '@penpot-tools/penpot-model';
import type {
  ReplicaFile,
  TokenModel,
  TokenSetModel,
  TokensLibModel,
  TokensStatusModel,
  TokenThemeModel,
  Uuid,
} from '../types.ts';
import type { ApplyContext } from './context.ts';
import { deepEqual } from './util.ts';

export const HIDDEN_THEME_ID = '00000000-0000-0000-0000-000000000000' as Uuid;
export const HIDDEN_THEME_NAME = '__PENPOT__HIDDEN__TOKEN__THEME__';
export const HIDDEN_THEME_PATH = `/${HIDDEN_THEME_NAME}`;

export function isHiddenTheme(t: { id?: string; group?: string; name?: string }): boolean {
  return t.group === '' && t.name === HIDDEN_THEME_NAME;
}

// ---------------------------------------------------------------------------
// Ordered map tree (Penpot `oassoc-in`, `oassoc-in-before`, `dissoc-in`)
// ---------------------------------------------------------------------------

interface OMap<V> {
  entries: Array<[string, OMap<V> | V]>;
}
const isMap = <V>(x: unknown): x is OMap<V> =>
  typeof x === 'object' && x !== null && Array.isArray((x as OMap<V>).entries);

function omap<V>(): OMap<V> {
  return { entries: [] };
}
function oget<V>(o: OMap<V> | undefined, k: string): OMap<V> | V | undefined {
  return o?.entries.find((e) => e[0] === k)?.[1];
}
function okeyIndex<V>(o: OMap<V>, k: string): number {
  return o.entries.findIndex((e) => e[0] === k);
}
/** assoc on an ordered map: replace in place, else append. */
function oassoc<V>(o: OMap<V> | undefined, k: string, v: OMap<V> | V): OMap<V> {
  const m: OMap<V> = { entries: [...(o?.entries ?? [])] };
  const i = okeyIndex(m, k);
  if (i >= 0) m.entries[i] = [k, v];
  else m.entries.push([k, v]);
  return m;
}
function oassocIn<V>(o: OMap<V> | undefined, path: string[], v: V): OMap<V> {
  const [k, ...ks] = path;
  if (ks.length === 0) return oassoc(o, k!, v);
  const sub = oget(o, k!);
  return oassoc(o, k!, oassocIn(isMap<V>(sub) ? sub : undefined, ks, v));
}
function oassocInBefore<V>(
  o: OMap<V> | undefined,
  before: string[],
  path: string[],
  v: V,
): OMap<V> {
  const [bk, ...bks] = before;
  const [k, ...ks] = path;
  const base = o ?? omap<V>();
  const index = okeyIndex(base, bk!);
  if (index < 0) return oassocIn(o, path, v);
  const sub = oget(base, k!);
  const newV: OMap<V> | V =
    ks.length > 0 ? oassocInBefore(isMap<V>(sub) ? sub : undefined, bks, ks, v) : v;
  const current = okeyIndex(base, k!);
  const newIndex = current >= 0 && current < index ? index - 1 : index;
  if (k === bk) {
    const entries = [...base.entries];
    entries[newIndex] = [k!, newV];
    return { entries };
  }
  const without = base.entries.filter((e) => e[0] !== k);
  return { entries: [...without.slice(0, newIndex), [k!, newV], ...without.slice(newIndex)] };
}
function dissocIn<V>(o: OMap<V>, path: string[]): OMap<V> {
  const [k, ...ks] = path;
  if (ks.length === 0) return { entries: o.entries.filter((e) => e[0] !== k) };
  const sub = oget(o, k!);
  if (!isMap<V>(sub)) return o;
  const next = dissocIn(sub, ks);
  if (next.entries.length > 0) return oassoc(o, k!, next);
  return { entries: o.entries.filter((e) => e[0] !== k) };
}
function leaves<V>(o: OMap<V>): V[] {
  return o.entries.flatMap(([, v]) => (isMap<V>(v) ? leaves(v) : [v]));
}
/** Penpot `oreorder-before` on the map at `ks`. */
function oreorderBefore<V>(
  o: OMap<V>,
  ks: string[],
  k: string,
  v: V,
  beforeK: string | undefined,
): OMap<V> {
  const f = (m: OMap<V> | undefined): OMap<V> => {
    const out: Array<[string, OMap<V> | V]> = [];
    let found = false;
    for (const [k2, v2] of m?.entries ?? []) {
      if (beforeK !== undefined && k2 === beforeK) {
        found = true;
        out.push([k, v], [k2, v2]);
      } else if (k2 !== k) out.push([k2, v2]);
    }
    if (beforeK === undefined || !found) out.push([k, v]);
    return { entries: out };
  };
  if (ks.length === 0) return f(o);
  const up = (m: OMap<V> | undefined, path: string[]): OMap<V> => {
    const [h, ...rest] = path;
    const sub = oget(m, h!);
    return oassoc(
      m,
      h!,
      rest.length === 0
        ? f(isMap<V>(sub) ? sub : undefined)
        : up(isMap<V>(sub) ? sub : undefined, rest),
    );
  };
  return up(o, ks);
}

// ---------------------------------------------------------------------------
// Sets
// ---------------------------------------------------------------------------

export function splitSetName(name: string): string[] {
  return String(name)
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}
export function normalizeSetName(name: string): string {
  return splitSetName(name).join('/');
}
function setPrefixedPath(name: string): string[] {
  const parts = splitSetName(name);
  return parts.map((p, i) => (i === parts.length - 1 ? `S-${p}` : `G-${p}`));
}
function groupPrefixedPath(path: string[]): string[] {
  return path.map((p) => `G-${p}`);
}

function setTree(sets: TokenSetModel[]): OMap<TokenSetModel> {
  let tree = omap<TokenSetModel>();
  for (const s of sets) tree = oassocIn(tree, setPrefixedPath(s.name), s);
  return tree;
}

function renameSetInThemes(lib: TokensLibModel, from: string, to: string): void {
  for (const t of lib.themes) {
    if (t.sets.includes(from)) t.sets = [...t.sets.filter((s) => s !== from), to];
  }
}

/** Penpot `make-token`. */
function makeToken(attrs: Record<string, unknown>): TokenModel {
  const t: TokenModel = {
    id: (attrs['id'] as Uuid) ?? (randomUUID() as Uuid),
    name: attrs['name'] as string,
    type: attrs['type'] as string,
    value: structuredClone(attrs['value']),
    description: (attrs['description'] as string | undefined) ?? '',
  };
  return t;
}

/** Penpot `make-token-set`: note that a missing `tokens` means an EMPTY set. */
function makeTokenSet(attrs: Record<string, unknown>): TokenSetModel {
  const tokens = attrs['tokens'];
  let list: TokenModel[] = [];
  if (Array.isArray(tokens)) list = tokens.map((t) => makeToken(t as Record<string, unknown>));
  else if (tokens && typeof tokens === 'object') {
    // keyed by name; the key wins over a stale `name` inside
    list = Object.entries(tokens as Record<string, Record<string, unknown>>).map(([name, t]) =>
      makeToken({ ...t, name: t['name'] ?? name }),
    );
  }
  return {
    id: (attrs['id'] as Uuid) ?? (randomUUID() as Uuid),
    name: normalizeSetName(attrs['name'] as string),
    description: (attrs['description'] as string | undefined) ?? '',
    tokens: list,
  };
}

function getSet(lib: TokensLibModel, id: Uuid): TokenSetModel | undefined {
  return lib.sets.find((s) => s.id === id);
}

function addSet(lib: TokensLibModel, set: TokenSetModel): void {
  lib.sets = leaves(oassocIn(setTree(lib.sets), setPrefixedPath(set.name), set));
}

function updateSet(lib: TokensLibModel, id: Uuid, f: (s: TokenSetModel) => TokenSetModel): void {
  const set = getSet(lib, id);
  if (!set) return;
  const next = f(set);
  const tree = setTree(lib.sets);
  if (next.name === set.name) {
    lib.sets = leaves(oassocIn(tree, setPrefixedPath(set.name), next));
    return;
  }
  const oldPath = setPrefixedPath(set.name);
  lib.sets = leaves(
    dissocIn(oassocInBefore(tree, oldPath, setPrefixedPath(next.name), next), oldPath),
  );
  renameSetInThemes(lib, set.name, next.name);
}

function deleteSet(lib: TokensLibModel, id: Uuid): void {
  const set = getSet(lib, id);
  if (!set) return;
  lib.sets = leaves(dissocIn(setTree(lib.sets), setPrefixedPath(set.name)));
  for (const t of lib.themes) t.sets = t.sets.filter((s) => s !== set.name);
}

// --- tokens inside a set (ordered by name) ----------------------------------

function withTokens(set: TokenSetModel, tokens: TokenModel[]): TokenSetModel {
  return { ...set, tokens };
}
function addTokenTo(set: TokenSetModel, token: TokenModel): TokenSetModel {
  const i = set.tokens.findIndex((t) => t.name === token.name);
  const tokens = [...set.tokens];
  if (i >= 0) tokens[i] = token;
  else tokens.push(token);
  return withTokens(set, tokens);
}
function updateTokenIn(
  set: TokenSetModel,
  tokenId: Uuid,
  f: (t: TokenModel) => TokenModel,
): TokenSetModel {
  const i = set.tokens.findIndex((t) => t.id === tokenId);
  if (i < 0) return set;
  const prev = set.tokens[i]!;
  const next = f(prev);
  if (deepEqual(prev, next)) return set;
  let tokens = [...set.tokens];
  if (prev.name === next.name) tokens[i] = next;
  else {
    // oassoc-before old name, then dissoc old name (a same-named token is replaced)
    tokens = tokens.filter((t, j) => j === i || t.name !== next.name);
    const at = tokens.findIndex((t) => t.id === tokenId);
    tokens.splice(at, 1, next);
  }
  return withTokens(set, tokens);
}
function deleteTokenFrom(set: TokenSetModel, tokenId: Uuid): TokenSetModel {
  const tok = set.tokens.find((t) => t.id === tokenId);
  if (!tok) return set;
  return withTokens(
    set,
    set.tokens.filter((t) => t.name !== tok.name),
  );
}

// ---------------------------------------------------------------------------
// Themes (ordered group → name)
// ---------------------------------------------------------------------------

export function themePath(t: { group?: string; name: string }): string {
  return `${t.group ?? ''}/${t.name}`;
}

function themeTree(themes: TokenThemeModel[]): OMap<TokenThemeModel> {
  let tree = omap<TokenThemeModel>();
  for (const t of themes) tree = oassocIn(tree, [t.group ?? '', t.name], t);
  return tree;
}

function makeTheme(attrs: Record<string, unknown>): TokenThemeModel {
  const sets = Array.isArray(attrs['sets']) ? (attrs['sets'] as unknown[]) : [];
  const t: TokenThemeModel = {
    id: (attrs['id'] as Uuid) ?? (randomUUID() as Uuid),
    name: attrs['name'] as string,
    group: (attrs['group'] as string | undefined) ?? '',
    description: (attrs['description'] as string | undefined) ?? '',
    isSource: (attrs['isSource'] as boolean | undefined) ?? false,
    sets: [
      ...new Set(sets.filter((s): s is string => typeof s === 'string').map(normalizeSetName)),
    ],
  };
  // Penpot defaults `external-id` to a fresh random id; we leave it absent
  // rather than invent one the backend will not have. Our planners send one
  // with every theme they create (tokens/ops.ts `newExternalId`).
  if (attrs['externalId'] !== undefined) t.externalId = attrs['externalId'] as string;
  return t;
}

function getTheme(lib: TokensLibModel, id: Uuid): TokenThemeModel | undefined {
  return lib.themes.find((t) => t.id === id);
}

function themeEquals(a: TokenThemeModel, b: TokenThemeModel): boolean {
  const norm = (t: TokenThemeModel) => ({ ...t, sets: [...t.sets].sort() });
  return deepEqual(norm(a), norm(b));
}

// ---------------------------------------------------------------------------
// Library / status access
// ---------------------------------------------------------------------------

export function emptyTokensLib(): TokensLibModel {
  return {
    sets: [],
    themes: [
      {
        id: HIDDEN_THEME_ID,
        name: HIDDEN_THEME_NAME,
        group: '',
        description: '',
        isSource: false,
        externalId: '',
        sets: [],
      },
    ],
    activeThemes: [HIDDEN_THEME_PATH],
  };
}

/** `data.tokensStatus` as the JSON API returns it (active theme/set ids). */
export function getTokensStatus(file: ReplicaFile): TokensStatusModel | undefined {
  return (file.data as unknown as { tokensStatus?: TokensStatusModel }).tokensStatus;
}

function setTokensStatus(file: ReplicaFile, status: TokensStatusModel): void {
  (file.data as unknown as { tokensStatus?: TokensStatusModel }).tokensStatus = status;
}

/**
 * Penpot `ensure-tokens-lib`: create the library (with its hidden theme) and
 * the status when missing. Returns null when the file uses an external
 * tokens source (then token changes are no-ops, as in Penpot).
 */
function ensureLib(file: ReplicaFile): TokensLibModel | null {
  const source = (file.data as unknown as { tokensSource?: string | null }).tokensSource;
  const own = source === undefined || source === null || source === file.id;
  if (own && !file.tokens) file.tokens = emptyTokensLib();
  if (!getTokensStatus(file)) setTokensStatus(file, { activeThemeIds: [], activeSetIds: [] });
  markDtcgStale(file);
  return own ? file.tokens : null;
}

/**
 * The JSON API also returns a DTCG export of the library in
 * `data.tokensLib`; it carries no ids and cannot be kept in sync locally.
 * After a local token change we flag it so readers know to prefer
 * `file.tokens`.
 */
function markDtcgStale(file: ReplicaFile): void {
  const data = file.data as unknown as Record<string, unknown>;
  if (data['tokensLib'] && typeof data['tokensLib'] === 'object') {
    (data['tokensLib'] as Record<string, unknown>)['$stale'] = true;
  }
}

// ---------------------------------------------------------------------------
// process-change
// ---------------------------------------------------------------------------

export function applySetToken(file: ReplicaFile, c: SetTokenChange, ctx: ApplyContext): void {
  const lib = ensureLib(file);
  if (!lib) return ctx.skip(c, 'file uses an external tokens source');
  if (!getSet(lib, c.setId)) return ctx.skip(c, `token set ${c.setId} not found`);
  const attrs = c.attrs as unknown as Record<string, unknown> | null;
  if (!attrs) {
    updateSet(lib, c.setId, (s) => deleteTokenFrom(s, c.tokenId));
    return;
  }
  const exists = getSet(lib, c.setId)!.tokens.some((t) => t.id === c.tokenId);
  if (!exists) {
    updateSet(lib, c.setId, (s) => addTokenTo(s, makeToken(attrs)));
  } else {
    updateSet(lib, c.setId, (s) =>
      updateTokenIn(s, c.tokenId, (prev) => makeToken({ ...prev, ...attrs })),
    );
  }
}

export function applySetTokenSet(file: ReplicaFile, c: SetTokenSetChange, ctx: ApplyContext): void {
  const lib = ensureLib(file);
  if (!lib) return ctx.skip(c, 'file uses an external tokens source');
  const attrs = c.attrs as unknown as Record<string, unknown> | null;
  if (!attrs) return deleteSet(lib, c.id);
  if (!getSet(lib, c.id)) return addSet(lib, makeTokenSet(attrs));
  updateSet(lib, c.id, () => makeTokenSet(attrs));
}

export function applySetTokenTheme(
  file: ReplicaFile,
  c: SetTokenThemeChange,
  ctx: ApplyContext,
): void {
  const lib = ensureLib(file);
  if (!lib) return ctx.skip(c, 'file uses an external tokens source');
  const attrs = c.attrs as unknown as Record<string, unknown> | null;
  const theme = getTheme(lib, c.id);
  if (!attrs) {
    if (!theme) return;
    lib.themes = leaves(dissocIn(themeTree(lib.themes), [theme.group ?? '', theme.name]));
    lib.activeThemes = lib.activeThemes.filter((p) => p !== themePath(theme));
    return;
  }
  if (!theme) {
    const t = makeTheme(attrs);
    lib.themes = leaves(oassocIn(themeTree(lib.themes), [t.group, t.name], t));
    return;
  }
  const next = makeTheme({ ...theme, ...attrs });
  if (themeEquals(theme, next)) return;
  const tree = themeTree(lib.themes);
  const oldPath = [theme.group ?? '', theme.name];
  const newPath = [next.group, next.name];
  if (oldPath[0] === newPath[0] && oldPath[1] === newPath[1]) {
    lib.themes = leaves(oassocIn(tree, newPath, next));
  } else {
    lib.themes = leaves(dissocIn(oassocInBefore(tree, oldPath, newPath, next), oldPath));
    lib.activeThemes = lib.activeThemes.filter((p) => p !== themePath(theme));
  }
}

export function applySetTokensStatus(
  file: ReplicaFile,
  c: SetTokensStatusChange,
  ctx: ApplyContext,
): void {
  ensureLib(file);
  if (!getTokensStatus(file)) return ctx.skip(c, 'no tokens status');
  setTokensStatus(file, {
    activeThemeIds: [...new Set(c.themeIds ?? [])],
    activeSetIds: [...new Set(c.setIds ?? [])],
  });
}

/**
 * Penpot `set-tokens-source`: the file takes its tokens from `libraryId`
 * (its own library stays, unused); null or the file's own id removes the
 * attribute. What the source's token library holds is not file data: the
 * replica keeps it in `tokenSources` (see `tokens/source.ts`).
 */
export function applySetTokensSource(file: ReplicaFile, c: { libraryId: Uuid | null }): void {
  const data = file.data as unknown as { tokensSource?: string };
  if (c.libraryId === null || c.libraryId === undefined || c.libraryId === file.id)
    delete data.tokensSource;
  else data.tokensSource = c.libraryId;
}

/**
 * Penpot `set-own-tokens-status`: the active themes / sets of the file's own
 * library, kept aside while another file is its tokens source. Both null
 * removes it.
 */
export function applySetOwnTokensStatus(
  file: ReplicaFile,
  c: { themeIds: Uuid[] | null; setIds: Uuid[] | null },
): void {
  const data = file.data as unknown as { ownTokensStatus?: TokensStatusModel };
  if (
    (c.themeIds === null || c.themeIds === undefined) &&
    (c.setIds === null || c.setIds === undefined)
  )
    delete data.ownTokensStatus;
  else
    data.ownTokensStatus = {
      activeThemeIds: [...new Set(c.themeIds ?? [])],
      activeSetIds: [...new Set(c.setIds ?? [])],
    };
}

/** `data.ownTokensStatus` (see {@link applySetOwnTokensStatus}). */
export function getOwnTokensStatus(file: ReplicaFile): TokensStatusModel | undefined {
  return (file.data as unknown as { ownTokensStatus?: TokensStatusModel }).ownTokensStatus;
}

/**
 * Wire shape of Penpot's `move-token-set` (not in the `Change` union). The
 * backend requires `beforePath` and `beforeGroup` to be present (null when
 * unused). Also the only JSON-safe way to rename a set that has tokens.
 */
export interface MoveTokenSetChange {
  type: 'move-token-set' | 'move-token-set-group';
  fromPath: string[];
  toPath: string[];
  beforePath: string[] | null;
  beforeGroup: boolean | null;
}

export function applyMoveTokenSet(
  file: ReplicaFile,
  c: MoveTokenSetChange,
  ctx: ApplyContext,
): void {
  const lib = ensureLib(file);
  if (!lib) return ctx.skip(c, 'file uses an external tokens source');
  const tree = setTree(lib.sets);
  const fromP = c.fromPath.map((p, i) => (i === c.fromPath.length - 1 ? `S-${p}` : `G-${p}`));
  const toP = c.toPath.map((p, i) => (i === c.toPath.length - 1 ? `S-${p}` : `G-${p}`));
  let prev: unknown = tree;
  for (const k of fromP) prev = isMap(prev) ? oget(prev as OMap<TokenSetModel>, k) : undefined;
  if (!prev || isMap(prev)) return ctx.skip(c, 'set to move not found');
  const prevSet = prev as TokenSetModel;
  const set = { ...prevSet, name: c.toPath.join('/') };
  const before = c.beforePath
    ? c.beforeGroup
      ? groupPrefixedPath(c.beforePath)
      : c.beforePath.map((p, i) => (i === c.beforePath!.length - 1 ? `S-${p}` : `G-${p}`))
    : undefined;
  const reorder = fromP.join('\u0000') === toP.join('\u0000');
  if (reorder) {
    lib.sets = leaves(
      oreorderBefore(
        tree,
        fromP.slice(0, -1),
        fromP[fromP.length - 1]!,
        set,
        before?.[before.length - 1],
      ),
    );
  } else {
    const placed = before ? oassocInBefore(tree, before, toP, set) : oassocIn(tree, toP, set);
    lib.sets = leaves(dissocIn(placed, fromP));
    renameSetInThemes(lib, prevSet.name, set.name);
  }
}

function setFullPrefixed(path: readonly string[]): string[] {
  return path.map((p, i) => (i === path.length - 1 ? `S-${p}` : `G-${p}`));
}

/** Sets inside the group at `path` (any depth), in tree order. */
export function setsInGroup(lib: TokensLibModel, path: readonly string[]): TokenSetModel[] {
  const prefix = `${path.join('/')}/`;
  return lib.sets.filter((s) => s.name.startsWith(prefix));
}

/**
 * Penpot `rename-set-group`: every set under `setGroupPath` gets the group
 * part of its name replaced (`update-set` per set, in tree order, so the
 * group keeps its place); themes follow each set's new name.
 */
export function applyRenameTokenSetGroup(
  file: ReplicaFile,
  c: { setGroupPath: string[]; setGroupFname: string },
  ctx: ApplyContext,
): void {
  const lib = ensureLib(file);
  if (!lib) return ctx.skip(c, 'file uses an external tokens source');
  const from = c.setGroupPath.join('/');
  const to = [...c.setGroupPath.slice(0, -1), c.setGroupFname].join('/');
  const sets = setsInGroup(lib, c.setGroupPath);
  if (sets.length === 0) return ctx.skip(c, `token set group ${from} not found`);
  for (const set of sets) {
    updateSet(lib, set.id, (x) => ({ ...x, name: to + x.name.slice(from.length) }));
  }
}

/**
 * Penpot `move-set-group`: from = to reorders the group among its siblings
 * (before `beforePath`, or last); otherwise the group moves (before
 * `beforePath` or appended) and its sets are renamed, themes following.
 */
export function applyMoveTokenSetGroup(
  file: ReplicaFile,
  c: MoveTokenSetChange,
  ctx: ApplyContext,
): void {
  const lib = ensureLib(file);
  if (!lib) return ctx.skip(c, 'file uses an external tokens source');
  const tree = setTree(lib.sets);
  const fromP = groupPrefixedPath(c.fromPath);
  const toP = groupPrefixedPath(c.toPath);
  let prev: unknown = tree;
  for (const k of fromP) prev = isMap(prev) ? oget(prev as OMap<TokenSetModel>, k) : undefined;
  if (!isMap<TokenSetModel>(prev)) return ctx.skip(c, 'set group to move not found');
  const group = prev as unknown as TokenSetModel;
  const before = c.beforePath
    ? c.beforeGroup
      ? groupPrefixedPath(c.beforePath)
      : setFullPrefixed(c.beforePath)
    : undefined;
  if (fromP.join('\u0000') === toP.join('\u0000')) {
    lib.sets = leaves(
      oreorderBefore(tree, fromP.slice(0, -1), fromP[fromP.length - 1]!, group, before?.at(-1)),
    );
    return;
  }
  const fromStr = c.fromPath.join('/');
  const toStr = c.toPath.join('/');
  const renames = setsInGroup(lib, c.fromPath).map((x) => [
    x.name,
    toStr + x.name.slice(fromStr.length),
  ]);
  const placed = before ? oassocInBefore(tree, before, toP, group) : oassocIn(tree, toP, group);
  const moved = leaves(dissocIn(placed, fromP));
  const map = new Map(renames as Array<[string, string]>);
  const ids = new Set(setsInGroup(lib, c.fromPath).map((x) => x.id));
  lib.sets = moved.map((x) => (ids.has(x.id) ? { ...x, name: map.get(x.name) ?? x.name } : x));
  for (const [a, b] of map) renameSetInThemes(lib, a, b);
}

/**
 * Children of every group level of the set tree, in order, as `S-name` /
 * `G-name` keys: `''` is the root, `'a/b'` the group a/b.
 */
export function setTreeLevels(lib: TokensLibModel): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const walk = (m: OMap<TokenSetModel>, path: string[]) => {
    out.set(
      path.join('/'),
      m.entries.map(([k]) => k),
    );
    for (const [k, v] of m.entries) if (isMap<TokenSetModel>(v)) walk(v, [...path, k.slice(2)]);
  };
  walk(setTree(lib.sets), []);
  return out;
}
