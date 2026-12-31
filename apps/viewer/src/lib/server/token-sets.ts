import transit from 'transit-js';
import { cssVarIdent } from '@penpot-tools/converter/tokens';

export interface FileTokenSet {
  id: string;
  name: string;
  css: string;
  active?: boolean;
}

function transitValue(value: unknown): unknown {
  return value && typeof value === 'object' && 'rep' in value
    ? (value as { rep: unknown }).rep
    : value;
}

function transitGet(value: unknown, key: string): unknown {
  const map = transitValue(value) as { get?: (k: unknown) => unknown } | null | undefined;
  if (typeof map?.get !== 'function') return undefined;
  return map.get(transit.keyword(key)) ?? map.get(key);
}

function isTransitMap(
  value: unknown,
): value is { forEach: (visit: (value: unknown, key: unknown) => void) => void } {
  return (
    typeof (value as { get?: unknown } | null | undefined)?.get === 'function' &&
    typeof (value as { forEach?: unknown }).forEach === 'function'
  );
}

function mapEntries(value: unknown): [unknown, unknown][] {
  value = transitValue(value);
  if (Array.isArray(value)) {
    return value.filter(
      (entry): entry is [unknown, unknown] => Array.isArray(entry) && entry.length >= 2,
    );
  }
  // A Transit set keeps its items in an inner map.
  const map = isTransitMap(value) ? value : (value as { map?: unknown } | null | undefined)?.map;
  if (!isTransitMap(map)) return [];
  const out: [unknown, unknown][] = [];
  map.forEach((v, k) => out.push([k, v]));
  return out;
}

function keyName(key: unknown): string {
  let raw: string;
  if (key && typeof key === 'object' && '_name' in key) {
    raw = String((key as { _name: unknown })._name);
  } else if (key && typeof key === 'object' && 'name' in key) {
    const name = (key as { name: unknown }).name;
    raw = typeof name === 'function' ? String((name as () => unknown)()) : String(name);
  } else {
    raw = String(key);
  }
  return raw.replace(/^~:/, '');
}

function tokenValue(token: unknown): string | undefined {
  const raw = transitGet(token, '$value') ?? transitGet(token, 'value');
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'number') return String(raw);
  if (typeof raw === 'string') {
    const ref = raw.match(/^\{([^}]+)\}$/);
    return ref ? `var(--${cssVarIdent(ref[1])})` : raw;
  }
  return undefined;
}

function collectTokenCssLines(tokens: unknown, prefix = ''): [string, string][] {
  const entries: [string, string][] = [];

  for (const [rawName, token] of mapEntries(tokens)) {
    const name = prefix ? `${prefix}.${keyName(rawName)}` : keyName(rawName);
    const value = tokenValue(token);
    if (value) {
      entries.push([name, value]);
      continue;
    }
    entries.push(...collectTokenCssLines(token, name));
  }

  return entries;
}

function entriesToCss(entries: [string, string][]): string | undefined {
  if (entries.length === 0) return undefined;
  // A name several sets define keeps the last one's value.
  const lines = [...new Map(entries)]
    .map(([name, value]) => `    --${cssVarIdent(name)}: ${value};`)
    .sort();
  return `:root {\n${lines.join('\n')}\n  }`;
}

interface TokenSetDefinition {
  id: string;
  name: string;
  entries: [string, string][];
}

function collectTokenSetDefinitions(value: unknown, path: string[] = []): TokenSetDefinition[] {
  const tokens = transitGet(value, 'tokens');
  if (tokens) {
    const name = String(transitGet(value, 'name') ?? path.join('/'));
    return [
      {
        id: name,
        name,
        entries: collectTokenCssLines(tokens),
      },
    ];
  }

  return mapEntries(value).flatMap(([rawKey, child]) =>
    collectTokenSetDefinitions(child, [...path, keyName(rawKey)]),
  );
}

function collectThemeSets(value: unknown): string[] {
  const sets = transitGet(value, 'sets');
  return mapEntries(sets).map(([rawKey, rawValue]) => String(rawValue ?? keyName(rawKey)));
}

function themePath(name: string, group: string): string {
  return `${group}/${name}`.replace(/\/+/g, '/');
}

function collectActiveThemePaths(value: unknown): Set<string> {
  return new Set(
    mapEntries(value).map(([rawKey, rawValue]) => String(rawValue ?? keyName(rawKey))),
  );
}

function collectThemes(
  value: unknown,
): { id: string; name: string; sets: string[]; path: string }[] {
  const themeSets = collectThemeSets(value);
  if (themeSets.length > 0) {
    const name = String(transitGet(value, 'name') ?? '');
    const group = String(transitGet(value, 'group') ?? '');
    if (!name || name === '__PENPOT__HIDDEN__TOKEN__THEME__') return [];
    return [
      {
        id: `theme:${themePath(name, group)}`,
        name,
        sets: themeSets,
        path: themePath(name, group),
      },
    ];
  }

  return mapEntries(value).flatMap(([, child]) => collectThemes(child));
}

export function extractTokenSetsFromTokensLib(tokensLib: unknown): FileTokenSet[] {
  const definitions = collectTokenSetDefinitions(transitGet(tokensLib, 'sets'));
  const activeThemePaths = collectActiveThemePaths(transitGet(tokensLib, 'active-themes'));

  const themes = collectThemes(transitGet(tokensLib, 'themes')).flatMap((theme) => {
    // in the library's set order, as Penpot merges them (a theme's sets have none)
    const inTheme = new Set(theme.sets);
    const entries = definitions.flatMap((set) => (inTheme.has(set.name) ? set.entries : []));
    const css = entriesToCss(entries);
    return css
      ? [
          {
            id: theme.id,
            name: theme.name,
            css,
            active: activeThemePaths.has(theme.path),
          },
        ]
      : [];
  });

  const sets = definitions.flatMap((set) => {
    const css = entriesToCss(set.entries);
    return css ? [{ id: `set:${set.id}`, name: set.name, css }] : [];
  });

  if (themes.length > 0) {
    return themes.sort((a, b) => a.name.localeCompare(b.name));
  }

  return sets.sort((a, b) => a.name.localeCompare(b.name));
}
