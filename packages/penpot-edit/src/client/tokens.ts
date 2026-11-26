/**
 * Decoded `~#penpot/tokens-lib` → {@link TokensLibModel}.
 *
 * Wire structure (read from a real `get-file` in Transit):
 *
 *   sets:   ordered-map, keys `G-<group>` (a nested ordered-map of the same
 *           kind) or `S-<name>` (a `~#penpot/token-set` record with `id`,
 *           `name` = full path, `description`, `modified-at`, `tokens`:
 *           ordered-map token-name → `~#penpot/token` {id, name, type,
 *           value, description, modified-at}).
 *   themes: ordered-map group → ordered-map name → `~#penpot/token-theme`
 *           {id, name, group, description, is-source, external-id, sets}.
 *           The hidden theme (`""` / `__PENPOT__HIDDEN__TOKEN__THEME__`,
 *           id 0000…) is always there.
 *   active-themes: legacy set of `group/name` paths. Which themes and sets
 *           are really active lives outside the library, in
 *           `data.tokens-status` (`active-theme-ids`, `active-set-ids`).
 *
 * The JSON API instead returns a DTCG export where theme `id` is the
 * theme's *external id* and sets/tokens carry no id at all.
 */
import { orderedEntries } from '@penpot-tools/penpot-model';
import type { TokenModel, TokenSetModel, TokenThemeModel, TokensLibModel, Uuid } from '../types.ts';

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function toList(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
  if (v instanceof Set) return [...v].filter((x): x is string => typeof x === 'string');
  return [];
}

function token(raw: Obj): TokenModel {
  const t: TokenModel = {
    id: String(raw['id']) as Uuid,
    name: String(raw['name']),
    type: String(raw['type']),
    value: raw['value'],
  };
  const d = str(raw['description']);
  if (d !== undefined) t.description = d;
  return t;
}

function collectSets(node: unknown, out: TokenSetModel[]): void {
  if (!isObj(node)) return;
  for (const [key, value] of orderedEntries(node)) {
    if (key.startsWith('G-')) collectSets(value, out);
    else if (isObj(value)) {
      const tokens = isObj(value['tokens'])
        ? orderedEntries(value['tokens'] as Obj)
            .map(([, t]) => t)
            .filter(isObj)
            .map(token)
        : [];
      const set: TokenSetModel = {
        id: String(value['id']) as Uuid,
        name: str(value['name']) ?? key.replace(/^S-/, ''),
        tokens,
      };
      const d = str(value['description']);
      if (d !== undefined) set.description = d;
      out.push(set);
    }
  }
}

function collectThemes(node: unknown): TokenThemeModel[] {
  const out: TokenThemeModel[] = [];
  if (!isObj(node)) return out;
  for (const [, group] of orderedEntries(node)) {
    if (!isObj(group)) continue;
    for (const [, raw] of orderedEntries(group)) {
      if (!isObj(raw)) continue;
      const theme: TokenThemeModel = {
        id: String(raw['id']) as Uuid,
        name: String(raw['name']),
        group: str(raw['group']) ?? '',
        sets: toList(raw['sets']),
      };
      const d = str(raw['description']);
      if (d !== undefined) theme.description = d;
      if (typeof raw['isSource'] === 'boolean') theme.isSource = raw['isSource'];
      const ext = str(raw['externalId']);
      if (ext !== undefined) theme.externalId = ext;
      out.push(theme);
    }
  }
  return out;
}

/**
 * Convert a tokens-lib record decoded with camelCase keys (as `getFile`
 * does). Returns null for anything that is not a library.
 */
export function tokensLibFromTransit(lib: unknown): TokensLibModel | null {
  if (!isObj(lib)) return null;
  const sets: TokenSetModel[] = [];
  collectSets(lib['sets'], sets);
  return { sets, themes: collectThemes(lib['themes']), activeThemes: toList(lib['activeThemes']) };
}
