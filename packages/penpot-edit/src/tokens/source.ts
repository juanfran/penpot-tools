/**
 * The tokens source of a file: where the tokens it resolves come from.
 * A file uses its own token library unless `data.tokensSource` names a
 * linked library; then the tokens (sets, themes, values) are that
 * library's, while which themes / sets are active stays the file's own
 * (`data.tokensStatus`). Spec: `get-effective-tokens-source`,
 * `tokens-provider?`, `editable-tokens?` in Penpot's `common/files/tokens.cljc`
 * and `lookup-tokens-lib` / `lookup-tokens-status` in
 * `frontend/.../data/helpers.cljs`.
 *
 * The library's token library is not in the file: `ReplicaStore.get`
 * attaches it (`ReplicaFile.tokenSources`), and every reader goes through
 * {@link effectiveTokensLib} instead of `file.tokens`.
 */
import { getTokensStatus, isHiddenTheme } from '../apply/tokens.ts';
import type { ReplicaFile, TokenSourceLib, TokensLibModel, Uuid } from '../types.ts';

type Data = { tokensSource?: string | null; ownTokensStatus?: unknown };

/** The linked library the file takes its tokens from, or null when it uses its own. */
export function tokensSourceId(file: Pick<ReplicaFile, 'id' | 'data'>): Uuid | null {
  const id = (file.data as unknown as Data | undefined)?.tokensSource;
  return typeof id === 'string' && id !== file.id ? (id as Uuid) : null;
}

/** Penpot `editable-tokens?`: the file is its own tokens source. */
export function ownsTokens(file: Pick<ReplicaFile, 'id' | 'data'>): boolean {
  return tokensSourceId(file) === null;
}

/** The library the file takes its tokens from, as this replica knows it (undefined: not loaded). */
export function tokenSourceOf(file: ReplicaFile): TokenSourceLib | undefined {
  const id = tokensSourceId(file);
  return id ? file.tokenSources?.[id] : undefined;
}

/**
 * The token library the file resolves: its own, or its tokens source's.
 * Null when there is none, or when the source is external and not loaded
 * (or unreadable): see {@link tokenSourceProblem}.
 */
export function effectiveTokensLib(file: ReplicaFile): TokensLibModel | null {
  if (ownsTokens(file)) return file.tokens;
  return tokenSourceOf(file)?.tokens ?? null;
}

/** Why the external tokens source cannot be resolved, or undefined when it can (or is the file). */
export function tokenSourceProblem(file: ReplicaFile): string | undefined {
  const id = tokensSourceId(file);
  if (!id) return undefined;
  const src = file.tokenSources?.[id];
  if (!src) return `its tokens source, library ${id}, was not read`;
  if (src.error)
    return `its tokens source, library ${src.name ? `"${src.name}" ` : ''}${id}, cannot be read (${src.error})`;
  return undefined;
}

/** `"Brand DS" 0f3c…` for messages; the id alone when the name is unknown. */
export function tokenSourceLabel(file: ReplicaFile): string {
  const id = tokensSourceId(file);
  if (!id) return 'this file';
  const name = file.tokenSources?.[id]?.name;
  return name ? `library "${name}" ${id}` : `library ${id}`;
}

/**
 * Penpot `has-own-tokens?` (`empty-lib?` negated): a token library with a
 * set, or a theme other than the hidden one.
 */
export function hasOwnTokens(lib: TokensLibModel | null | undefined): boolean {
  if (!lib) return false;
  return lib.sets.length > 0 || lib.themes.some((t) => !isHiddenTheme(t));
}

/**
 * Penpot `tokens-provider?`: the file may become another file's tokens
 * source (it has tokens of its own and does not take them from elsewhere).
 */
export function isTokensProvider(file: ReplicaFile): boolean {
  return ownsTokens(file) && hasOwnTokens(file.tokens);
}

/** `lib` as the source-library record a replica keeps. */
export function sourceLibOf(lib: ReplicaFile): TokenSourceLib {
  const status = getTokensStatus(lib);
  const source = tokensSourceId(lib);
  return {
    fileId: lib.id,
    name: lib.name,
    revn: lib.revn,
    tokens: structuredClone(lib.tokens),
    ...(status ? { status: structuredClone(status) } : {}),
    ...(source ? { tokensSource: source } : {}),
  };
}

/**
 * Let `file` know `lib`'s token library (before planning a switch to it, or
 * after reading the file's source). Mutates `file`: derived data only.
 */
export function rememberTokenSource(file: ReplicaFile, lib: ReplicaFile | TokenSourceLib): void {
  const rec = 'data' in lib ? sourceLibOf(lib) : lib;
  file.tokenSources = { ...file.tokenSources, [rec.fileId]: rec };
}
