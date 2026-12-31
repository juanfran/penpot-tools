/**
 * Read a DTCG / Tokens Studio JSON document into plain sets, tokens and
 * themes, the way Penpot's importer understands it (`import-decoded-json`,
 * `document->tokens-lib` and `convert-dtcg-*` in `types/tokens_lib.cljc`):
 *
 *   - multi-set: top-level keys are set names, plus `$themes` (array of
 *     `{name, group, description, isSource, selectedTokenSets: {set:
 *     enabled|source|disabled}}`) and `$metadata` (`tokenSetOrder`,
 *     `activeThemes`, `activeSets`);
 *   - single set: the whole document is one set.
 *   - a token is a node with `$value` (or legacy `value`); `$type` is
 *     inherited from groups; names join the path with dots.
 *   - types map with `DTCG_TO_TOKEN_TYPE`; tokens of unknown types are
 *     dropped with a warning.
 *
 * `planTokens` turns the result into granular changes (never
 * `set-tokens-lib`).
 */
import { DTCG_TO_TOKEN_TYPE, type TokenType } from './attributes.ts';
import { normalizeTokenValue } from './resolve.ts';
import { normalizeSetName } from '../apply/tokens.ts';

export interface DtcgToken {
  name: string;
  type: TokenType;
  value: unknown;
  description?: string;
}

export interface DtcgSet {
  name: string;
  tokens: DtcgToken[];
}

export interface DtcgTheme {
  name: string;
  group: string;
  description?: string;
  isSource?: boolean;
  externalId?: string;
  sets: string[];
}

export interface DtcgDocument {
  sets: DtcgSet[];
  themes: DtcgTheme[];
  /** `group/name` paths. */
  activeThemes: string[];
  activeSets: string[];
  warnings: string[];
}

export interface DtcgReadOptions {
  /** `auto` (default): multi-set when the document has `$themes` or `$metadata`. */
  format?: 'auto' | 'single' | 'multi';
  /** Set name for a single-set document. Default `Global`. */
  setName?: string;
}

type Rec = Record<string, unknown>;
const isObj = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);

function isTokenNode(n: Rec): boolean {
  return '$value' in n || ('value' in n && ('type' in n || '$type' in n));
}

const hex2 = (v: number) =>
  Math.round(Math.min(255, Math.max(0, v)))
    .toString(16)
    .padStart(2, '0');

/** DTCG 2025 structured values → the strings Penpot stores. */
function flattenDtcgValue(v: unknown): unknown {
  if (isObj(v)) {
    if (
      typeof v['value'] === 'number' &&
      typeof v['unit'] === 'string' &&
      Object.keys(v).length <= 2
    ) {
      return `${v['value']}${v['unit']}`;
    }
    if ('colorSpace' in v || ('components' in v && Array.isArray(v['components']))) {
      const alpha = typeof v['alpha'] === 'number' ? v['alpha'] : 1;
      let hex = typeof v['hex'] === 'string' ? (v['hex'] as string).toLowerCase() : undefined;
      if (!hex && Array.isArray(v['components'])) {
        const [r, g, b] = (v['components'] as number[]).map((c) => Number(c) * 255);
        hex = `#${hex2(r ?? 0)}${hex2(g ?? 0)}${hex2(b ?? 0)}`;
      }
      if (hex) return alpha < 1 ? `${hex}${hex2(alpha * 255)}` : hex;
    }
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, flattenDtcgValue(x)]));
  }
  if (Array.isArray(v)) return v.map(flattenDtcgValue);
  return v;
}

function readTokens(
  node: Rec,
  path: string[],
  inherited: string | undefined,
  out: DtcgToken[],
  warnings: string[],
  setName: string,
): void {
  const groupType = typeof node['$type'] === 'string' ? (node['$type'] as string) : inherited;
  for (const [key, child] of Object.entries(node)) {
    if (key.startsWith('$')) continue;
    if (!isObj(child)) continue;
    const p = [...path, key];
    if (isTokenNode(child)) {
      const rawType = (child['$type'] ?? child['type'] ?? groupType) as string | undefined;
      const name = p.join('.');
      const type = rawType ? DTCG_TO_TOKEN_TYPE[rawType] : undefined;
      if (!type) {
        warnings.push(
          `set "${setName}": token "${name}" has ${rawType ? `the unsupported type "${rawType}"` : 'no type'}; skipped`,
        );
        continue;
      }
      const raw = flattenDtcgValue(child['$value'] ?? child['value']);
      const t: DtcgToken = { name, type, value: normalizeTokenValue(type, raw) };
      const d = child['$description'] ?? child['description'];
      if (typeof d === 'string' && d) t.description = d;
      for (const k of ['$extensions', '$deprecated']) {
        if (child[k] !== undefined)
          warnings.push(`set "${setName}": token "${name}": ${k} is not stored by Penpot`);
      }
      out.push(t);
    } else readTokens(child, p, groupType, out, warnings, setName);
  }
}

function asList(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
  if (isObj(v)) return Object.keys(v);
  return [];
}

/** Whether the document holds several sets (`$themes` or `$metadata`), unless `format` says. */
export function isMultiSet(json: unknown, format?: string): boolean {
  if (format === 'multi') return true;
  if (format === 'single') return false;
  return isObj(json) && ('$themes' in json || '$metadata' in json);
}

export function readDtcg(json: unknown, opts: DtcgReadOptions = {}): DtcgDocument {
  if (typeof json === 'string') json = JSON.parse(json);
  if (!isObj(json)) throw new Error('a DTCG document must be a JSON object');
  const warnings: string[] = [];
  const sets: DtcgSet[] = [];
  if (!isMultiSet(json, opts.format)) {
    const name = normalizeSetName(opts.setName ?? 'Global');
    const tokens: DtcgToken[] = [];
    readTokens(json, [], undefined, tokens, warnings, name);
    sets.push({ name, tokens });
  } else {
    const meta = isObj(json['$metadata']) ? (json['$metadata'] as Rec) : {};
    const order = asList(meta['tokenSetOrder']);
    const names = Object.keys(json).filter((k) => !k.startsWith('$'));
    const ordered = [
      ...order.filter((n) => names.includes(n)),
      ...names.filter((n) => !order.includes(n)),
    ];
    for (const raw of ordered) {
      const node = json[raw];
      if (!isObj(node)) continue;
      const name = normalizeSetName(raw);
      const tokens: DtcgToken[] = [];
      readTokens(node, [], undefined, tokens, warnings, name);
      sets.push({ name, tokens });
    }
  }
  const themes: DtcgTheme[] = [];
  const rawThemes = Array.isArray(json['$themes']) ? (json['$themes'] as unknown[]) : [];
  const setNames = new Set(sets.map((s) => s.name));
  for (const t of rawThemes) {
    if (!isObj(t) || typeof t['name'] !== 'string') continue;
    const sel = (t['selectedTokenSets'] ?? t['sets']) as unknown;
    const enabled = isObj(sel)
      ? Object.entries(sel)
          .filter(([, state]) => state !== 'disabled')
          .map(([n]) => normalizeSetName(n))
      : asList(sel).map(normalizeSetName);
    const missing = enabled.filter((n) => !setNames.has(n));
    if (missing.length)
      warnings.push(
        `theme "${String(t['name'])}": sets ${missing.join(', ')} are not in the document; dropped from the theme`,
      );
    const theme: DtcgTheme = {
      name: t['name'],
      group: typeof t['group'] === 'string' ? t['group'] : '',
      sets: enabled.filter((n) => setNames.has(n)),
    };
    if (typeof t['description'] === 'string') theme.description = t['description'];
    const src = t['isSource'] ?? t['is-source'];
    if (typeof src === 'boolean') theme.isSource = src;
    if (typeof t['id'] === 'string') theme.externalId = t['id'];
    themes.push(theme);
  }
  const meta = isObj(json['$metadata']) ? (json['$metadata'] as Rec) : {};
  return {
    sets,
    themes,
    activeThemes: asList(meta['activeThemes']),
    activeSets: asList(meta['activeSets']).map(normalizeSetName),
    warnings,
  };
}
