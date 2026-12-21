/**
 * Which themes and sets are active. Penpot keeps it in `data.tokensStatus`
 * (theme and set ids, written by `set-tokens-status`); files from before
 * that had it in the library itself (`activeThemes`, theme paths) and Penpot
 * migrates them with `make-tokens-status-from-lib`. Spec: the "Tokens status
 * with tokens lib" section of `common/files/tokens.cljc`.
 */
import { getTokensStatus, HIDDEN_THEME_ID, isHiddenTheme } from '../apply/tokens.ts';
import type {
  ReplicaFile,
  TokenSetModel,
  TokensLibModel,
  TokensStatusModel,
  TokenThemeModel,
  Uuid,
} from '../types.ts';
import { effectiveTokensLib } from './source.ts';

export function themePathOf(t: { group?: string; name: string }): string {
  return `${t.group ?? ''}/${t.name}`;
}

/** Penpot `make-tokens-status-from-lib`: the status a legacy library implies. */
export function statusFromLegacyLib(lib: TokensLibModel): TokensStatusModel {
  const paths = new Set(lib.activeThemes);
  const active = lib.themes.filter((t) => paths.has(themePathOf(t)));
  const setNames = new Set(active.flatMap((t) => t.sets));
  return {
    activeThemeIds: active
      .filter((t) => t.id !== HIDDEN_THEME_ID && !isHiddenTheme(t))
      .map((t) => t.id),
    activeSetIds: lib.sets.filter((s) => setNames.has(s.name)).map((s) => s.id),
  };
}

/** The status Penpot works with: `tokensStatus`, or the legacy one when the file has none. */
export function effectiveStatus(file: ReplicaFile): TokensStatusModel {
  const st = getTokensStatus(file);
  if (st) return { activeThemeIds: [...st.activeThemeIds], activeSetIds: [...st.activeSetIds] };
  const lib = effectiveTokensLib(file);
  return lib ? statusFromLegacyLib(lib) : { activeThemeIds: [], activeSetIds: [] };
}

/** Active sets, in library order (later sets override earlier ones). */
export function activeSets(lib: TokensLibModel, status: TokensStatusModel): TokenSetModel[] {
  const ids = new Set(status.activeSetIds);
  return lib.sets.filter((s) => ids.has(s.id));
}

/** Penpot `calculate-active-sets`: union of the sets of `themeIds`. */
export function setsOfThemes(lib: TokensLibModel, themeIds: readonly Uuid[]): Uuid[] {
  const names = new Set(themeIds.flatMap((id) => lib.themes.find((t) => t.id === id)?.sets ?? []));
  return lib.sets.filter((s) => names.has(s.name)).map((s) => s.id);
}

/** Penpot `activate-theme`: also deactivates the other themes of its group. */
export function activateTheme(
  status: TokensStatusModel,
  lib: TokensLibModel,
  id: Uuid,
): TokensStatusModel {
  if (status.activeThemeIds.includes(id)) return status;
  const theme = lib.themes.find((t) => t.id === id);
  if (!theme) return status;
  const sameGroup = new Set(lib.themes.filter((t) => t.group === theme.group).map((t) => t.id));
  const themes = [...status.activeThemeIds.filter((t) => !sameGroup.has(t)), id];
  return { activeThemeIds: themes, activeSetIds: setsOfThemes(lib, themes) };
}

/** Penpot `deactivate-theme`. */
export function deactivateTheme(
  status: TokensStatusModel,
  lib: TokensLibModel,
  id: Uuid,
): TokensStatusModel {
  if (!status.activeThemeIds.includes(id)) return status;
  const themes = status.activeThemeIds.filter((t) => t !== id);
  return { activeThemeIds: themes, activeSetIds: setsOfThemes(lib, themes) };
}

/** Penpot `set-set-active`: toggling a set by hand deactivates every theme. */
export function setSetActive(
  status: TokensStatusModel,
  lib: TokensLibModel,
  id: Uuid,
  active: boolean,
): TokensStatusModel {
  if (!lib.sets.some((s) => s.id === id)) return status;
  if (status.activeSetIds.includes(id) === active) return status;
  const sets = active ? [...status.activeSetIds, id] : status.activeSetIds.filter((s) => s !== id);
  return { activeThemeIds: [], activeSetIds: sets };
}

/** Penpot `sync-tokens-status-with-lib` (run after a theme is edited). */
export function syncStatusWithLib(
  status: TokensStatusModel,
  lib: TokensLibModel,
): TokensStatusModel {
  const themes = status.activeThemeIds.filter((id) => lib.themes.some((t) => t.id === id));
  const sets =
    themes.length === 0
      ? status.activeSetIds.filter((id) => lib.sets.some((s) => s.id === id))
      : setsOfThemes(lib, themes);
  return { activeThemeIds: themes, activeSetIds: sets };
}

export function sameStatus(a: TokensStatusModel, b: TokensStatusModel): boolean {
  const eq = (x: readonly string[], y: readonly string[]) =>
    x.length === y.length && [...x].sort().every((v, i) => v === [...y].sort()[i]);
  return eq(a.activeThemeIds, b.activeThemeIds) && eq(a.activeSetIds, b.activeSetIds);
}

export function findTheme(
  lib: TokensLibModel,
  ref: { id?: Uuid; group?: string; name?: string } | string,
): TokenThemeModel | undefined {
  if (typeof ref === 'string') {
    const byId = lib.themes.find((t) => t.id === ref);
    if (byId) return byId;
    const i = ref.lastIndexOf('/');
    const group = i >= 0 ? ref.slice(0, i) : '';
    const name = i >= 0 ? ref.slice(i + 1) : ref;
    const exact = lib.themes.find(
      (t) => (t.group ?? '') === group && t.name === name && !isHiddenTheme(t),
    );
    if (exact || i >= 0) return exact;
    // A bare name: the theme of that name in any group, when only one has it.
    const named = lib.themes.filter((t) => t.name === ref && !isHiddenTheme(t));
    return named.length === 1 ? named[0] : undefined;
  }
  if (ref.id) return lib.themes.find((t) => t.id === ref.id);
  return lib.themes.find(
    (t) => (t.group ?? '') === (ref.group ?? '') && t.name === ref.name && !isHiddenTheme(t),
  );
}
